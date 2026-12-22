(() => {
  const background = globalThis.BiliDanmaku.background;
  const SPEECH_MESSAGE_TYPES = new Set([
    'voice-worker-update',
    'voice-profile-rooms',
    'voice-room-status',
    'voice-forget',
    'voice-recognition-start',
    'voice-recognition-stop'
  ]);

  async function handle(message, sender) {
    const management = sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL('management/management.html');
    const tabId = sender.tab?.id ?? (management ? message.managementTabId : undefined);
    switch (message.type) {
      case 'voice-profile-rooms':
        if (!management) throw new Error('仅数据管理页可读取声纹房间列表');
        return background.speech.voiceRecognition.listProfileRooms();
      case 'voice-room-status':
        return background.speech.voiceRecognition.status(message.roomId);
      case 'voice-forget':
        return background.speech.voiceRecognition.forget(message.roomId);
      case 'voice-worker-update':
        return background.speech.voiceRecognition.forward(message, sender);
      case 'voice-recognition-start':
        return background.speech.voiceRecognition.start(message, tabId);
      case 'voice-recognition-stop':
        return background.speech.voiceRecognition.stop(message, tabId);
      default:
        return undefined;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target === 'offscreen-voice' || !SPEECH_MESSAGE_TYPES.has(message.type)) return false;
    if (!sender.url?.startsWith('https://live.bilibili.com/')
      && !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)
      && !sender.url?.startsWith(`edge-extension://${chrome.runtime.id}/`)) return false;

    handle(message, sender)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => {
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  });
})();
