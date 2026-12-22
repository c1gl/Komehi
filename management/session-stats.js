(() => {
  const tiers = [
    [0, '普通用户', '#656b73'], [3, '舰长', '#1464c0'],
    [2, '提督', '#823ac0'], [1, '总督', '#c52c39']
  ];
  const bucket = () => ({ valid: 0, picked: 0 });
  function count(group, message) {
    group.valid++;
    if (message.picked) group.picked++;
  }

  // get-session-messages is ordered by timestamp, then by message ID.
  function effectiveMessages(messages, seconds = 60) {
    const first = new Map();
    return messages.filter(m => {
      if (!BiliDanmaku.ranking.isValid(m)) return false;
      // Ignore invisible separators in the comparison key only. Keep emoji joiners intact.
      const key = (m.content || m.textContent).replace(/[\u00ad\u200b\u2060\ufeff]/gu, '').trim().normalize('NFC');
      if (first.has(key) && m.timestamp - first.get(key) <= seconds * 1000) return false;
      first.set(key, m.timestamp);
      return true;
    });
  }

  function calculate(messages, seconds = 60) {
    const medals = new Map();
    for (const message of messages) {
      const name = message.medalName?.trim();
      if (name) medals.set(name, (medals.get(name) || 0) + 1);
    }
    let medal = '', most = 0;
    for (const [name, n] of medals) {
      if (n > most) {
        medal = name;
        most = n;
      }
    }

    const total = bucket(), levels = [], effective = effectiveMessages(messages, seconds);
    const guards = new Map(tiers.map(([id, name, color]) => [id, { name, color, ...bucket() }]));
    let unknown = 0;
    for (const m of effective) {
      count(total, m);
      if (!guards.has(m.guardLevel)) unknown++;
      count(guards.get(m.guardLevel) || guards.get(0), m);
      const level = medal && m.medalName?.trim() === medal ? m.medalLevel || 0 : 0;
      const index = Math.floor(level / 5);
      while (levels.length <= index) {
        const start = levels.length * 5;
        levels.push({ name: `${start}–${start + 4}`, ...bucket() });
      }
      count(levels[index], m);
    }
    return { total, medal, guards: [...guards.values()], levels, unknown, effective };
  }

  const percent = (n, d) => d ? (100 * n / d).toFixed(2) + '%' : '—';
  const rate = g => percent(g.picked, g.valid);
  const sample = g => g.valid ? `${g.picked} / ${g.valid}` : '无样本';

  function rings({ guards, total }) {
    function ring(key, radius, label) {
      let offset = 0;
      let svg = `<circle r="${radius}" stroke="#e6ede9"/>`;
      for (const g of guards) {
        if (!g[key]) continue;
        const part = 100 * g[key] / total[key];
        svg += `<circle r="${radius}" pathLength="100" stroke="${g.color}"
          stroke-dasharray="${part} 100" stroke-dashoffset="${-offset}">
          <title>${g.name} · ${label} ${g[key]} 条 · ${percent(g[key], total[key])}</title></circle>`;
        offset += part;
      }
      return svg;
    }
    return `<div class="stats-rings">
      <svg viewBox="0 0 200 200" role="img" aria-label="外圈为被捡占比，内圈为有效弹幕占比">
        <g transform="translate(100 100) rotate(-90)" fill="none" stroke-width="21">
          ${ring('picked', 88, '被捡')}${ring('valid', 62, '有效')}
        </g>
        <text x="100" y="96" text-anchor="middle" fill="#214d3c" font-size="22" font-weight="700">${total.picked}</text>
        <text x="100" y="118" text-anchor="middle" fill="#657971" font-size="13">被捡弹幕</text>
      </svg>
      <table><thead><tr><th>身份</th><th>外圈<br>被捡占比</th><th>内圈<br>有效占比</th></tr></thead>
      <tbody>${guards.map(g => `<tr><th><i style="background:${g.color}"></i>${g.name}</th>
        <td>${percent(g.picked, total.picked)}<small>${g.picked} 条</small></td>
        <td>${percent(g.valid, total.valid)}<small>${g.valid} 条</small></td></tr>`).join('')}</tbody></table>
    </div>`;
  }

  // Use the same vertical scale on both probability plots.
  function plot(groups, ceiling, line) {
    const width = line ? Math.max(800, groups.length * 78 + 58) : 434;
    const step = (width - 54) / groups.length;
    const x = i => 46 + (i + .5) * step;
    const y = g => 176 - 144 * (100 * g.picked / g.valid) / ceiling;
    let svg = '';
    for (let i = 0; i <= 4; i++) {
      const top = 176 - 36 * i;
      svg += `<path d="M46 ${top} H${width - 8}" stroke="#e2ebe6"/>
        <text x="38" y="${top + 4}" text-anchor="end">${ceiling * i / 4}%</text>`;
    }
    for (const [i, g] of groups.entries()) {
      const cx = x(i), prev = groups[i - 1];
      if (line && g.valid && prev?.valid) {
        svg += `<line x1="${x(i - 1)}" y1="${y(prev)}" x2="${cx}" y2="${y(g)}" stroke="#278460" stroke-width="2.5"/>`;
      }
    }
    for (const [i, g] of groups.entries()) {
      const cx = x(i), top = g.valid ? y(g) : 176;
      const color = g.color || '#216e51';
      svg += `<g text-anchor="middle"><title>${g.name}${line ? ' 级' : ''} · ${rate(g)} · ${sample(g)}</title>
        <text x="${cx}" y="198" fill="#284439" font-size="13">${g.name}</text>
        <text x="${cx}" y="216">${sample(g)}</text>
        <text x="${cx}" y="${top - 11}" fill="${color}" font-weight="bold" font-size="13"
          stroke="white" stroke-width="4" paint-order="stroke">${rate(g)}</text>`;
      if (g.valid) {
        svg += line
          ? `<circle cx="${cx}" cy="${top}" r="5" fill="${color}" stroke="white" stroke-width="2"/>`
          : `<rect x="${cx - 23}" y="${top}" width="46" height="${176 - top}" fill="${color}" rx="4"/>`;
      }
      svg += '</g>';
    }
    return `<div class="stats-plot"><svg viewBox="0 0 ${width} 228" style="min-width:${width * .9}px"
      font-size="12" fill="#657971" role="img" aria-label="${groups.map(g => g.name + ' ' + rate(g) + ' ' + sample(g)).join('，')}">${svg}</svg></div>`;
  }

  function charts(stats) {
    const { guards, levels, total } = stats;
    if (!total.valid) return '<p class="stats-empty">本场没有符合统计条件的有效弹幕</p>';
    const peak = [...guards, ...levels].reduce((max, g) => g.valid ? Math.max(max, 100 * g.picked / g.valid) : max, 0);
    const ceiling = [2, 4, 10, 20, 40, 60, 80, 100].find(n => n >= peak);
    return `<div class="stats-summary">有效弹幕 <b>${total.valid}</b> 被捡 <b>${total.picked}</b> 整场被捡率 <b>${rate(total)}</b></div>
      <div class="stats-grid">
        <section><h3>主播捡弹幕占比</h3><p>外圈为被捡弹幕构成，内圈为有效弹幕构成</p>${rings(stats)}</section>
        <section><h3>各身份被捡概率</h3><p>被捡数 / 有效弹幕数</p>${plot(guards, ceiling, false)}</section>
        <section><h3>粉丝牌等级与被捡概率</h3>
          <p><strong class="stats-medal"></strong> · 非本房粉丝牌及未佩戴按 0 级计 · 下方为被捡数 / 有效弹幕数</p>
          ${plot(levels, ceiling, true)}</section>
      </div>${stats.unknown ? `<p>${stats.unknown} 条弹幕未记录在舰身份，已归入普通用户。</p>` : ''}`;
  }

  let active;
  function update(change) {
    if (!active || active.id !== change.sessionId) return;
    const row = active.messages.find(m => m.id === change.id);
    if (!row || row.pickInfo?.adjustedAt >= change.pickInfo.adjustedAt) return;
    Object.assign(row, change);
    active.render();
  }

  const windowOptions = '<option>10</option><option>30</option><option selected>60</option><option>120</option>';
  async function open(session, send, seconds = 60, onWindowChange) {
    const dialog = document.createElement('dialog');
    dialog.className = 'session-stats';
    dialog.setAttribute('aria-labelledby', 'stats-title');
    dialog.innerHTML = `<header><div><h2 id="stats-title">场次统计分析</h2><p></p></div>
      <button type="button" autofocus>关闭</button></header>
      <div class="stats-body">
      <nav class="stats-tabs" aria-label="统计分类">
        <button type="button" data-page="identity" aria-pressed="true">身份与粉丝牌</button>
        <button type="button" data-page="habits" aria-pressed="false">互动习惯</button>
        <button type="button" data-page="audience" aria-pressed="false">观众体验</button>
      </nav>
      <label>整场去重窗口
        <select>${windowOptions}</select> 秒
      </label>
      <p>跨用户按正文去重，从首条起算，窗口内只统计首条及其被捡状态。排除 SC、纯表情和纯符号。</p>
      <div class="stats-result">正在读取场次数据…</div></div>`;
    dialog.querySelector('header p').textContent = (session.anchorName || '房间 ' + session.roomId)
      + ' · ' + new Date(session.startedAt).toLocaleString();
    dialog.querySelector('header button').onclick = () => dialog.close();
    const select = dialog.querySelector('select');
    select.value = String(seconds);
    const result = dialog.querySelector('.stats-result');
    let page = 'identity', data;
    function display() {
      if (page === 'identity' || !data.total.valid) {
        result.innerHTML = charts(data);
        const medal = result.querySelector('.stats-medal');
        if (medal) medal.textContent = data.medal ? '本房粉丝牌「' + data.medal + '」' : '未识别到粉丝牌';
      } else {
        BiliDanmaku.interactionStats.render(result, page, data, view.messages);
      }
    }
    const view = { id: session.id, messages: [], render() {
      data = calculate(view.messages, Number(select.value));
      display();
    } };
    active = view;
    dialog.onclose = () => {
      if (active === view) active = null;
      dialog.remove();
    };
    document.body.append(dialog);
    dialog.showModal();
    try {
      const rows = await send('get-session-messages', { sessionId: session.id });
      if (!dialog.open) return;
      view.messages = rows;
      select.onchange = () => {
        onWindowChange?.(Number(select.value));
        view.render();
      };
      const tabs = dialog.querySelectorAll('[data-page]');
      for (const button of tabs) button.onclick = () => {
        page = button.dataset.page;
        for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab === button));
        dialog.scrollTop = 0;
        display();
      };
      view.render();
    } catch (error) {
      result.textContent = '统计失败：' + error.message;
    }
  }

  BiliDanmaku.sessionStats = { open, update, effectiveMessages, windowOptions };
})();
