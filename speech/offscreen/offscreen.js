(() => {
  const sessions = new Map();

  function destroy(session, error) {
    if (sessions.get(session.roomId) !== session) return;
    sessions.delete(session.roomId);
    clearTimeout(session.deadline);
    session.worker.terminate();
    session.pending?.reject(error || new Error('语音识别已关闭'));
  }

  async function notify(session, fields) {
    const { roomId, tabId, sessionId } = session;
    const delivery = chrome.runtime.sendMessage({
      type: 'voice-worker-update', roomId, tabId, sessionId, ...fields
    });
    if (!fields.transcript) return delivery;
    // A frozen tab must not block every subsequent transcript behind its reply.
    let timer;
    try {
      return await Promise.race([delivery, new Promise(resolve => {
        timer = setTimeout(resolve, 5000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  function fail(session, error) {
    if (!session.pending) notify(session, { error: error.message }).catch(() => {});
    if (session.pending && !session.initialized) error.retrySingleThread = true;
    destroy(session, error);
  }

  // File imports also wait for each block to finish before sending more PCM.
  function request(session, type, fields = {}, transfer = []) {
    return new Promise((resolve, reject) => {
      session.pending = { resolve, reject };
      if (!session.enrolling) {
        const ms = type === 'initialize' ? 25000 : 15000;
        session.deadline = setTimeout(() => fail(session, new Error('语音推理线程超时：' + type)), ms);
      }
      session.worker.postMessage({ type, ...fields }, transfer);
    });
  }

  async function start(message) {
    const cores = navigator.hardwareConcurrency || 1;
    const parallel = !message.enrolling && self.crossOriginIsolated
      && typeof SharedArrayBuffer !== 'undefined' && cores >= 4;
    const threads = parallel ? Math.min(BiliVoiceConfig.realtime.speakerThreads, cores - 2) : 1;
    try {
      await launch(message, threads);
    } catch (error) {
      // A failed WASM initialization cannot be retried inside the same worker.
      if (threads <= 1 || !error.retrySingleThread || sessions.has(message.roomId)) throw error;
      console.warn('CAM++ 多线程启动失败，回退到单线程', error);
      await launch(message, 1);
    }
  }

  async function launch({ roomId, tabId, sessionId, embedding, enrolling }, threads) {
    const existing = sessions.get(roomId);
    if (existing) {
      if (existing.tabId !== tabId) throw new Error('该直播间正在其他标签页识别');
      // A reload can leave the previous document's worker running.
      destroy(existing);
    }
    const worker = new Worker(chrome.runtime.getURL('speech/offscreen/inference-worker.js'));
    const session = { roomId, tabId, sessionId, worker, enrolling, pending: null, delivery: Promise.resolve() };
    sessions.set(roomId, session);
    worker.onerror = (event) => fail(session, new Error(event.message || '推理线程异常'));
    worker.onmessage = ({ data }) => {
      if (sessions.get(roomId) !== session) return;
      if (data.type === 'error') {
        fail(session, new Error(data.error));
      } else if (data.type === 'enrollment-progress') {
        notify(session, { progress: data.progress }).catch(() => {});
      } else if (data.type === 'transcript') {
        session.delivery = session.delivery.then(() => notify(session, {
          transcript: data.transcript
        })).catch(() => {});
      } else if (data.type === 'ready' || data.type === 'stopped' || data.type === 'processed') {
        clearTimeout(session.deadline);
        session.pending?.resolve(data.result);
        session.pending = null;
      }
    };
    try {
      await request(session, 'initialize', { embedding, enrolling, threads });
      session.initialized = true;
    } catch (error) {
      destroy(session);
      throw error;
    }
  }

  async function handle(message) {
    const { type, roomId, tabId, sessionId } = message;
    if (type === 'offscreen-voice-disconnect') {
      for (const session of sessions.values()) {
        if (session.tabId === tabId) destroy(session);
      }
      return;
    }
    if (type === 'offscreen-voice-start') return start(message);
    const session = sessions.get(roomId);
    if (!session || session.sessionId !== sessionId
      || (tabId !== undefined && session.tabId !== tabId)) {
      throw new Error('当前没有匹配的语音会话');
    }
    if (type === 'offscreen-voice-cancel') return destroy(session);
    if (session.pending) throw new Error('语音会话正在启动或停止');
    if (type === 'offscreen-voice-pcm') {
      const pcm = Float32Array.from(message.pcm);
      if (!session.enrolling || message.waitForProcessing) {
        return request(session, 'pcm', {
          pcm: pcm.buffer, waitForProcessing: true, discontinuity: message.discontinuity
        }, [pcm.buffer]);
      }
      session.worker.postMessage({ type: 'pcm', pcm: pcm.buffer }, [pcm.buffer]);
    } else if (type === 'offscreen-voice-stop') {
      try {
        const result = await request(session, 'stop');
        // Deliver the flushed text before the page releases its session ID.
        await session.delivery;
        return result;
      } finally {
        destroy(session);
      }
    } else {
      throw new Error('未知语音请求');
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== 'offscreen-voice' || sender.id !== chrome.runtime.id) return false;
    if (message.type !== 'offscreen-voice-pcm' && sender.tab) return false;
    handle(message).then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });
})();
