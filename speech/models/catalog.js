// Shared by the background service worker and the two voice workers.
const modelCatalog = (() => {
  const files = [
    {
      id: 'asr',
      label: '识别模型',
      fileName: 'sense-voice.int8.onnx',
      bytes: 239233841,
      sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'
    },
    {
      id: 'tokens',
      label: '词表',
      fileName: 'sense-voice-tokens.txt',
      bytes: 315894,
      sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
    },
    {
      id: 'camp', label: 'CAM++ 中文声纹', fileName: '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
      revision: '7829dca2f727a909e19d85983779c16db91a8f98',
      bytes: 28281139, sha256: 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25'
    }
  ];
  return files.map(file => ({
    ...file, path: 'speech/models/bundled/' + file.sha256 + '/' + file.fileName
  }));
})();

async function readBundledModel(file, method = 'GET') {
  const url = new URL('/' + file.path, globalThis.location.href);
  const response = await fetch(url, { method }).catch(() => null);
  const length = response?.headers.get('content-length');
  if (!response?.ok || (length != null && Number(length) !== file.bytes)) {
    throw new Error('内置模型文件缺失或大小异常：' + file.label + '，请安装完整扩展包。');
  }
  if (method === 'HEAD') return;
  const blob = await response.blob();
  if (blob.size !== file.bytes) throw new Error('内置模型文件不完整：' + file.label);
  return blob;
}
