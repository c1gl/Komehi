chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

importScripts(
  'pick-relations.js',
  'database.js',
  'session-service.js',
  'danmaku-service.js',
  chrome.runtime.getURL('content/message-filter.js'),
  chrome.runtime.getURL('analysis/llm.js'),
  'analysis-service.js',
  'room-status-service.js',
  'message-router.js',
  chrome.runtime.getURL('speech/entry.js')
);
