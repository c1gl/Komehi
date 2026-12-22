(() => {
  const app = globalThis.BiliDanmaku ??= {};
  const content = app.content ??= {};

  content.chooseVoiceAudio = (onSelect) => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.webm';
    picker.addEventListener('change', () => {
      if (picker.files[0]) onSelect(picker.files[0]);
    }, { once: true });
    picker.click();
  };

  function prepareFileAudioCapture(roomId, sessionId, finish, file, onProgress) {
    const { sampleRate, enrollment: { maxFileSeconds } } = BiliVoiceConfig;
    const limit = sampleRate * maxFileSeconds;
    const size = sampleRate / 2;
    let stopped = false;
    let truncated = false;
    let audio, player, url, context, processor;
    let total = limit;
    let sent = 0;

    function releasePlayer() {
      if (processor) {
        processor.disconnect();
        processor.port.close();
        processor = null;
      }
      if (player) {
        player.onerror = player.onended = player.onplaying = player.onloadedmetadata = null;
        player.pause();
        player.removeAttribute('src');
        player.load();
        player = null;
      }
      if (url) URL.revokeObjectURL(url);
      url = null;
      context?.close().catch(() => {});
      context = null;
    }

    async function send(samples) {
      if (stopped || sent >= total) return;
      const pcm = Array.from(samples.subarray(0, total - sent));
      const response = await chrome.runtime.sendMessage({
        target: 'offscreen-voice', type: 'offscreen-voice-pcm',
        roomId, sessionId, pcm, waitForProcessing: true
      });
      if (!response?.ok) throw new Error(response?.error || '音频文件分析失败');
      sent += pcm.length;
      if (!stopped) onProgress?.(sent / total);
    }

    async function forwardShortFile() {
      while (!stopped && sent < total) {
        const pcm = new Float32Array(Math.min(size, total - sent));
        for (let channel = 0; channel < audio.numberOfChannels; channel++) {
          const samples = audio.getChannelData(channel);
          for (let i = 0; i < pcm.length; i++) pcm[i] += samples[sent + i] / audio.numberOfChannels;
        }
        await send(pcm);
      }
    }

    // Stream long files through the silent PCM worklet. decodeAudioData would
    // otherwise allocate decoded buffers for the entire file before slicing.
    async function prepareStream() {
      context = new AudioContext({ sampleRate });
      await context.audioWorklet.addModule(chrome.runtime.getURL('speech/capture/pcm-worklet.js'));
      processor = new AudioWorkletNode(context, 'bili-pcm-capture', {
        processorOptions: { sampleRate, frameSize: size },
        channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
      });
      context.createMediaElementSource(player).connect(processor);
      processor.connect(context.destination);
    }

    function forwardStream() {
      return new Promise((resolve, reject) => {
        let queued = 0;
        let pending = Promise.resolve();
        const end = () => {
          releasePlayer();
          pending.then(resolve, reject);
        };
        processor.port.onmessage = ({ data }) => {
          if (stopped || !processor) return;
          if (data.type === 'flush-complete') return end();
          if (data.type !== 'pcm') return;
          const samples = new Float32Array(data.pcm);
          queued += samples.length;
          pending = pending.then(() => send(samples));
          pending.catch(reject);
          if (queued >= limit) end();
        };
        player.onerror = () => reject(new Error('无法解码音频文件'));
        player.onended = () => {
          processor.port.postMessage({ type: 'deactivate' });
          processor.port.postMessage({ type: 'flush' });
        };
        player.onplaying = () => processor.port.postMessage({ type: 'activate' });
        Promise.all([context.resume(), player.play()]).catch(reject);
      });
    }

    return {
      sessionId,
      get truncated() { return truncated; },
      async start() {
        if (!file.size) throw new Error('音频文件为空，请重新选择');
        player = new Audio();
        player.preload = 'metadata';
        url = URL.createObjectURL(file);
        try {
          await new Promise((resolve, reject) => {
            player.onloadedmetadata = resolve;
            player.onerror = reject;
            player.src = url;
          });
          truncated = !Number.isFinite(player.duration) || player.duration > maxFileSeconds;
          if (truncated) return await prepareStream();
          releasePlayer();
          const decoder = new OfflineAudioContext(1, 1, sampleRate);
          audio = await decoder.decodeAudioData(await file.arrayBuffer());
          total = Math.min(limit, audio.length);
          truncated = audio.length > limit;
        } catch {
          releasePlayer();
          throw new Error('无法读取音频，请选择浏览器支持的音频文件，如 WAV 或 MP3');
        }
        if (total < sampleRate * 3) throw new Error('音频不足 3 秒，请选择更长的主播独白');
      },
      activate() {
        const task = audio ? forwardShortFile() : forwardStream();
        task.then(() => { if (!stopped) finish(); }, error => { if (!stopped) finish(error); });
      },
      stop() {
        stopped = true;
        releasePlayer();
        audio = null;
      }
    };
  }

  content.prepareFileAudioCapture = prepareFileAudioCapture;
})();
