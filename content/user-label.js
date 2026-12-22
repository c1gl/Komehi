(() => {
  const app = globalThis.BiliDanmaku ??= {};
  const tiers = ['普通用户', '总督', '提督', '舰长'];
  app.analysisLabel = t => ({
    pending: '待分析', busy: '请求积压，已跳过',
    failed: t.llmError || '分析失败', timeout: '分析超时', cancelled: '分析已取消',
    completed: t.matchType === 'reply' ? '回应' : t.matchType === 'read' ? '读出' : '未捡弹幕'
  })[t.llmStatus] || '';

  app.markPicked = (row, message) => {
    const manual = message.pickInfo?.source === 'manual';
    row.title = message.picked ? '点击取消被捡' : (manual ? '已手动取消，点击标记为被捡' : '点击标记为被捡');
    const existing = row.querySelector('.bili-counter-picked');
    if (!message.picked) {
      existing?.remove();
      return;
    }
    const badge = existing || document.createElement('span');
    badge.className = 'bili-counter-picked';
    badge.textContent = manual ? '手动' : message.pickInfo?.type === 'reply' ? '已回应' : '已读出';
    if (!existing) row.prepend(badge);
  };

  app.bindPickToggle = (row, message, toggle) => {
    app.markPicked(row, message);
    row.classList.add('bili-pick-toggle');
    row.tabIndex = 0;
    async function activate(event) {
      if (!event.isTrusted || event.target.closest('button, a') || row.hasAttribute('aria-busy')) return;
      if (event.type === 'keydown') {
        if (event.repeat || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
      } else if (window.getSelection()?.isCollapsed === false) return;
      row.setAttribute('aria-busy', 'true');
      try {
        await toggle(message);
      } catch (error) {
        window.alert('调整弹幕失败：' + error.message);
      } finally {
        row.removeAttribute('aria-busy');
      }
    }
    row.addEventListener('click', activate);
    row.addEventListener('keydown', activate);
  };

  app.markSuperChat = (row, message) => {
    if (message.messageType !== 'superChat') return;
    const badge = document.createElement('span');
    badge.className = 'bili-counter-sc';
    badge.textContent = message.scPrice ? 'SC · ' + message.scPrice : 'SC';
    row.prepend(badge);
  };

  app.renderUserLabel = (button, user, rank) => {
    const { userName, medalName, medalLevel, guardLevel } = user;
    const tier = tiers[guardLevel] || '身份未知';
    const badge = rank ? '' : [medalName, medalLevel > 0 ? 'Lv.' + medalLevel : ''].filter(Boolean).join(' ');
    const prefix = rank ? rank + '. ' : (badge ? '[' + badge + '] ' : '');
    const label = prefix + userName;
    if (button.dataset.tier === tier && button.title === label + ' · ' + tier) return;
    button.classList.add('bili-counter-user-label');
    button.dataset.tier = tier;
    button.title = label + ' · ' + tier;
    const name = document.createElement('span');
    name.textContent = userName;
    button.replaceChildren(prefix, name);
  };
})();
