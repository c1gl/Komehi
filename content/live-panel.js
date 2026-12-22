(() => {
  const app = globalThis.BiliDanmaku ??= {};
  const content = app.content ??= {};
  const roots = new WeakSet();
  const playback = new WeakMap();
  let previous;
  let onPlaying;

  function observe(event) {
    const video = event.target;
    if (video.localName !== 'video') return;
    if (event.type === 'emptied' || event.type === 'ended' || event.type === 'loadedmetadata') {
      playback.delete(video);
      if (previous?.deref() === video) previous = undefined;
      return;
    }
    let state = playback.get(video);
    if (!state) {
      state = { time: video.currentTime, advanced: -Infinity, waiting: false };
      playback.set(video, state);
    }
    if (event.type === 'waiting') {
      state.waiting = true;
      state.advanced = -Infinity;
    } else if (event.type === 'playing') {
      state.waiting = false;
      onPlaying?.(video);
    } else if (event.type === 'timeupdate') {
      if (!video.paused && !video.seeking && video.currentTime > state.time) {
        state.advanced = performance.now();
        state.waiting = false;
      }
      state.time = video.currentTime;
    }
  }

  // Media events don't bubble. Monitor each accessible document and shadow root
  // in capture phase, without retaining removed players or old iframe documents.
  function watch(root) {
    if (!root || roots.has(root)) return;
    roots.add(root);
    for (const type of ['loadedmetadata', 'playing', 'timeupdate', 'waiting', 'emptied', 'ended']) {
      root.addEventListener(type, observe, true);
    }
    root.addEventListener('load', event => {
      if (event.target.localName === 'iframe') watch(event.target.contentDocument);
    }, true);
  }
  watch(document);

  function rank(video, now) {
    const state = playback.get(video);
    const playing = !video.paused && !video.ended && video.readyState >= 2;
    const moving = state && now - state.advanced < 3000;
    const live = video.duration === Infinity || Boolean(video.srcObject?.getAudioTracks?.().length);
    const rect = video.getBoundingClientRect();
    const area = rect.width * rect.height;
    // Do not penalize background tabs or muted playback. Neither implies that
    // captureStream's audio track is unavailable.
    return [
      playing, !state?.waiting, live, !video.loop, area > 0,
      previous?.deref() === video, !!moving, video.currentSrc.startsWith('blob:'), area
    ];
  }

  function liveVideos() {
    // Include pre-existing elements and roots attached after document_start.
    // Traverse only on capture/recovery, never on individual media events.
    const candidates = [];
    const now = performance.now();
    function scan(root) {
      if (!root) return;
      watch(root);
      for (const node of root.querySelectorAll('*')) {
        if (node.localName === 'video' && node.isConnected && !node.error && !node.ended) {
          candidates.push({ video: node, priority: rank(node, now) });
        }
        if (node.shadowRoot) scan(node.shadowRoot);
        if (node.localName === 'iframe') scan(node.contentDocument);
      }
    }
    scan(document);
    candidates.sort((a, b) => {
      for (let i = 0; i < a.priority.length; i++) {
        const delta = b.priority[i] - a.priority[i];
        if (delta) return delta;
      }
      return 0;
    });
    return candidates.map(candidate => candidate.video);
  }

  Object.assign(content, {
    liveVideos,
    rememberPlayer(video) { previous = new WeakRef(video); },
    onPlayerPlaying(callback) { onPlaying = callback; }
  });
})();
