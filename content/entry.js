(async () => {
  const roomMatch = window.location.pathname.match(/\/(\d+)/);
  const content = globalThis.BiliDanmaku?.content;
  if (!roomMatch || !document.body || !globalThis.chrome?.runtime?.sendMessage || !content) return;

  const roomId = roomMatch[1];
  try {
    const known = await sendRequest('has-room', { roomId });
    if (!known && !window.confirm(
      `Komehi\n\n是否为直播间 ${roomId} 建立本地记录并开始统计弹幕？\n\n开播后会按场次保存弹幕和发言用户信息。已有记录的直播间下次会自动统计。\n取消后本次不统计，刷新页面可重新选择。`
    )) return;
  } catch (error) {
    window.alert(`Komehi 无法检查直播间记录，未启动统计。\n${error.message}`);
    return;
  }

  const view = content.createView(roomId);
  const { toggleButton, clearButton } = view;
  let state = {
    sessionId: null,
    status: 'checking',
    error: null
  };
  let ready = false;
  let isRunning = true;
  let allMessages = [];
  const awaitingSave = new Set();

  let summaryTimer = null;
  let clearing = false;
  let filters = view.getFilters();
  state.ranking = BiliDanmaku.ranking.create(filters);
  view.onFiltersChanged((nextFilters) => {
    filters = nextFilters;
    recalculateVisibleSummary();
  });
  let collectionGeneration = 0;
  let pendingMessages = [];
  let messageQueue = Promise.resolve();
  let statusCheckInProgress = false;

  function render() {
    clearTimeout(summaryTimer);
    summaryTimer = null;
    view.render(state, isRunning);
    if (clearing || !ready) clearButton.disabled = true;
  }

  async function sendRequest(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    if (!response?.ok) throw new Error(response?.error || '数据操作失败');
    return response.result;
  }

  function recalculateVisibleSummary() {
    state.ranking = BiliDanmaku.ranking.create(filters);
    for (const message of allMessages) state.ranking.add(message);
    view.resetLatest(allMessages, filters);
    for (const message of awaitingSave) appendIfVisible(message);
    render();
  }

  function resetSession(messages) {
    allMessages = messages;
    awaitingSave.clear();
    recalculateVisibleSummary();
  }

  function appendIfVisible(message) {
    if (!BiliDanmaku.isFilteredMessage(message, filters)) view.appendLatest(message);
  }

  function previewMessage(message) {
    awaitingSave.add(message);
    appendIfVisible(message);
  }

  function enqueueMessage(message) {
    const sessionId = state.sessionId;
    const generation = collectionGeneration;
    // Display incoming chat immediately, independently of IndexedDB latency.
    const deferred = clearing;
    if (!deferred) previewMessage(message);
    messageQueue = messageQueue.then(async () => {
      if (!isRunning || generation !== collectionGeneration || state.sessionId !== sessionId) return;
      if (deferred) previewMessage(message);
      const result = await sendRequest('record-message', { sessionId, message });
      if (state.sessionId !== sessionId) return;
      message.id = result.messageId;
      message.sessionId = sessionId;
      awaitingSave.delete(message);
      allMessages.push(message);
      const changed = state.ranking.add(message);
      if ((changed || state.error) && summaryTimer === null) summaryTimer = setTimeout(render, 500);
      state.error = null;
    }).catch((error) => {
      state.error = error.message;
      render();
    }).finally(() => awaitingSave.delete(message));
  }

  async function showUserHistory({ userId, userName }) {
    view.openHistory(userName);
    try {
      await messageQueue;
      const messages = await sendRequest('get-user-messages', {
        sessionId: state.sessionId,
        userId
      });
      view.showHistory(messages);
    } catch (error) {
      view.showHistoryError(error.message);
    }
  }

  view.onUserSelected(showUserHistory);
  view.onPickToggle(async message => {
    if (message.id == null) await messageQueue;
    if (message.id == null || message.sessionId !== state.sessionId) throw new Error('弹幕尚未入库或场次已变更');
    applyPick(await sendRequest('toggle-message-picked', { sessionId: message.sessionId, messageId: message.id }));
  });

  function applyPick(update) {
    if (update.sessionId !== state.sessionId) return;
    const message = allMessages.findLast(m => m.id === update.id);
    if (!message) return view.markPicked(update);
    if (message.pickInfo?.source === 'manual' && (update.pickInfo.source !== 'manual'
      || message.pickInfo.adjustedAt >= update.pickInfo.adjustedAt)) return;
    if (message.picked && update.pickInfo.source !== 'manual') return;
    const delta = Number(update.picked) - Number(Boolean(message.picked));
    message.picked = update.picked;
    message.pickInfo = update.pickInfo;
    state.ranking.adjust(message, delta);
    view.markPicked(message);
    if (update.pickInfo.source === 'manual') render();
    else if (summaryTimer === null) summaryTimer = setTimeout(render, 500);
  }
  content.attachSpeechControls(roomId, view, sendRequest);
  const analysisToggle = view.panel.querySelector('[data-analysis-enabled]');
  const analysisError = view.panel.querySelector('[data-analysis-error]');
  let analysisEnabled = false;
  let analysisRevision = 0;
  async function syncAnalysis(enabled) {
    const revision = ++analysisRevision;
    analysisToggle.disabled = true;
    analysisError.textContent = '';
    try {
      if (enabled) {
        const first = await sendRequest('claim-analysis-notice', { roomId });
        if (revision !== analysisRevision) return;
        if (first && !window.confirm(
          `Komehi · 直播间 ${roomId}\n\n实时 LLM 纠偏与捡弹幕会频繁调用模型，Token 消耗量较高，可能产生较多费用。请确认您的 API 计费标准后再开启。\n\n是否开启？本直播间仅提醒一次。`
        )) return;
      }
      const result = enabled === undefined
        ? await sendRequest('get-analysis-enabled', { roomId })
        : await sendRequest('set-analysis-enabled', { roomId, enabled });
      if (revision === analysisRevision) analysisEnabled = result;
    } catch (error) {
      if (revision === analysisRevision) analysisError.textContent = error.message;
    } finally {
      if (revision === analysisRevision) {
        analysisToggle.checked = analysisEnabled;
        analysisToggle.disabled = false;
      }
    }
  }
  analysisToggle.addEventListener('click', event => {
    if (!event.isTrusted) return event.preventDefault();
    syncAnalysis(analysisToggle.checked);
  });
  syncAnalysis();
  chrome.runtime.onMessage.addListener((event, sender) => {
    if (sender.id === chrome.runtime.id && event.type === 'manual-pick-changed') return applyPick(event.update);
    if (sender.id === chrome.runtime.id && event.type === 'analysis-settings-changed') {
      if (!event.roomId || event.roomId === roomId) syncAnalysis();
      return;
    }
    if (sender.id !== chrome.runtime.id || event.type !== 'voice-analysis-result') return;
    const t = event.transcript;
    if (!t.matchedId || t.sessionId !== state.sessionId) return;
    applyPick({ sessionId: t.sessionId, id: t.matchedId, picked: true,
      pickInfo: { type: t.matchType, transcriptId: t.id, source: 'realtime', pickedAt: t.timestamp } });
  });

  toggleButton.addEventListener('click', () => {
    isRunning = !isRunning;
    content.chatStream.pause(!isRunning);
    collectionGeneration += 1;
    if (!isRunning) pendingMessages = [];
    render();
  });

  clearButton.addEventListener('click', () => {
    if (clearing) return;
    const sessionId = state.sessionId;
    clearing = true;
    clearButton.disabled = true;
    messageQueue = messageQueue.then(async () => {
      await sendRequest('clear-session', { sessionId });
      if (sessionId !== state.sessionId) return;
      resetSession([]);
    }).catch((error) => {
      state.error = error.message;
    }).finally(() => {
      clearing = false;
      render();
    });
  });

  content.chatStream.subscribe(message => {
    if (!isRunning) return;
    if (ready && state.status === 'active') enqueueMessage(message);
    else if (pendingMessages.length < 1000) pendingMessages.push(message);
  }, status => {
    state.chatStatus = status;
    render();
  });

  async function refreshRoomStatus() {
    if (statusCheckInProgress) return;
    statusCheckInProgress = true;

    try {
      const session = await sendRequest('check-room-status', { roomId });
      state.error = null;
      const nextId = session?.id ?? null;
      state.status = session?.status ?? 'idle';
      if (nextId !== state.sessionId || !ready) {
        ready = false;
        state.sessionId = nextId;
        // Buffer new arrivals while loading the initial snapshot. Routine
        // status polls must not replace incremental counts or the live list.
        const history = nextId ? await sendRequest('get-session-messages', { sessionId: nextId }) : [];
        resetSession(history);
        ready = true;
      }

      const messages = pendingMessages;
      pendingMessages = [];
      if (state.status === 'active' && isRunning) {
        for (const message of messages) enqueueMessage(message);
      }
      render();
    } catch (error) {
      state.error = error.message;
      render();
    } finally {
      statusCheckInProgress = false;
    }
  }

  refreshRoomStatus();
  setInterval(refreshRoomStatus, 30_000);
})();
