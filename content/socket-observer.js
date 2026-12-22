// MAIN world. Observe only incoming frames on the player's chat connections.
(() => {
  let room;
  try {
    if (top.location.origin !== 'https://live.bilibili.com') return;
    room = top.location.pathname.match(/\/(\d+)/)?.[1];
    const childRoom = location.pathname.match(/^\/(\d+)(?:\/|$)/)?.[1];
    if (!room || (childRoom && childRoom !== room)) return;
  } catch { return; }

  const post = top.postMessage.bind(top);
  const listen = EventTarget.prototype.addEventListener;
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(Target, args, newTarget) {
      const socket = Reflect.construct(Target, args, newTarget);
      const url = new URL(socket.url);
      if (!/(^|\.)chat\.bilibili\.com$/i.test(url.hostname) || url.pathname !== '/sub') return socket;
      const send = (kind, frame) => post({ channel: 'kh-chat-v1', room, kind, frame }, 'https://live.bilibili.com');
      listen.call(socket, 'message', event => {
        const data = event.data;
        if (!event.isTrusted || !(data instanceof ArrayBuffer || data instanceof Blob)) return;
        if ((data.byteLength ?? data.size) > 4194304) return;
        // Structured clone without transfer leaves the page's buffer intact.
        send('packet', data);
      });
      listen.call(socket, 'close', () => send('close'));
      return socket;
    }
  });
})();
