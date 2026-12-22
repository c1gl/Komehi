(() => {
  const app = BiliDanmaku;
  const rateFilters = { emoji: true, punctuation: true };

  function isValid(message) {
    const text = message.textContent ?? message.content ?? '';
    return message.messageType !== 'superChat' && !app.isFilteredMessage(message, rateFilters)
      && /[\p{L}\p{N}]/u.test(text.replace(/\d\uFE0F?\u20E3/gu, ''));
  }

  function create(filters, visibleRows) {
    const users = new Map();
    const groups = new WeakMap();
    let total = 0, visibleUsers = 0;

    // A pick can arrive long after this user's next message, or be undone manually.
    function adjust(message, delta) {
      const group = groups.get(message);
      if (!group || !delta) return;
      const wasPicked = group.picks > 0;
      group.picks += delta;
      const user = users.get(String(message.userId));
      user.picked += Number(group.picks > 0) - Number(wasPicked);
    }

    function add(message) {
      // Display filters affect counts only. Personal groups use the full session.
      const visible = visibleRows ? visibleRows.has(message) : !app.isFilteredMessage(message, filters);
      const valid = isValid(message);
      if (!visible && !valid) return false;
      const userId = String(message.userId);
      let user = users.get(userId);
      if (!user) {
        user = { userId, count: 0, valid: 0, picked: 0, lastSpokeAt: 0 };
        users.set(userId, user);
      }
      if (visible) {
        total++;
        if (!user.count) visibleUsers++;
        user.count++;
        if (!user.latestMessage || (message.timestamp || 0) >= user.lastSpokeAt) {
          user.lastSpokeAt = message.timestamp || 0;
          user.userName = message.userName;
          user.latestMessage = message;
        }
      }
      if (!valid) return visible;

      const content = message.content || message.textContent;
      if (user.lastGroup?.content !== content) {
        user.lastGroup = { content, picks: 0 };
        user.valid++;
      }
      groups.set(message, user.lastGroup);
      if (message.picked) adjust(message, 1);
      return visible;
    }

    function sorted(byRate) {
      const rows = [...users.values()].filter(user => user.count && (!byRate || user.valid));
      return rows.sort((a, b) => (byRate
        ? b.picked * a.valid - a.picked * b.valid || b.valid - a.valid
        : b.count - a.count)
        || b.lastSpokeAt - a.lastSpokeAt || a.userId.localeCompare(b.userId));
    }
    return { add, adjust, sorted, get total() { return total; }, get size() { return visibleUsers; } };
  }

  function bindToggle(container, onChange) {
    const title = container.querySelector('.bili-ranking-title');
    const button = container.querySelector('.bili-ranking-switch');
    let byRate = false;
    function update() {
      title.textContent = byRate ? '被捡率排名' : '弹幕总量排名';
      button.textContent = byRate ? '切换到总量' : '切换到被捡率';
    }
    button.addEventListener('click', () => {
      byRate = !byRate;
      update();
      onChange(byRate);
    });
    update();
  }

  function renderValue(element, user) {
    const rate = user.valid ? (100 * user.picked / user.valid).toFixed(2) + '%' : '—';
    const value = user.count + ' · ' + rate;
    const label = user.count + ' 条弹幕 · ' + (user.valid
      ? '被捡 ' + user.picked + ' / 有效弹幕 ' + user.valid + ' · ' + rate
      : '无有效弹幕');
    if (element.textContent !== value) element.textContent = value;
    if (element.title !== label) {
      element.title = label;
      element.setAttribute('aria-label', label);
    }
  }

  app.ranking = { create, bindToggle, renderValue, isValid };
})();
