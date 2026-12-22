(() => {
  const background = globalThis.BiliDanmaku.background;
  const BACKGROUND_MESSAGE_TYPES = new Set([
    'claim-analysis-notice',
    'get-analysis-enabled',
    'set-analysis-enabled',
    'has-room',
    'check-room-status',
    'record-message',
    'toggle-message-picked',
    'get-session-messages',
    'get-session-transcripts',
    'get-user-messages',
    'clear-session',
    'list-sessions',
    'delete-session',
    'delete-room',
    'delete-all-sessions'
  ]);

  async function handle(message) {
    switch (message.type) {
      case 'claim-analysis-notice':
        return background.analysis.claimNotice(message.roomId);
      case 'get-analysis-enabled':
        return background.analysis.getEnabled(message.roomId);
      case 'set-analysis-enabled':
        return background.analysis.setEnabled(message.roomId, message.enabled);
      case 'has-room':
        return background.sessions.hasRoom(message.roomId);
      case 'check-room-status':
        return background.roomStatus.check(message.roomId);
      case 'record-message':
        return background.danmaku.record(message.sessionId, message.message);
      case 'toggle-message-picked':
        return background.danmaku.togglePicked(message.sessionId, message.messageId);
      case 'get-session-messages':
        return background.danmaku.getSessionMessages(message.sessionId);
      case 'get-session-transcripts':
        return background.sessions.getTranscripts(message.sessionId);
      case 'get-user-messages':
        return background.danmaku.getUserMessages(message.sessionId, message.userId);
      case 'clear-session':
        return background.sessions.clear(message.sessionId);
      case 'list-sessions':
        return background.sessions.list();
      case 'delete-session':
        return background.sessions.remove(message.sessionId);
      case 'delete-room':
        return background.sessions.removeRoom(message.roomId);
      case 'delete-all-sessions':
        return background.sessions.removeAll();
      default:
        throw new Error('未知请求');
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target === 'offscreen-voice' || !BACKGROUND_MESSAGE_TYPES.has(message.type)) return false;
    if (!sender.url?.startsWith('https://live.bilibili.com/')
      && !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)
      && !sender.url?.startsWith(`edge-extension://${chrome.runtime.id}/`)) return false;

    handle(message)
      .then(result => sendResponse({ ok: true, result }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  });
})();
