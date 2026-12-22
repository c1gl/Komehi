(() => {
  const background = globalThis.BiliDanmaku.background;
  background.speech = {};

  importScripts(
    chrome.runtime.getURL('speech/models/catalog.js'),
    chrome.runtime.getURL('speech/voice-recognition-service.js'),
    chrome.runtime.getURL('speech/message-router.js')
  );
})();
