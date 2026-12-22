(() => {
  const { getOrCreate, endActive } = globalThis.BiliDanmaku.background.sessions;
  const anchorNames = new Map();

  async function readAnchorName(data) {
    const directName = data.uname || data.anchor_name || data.user_info?.uname;
    if (typeof directName === 'string' && directName.trim()) return directName.trim();

    const uid = data.uid || data.anchor_uid;
    if (!uid) return '';
    if (anchorNames.has(String(uid))) return anchorNames.get(String(uid));

    try {
      const url = new URL('https://api.live.bilibili.com/live_user/v1/Master/info');
      url.searchParams.set('uid', String(uid));
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) return '';
      const payload = await response.json();
      const name = payload.data?.info?.uname || payload.data?.uname || '';
      if (typeof name === 'string' && name.trim()) {
        anchorNames.set(String(uid), name.trim());
        return name.trim();
      }
    } catch {
      return '';
    }
    return '';
  }

  function readPlatformStartTime(data) {
    for (const value of [data.live_start_time, data.live_time]) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value < 1_000_000_000_000 ? value * 1000 : value;
      }
      if (typeof value === 'string' && value) {
        const timestamp = Date.parse(value);
        if (Number.isFinite(timestamp)) return timestamp;
      }
    }
    return null;
  }

  async function check(roomId) {
    if (!/^\d+$/.test(roomId)) throw new Error('无效的直播间号');

    const url = new URL('https://api.live.bilibili.com/room/v1/Room/get_info');
    url.searchParams.set('room_id', roomId);
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error(`直播状态请求失败 (${response.status})`);

    const payload = await response.json();
    if (payload.code !== 0 || !payload.data || payload.data.live_status == null) {
      throw new Error(payload.message || '无法读取直播状态');
    }

    if (Number(payload.data.live_status) === 1) {
      const anchorName = await readAnchorName(payload.data);
      return getOrCreate(roomId, readPlatformStartTime(payload.data), anchorName);
    }
    return endActive(roomId);
  }

  globalThis.BiliDanmaku.background.roomStatus = { check };
})();