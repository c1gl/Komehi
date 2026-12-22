(() => {
  const minute = 60000;
  const percent = (n, d = 1) => d && n != null ? (100 * n / d).toFixed(2) + '%' : '—';
  const number = n => n == null ? '—' : Number(n.toFixed(2));
  const duration = ms => {
    if (ms == null) return '—';
    const tenths = Math.round(ms / 100);
    return (tenths >= 600 ? Math.floor(tenths / 600) + ' 分 ' : '') + (tenths % 600 / 10) + ' 秒';
  };
  const clock = t => new Date(t).toTimeString().slice(0, 5);
  function summary(values) {
    const n = values.length;
    if (!n) return { n: 0, mean: null, median: null, p90: null };
    const sorted = [...values].sort((a, b) => a - b);
    return { n, mean: values.reduce((a, b) => a + b, 0) / n,
      median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
      p90: sorted[Math.ceil(.9 * n) - 1] };
  }

  // Realtime and replay relations store the transcript timestamp in pickedAt.
  function pickedAt(m) {
    const info = m.pickInfo;
    return m.picked && info?.transcriptId != null && info.source !== 'manual'
      && Number.isFinite(info.pickedAt) && info.pickedAt >= m.timestamp ? info.pickedAt : null;
  }

  function habits(rows, messages = rows) {
    const start = Math.floor(messages[0].timestamp / minute) * minute;
    const times = rows.map(pickedAt);
    const end = times.reduce((last, t) => Math.max(last, t ?? last), messages.at(-1).timestamp);
    const length = Math.floor((end - start) / minute) + 1;
    const minutes = Array.from({ length }, (_, i) => ({ time: start + i * minute, count: 0 }));
    const periods = Array.from({ length: Math.ceil(length / 5) }, (_, i) =>
      ({ time: start + i * 5 * minute, valid: 0, picked: 0 }));
    const delays = [];
    const limits = [0, 2, 5, 10, 15, 20, 30, 45, 60];
    const bins = limits.map((s, i) => ({ name: i + 1 === limits.length ? '≥60' : s + '–' + limits[i + 1], count: 0 }));
    let missing = 0;
    for (const [i, m] of rows.entries()) {
      const period = periods[Math.floor((m.timestamp - start) / (5 * minute))];
      period.valid++;
      if (!m.picked) continue;
      period.picked++;
      const time = times[i];
      if (time == null) {
        missing++;
        continue;
      }
      minutes[Math.floor((time - start) / minute)].count++;
      const delay = time - m.timestamp;
      delays.push(delay);
      bins[limits.findLastIndex(s => delay >= s * 1000)].count++;
    }
    return { minutes, periods, bins, missing, delays: summary(delays) };
  }

  function concentration(counts) {
    const sorted = [...counts].sort((a, b) => a - b);
    const n = sorted.length, total = sorted.reduce((a, b) => a + b, 0);
    if (!total) return { gini: null, curve: [], top10: null, decile: null, half: null };
    let sum = 0, area = 0;
    const curve = [0];
    for (const count of sorted) {
      area += 2 * sum + count;
      sum += count;
      curve.push(sum / total);
    }
    let half = 0, leading = 0;
    while (leading * 2 < total) {
      half++;
      leading += sorted[n - half];
    }
    const share = k => sorted.slice(-k).reduce((a, b) => a + b, 0) / total;
    return { gini: 1 - area / (total * n), curve, top10: share(10),
      decile: share(Math.ceil(n / 10)), half };
  }

  function firstCost(users) {
    const reached = users.filter(u => u.picked);
    return {
      n: users.length, reached: reached.length, first: reached.filter(u => u.ordinal === 1).length,
      ordinal: summary(reached.map(u => u.ordinal)),
      wait: summary(reached.filter(u => u.wait != null).map(u => u.wait))
    };
  }

  function audience(rows) {
    const byId = new Map();
    for (const m of rows) {
      const id = String(m.userId);
      let u = byId.get(id);
      if (!u) {
        u = { id, name: m.userName || id, tier: [1,2,3].includes(m.guardLevel) ? m.guardLevel : 0,
          start: m.timestamp, valid: 0, picked: 0, ordinal: null, wait: null };
        byId.set(id, u);
      }
      u.valid++;
      if (!m.picked) continue;
      u.picked++;
      u.ordinal ??= u.valid;
      const time = pickedAt(m);
      if (time == null) u.untimed ??= m.timestamp;
      else u.wait = Math.min(u.wait ?? Infinity, time - u.start);
    }
    const users = [...byId.values()];
    for (const u of users) {
      // An undated pick sent before the first known response could be the first.
      if (u.untimed != null && u.wait != null && u.untimed < u.start + u.wait) u.wait = null;
    }
    const distribution = ['未被捡', '1 次', '2–5 次', '6–10 次', '11 次以上'].map(name => ({ name, count: 0 }));
    for (const u of users) {
      const index = [0, 1, 5, 10, Infinity].findIndex(limit => u.picked <= limit);
      distribution[index].count++;
    }
    const tiers = [0, 3, 2, 1].map((id, i) => ({
      name: ['普通用户', '舰长', '提督', '总督'][i], ...firstCost(users.filter(u => u.tier === id))
    }));
    const ranges = [[1,5], [6,10], [11,20], [21,50], [51,100], [101,Infinity]];
    const activity = ranges.map(([min, max]) => {
      const group = users.filter(u => u.valid >= min && u.valid <= max);
      return { name: max === Infinity ? '101+' : min + '–' + max, n: group.length,
        mean: group.length ? group.reduce((sum, u) => sum + u.picked / u.valid, 0) / group.length : null,
        reached: group.filter(u => u.picked).length };
    });
    return { users, distribution, tiers, activity, cost: firstCost(users),
      picks: concentration(users.map(u => u.picked)), speech: concentration(users.map(u => u.valid)) };
  }

  const card = (title, note, body, wide = false) => `<section class="${wide ? 'stats-wide' : ''}"><h3>${title}</h3>
    <p>${note}</p>${body}</section>`;
  const metrics = pairs => `<div class="stats-metrics">${pairs.map(([name, value]) =>
    `<div><span>${name}</span><b>${value}</b></div>`).join('')}</div>`;
  const table = (headers, rows) => `<div class="stats-scroll"><table class="stats-table"><thead><tr>
    ${headers.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.map(values =>
    `<tr>${values.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  function series(items, mode) {
    const line = mode === 'rate', histogram = mode === 'delay';
    const n = items.length, width = Math.max(890, n * (line ? 18 : 6) + 68);
    const step = (width - 66) / n, x = i => 52 + step * (i + .5);
    const value = g => line ? (g.valid ? 100 * g.picked / g.valid : null) : g.count;
    const peak = items.reduce((v, g) => Math.max(v, value(g) || 0), 0);
    const scale = line ? [2,4,10,20,40,60,80,100].find(v => v >= peak) : Math.max(4, 4 * Math.ceil(peak / 4));
    const y = v => 148 - 120 * v / scale;
    const every = histogram ? 1 : Math.ceil(62 / step);
    let svg = '';
    for (let j = 0; j <= 4; j++) {
      const v = j * scale / 4;
      svg += `<path d="M52 ${y(v)} H${width - 14}" stroke="#e0ebe5"/>
        <text x="44" y="${y(v) + 4}" text-anchor="end">${v}${line ? '%' : ''}</text>`;
    }
    for (const [i, g] of items.entries()) {
      const v = value(g), cx = x(i), label = histogram ? g.name : clock(g.time);
      const text = line ? percent(g.picked, g.valid) : g.count;
      const tip = line ? `${label} · ${text}（${g.picked} / ${g.valid}）` : `${label}${histogram ? ' 秒' : ''} · ${text} 次`;
      if (v != null) {
        if (line) {
          if (i && items[i-1].valid) svg += `<line x1="${x(i-1)}" y1="${y(value(items[i-1]))}" x2="${cx}" y2="${y(v)}" stroke="#20805e" stroke-width="2"/>`;
          svg += `<circle cx="${cx}" cy="${y(v)}" r="3.5" fill="#187956" stroke="#fff"/>`;
        } else {
          const bar = Math.min(56, step * .78);
          svg += `<rect x="${cx - bar / 2}" width="${bar}" y="${y(v)}" height="${148 - y(v)}" rx="2" fill="${histogram ? '#3978b8' : '#388d70'}"/>`;
        }
        if (histogram || step > 65) svg += `<text x="${cx}" y="${y(v)-10}" text-anchor="middle" fill="#214d3c" font-weight="bold">${text}</text>`;
      }
      if (i % every === 0) svg += `<text x="${cx}" y="169" text-anchor="middle">${label}</text>`;
      svg += `<rect class="stats-hit" x="${cx-step/2}" y="5" width="${step}" height="166"><title>${tip}</title></rect>`;
    }
    return `<div class="stats-plot"><svg viewBox="0 0 ${width} 180" font-size="12" fill="#526e62"
      style="min-width:${width * .88}px">${svg}</svg></div>`;
  }

  function habitCharts(data) {
    const { minutes, periods, bins, delays, missing } = data;
    const peak = minutes.reduce((best, m) => m.count > best.count ? m : best);
    return metrics([['每分钟互动', number(delays.n / minutes.length) + ' 次'],
      ['单分钟峰值', peak.count ? peak.count + ' 次 · ' + clock(peak.time) : '—'],
      ['反应时间中位数', duration(delays.median)], ['90% 反应时间不超过', duration(delays.p90)]]) +
      `<div class="stats-grid stats-interactions">` +
      card('被捡率随时间变化', '按弹幕发送时间每 5 分钟分组，横轴为区间起点。无有效弹幕的时段留空，悬停查看被捡数和有效数。', series(periods, 'rate'), true) +
      card('主播互动频率', `按转写时间统计每分钟被捡次数，共 ${minutes.length} 个记录分钟。${missing} 条被捡弹幕缺少有效转写时间，未计入频率和反应时间。`, series(minutes, 'frequency'), true) +
      card('捡弹幕反应时间', `转写时间减去弹幕发送时间，含直播与识别延迟。共 ${delays.n} 条，平均 ${duration(delays.mean)}。横轴为秒，区间含下限、不含上限。`,
        delays.n ? series(bins, 'delay') : '<p class="stats-empty">没有可用的关联转写时间</p>', true) + '</div>';
  }

  function lorenz({ speech, picks }) {
    let svg = '';
    for (let i = 0; i <= 4; i++) {
      const x = 46 + i * 90, y = 200 - i * 45;
      svg += `<path stroke="#e0ebe5" d="M46 ${y} H406 M${x} 20 V200"/>
        <text x="38" y="${y + 4}" text-anchor="end">${i * 25}%</text>
        <text x="${x}" y="218" text-anchor="middle">${i * 25}%</text>`;
    }
    svg += '<path d="M46 200 L406 20" stroke="#92a59b" stroke-dasharray="5 4"/>';
    for (const [data, color] of [[speech, '#3978b8'], [picks, '#20805e']]) {
      if (!data.curve.length) continue;
      const points = data.curve.map((v, i) => (46 + 360 * i / (data.curve.length - 1)).toFixed(2) + ',' + (200 - 180 * v).toFixed(2));
      svg += `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${points.join(' ')}"/>`;
    }
    return `<svg viewBox="0 0 436 230" font-size="12" fill="#526e62" role="img" aria-label="发言与被捡次数洛伦兹曲线">${svg}</svg>
      <p class="stats-key">有效发言 <b>被捡次数</b> 虚线为完全均等</p>`;
  }

  function audienceCharts(data) {
    const { cost, distribution, tiers, activity, picks, speech } = data;
    const distributionBars = distribution.map(g => `<div class="stats-band"><span>${g.name}</span>
      <div><i style="width:${percent(g.count, cost.n)}"></i></div><span>${g.count} 人</span><b>${percent(g.count, cost.n)}</b></div>`).join('');
    const concentrationValues = g => [number(g.gini), percent(g.top10), percent(g.decile), g.half == null ? '—' : g.half + ' 人'];
    const a = concentrationValues(speech), b = concentrationValues(picks);
    return metrics([['互动覆盖率', percent(cost.reached, cost.n)], ['至少被捡一次', cost.reached + ' / ' + cost.n + ' 人'],
      ['从未被捡', (cost.n - cost.reached) + ' 人'], ['首条即被捡', percent(cost.first, cost.n)]]) +
      `<div class="stats-grid stats-interactions">` +
      card('被捡次数分布', '按整场去重后仍有有效弹幕的用户统计。', distributionBars +
        `<h3 class="stats-subhead">互动集中度</h3>` +
        table(['指标', '有效发言', '被捡次数'], ['基尼系数', '前 10 人占比', '前 10% 用户占比', '贡献一半的最少人数'].map((name, i) => [name, a[i], b[i]]))) +
      card('洛伦兹曲线', '横轴为累计用户比例，纵轴为累计贡献比例。按各自次数从低到高排列，越远离均等线越集中。', lorenz(data) +
        (cost.reached ? '' : '<p>暂无被捡记录，仅显示发言曲线。</p>')) +
      card('首次被捡成本', '按首次有效发言时的身份分组。条数统计首条被捡弹幕在本人发言中的序号，等待时间从首次有效发言算到首次关联转写。未被捡用户单列，无法确定时间时不计等待。',
        table(['身份', '人数', '未被捡', '首条即被捡', '平均第几条', '序号中位数', '平均等待', '等待中位数', '计时人数'],
          [...tiers, { ...cost, name: '全部' }].map(g => [g.name, g.n, g.n - g.reached, percent(g.first, g.n), number(g.ordinal.mean),
            number(g.ordinal.median), duration(g.wait.mean), duration(g.wait.median), g.wait.n])), true) +
      card('发言数量与被捡率', '平均被捡率按每位用户的被捡率等权平均。至少被捡一次的概率按组内被捡人数除以组内总人数计算。',
        table(['有效发言量', '用户数', '至少被捡一次的人数', '平均被捡率', '至少被捡一次的概率'],
          activity.map(g => [g.name, g.n, g.reached, percent(g.mean), percent(g.reached, g.n)])), true) +
      card('个人互动明细', '按首次有效发言时间排序。', `<div class="stats-search"><input type="search" placeholder="搜索用户名或 UID" aria-label="搜索用户名或 UID">
        <span></span><button type="button">上一页</button><button type="button">下一页</button></div><div class="stats-people"></div>`, true) +
      '</div>';
  }

  function bindPeople(container, users) {
    const input = container.querySelector('.stats-search input');
    const status = container.querySelector('.stats-search span');
    const [prev, next] = container.querySelectorAll('.stats-search button');
    const list = container.querySelector('.stats-people');
    let filtered = users, page = 0;
    const size = 20;
    function draw() {
      const slice = filtered.slice(page * size, page * size + size);
      list.innerHTML = table(['用户名', '有效弹幕', '被捡次数', '被捡率', '首次被捡序号', '首次等待'],
        slice.map(u => ['', u.valid, u.picked, percent(u.picked, u.valid), u.ordinal ?? '未被捡', duration(u.wait)]));
      list.querySelectorAll('tbody td:first-child').forEach((cell, i) => {
        cell.textContent = slice[i].name;
        cell.title = 'UID ' + slice[i].id;
      });
      prev.disabled = !page;
      next.disabled = (page + 1) * size >= filtered.length;
      status.textContent = filtered.length ? `第 ${page + 1} / ${Math.ceil(filtered.length / size)} 页 · ${filtered.length} 人` : '无匹配用户';
    }
    input.oninput = () => {
      const query = input.value.trim().toLowerCase();
      filtered = users.filter(u => u.name.toLowerCase().includes(query) || u.id.includes(query));
      page = 0;
      draw();
    };
    prev.onclick = () => { page--; draw(); };
    next.onclick = () => { page++; draw(); };
    draw();
  }

  function render(container, page, data, messages) {
    if (page === 'habits') {
      container.innerHTML = habitCharts(habits(data.effective, messages));
    } else {
      const result = audience(data.effective);
      container.innerHTML = audienceCharts(result);
      bindPeople(container, result.users);
    }
  }

  BiliDanmaku.interactionStats = { render };
})();
