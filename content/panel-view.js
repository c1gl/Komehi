globalThis.BiliDanmaku = globalThis.BiliDanmaku || {};
globalThis.BiliDanmaku.content = globalThis.BiliDanmaku.content || {};

(() => {
  const latestLimit = 100;

  function create(roomId) {
    const panel = document.createElement('section');
    panel.className = 'bili-danmaku-counter';
    panel.setAttribute('aria-label', '直播弹幕统计');
    panel.innerHTML = `
      <header class="bili-counter-header">
        <div class="bili-counter-title-block">
          <strong>弹幕统计</strong>
          <span class="bili-counter-status">正在检测直播状态…</span>
        </div>
        <div class="bili-counter-actions">
          <button class="bili-counter-toggle" type="button" aria-pressed="true" title="暂停统计">暂停</button>
          <button class="bili-counter-clear" type="button" title="清空当前场次的弹幕和主播转写" disabled>清空</button>
          <button class="bili-counter-minimize" type="button" title="最小化" aria-label="最小化面板">最小</button>
        </div>
      </header>
      <div class="bili-counter-summary">
        <div><strong class="bili-counter-total">0</strong><span>条弹幕</span></div>
        <div><strong class="bili-counter-users">0</strong><span>位发言用户</span></div>
      </div>
      <div class="bili-counter-content">
        <section class="bili-counter-section bili-counter-latest-section">
          <h3>最新弹幕</h3>
          <ol class="bili-counter-latest-list" aria-live="polite"></ol>
        </section>
        <div class="bili-counter-sidebar">
          <section class="bili-counter-section bili-counter-ranking-section">
            <div class="bili-counter-filters">
              <label><input type="checkbox" data-filter="emoji">过滤表情包</label>
              <label><input type="checkbox" data-filter="punctuation">过滤纯符号</label>
            </div>
            <h3 class="bili-ranking-heading">
              <span class="bili-ranking-title"></span>
              <button type="button" class="bili-ranking-switch"></button>
            </h3>
            <ol class="bili-counter-ranking-list"></ol>
          </section>
        </div>
      </div>
      <div class="bili-counter-empty">等待新弹幕…</div>
      <section class="bili-counter-section bili-counter-voice-section" aria-labelledby="bili-voice-title">
        <div class="bili-voice-heading">
          <h3 id="bili-voice-title">直播语音识别</h3>
          <div class="bili-voice-actions">
            <button type="button" data-voice-action="recognition-start" hidden>开始识别</button>
            <button type="button" data-voice-action="enroll" hidden>录入声纹</button>
            <button type="button" data-voice-action="upload" title="本地提取声纹，文件不会上传到服务器" hidden>上传音频文件</button>
            <button type="button" data-voice-action="forget" hidden>删除声纹</button>
            <button type="button" data-voice-action="cancel" hidden>取消</button>
            <button type="button" data-voice-action="stop" hidden>停止识别</button>
          </div>
        </div>
        <div class="bili-counter-filters bili-voice-llm">
          <label title="向配置的 API 发送主播名、转写和近期弹幕（含用户名、粉丝牌和 SC），可能产生费用">
            <input type="checkbox" data-analysis-enabled disabled>LLM 纠偏与捡弹幕
          </label>
          <span role="status" data-analysis-error></span>
        </div>
        <p class="bili-voice-status" role="status">正在检查语音模型…</p>
        <ol class="bili-voice-transcripts" aria-label="语音识别结果" aria-live="polite"></ol>
      </section>
      <span class="bili-resize-handle bili-resize-n" data-resize="n"></span>
      <span class="bili-resize-handle bili-resize-e" data-resize="e"></span>
      <span class="bili-resize-handle bili-resize-s" data-resize="s"></span>
      <span class="bili-resize-handle bili-resize-w" data-resize="w"></span>
      <span class="bili-resize-handle bili-resize-ne" data-resize="ne"></span>
      <span class="bili-resize-handle bili-resize-nw" data-resize="nw"></span>
      <span class="bili-resize-handle bili-resize-se" data-resize="se"></span>
      <span class="bili-resize-handle bili-resize-sw" data-resize="sw"></span>
    `;
    document.body.append(panel);

    const historyDialog = document.createElement('aside');
    historyDialog.className = 'bili-history-dialog bili-history-side-panel';
    historyDialog.setAttribute('aria-labelledby', 'bili-history-title');
    historyDialog.innerHTML = `
      <header class="bili-history-header">
        <div>
          <strong id="bili-history-title" class="bili-history-title"></strong>
          <span class="bili-history-summary"></span>
        </div>
        <div class="bili-history-actions">
          <select class="bili-history-order" aria-label="选择发言时间排序">
            <option value="asc">时间正序</option>
            <option value="desc">时间倒序</option>
          </select>
          <button class="bili-history-close" type="button" aria-label="关闭发言记录">关闭</button>
        </div>
      </header>
      <ol class="bili-history-list"></ol>
      <div class="bili-history-empty" hidden></div>
    `;
    historyDialog.hidden = true;
    document.body.append(historyDialog);

    const latestListElement = panel.querySelector('.bili-counter-latest-list');
    const rankingListElement = panel.querySelector('.bili-counter-ranking-list');
    const voiceStatusElement = panel.querySelector('.bili-voice-status');
    const voiceTranscriptListElement = panel.querySelector('.bili-voice-transcripts');
    const emptyElement = panel.querySelector('.bili-counter-empty');
    const totalElement = panel.querySelector('.bili-counter-total');
    const usersElement = panel.querySelector('.bili-counter-users');
    const statusElement = panel.querySelector('.bili-counter-status');
    const toggleButton = panel.querySelector('.bili-counter-toggle');
    const clearButton = panel.querySelector('.bili-counter-clear');
    const minimizeButton = panel.querySelector('.bili-counter-minimize');
    const historyTitle = historyDialog.querySelector('.bili-history-title');
    const historySummary = historyDialog.querySelector('.bili-history-summary');
    const historyList = historyDialog.querySelector('.bili-history-list');
    const historyEmpty = historyDialog.querySelector('.bili-history-empty');
    const historyOrder = historyDialog.querySelector('.bili-history-order');
    const filterEmojiInput = panel.querySelector('[data-filter="emoji"]');
    const filterPunctuationInput = panel.querySelector('[data-filter="punctuation"]');
    const voiceActionButtons = [...panel.querySelectorAll('[data-voice-action]')];
    let historyMessages = [];
    const filterChangedHandlers = [];
    const voiceActionHandlers = [];
    function getFilters() {
      return {
        emoji: filterEmojiInput.checked,
        punctuation: filterPunctuationInput.checked
      };
    }

    const latestRows = new WeakMap();
    const historyRows = new WeakMap();
    let togglePicked;
    function appendLatest(message) {
      const row = document.createElement('li');
      const name = document.createElement('button');
      const messageContent = document.createElement('p');
      const timestamp = document.createElement('time');
      name.className = 'bili-counter-name bili-counter-latest-name';
      name.type = 'button';
      name.dataset.userId = message.userId;
      name.dataset.userName = message.userName;
      BiliDanmaku.renderUserLabel(name, message);
      messageContent.className = 'bili-counter-latest-message';
      timestamp.className = 'bili-counter-latest-time';
      timestamp.dateTime = new Date(message.timestamp).toISOString();
      timestamp.textContent = new Date(message.timestamp).toLocaleTimeString();
      if (Array.isArray(message.segments) && message.segments.length > 0) {
        for (const segment of message.segments) {
          messageContent.append(document.createTextNode(segment.type === 'emoji'
            ? `[表情包:${segment.name || '未知'}]`
            : (segment.content || '')));
        }
      } else {
        messageContent.textContent = message.content || message.textContent || '';
      }
      row.append(name, messageContent, timestamp);
      BiliDanmaku.markSuperChat(row, message);
      latestRows.set(message, row);
      BiliDanmaku.bindPickToggle(row, message, togglePicked);
      latestListElement.prepend(row);
      if (latestListElement.childElementCount > latestLimit) latestListElement.lastElementChild.remove();
      emptyElement.hidden = true;
    }

    function resetLatest(messages, filters) {
      latestListElement.replaceChildren();
      const latest = BiliDanmaku.latestVisibleMessages(messages, filters, latestLimit);
      for (const message of latest) appendLatest(message);
    }

    let rankedSource;
    let rankedTotal = -1;
    let byRate = false;
    BiliDanmaku.ranking.bindToggle(panel, enabled => {
      byRate = enabled;
      rankedTotal = -1;
      if (rankedSource) updateRanking(rankedSource);
    });
    function updateRanking(ranking) {
      if (rankedSource === ranking && rankedTotal === ranking.total) return;
      rankedSource = ranking;
      rankedTotal = ranking.total;
      const rankedUsers = ranking.sorted(byRate);

      // Reuse each rank's DOM nodes and skip unchanged rows.
      let row = rankingListElement.firstElementChild;
      for (const [index, user] of rankedUsers.entries()) {
        if (!row) {
          row = document.createElement('li');
          const button = document.createElement('button');
          button.className = 'bili-counter-name';
          button.type = 'button';
          row.append(button, document.createElement('strong'));
          rankingListElement.append(row);
        }
        const name = row.firstElementChild;
        const count = row.lastElementChild;
        if (name.dataset.userId !== user.userId || name.dataset.userName !== user.userName) {
          name.dataset.userId = user.userId;
          name.dataset.userName = user.userName;
        }
        BiliDanmaku.renderUserLabel(name, user.latestMessage, index + 1);
        BiliDanmaku.ranking.renderValue(count, user);
        row = row.nextElementSibling;
      }
      while (rankingListElement.childElementCount > rankedUsers.length) {
        rankingListElement.lastElementChild.remove();
      }
    }

    function render(state, isRunning) {
      totalElement.textContent = String(state.ranking.total);
      usersElement.textContent = String(state.ranking.size);

      if (state.error) {
        statusElement.textContent = state.error;
      } else if (state.status === 'checking') {
        statusElement.textContent = '正在检测直播状态…';
      } else if (state.status === 'idle') {
        statusElement.textContent = `房间 ${roomId} · 未开播`;
      } else if (state.status === 'active') {
        const collectionStatus = isRunning ? state.chatStatus : '已暂停';
        statusElement.textContent = `房间 ${roomId} · 直播中 · ${collectionStatus}`;
      } else if (state.status === 'completed') {
        statusElement.textContent = `房间 ${roomId} · 本场已结束`;
      }

      toggleButton.textContent = isRunning ? '暂停' : '继续';
      toggleButton.title = isRunning ? '暂停统计' : '继续统计';
      toggleButton.setAttribute('aria-pressed', String(isRunning));
      toggleButton.classList.toggle('is-paused', !isRunning);
      clearButton.disabled = !state.sessionId;
      emptyElement.hidden = state.ranking.size > 0 || latestListElement.childElementCount > 0;
      updateRanking(state.ranking);
    }

    function fitVoiceTranscript() {
      const list = voiceTranscriptListElement;
      const row = list.firstElementChild;
      if (!row || !list.clientHeight) return;
      const fits = () => row.offsetHeight <= list.clientHeight && row.scrollWidth <= list.clientWidth;
      row.style.fontSize = '';
      if (fits()) return;

      // Keep the largest font that fits the current sentence in the fixed footer.
      let low = 1;
      let high = Math.floor(parseFloat(getComputedStyle(row).fontSize));
      while (low < high) {
        const size = Math.ceil((low + high) / 2);
        row.style.fontSize = size + 'px';
        if (fits()) low = size;
        else high = size - 1;
      }
      row.style.fontSize = low + 'px';
    }

    new ResizeObserver(fitVoiceTranscript).observe(voiceTranscriptListElement);

    function renderVoiceRecognition(state) {
      const { phase, enrolled, ready, transcript, progress } = state;
      const { minSelectedClips, maxSelectedClips, windowSeconds } = BiliVoiceConfig.enrollment;
      const recordingHint = !progress?.voiced ? '等待人声'
        : progress.candidates < minSelectedClips ? '清晰片段不足，请继续录制'
        : progress.candidates < maxSelectedClips
          ? '候选 ' + (progress.candidates * windowSeconds).toFixed(1) + ' 秒，可检查或继续录制'
          : '候选片段充足，可停止检查';
      const idle = phase === 'ready' || phase === 'error';
      const labels = {
        checking: '正在检查语音模型…',
        ready: enrolled
          ? (state.selectedSeconds ? '已保存声纹，选用 ' + state.selectedSeconds + ' 秒清晰片段。' : '本房间主播声纹已就绪。')
          : '请录入或选择主播独白音频，建议 15–25 秒。',
        starting: '正在准备音频…',
        recovering: state.error || '等待直播音频恢复…',
        reconnecting: '正在重新连接直播音频…',
        decoding: '正在读取本地音频文件…',
        importing: (state.fileLimit ? '仅分析前 ' + state.fileLimit + ' 秒' : '正在分析文件')
          + ' · 已处理 ' + (progress?.seconds || 0) + ' 秒',
        recording: '已录入 ' + (progress?.seconds || 0) + ' 秒 · ' + recordingHint,
        encoding: '正在筛选人声并检查声纹一致性…',
        recognizing: state.skippedSeconds
          ? '正在识别 · 处理过载，累计跳过 ' + state.skippedSeconds.toFixed(1) + ' 秒音频'
          : '正在识别主播语音…',
        stopping: '正在完成最后一段识别…',
        error: state.error || '语音识别暂不可用。'
      };
      voiceStatusElement.textContent = labels[phase] || labels.checking;
      const actions = {
        'recognition-start': idle && ready && enrolled,
        enroll: idle && ready,
        upload: idle && ready && !enrolled,
        forget: idle && enrolled,
        cancel: phase === 'recording' || phase === 'importing',
        stop: ['recognizing', 'recording', 'recovering', 'reconnecting'].includes(phase)
      };
      for (const button of voiceActionButtons) {
        const action = button.dataset.voiceAction;
        button.hidden = !actions[action];
        if (action === 'enroll') button.textContent = enrolled ? '重新录入' : '录入声纹';
        if (action === 'stop') {
          button.textContent = phase === 'recording' ? '停止并检查' : '停止识别';
        }
      }

      voiceTranscriptListElement.replaceChildren();
      if (transcript) {
        const row = document.createElement('li');
        const text = document.createElement('span');
        const time = document.createElement('time');
        const date = new Date(transcript.timestamp);
        text.textContent = transcript.correctedText || transcript.text;
        if (transcript.correctedText) {
          text.title = '原文：' + transcript.text;
          const badge = document.createElement('b');
          badge.textContent = '已纠偏';
          badge.className = 'bili-voice-corrected';
          text.prepend(badge);
        }
        time.dateTime = date.toISOString();
        time.textContent = [BiliDanmaku.analysisLabel(transcript), date.toLocaleTimeString()].filter(Boolean).join(' · ');
        row.append(text, time);
        voiceTranscriptListElement.append(row);
        fitVoiceTranscript();
      }
    }

    function positionHistorySidePanel() {
      const panelRect = panel.getBoundingClientRect();
      const panelWidth = panelRect.width;
      const sideWidth = Math.min(560, Math.max(320, panelWidth));
      const sideHeight = panelRect.height;
      let left = panelRect.left - sideWidth - 10;
      if (left < 8) left = panelRect.right + 10;
      left = Math.max(8, Math.min(window.innerWidth - sideWidth - 8, left));

      const top = Math.max(8, Math.min(panelRect.top, window.innerHeight - sideHeight - 8));
      historyDialog.style.left = `${left}px`;
      historyDialog.style.top = `${top}px`;
      historyDialog.style.width = `${sideWidth}px`;
      historyDialog.style.height = `${sideHeight}px`;
      historyDialog.style.maxHeight = `${sideHeight}px`;
    }

    function openHistory(userName) {
      historyTitle.textContent = userName;
      historySummary.textContent = '正在读取发言记录…';
      historyList.replaceChildren();
      historyEmpty.hidden = true;
      historyDialog.hidden = false;
      historyDialog.setAttribute('aria-busy', 'true');
      panel.classList.add('has-history');
      positionHistorySidePanel();
    }

    function renderHistory() {
      const filters = getFilters();
      const filteredMessages = historyMessages
        .filter((message) => !BiliDanmaku.isFilteredMessage(message, filters))
        .sort((left, right) => historyOrder.value === 'desc'
          ? (Number(right.timestamp) || 0) - (Number(left.timestamp) || 0)
          : (Number(left.timestamp) || 0) - (Number(right.timestamp) || 0));
      historySummary.textContent = `${filteredMessages.length} 条发言 · ${historyOrder.value === 'desc' ? '时间倒序' : '时间正序'}`;
      historyEmpty.textContent = filteredMessages.length ? '' : '本场暂无符合条件的发言记录';
      historyEmpty.hidden = filteredMessages.length > 0;
      historyList.replaceChildren();

      for (const message of filteredMessages) {
        const row = document.createElement('li');
        const time = document.createElement('time');
        const content = document.createElement('p');
        const date = new Date(message.timestamp);
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString();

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

        row.append(time, content);
        BiliDanmaku.markSuperChat(content, message);
        historyRows.set(message, content);
        BiliDanmaku.bindPickToggle(content, message, togglePicked);
        historyList.append(row);
      }
      historyDialog.removeAttribute('aria-busy');
    }

    function showHistory(messages) {
      historyMessages = Array.isArray(messages) ? messages : [];
      renderHistory();
    }

    function showHistoryError(message) {
      historySummary.textContent = '读取失败';
      historyEmpty.textContent = message;
      historyEmpty.hidden = false;
      historyDialog.removeAttribute('aria-busy');
    }

    panel.querySelector('.bili-counter-content').addEventListener('click', (event) => {
      const button = event.target instanceof Element
        ? event.target.closest('button[data-user-id]')
        : null;
      if (button) {
        panel.dispatchEvent(new CustomEvent('bili-user-selected', {
          detail: { userId: button.dataset.userId, userName: button.dataset.userName }
        }));
      }
    });
    for (const button of voiceActionButtons) {
      button.addEventListener('click', () => {
        const action = button.dataset.voiceAction;
        if (action === 'upload') {
          globalThis.BiliDanmaku.content.chooseVoiceAudio(file => {
            for (const handler of voiceActionHandlers) handler(action, file);
          });
          return;
        }
        for (const handler of voiceActionHandlers) handler(action);
      });
    }
    historyOrder.addEventListener('change', renderHistory);

    historyDialog.querySelector('.bili-history-close').addEventListener('click', () => {
      historyDialog.hidden = true;
      panel.classList.remove('has-history');
    });

    const header = panel.querySelector('.bili-counter-header');
    let dragging = null;

    header.addEventListener('pointerdown', (event) => {
      if (event.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      dragging = {
        pointerId: event.pointerId,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top
      };
      header.setPointerCapture(event.pointerId);
      panel.classList.add('is-dragging');
    });

    header.addEventListener('pointermove', (event) => {
      if (!dragging || dragging.pointerId !== event.pointerId) return;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, event.clientX - dragging.offsetX));
      const top = Math.max(8, Math.min(window.innerHeight - height - 8, event.clientY - dragging.offsetY));
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = 'auto';
      if (!historyDialog.hidden) positionHistorySidePanel();
    });

    let resizing = null;

    for (const handle of panel.querySelectorAll('.bili-resize-handle')) {
      handle.addEventListener('pointerdown', (event) => {
        if (panel.classList.contains('is-minimized')) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = panel.getBoundingClientRect();
        resizing = {
          pointerId: event.pointerId,
          direction: handle.dataset.resize,
          startX: event.clientX,
          startY: event.clientY,
          startLeft: rect.left,
          startTop: rect.top,
          startWidth: rect.width,
          startHeight: rect.height,
          minHeight: parseFloat(getComputedStyle(panel).minHeight)
        };
        handle.setPointerCapture(event.pointerId);
        panel.classList.add('is-resizing');
      });

      handle.addEventListener('pointermove', (event) => {
        if (!resizing || resizing.pointerId !== event.pointerId) return;
        event.preventDefault();

        const direction = resizing.direction;
        const deltaX = event.clientX - resizing.startX;
        const deltaY = event.clientY - resizing.startY;
        let left = resizing.startLeft;
        let top = resizing.startTop;
        let width = resizing.startWidth;
        let height = resizing.startHeight;

        if (direction.includes('e')) width = resizing.startWidth + deltaX;
        if (direction.includes('s')) height = resizing.startHeight + deltaY;
        if (direction.includes('w')) {
          width = resizing.startWidth - deltaX;
          left = resizing.startLeft + deltaX;
        }
        if (direction.includes('n')) {
          height = resizing.startHeight - deltaY;
          top = resizing.startTop + deltaY;
        }

        const maxWidth = Math.max(280, window.innerWidth - 16);
        const maxHeight = window.innerHeight - 16;
        width = Math.max(280, Math.min(maxWidth, width));
        height = Math.max(resizing.minHeight, Math.min(maxHeight, height));

        if (direction.includes('w')) left = resizing.startLeft + resizing.startWidth - width;
        if (direction.includes('n')) top = resizing.startTop + resizing.startHeight - height;
        left = Math.max(8, Math.min(window.innerWidth - width - 8, left));
        top = Math.max(8, Math.min(window.innerHeight - height - 8, top));

        panel.style.width = `${width}px`;
        panel.style.height = `${height}px`;
        panel.style.maxHeight = `${height}px`;
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.right = 'auto';
        if (!historyDialog.hidden) positionHistorySidePanel();
      });

      const stopResizing = (event) => {
        if (!resizing || resizing.pointerId !== event.pointerId) return;
        resizing = null;
        panel.classList.remove('is-resizing');
        handle.releasePointerCapture(event.pointerId);
      };
      handle.addEventListener('pointerup', stopResizing);
      handle.addEventListener('pointercancel', stopResizing);
    }

    minimizeButton.addEventListener('click', () => {
      const minimized = panel.classList.toggle('is-minimized');
      minimizeButton.textContent = minimized ? '展开' : '最小';
      minimizeButton.title = minimized ? '展开面板' : '最小化';
      minimizeButton.setAttribute('aria-label', minimized ? '展开面板' : '最小化面板');
      minimizeButton.setAttribute('aria-pressed', String(minimized));
      if (minimized) {
        historyDialog.hidden = true;
        panel.classList.remove('has-history');
      } else if (!historyDialog.hidden) {
        positionHistorySidePanel();
      }
    });

    const stopDragging = (event) => {
      if (!dragging || dragging.pointerId !== event.pointerId) return;
      dragging = null;
      panel.classList.remove('is-dragging');
      header.releasePointerCapture(event.pointerId);
    };
    header.addEventListener('pointerup', stopDragging);
    header.addEventListener('pointercancel', stopDragging);
    window.addEventListener('resize', () => {
      const rect = panel.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, rect.left));
      const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, rect.top));
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = 'auto';
      if (!historyDialog.hidden) positionHistorySidePanel();
    });

    for (const input of [filterEmojiInput, filterPunctuationInput]) {
      input.addEventListener('change', () => {
        const filters = getFilters();
        for (const handler of filterChangedHandlers) handler(filters);
        renderHistory();
      });
    }

    return {
      toggleButton,
      clearButton,
      panel,
      appendLatest,
      resetLatest,
      onPickToggle(handler) { togglePicked = handler; },
      markPicked(message) {
        rankedTotal = -1;
        const row = latestRows.get(message);
        if (row) BiliDanmaku.markPicked(row, message);
        const old = historyMessages.find(m => m.id === message.id);
        if (old) {
          Object.assign(old, { picked: message.picked, pickInfo: message.pickInfo });
          const content = historyRows.get(old);
          if (content) BiliDanmaku.markPicked(content, old);
        }
      },
      render,
      renderVoiceRecognition,
      openHistory,
      showHistory,
      showHistoryError,
      getFilters,
      onFiltersChanged(handler) {
        filterChangedHandlers.push(handler);
      },
      onUserSelected(handler) {
        panel.addEventListener('bili-user-selected', (event) => handler(event.detail));
      },
      onVoiceAction(handler) {
        voiceActionHandlers.push(handler);
      }
    };
  }

  globalThis.BiliDanmaku.content.createView = create;
})();
