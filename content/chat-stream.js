(() => {
  const content = BiliDanmaku.content;
  const maxBytes = 8 * 1024 * 1024;
  const decoder = new TextDecoder();
  let brotli;

  async function unpack(bytes, version, limit) {
    const chunks = [];
    let length = 0;
    function append(chunk) {
      length += chunk.length;
      if (length > limit) throw new RangeError('弹幕解压超限');
      chunks.push(chunk);
    }
    if (version === 2) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
      const reader = stream.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          append(value);
        }
      } finally { await reader.cancel(); }
    } else {
      brotli ??= import(chrome.runtime.getURL('content/brotli/brotli_dec_wasm.js'))
        .then(async module => { await module.default(); return module; });
      const { BrotliDecStream, BrotliStreamResultCode: codes } = await brotli;
      const stream = new BrotliDecStream();
      try {
        let offset = 0;
        while (true) {
          const result = stream.dec(bytes.subarray(offset), 65536);
          try {
            offset += result.input_offset;
            const chunk = result.buf;
            append(chunk);
            if (result.code === codes.ResultSuccess) break;
            if (result.code !== codes.NeedsMoreOutput || !chunk.length) throw new Error('弹幕压缩包不完整');
          } finally { result.free(); }
        }
      } finally { stream.free(); }
    }
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  }

  // Never join separate WebSocket messages. Within a batch, resume only at
  // a complete standard header for an incoming business packet.
  function nextPacket(view, start) {
    for (let i = start; i + 16 <= view.byteLength; i++) {
      if (view.getUint16(i + 4) !== 16 || view.getUint32(i + 8) !== 5 ||
          view.getUint16(i + 6) > 3) continue;
      const size = view.getUint32(i);
      if (size > 16 && size <= view.byteLength - i) return i;
    }
    return view.byteLength;
  }

  async function decode(bytes, emit) {
    const budget = { left: maxBytes, packets: 4096, valid: 0, error: null };
    await decodeBatch(bytes, emit, budget, 0);
    if (budget.error && !budget.valid) throw budget.error;
  }

  async function decodeBatch(bytes, emit, budget, depth) {
    // A decoded payload may already be a JSON object, without another header.
    if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
      let event;
      try { event = JSON.parse(decoder.decode(bytes)); } catch {
        budget.error ??= new Error(`弹幕 JSON 不完整 depth=${depth} size=${bytes.length}`);
        return;
      }
      for (const item of Array.isArray(event) ? event : [event]) {
        if (--budget.packets < 0) throw new Error('弹幕包数量超限');
        if (typeof item?.cmd === 'string') {
          budget.valid++;
          emit(item);
        }
      }
      return;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let i = 0; i < bytes.length;) {
      if (--budget.packets < 0) throw new Error('弹幕包数量超限');
      const remaining = bytes.length - i;
      if (remaining < 16 || view.getUint32(i) === 0) {
        if (i && bytes.subarray(i).every(byte => byte === 0)) break;
        if (remaining < 16) {
          budget.error ??= new Error(`弹幕包头不完整 depth=${depth} offset=${i} remaining=${remaining}`);
          break;
        }
      }
      const size = view.getUint32(i);
      const header = view.getUint16(i + 4);
      const version = view.getUint16(i + 6);
      const op = view.getUint32(i + 8);
      if (header < 16 || size < header || size > remaining) {
        budget.error ??= new Error(`弹幕包长度异常 depth=${depth} offset=${i} remaining=${remaining} size=${size} header=${header}`);
        i = nextPacket(view, i + 1);
        continue;
      }
      const payload = bytes.subarray(i + header, i + size);
      i += size;
      if (op !== 5) {
        budget.valid++;
        continue;
      }
      if (version === 2 || version === 3) {
        if (depth >= 2) throw new Error('弹幕嵌套异常');
        let nested;
        try {
          nested = await unpack(payload, version, budget.left);
        } catch (error) {
          // The outer packet length is known, so later siblings are still safe to read.
          if (error instanceof RangeError) throw error;
          budget.error ??= new Error(`弹幕解压失败 version=${version} size=${size}`);
          continue;
        }
        budget.left -= nested.length;
        await decodeBatch(nested, emit, budget, depth + 1);
      } else if (version <= 1) {
        let event;
        try { event = JSON.parse(decoder.decode(payload)); } catch { continue; }
        budget.valid++;
        emit(event);
      } else budget.error ??= new Error('未知弹幕协议版本 ' + version);
    }
  }
  const room = location.pathname.match(/\/(\d+)/)?.[1];
  if (!room) return;
  const isNew = content.parser.createMessageTracker();
  let receiver;
  let status = '等待弹幕连接';
  let chain = Promise.resolve();
  let queued = 0;
  let count = 0;
  let failedFrames = 0;
  let generation = 0;
  let paused = false;
  function update(next) {
    if (status === next) return;
    status = next;
    receiver?.status(next);
  }
  function subscribe(message, onStatus) {
    receiver = { message, status: onStatus };
    window.addEventListener('message', onFrame);
    onStatus(status);
  }
  content.chatStream = {
    subscribe,
    pause(value) { paused = value; generation++; }
  };

  function onFrame(e) {
    if (e.origin !== location.origin || !e.source || e.source.top !== window) return;
    const packet = e.data;
    if (packet?.channel !== 'kh-chat-v1' || packet.room !== room) return;
    if (packet.kind === 'close') {
      chain = chain.then(() => update('弹幕连接断开，等待重连'));
      return;
    }
    const frame = packet.frame;
    if (packet.kind !== 'packet' || !(frame instanceof ArrayBuffer || frame instanceof Blob)) return;
    const size = frame.byteLength ?? frame.size;
    if (!size || size > 4194304 || queued + size > maxBytes || count >= 256) {
      update('弹幕积压，部分未采集');
      return;
    }
    const timestamp = Date.now();
    const epoch = generation;
    queued += size;
    count++;
    chain = chain.then(async () => {
      if (paused || epoch !== generation) return;
      const bytes = new Uint8Array(frame instanceof Blob ? await frame.arrayBuffer() : frame);
      await decode(bytes, event => {
        if (paused || epoch !== generation) return;
        const parsed = content.parser.parse(event, timestamp);
        if (!parsed) {
          if (/^(DANMU_MSG|SUPER_CHAT_MESSAGE)(:|$)/.test(event?.cmd)) update('弹幕字段无法识别');
          return;
        }
        if (!isNew(parsed.key)) return;
        update('统计中');
        receiver.message(parsed.message);
      });
      failedFrames = 0;
      if (status === '等待弹幕连接' || status === '弹幕连接断开，等待重连' || status === '弹幕解析失败') {
        update('已连接，等待弹幕');
      }
    }).catch(error => {
      failedFrames++;
      if (failedFrames === 3) {
        console.warn('[Komehi] 连续 3 帧弹幕解析失败', error.message);
        update('弹幕解析失败');
      }
    }).finally(() => { queued -= size; count--; });
  }
})();
