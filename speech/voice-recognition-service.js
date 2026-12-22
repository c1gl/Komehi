(() => {
  const background = globalThis.BiliDanmaku.background;
  const OFFSCREEN_URL = 'speech/offscreen/offscreen.html';
  let offscreenCreating = null;

  async function ensureOffscreenDocument() {
    if (await chrome.offscreen.hasDocument()) return;
    if (!offscreenCreating) {
      offscreenCreating = chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification: 'Run local speech recognition on live player audio.'
      }).finally(() => { offscreenCreating = null; });
    }
    await offscreenCreating;
  }

  function sendOffscreen(message) {
    return chrome.runtime.sendMessage({ ...message, target: 'offscreen-voice' });
  }

  const revision = 'camp-fbank-v1:' + modelCatalog.find(file => file.id === 'camp').revision;

  async function listProfileRooms() {
    const db = await background.database.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction('speaker-profiles').objectStore('speaker-profiles').getAll();
      request.onsuccess = () => resolve(request.result.filter(item => item.revision === revision && valid(item.embedding))
        .map(item => item.roomId));
      request.onerror = () => reject(request.error);
    });
  }

  async function profile(roomId, operation) {
    if (!/^\d+$/.test(roomId)) throw new Error('无效的直播间号');
    const db = await background.database.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('speaker-profiles', operation ? 'readwrite' : 'readonly');
      const store = tx.objectStore('speaker-profiles');
      const request = operation ? operation(store) : store.get(roomId);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('声纹存储失败'));
    });
  }

  function valid(embedding) {
    return Array.isArray(embedding) && embedding.length === 192 && embedding.every(Number.isFinite)
      && embedding.reduce((sum, x) => sum + x * x, 0) > 0.9;
  }

  let filesReady;
  async function checkFiles() {
    const response = await fetch(chrome.runtime.getURL('speech/models/sherpa/manifest.json'));
    const { runtimeFiles } = await response.json();
    await Promise.all(runtimeFiles.map(async path => {
      const file = await fetch(chrome.runtime.getURL(path), { method: 'HEAD' });
      if (!file.ok) throw new Error(path);
    }));
  }

  function ensureFiles() {
    filesReady ??= Promise.all([
      checkFiles().catch(() => { throw new Error('语音运行文件不完整，请安装完整扩展包。'); }),
      ...modelCatalog.map(file => readBundledModel(file, 'HEAD'))
    ]).catch(error => {
      filesReady = null;
      throw error;
    });
    return filesReady;
  }

  async function status(roomId) {
    const [saved] = await Promise.all([profile(roomId), ensureFiles()]);
    return { ready: true, enrolled: saved?.revision === revision && valid(saved.embedding) };
  }

  async function forget(roomId) {
    await profile(roomId, (store) => store.delete(roomId));
  }

  async function command(type, { roomId, sessionId, enrolling }, tabId, embedding) {
    if (!Number.isInteger(tabId) || !/^\d+$/.test(roomId) || !sessionId) {
      throw new Error('直播间语音会话参数无效');
    }
    const result = await sendOffscreen({ type, roomId, sessionId, tabId, embedding, enrolling });
    if (!result?.ok) throw new Error(result?.error || '语音会话请求失败');
    return result;
  }

  async function start(message, tabId) {
    if (!/^\d+$/.test(message.roomId)) throw new Error('无效的直播间号');
    await ensureFiles();
    if (message.enrolling) {
      await ensureOffscreenDocument();
      await command('offscreen-voice-start', message, tabId);
      return;
    }
    const saved = await profile(message.roomId);
    if (!saved) throw new Error('请先录入本房间主播声纹');
    const embedding = saved?.revision === revision ? saved.embedding : null;
    if (!valid(embedding)) throw new Error('请重新录入主播声纹');
    await ensureOffscreenDocument();
    await command('offscreen-voice-start', message, tabId, embedding);
  }

  async function stop(message, tabId) {
    if (message.cancel) {
      await command('offscreen-voice-cancel', message, tabId);
      return;
    }
    const result = await command('offscreen-voice-stop', message, tabId);
    if (!message.enrolling) return;
    const { roomId } = message;
    const { embedding, seconds } = result;
    if (!valid(embedding)) throw new Error('声纹质量不足，请重新录入');
    await profile(roomId, (store) => store.put({ roomId, revision, embedding }));
    return { seconds };
  }

  async function forward({ roomId, sessionId, tabId, transcript, progress, error }, sender) {
    if (sender.url !== chrome.runtime.getURL(OFFSCREEN_URL)) return;
    const job = transcript && await background.sessions.recordTranscript(roomId, transcript)
      .catch(() => console.warn('主播转写保存失败'));
    const delivery = chrome.tabs.sendMessage(tabId, {
      type: 'voice-recognition-update', roomId, sessionId, transcript: job?.transcript || transcript, progress, error
    });
    // Analysis must never serialize the offscreen worker's delivery chain.
    if (job) background.analysis.submit(job, tabId).catch(() => console.warn('弹幕分析失败'));
    await delivery;
  }

  chrome.tabs.onRemoved.addListener((tabId) => {
    sendOffscreen({ type: 'offscreen-voice-disconnect', tabId }).catch(() => {});
  });

  background.speech.voiceRecognition = { listProfileRooms, status, forget, start, stop, forward };
})();
