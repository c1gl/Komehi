(() => {
  const roomList = document.querySelector('#room-list');
  const expandedRooms = new Set();
  const replayEmpty = document.querySelector('#replay-empty');
  const replayContainer = document.querySelector('#replay-container');
  const deleteAllButton = document.querySelector('#delete-all');
  let sessions = [];
  const replayFilters = { emoji: false, punctuation: false, effective: false };
  let windowSeconds = 60;
  let effectiveReplay = [];
  let replayMessages = [];
  let replayTranscripts = [];
  let selectedSessionId = null;
  let cancelReplayAnalysis;
  let showReview;

  function clearReplay() {
    showReview = null;
    replayRanking = null;
    cancelReplayAnalysis?.();
    cancelReplayAnalysis = null;
    effectiveReplay = [];
    replayContainer.replaceChildren();
  }
  let selectedReplayUser = null;
  let replayRanking;
  const replayRows = new WeakMap();
  let replayNotes = new WeakMap();

  function applyManualPick(update) {
    BiliDanmaku.sessionStats.update(update);
    if (update.sessionId !== selectedSessionId) return;
    const message = replayMessages.find(m => m.id === update.id);
    if (!message || message.pickInfo?.adjustedAt >= update.pickInfo.adjustedAt) return;
    Object.assign(message, update);
    const content = replayRows.get(message);
    if (content?.isConnected) BiliDanmaku.markPicked(content, message);
    const transcript = replayNotes.get(message);
    if (transcript) {
      transcript.matchedId = null;
      transcript.matchType = 'none';
      const line = replayRows.get(transcript);
      if (line?.isConnected) renderSpeech(line, transcript);
      replayNotes.delete(message);
    }
    replayRanking?.render();
    const summary = replayContainer.querySelector('.replay-timeline-summary');
    if (summary) updateSummary(summary, visibleMessages());
  }

  async function togglePicked(message) {
    applyManualPick(await send('toggle-message-picked', { sessionId: message.sessionId, messageId: message.id }));
  }

  chrome.runtime.onMessage.addListener((event, sender) => {
    if (sender.id === chrome.runtime.id && event.type === 'manual-pick-changed') applyManualPick(event.update);
  });

  function send(type, payload = {}) {
    return chrome.runtime.sendMessage({ type, ...payload })
      .then((response) => {
        if (!response?.ok) throw new Error(response?.error || '操作失败');
        return response.result;
      });
  }

  const voices = BiliDanmaku.createVoiceManager(send, roomList, deleteAllButton);

  function formatTime(timestamp) {
    if (!Number.isFinite(timestamp)) return '时间未知';
    return new Date(timestamp).toLocaleString();
  }

  const { isFilteredMessage } = BiliDanmaku;

  function renderRooms() {
    roomList.replaceChildren();

    if (sessions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'replay-empty';
      empty.innerHTML = '<strong>暂无场次数据</strong><span>采集直播弹幕后会出现在这里</span>';
      roomList.append(empty);
      return;
    }

    const grouped = new Map();
    for (const session of sessions) {
      if (!grouped.has(session.roomId)) grouped.set(session.roomId, []);
      grouped.get(session.roomId).push(session);
    }

    for (const [roomId, roomSessions] of grouped) {
      roomSessions.sort((left, right) => right.startedAt - left.startedAt);
      const group = document.createElement('section');
      group.className = 'room-group';

      const heading = document.createElement('header');
      heading.className = 'room-heading';
      const roomTitle = document.createElement('button');
      roomTitle.type = 'button';
      roomTitle.className = 'room-toggle';
      const anchorName = roomSessions.find((session) => session.anchorName)?.anchorName;
      roomTitle.textContent = anchorName
        ? `${anchorName} · 房间 ${roomId}`
        : `主播待识别 · 房间 ${roomId}`;
      const roomDelete = document.createElement('button');
      roomDelete.type = 'button';
      roomDelete.className = 'room-delete';
      roomDelete.textContent = '删除直播间';
      roomDelete.addEventListener('click', async () => {
        if (!confirm(`确定删除直播间 ${roomId} 的全部场次、记录和主播声纹吗？`)) return;
        await send('delete-room', { roomId });
        if (sessions.some((session) => session.roomId === roomId && session.id === selectedSessionId)) {
          selectedSessionId = null;
          clearReplay();
          replayEmpty.hidden = false;
          replayEmpty.style.display = '';
        }
        await loadSessions();
      });
      roomTitle.title = roomTitle.textContent;
      heading.append(roomTitle, voices.createButton(roomId), roomDelete);

      const list = document.createElement('ol');
      list.className = 'session-list';
      list.id = 'room-sessions-' + roomId;
      roomTitle.setAttribute('aria-controls', list.id);
      function setExpanded(expanded) {
        list.hidden = !expanded;
        roomTitle.setAttribute('aria-expanded', String(expanded));
        if (expanded) expandedRooms.add(roomId);
        else expandedRooms.delete(roomId);
      }
      setExpanded(expandedRooms.has(roomId));
      roomTitle.addEventListener('click', () => setExpanded(list.hidden));

      for (const session of roomSessions) {
        const item = document.createElement('li');
        item.className = 'session-item';
        if (session.id === selectedSessionId) item.classList.add('is-selected');

        const main = document.createElement('div');
        main.className = 'session-main';
        const replayButton = document.createElement('button');
        replayButton.type = 'button';
        replayButton.className = 'session-replay';
        replayButton.innerHTML = `<strong>${formatTime(session.startedAt)}</strong><span>${session.messageCount} 条弹幕 · ${session.uniqueUserCount} 位用户 · ${session.status === 'active' ? '进行中' : '已结束'}</span>`;
        replayButton.addEventListener('click', () => openReplay(session, item));
        main.append(replayButton);

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'session-delete';
        deleteButton.textContent = '删除';
        deleteButton.addEventListener('click', async () => {
          if (!confirm(`确定删除这场直播记录吗？\n${formatTime(session.startedAt)}`)) return;
          await send('delete-session', { sessionId: session.id });
          if (selectedSessionId === session.id) {
            selectedSessionId = null;
            clearReplay();
            replayEmpty.hidden = false;
            replayEmpty.style.display = '';
          }
          await loadSessions();
        });

        const statsButton = document.createElement('button');
        statsButton.type = 'button';
        statsButton.className = 'session-stats-button';
        statsButton.textContent = '统计分析';
        statsButton.setAttribute('aria-haspopup', 'dialog');
        statsButton.addEventListener('click', () => BiliDanmaku.sessionStats.open(session, send, windowSeconds, setWindowSeconds));
        item.append(main, statsButton, deleteButton);
        list.append(item);
      }

      group.append(heading, list);
      roomList.append(group);
    }
    voices.refresh();
  }

  async function loadSessions() {
    try {
      sessions = await send('list-sessions');
      renderRooms();
    } catch (error) {
      roomList.textContent = `读取失败：${error.message}`;
    }
  }

  function createReplayTimeline(session) {
    const timeline = document.createElement('section');
    timeline.className = 'replay-timeline';
    timeline.innerHTML = `
      <header class="replay-timeline-header">
        <div>
          <strong class="replay-timeline-title">整场弹幕</strong>
          <span class="replay-timeline-summary">按时间顺序</span>
        </div>
        <label class="replay-parallel">并发 <select aria-label="重算并发数">
          <option>1</option><option>2</option><option selected>3</option><option>4</option><option>5</option><option>6</option><option>7</option><option>8</option>
        </select></label>
        <button class="replay-recalculate" type="button">LLM 重算整场</button>
        <button class="replay-timeline-all" type="button">显示整场</button>
      </header>
      <div class="replay-analysis-status" role="status"></div>
      <section class="replay-review" aria-label="重算差异" hidden></section>
      <div class="timeline-columns"><strong>主播音频识别</strong><span>时间</span><strong>弹幕与 SC</strong></div>
      <ol class="replay-timeline-list"></ol>
    `;

    timeline.querySelector('.replay-timeline-all').addEventListener('click', () => {
      selectedReplayUser = null;
      renderReplayTimeline();
    });

    replayContainer.append(timeline);
    cancelReplayAnalysis = BiliDanmaku.replayAnalysisUI.attach(timeline, session,
      { messages: replayMessages, transcripts: replayTranscripts }, (result, review) => {
        if (!timeline.isConnected) return;
        replayMessages = result.messages;
        replayTranscripts = result.transcripts;
        showReview = null;
        replayRanking.render();
        renderReplayTimeline();
        showReview = BiliDanmaku.mountReplayReview(timeline, review, refreshChoices);
      });
    return timeline;
  }

  function setWindowSeconds(seconds) {
    windowSeconds = seconds;
    if (replayFilters.effective && replayRanking) {
      replayRanking.render();
      renderReplayTimeline();
    }
  }

  function visibleMessages() {
    // Filter users only after the whole session has been deduplicated.
    const messages = replayFilters.effective ? effectiveReplay
      : replayMessages.filter(m => !isFilteredMessage(m, replayFilters));
    return selectedReplayUser ? messages.filter(m => String(m.userId) === selectedReplayUser.userId) : messages;
  }

  function updateSummary(element, messages) {
    element.textContent = `${messages.length} 条弹幕 · 被捡 ${messages.filter(m => m.picked).length} 条 · ${replayTranscripts.length} 段转写`;
  }

  function renderSpeech(line, message, byId) {
    replayRows.set(message, line);
    line.dataset.reviewId = 't' + message.id;
    line.textContent = message.correctedText || message.text;
    const target = byId?.get(message.matchedId);
    if (!target?.picked) return;
    const note = document.createElement('small');
    const label = message.matchType === 'reply' ? '已回应' : '已读出';
    note.textContent = label + ' · ' + target.userName;
    note.title = target.content;
    replayNotes.set(target, message);
    line.append(document.createElement('br'), note);
  }

  function refreshChoices(choices, review) {
    const speech = new Set();
    let changed = false;
    for (const item of choices) {
      if (item.kind === 'text') {
        speech.add(item.anchor);
        continue;
      }
      changed = true;
      for (const t of item.speech) speech.add(t);
      for (const { row } of item.edits) {
        replayNotes.delete(row);
        const node = replayRows.get(row);
        if (node?.isConnected) BiliDanmaku.markPicked(node, row);
      }
    }
    for (const t of speech) {
      const node = replayRows.get(t);
      if (node?.isConnected) renderSpeech(node, t, review.chat);
    }
    if (changed) {
      replayRanking.render();
      updateSummary(replayContainer.querySelector('.replay-timeline-summary'), visibleMessages());
    }
  }

  function renderReplayTimeline() {
    const timeline = replayContainer.querySelector('.replay-timeline');
    if (!timeline) return;

    const titleElement = timeline.querySelector('.replay-timeline-title');
    const summaryElement = timeline.querySelector('.replay-timeline-summary');
    const listElement = timeline.querySelector('.replay-timeline-list');
    const messages = visibleMessages();
    const byId = new Map(replayMessages.map(m => [m.id, m]));
    replayNotes = new WeakMap();
    titleElement.textContent = selectedReplayUser
      ? `${selectedReplayUser.userName} 的弹幕`
      : '整场弹幕';
    updateSummary(summaryElement, messages);
    const rows = document.createDocumentFragment();
    let second, speech, chat;
    const events = messages.concat(replayTranscripts).sort((a, b) => a.timestamp - b.timestamp);
    for (const message of events) {
      const bucket = Math.floor(message.timestamp / 1000);
      if (bucket !== second) {
        second = bucket;
        const row = document.createElement('li');
        speech = document.createElement('div');
        chat = document.createElement('div');
        const time = document.createElement('time');
        const date = new Date(message.timestamp);
        time.dateTime = date.toISOString();
        time.textContent = date.toTimeString().slice(0, 8);
        time.title = date.toLocaleString();
        row.append(speech, time, chat);
        rows.append(row);
      }
      if (message.userId == null) {
        const line = document.createElement('p');
        renderSpeech(line, message, byId);
        speech.append(line);
        continue;
      }
      const name = document.createElement('button');
      const content = document.createElement('p');
      content.dataset.reviewId = 'm' + message.id;

      name.type = 'button';
      name.className = 'replay-timeline-user';
      BiliDanmaku.renderUserLabel(name, message);
      name.addEventListener('click', () => {
        selectedReplayUser = { userId: String(message.userId), userName: message.userName };
        renderReplayTimeline();
      });

      if (Array.isArray(message.segments) && message.segments.length > 0) {
        for (const segment of message.segments) {
          if (segment.type === 'emoji') {
            const emoji = document.createElement('span');
            emoji.className = 'bili-history-emoji';
            emoji.textContent = `[表情包:${segment.name || '未知'}]`;
            content.append(emoji);
          } else {
            content.append(document.createTextNode(segment.content || ''));
          }
        }
      } else {
        content.textContent = message.content;
      }

      content.prepend(name, ' ');
      BiliDanmaku.markSuperChat(content, message);
      replayRows.set(message, content);
      BiliDanmaku.bindPickToggle(content, message, togglePicked);
      chat.append(content);
    }
    listElement.replaceChildren(rows);
    if (!timeline.querySelector('.replay-review').hidden) showReview?.();
  }

  function createReplayRanking() {
    const panel = document.createElement('section');
    panel.className = 'replay-ranking';
    panel.innerHTML = `
      <header class="replay-ranking-header">
        <div>
          <div class="bili-ranking-heading">
            <strong class="bili-ranking-title"></strong>
            <button type="button" class="bili-ranking-switch"></button>
          </div>
          <span class="replay-ranking-summary">正在读取场次数据…</span>
        </div>
      </header>
      <div class="replay-ranking-filters">
        <label><input type="checkbox" data-replay-filter="emoji">过滤表情包</label>
        <label><input type="checkbox" data-replay-filter="punctuation">过滤纯符号</label>
        <label title="排除 SC、纯表情和纯符号，跨用户同文只展示窗口内首条。个人被捡率始终按原始记录计算。">
          <input type="checkbox" data-replay-filter="effective">仅有效弹幕
        </label>
        <label hidden class="replay-dedup-window">全局去重
          <select>${BiliDanmaku.sessionStats.windowOptions}</select> 秒
        </label>
      </div>
      <ol class="replay-ranking-list"></ol>
    `;
    replayContainer.append(panel);

    const inputs = panel.querySelectorAll('[data-replay-filter]');
    const windowLabel = panel.querySelector('.replay-dedup-window');
    const seconds = windowLabel.querySelector('select');
    seconds.onchange = () => setWindowSeconds(Number(seconds.value));

    let byRate = false;
    BiliDanmaku.ranking.bindToggle(panel, enabled => {
      byRate = enabled;
      render();
      panel.querySelector('.replay-ranking-list').scrollTop = 0;
    });
    function render() {
      const { effective } = replayFilters;
      for (const input of inputs) {
        const key = input.dataset.replayFilter;
        input.disabled = effective && key !== 'effective';
        input.checked = input.disabled || replayFilters[key];
      }
      windowLabel.hidden = !effective;
      seconds.value = String(windowSeconds);
      effectiveReplay = effective ? BiliDanmaku.sessionStats.effectiveMessages(replayMessages, windowSeconds) : [];
      const summary = BiliDanmaku.ranking.create(replayFilters, effective ? new Set(effectiveReplay) : null);
      for (const message of replayMessages) summary.add(message);
      panel.querySelector('.replay-ranking-summary').textContent =
        `${summary.total} 条${effective ? '有效' : ''}弹幕 · ${summary.size} 位发言用户`;

      const list = panel.querySelector('.replay-ranking-list');
      list.replaceChildren();
      for (const [index, user] of summary.sorted(byRate).entries()) {
        const row = document.createElement('li');
        const name = document.createElement('button');
        const count = document.createElement('strong');
        name.type = 'button';
        BiliDanmaku.renderUserLabel(name, user.latestMessage, index + 1);
        name.addEventListener('click', () => {
          selectedReplayUser = { userId: String(user.userId), userName: user.userName };
          renderReplayTimeline();
        });
        BiliDanmaku.ranking.renderValue(count, user);
        row.append(name, count);
        list.append(row);
      }
    }

    for (const input of inputs) input.addEventListener('change', () => {
      replayFilters[input.dataset.replayFilter] = input.checked;
      render();
      renderReplayTimeline();
    });

    return { render };
  }

  async function openReplay(session, item) {
    if (replayContainer.querySelector('.replay-review:not([hidden])')
      && !confirm('离开此场次后，未处理的差异将保留原结果。确定离开？')) return;
    replayEmpty.hidden = true;
    replayEmpty.style.display = 'none';
    clearReplay();
    selectedSessionId = session.id;
    selectedReplayUser = null;
    roomList.querySelector('.session-item.is-selected')?.classList.remove('is-selected');
    item.classList.add('is-selected');

    try {
      const results = await Promise.all([
        send('get-session-messages', { sessionId: session.id }),
        send('get-session-transcripts', { sessionId: session.id })
      ]);
      if (selectedSessionId !== session.id) return;
      [replayMessages, replayTranscripts] = results;
      replayRanking = createReplayRanking();
      createReplayTimeline(session);
      replayRanking.render();
      renderReplayTimeline();
    } catch (error) {
      if (selectedSessionId !== session.id) return;
      replayMessages = [];
      replayTranscripts = [];
      replayRanking = createReplayRanking();
      createReplayTimeline(session);
      replayRanking.render();
      const summary = replayContainer.querySelector('.replay-ranking-summary');
      if (summary) summary.textContent = `读取失败：${error.message}`;
      renderReplayTimeline();
    }
  }

  deleteAllButton.addEventListener('click', async () => {
    if (!confirm('确定清空全部直播场次、弹幕、转写、用户统计和主播声纹吗？此操作不可恢复。')) return;
    await send('delete-all-sessions');
    selectedSessionId = null;
    replayMessages = [];
    replayTranscripts = [];
    selectedReplayUser = null;
    clearReplay();
    replayEmpty.hidden = false;
    replayEmpty.style.display = '';
    await loadSessions();
  });

  loadSessions();
})();
