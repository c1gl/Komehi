(() => {
  const app = globalThis.BiliDanmaku ??= {};
  const content = app.content ??= {};
  const text = v => typeof v === 'string' ? v.trim() : '';
  const id = v => (typeof v === 'string' || Number.isSafeInteger(v)) && v && v !== '0' ? String(v) : '';
  const colorLevel = { '#ff7c28': 1, '#e17aff': 2, '#00d1f1': 3 };

  function author(uid, name, guard, color, medal, level) {
    const userName = text(name);
    if (!userName || userName.length > 128) return null;
    const userId = id(uid);
    return {
      userName, userId: /^[1-9]\d{0,20}$/.test(userId) ? userId : userName,
      guardLevel: /^[1-3]$/.test(guard) ? Number(guard) : colorLevel[text(color).toLowerCase()] ?? 0,
      medalName: text(medal).slice(0, 64) || null,
      medalLevel: /^\d{1,3}$/.test(level) ? Number(level) : 0,
      picked: false
    };
  }

  function segmentsFor(body, meta, extra) {
    if (meta[12] === 1 || meta[13]?.emoticon_unique || extra.emoticon_unique) {
      return [{ type: 'emoji', name: body }];
    }
    const result = [];
    let start = 0;
    for (const match of body.matchAll(/\[[^\[\]]{1,64}\]/gu)) {
      if (!extra.emots || !Object.hasOwn(extra.emots, match[0])) continue;
      if (match.index > start) result.push({ type: 'text', content: body.slice(start, match.index) });
      result.push({ type: 'emoji', name: match[0] });
      start = match.index + match[0].length;
    }
    if (start < body.length) result.push({ type: 'text', content: body.slice(start) });
    return result;
  }

  // Use local receive time, on the same clock as live transcription.
  function parse(event, timestamp = Date.now()) {
    const cmd = text(event?.cmd).split(':')[0];
    if (cmd === 'SUPER_CHAT_MESSAGE') {
      const d = event.data;
      const body = text(d?.message);
      if (!body || body.length > 4096) return;
      const user = d.user_info;
      const medal = d.medal_info || d.uinfo?.medal;
      const sender = author(d.uid || d.uinfo?.uid, user?.uname || d.uinfo?.base?.name,
        d.uinfo?.guard?.level ?? user?.guard_level ?? d.guard_level,
        user?.name_color || d.uinfo?.base?.name_color, medal?.medal_name || medal?.name, medal?.medal_level ?? medal?.level);
      if (!sender) return;
      const price = Number(d.price);
      const key = id(d.id_str) || id(d.id) || id(event.msg_id);
      return { key: key && 'sc:' + key, message: {
        ...sender, messageType: 'superChat', content: body, textContent: body, timestamp,
        scPrice: price > 0 && Number.isFinite(price) ? Math.round(price * 10) + '电池' : null,
        segments: [{ type: 'text', content: body }]
      } };
    }
    if (cmd !== 'DANMU_MSG' || !Array.isArray(event.info)) return;
    const [meta, raw, sender, medal] = event.info;
    if (!Array.isArray(meta)) return;
    const detail = meta[15] || {};
    let extra = detail.extra;
    if (typeof extra === 'string') {
      try { extra = JSON.parse(extra); } catch { extra = null; }
    }
    extra ??= {};
    const body = text(raw) || text(extra.content);
    if (!body || body.length > 4096) return;
    const user = detail.user;
    // The medal's guard_level can belong to an entirely different room.
    const who = author(sender?.[0] || user?.uid, sender?.[1] || user?.base?.name,
      user?.guard?.level ?? user?.guard?.guard_level ?? event.info[7],
      user?.base?.name_color || sender?.[7], medal?.[1] || user?.medal?.name,
      medal?.[0] ?? user?.medal?.level);
    if (!who) return;
    const segments = segmentsFor(body, meta, extra);
    const textContent = segments.filter(s => s.type === 'text').map(s => s.content).join('');
    const key = id(extra.id_str) || id(event.msg_id) || id(detail.id_str) || id(extra.id);
    return { key: key && 'dm:' + key, message: {
      ...who, timestamp, segments, textContent,
      messageType: !textContent ? 'emoji' : textContent === body ? 'text' : 'mixed',
      content: segments.map(s => s.type === 'emoji' ? '[表情:' + s.name + ']' : s.content).join('')
    } };
  }

  function createMessageTracker() {
    const ids = new Set();
    return key => {
      if (!key) return true;
      if (ids.has(key)) return false;
      ids.add(key);
      if (ids.size > 4096) ids.delete(ids.values().next().value);
      return true;
    };
  }
  content.parser = { parse, createMessageTracker };
})();
