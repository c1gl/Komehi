async function getModel(id) {
  const file = modelCatalog.find(file => file.id === id);
  if (!file) throw new Error('未知的语音模型');
  return readBundledModel(file);
}

async function installModelFile(runtime, id, fileName) {
  const blob = await getModel(id);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  runtime.FS_createDataFile('/', fileName, bytes, true, true, false);
}

function loadSherpaRuntime() {
  const wasmUrl = new URL('../models/sherpa/runtime/assets/sherpa-onnx-wasm-web.wasm', self.location.href).href;
  return SherpaOnnx({
    locateFile: (path) => path.endsWith('.wasm') ? wasmUrl : path
  });
}
