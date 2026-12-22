(() => {
  const { background, llm } = BiliDanmaku;
  const waiting = [];
  const running = new Map();
  const settings = 'voiceAnalysis';
  const prefix = 'voiceAnalysisEnabled:';
  const revisions = new Map();
  let generation = 0;

  async function getConfig(roomId) {
    if (!/^\d+$/.test(roomId)) throw new Error('无效的直播间号');
    const key = prefix + roomId;
    const data = await chrome.storage.local.get([settings, key]);
    const config = data[settings] || {};
    return { ...config, enabled: Boolean(config.base && config.model && data[key] === true) };
  }

  async function claimNotice(roomId) {
    if (!/^\d+$/.test(roomId)) throw new Error('无效的直播间号');
    const key = 'voiceAnalysisNotice:' + roomId;
    return navigator.locks.request(key, async () => {
      if ((await chrome.storage.local.get(key))[key]) return false;
      await chrome.storage.local.set({ [key]: true });
      return true;
    });
  }

  async function setEnabled(roomId, enabled) {
    if (typeof enabled !== 'boolean') throw new Error('无效的 LLM 开关状态');
    const config = await getConfig(roomId);
    if (enabled) {
      if (!config.base || !config.model) throw new Error('请先在扩展管理页配置 API 地址和模型');
      const url = llm.endpoint(config.base);
      const origins = [url.protocol + '//' + url.hostname + '/*'];
      if (!await chrome.permissions.contains({ origins })) throw new Error('请在管理页重新保存 API 配置并授权');
    }
    await chrome.storage.local.set({ [prefix + roomId]: enabled });
    return enabled;
  }

  async function notifyPanels(roomId) {
    const tabs = await chrome.tabs.query({ url: 'https://live.bilibili.com/*' });
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, { type: 'analysis-settings-changed', roomId }).catch(() => {});
    }
  }

  function invalidate(roomId) {
    if (roomId) {
      revisions.set(roomId, (revisions.get(roomId) || 0) + 1);
    } else {
      generation++;
      revisions.clear();
    }
    for (const [controller, room] of running) {
      if (!roomId || room === roomId) controller.abort();
    }
    for (let i = waiting.length - 1; i >= 0; i--) {
      if (!roomId || waiting[i].roomId === roomId) waiting.splice(i, 1)[0].skip('cancelled');
    }
    notifyPanels(roomId).catch(() => {});
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (settings in changes) return invalidate();
    for (const key of Object.keys(changes)) {
      if (key.startsWith(prefix)) invalidate(key.slice(prefix.length));
    }
  });

  async function context(t) {
    const db = await background.database.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'transcripts', 'pickRelations'], 'readonly');
      const key = [t.sessionId, t.timestamp, t.id];
      const store = tx.objectStore('transcripts');
      const current = store.get(key);
      const history = store.openCursor(IDBKeyRange.bound([t.sessionId, 0], key, false, true), 'prev');
      const previous = [];
      history.onsuccess = () => {
        const cursor = history.result;
        if (!cursor) return;
        const line = cursor.value;
        previous.unshift(line);
        const pick = tx.objectStore('pickRelations').index('byTranscript').get(line.id);
        pick.onsuccess = () => { line.matchedId = pick.result?.messageId ?? null; };
        if (previous.length < llm.historyLimit) cursor.continue();
      };
      const range = IDBKeyRange.bound([t.sessionId, t.timestamp - llm.lookbackMs], [t.sessionId, t.timestamp]);
      const messages = tx.objectStore('messages').index('bySessionTime').getAll(range);
      tx.oncomplete = () => resolve(current.result && { previous, rows: messages.result });
      tx.onabort = () => reject(tx.error);
    });
  }

  async function save(t, result) {
    const db = await background.database.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'transcripts', 'pickRelations'], 'readwrite');
      const transcripts = tx.objectStore('transcripts');
      const messages = tx.objectStore('messages');
      const request = transcripts.get([t.sessionId, t.timestamp, t.id]);
      let updated;
      request.onsuccess = () => {
        const original = request.result;
        // A session may have been cleared or deleted while the API was running.
        if (!original || original.llmStatus !== 'pending') return;
        const { matchedId, matchType, ...analysis } = result;
        const stored = { ...original, ...analysis };
        transcripts.put(stored);
        updated = { ...stored, matchedId: null, matchType: 'none' };
        if (matchedId == null) return;
        const picks = tx.objectStore('pickRelations');
        const existing = picks.get(matchedId);
        const target = messages.get(matchedId);
        target.onsuccess = () => {
          if (!target.result || target.result.sessionId !== t.sessionId || existing.result) return;
          picks.add(background.picks.relation(t.sessionId, matchedId, t.id, matchType, 'realtime', t.timestamp));
          Object.assign(updated, { matchedId, matchType });
        };
      };
      tx.oncomplete = () => resolve(updated);
      tx.onabort = () => reject(tx.error);
    });
  }

  function schedule(roomId, run, skip) {
    if (running.size >= 3) {
      if (waiting.length >= 3) waiting.shift().skip('busy');
      const job = { roomId, run, skip: reason => { clearTimeout(job.timer); skip(reason); } };
      job.timer = setTimeout(() => {
        const index = waiting.indexOf(job);
        if (index < 0) return;
        waiting.splice(index, 1);
        skip('busy');
      }, 1000);
      waiting.push(job);
      return;
    }
    const controller = new AbortController();
    running.set(controller, roomId);
    run(controller).finally(() => {
      running.delete(controller);
      const next = waiting.shift();
      if (next) {
        clearTimeout(next.timer);
        schedule(next.roomId, next.run, next.skip);
      }
    });
  }

  async function submit({ transcript: t, anchorName, roomId }, tabId) {
    roomId = String(roomId);
    const version = generation;
    const revision = revisions.get(roomId);
    const stale = () => version !== generation || revision !== revisions.get(roomId);
    const finish = async result => {
      try {
        const updated = await save(t, result);
        if (updated) chrome.tabs.sendMessage(tabId, {
          type: 'voice-analysis-result', roomId, transcript: updated
        }).catch(() => {});
      } catch {
        console.warn('弹幕分析结果保存失败');
      }
    };
    const skip = llmStatus => finish({ llmStatus });
    const config = await getConfig(roomId).catch(() => null);
    if (!config?.enabled || stale()) return skip('disabled');
    schedule(roomId, async controller => {
      let timeout;
      try {
        const data = await context(t);
        if (!data) return;
        if (stale()) return skip('cancelled');
        const rows = llm.candidates(data.rows);
        const start = performance.now();
        timeout = setTimeout(() => controller.abort(), 8000);
        const result = await llm.analyze(config, anchorName, t, data.previous, rows, controller.signal);
        if (stale()) return skip('cancelled');
        return finish({ ...result, llmStatus: 'completed', llmMs: Math.round(performance.now() - start) });
      } catch (error) {
        if (stale()) return skip('cancelled');
        if (controller.signal.aborted) return skip('timeout');
        const status = /^接口返回 HTTP \d+$/.test(error?.message) ? error.message : '接口请求或解析失败';
        return finish({ llmStatus: 'failed', llmError: status });
      } finally {
        clearTimeout(timeout);
      }
    }, skip);
  }

  background.analysis = { submit, claimNotice, getEnabled: async roomId => (await getConfig(roomId)).enabled, setEnabled };
})();
