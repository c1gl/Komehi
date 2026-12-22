(() => {
  async function withTimeout(task, ms, reason) {
    let timer;
    try {
      return await Promise.race([task, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(reason)), ms);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function prepareVideoAudioCapture(roomId, sessionId, onError, onOverload) {
    const videos = BiliDanmaku.content.liveVideos();
    let stream = null;
    let player;
    let track;
    let lastError = null;

    for (const video of videos) {
      const capture = video.captureStream || video.mozCaptureStream;
      if (typeof capture !== 'function' || video.paused || video.ended || video.readyState < 2) continue;
      let candidate;
      try {
        candidate = capture.call(video);
        const audio = candidate.getAudioTracks().find(item => item.readyState === 'live');
        // A newly captured track can stay muted until the first decoded frame.
        if (audio) {
          player = video;
          track = audio;
          stream = candidate;
          break;
        }
      } catch (error) {
        lastError = error;
      } finally {
        if (candidate && candidate !== stream) {
          for (const unused of candidate.getTracks()) unused.stop();
        }
      }
    }

    if (!stream) {
      const detail = lastError ? `：${lastError.message}` : '';
      throw new Error(`未能从直播播放器获取音轨，请确认直播正在播放${detail}`);
    }

    let audioContext;
    let source;
    let processor;
    let forwarding = null;
    const queue = [];
    const { realtime, sampleRate } = BiliVoiceConfig;
    const maxQueued = sampleRate * realtime.maxQueuedMs / 1000;
    const resumeAt = sampleRate * realtime.resumeMs / 1000;
    let queued = 0;
    let discontinuity = false;
    let monitor;
    let lastFrame;
    let interruptedAt;
    let closing = false;
    let forwardingError;
    let resuming = false;
    const sourceUrl = player.currentSrc;
    const mediaEvents = ['playing', 'waiting', 'ended', 'emptied', 'loadedmetadata', 'error'];

    function fail(error) {
      if (forwardingFailed) return;
      forwardingFailed = true;
      queue.length = 0;
      processor.port.postMessage({ type: 'deactivate' });
      if (!closing) onError(error);
    }

    function checkHealth(event) {
      if (closing || forwardingFailed) return;
      const now = performance.now();
      if (event?.type === 'emptied' || player.ended || player.error ||
        !player.isConnected || (player.ownerDocument && !player.ownerDocument.defaultView)
        || track.readyState === 'ended' || !stream.getAudioTracks().includes(track)
        || (sourceUrl && player.currentSrc && player.currentSrc !== sourceUrl)) {
        return fail(new Error('直播播放器或音轨已更换'));
      }
      if (audioContext.state === 'closed') return fail(new Error('音频上下文已关闭'));
      if (audioContext.state !== 'running' && !resuming) {
        resuming = true;
        audioContext.resume().catch(() => {}).finally(() => { resuming = false; });
      }
      if (track.muted || player.paused || player.readyState < 2 || event?.type === 'waiting') {
        interruptedAt ??= now;
        if (now - interruptedAt > 8000) return fail(new Error('直播音轨中断'));
      } else {
        interruptedAt = null;
      }
      if (now - lastFrame > 10000) fail(new Error('音频采集长时间无数据'));
    }

    async function drain() {
      try {
        while (queue.length) {
          const samples = queue.shift();
          queued -= samples.length;
          const gap = discontinuity;
          discontinuity = false;
          const request = chrome.runtime.sendMessage({
            target: 'offscreen-voice', type: 'offscreen-voice-pcm',
            roomId, sessionId, pcm: Array.from(samples), discontinuity: gap
          });
          const response = onOverload ? await withTimeout(request, 15000, '语音处理超时') : await request;
          if (!response?.ok) throw new Error(response?.error || '语音推理端未接收音频');
        }
      } catch (error) {
        forwardingError = error;
        fail(error);
      } finally {
        forwarding = null;
      }
    }

    let forwardingFailed = false;
    let resolveFlush;

    try {
      audioContext = new AudioContext({ latencyHint: 'interactive' });
      await withTimeout(audioContext.audioWorklet.addModule(
        chrome.runtime.getURL('speech/capture/pcm-worklet.js')
      ), 10000, '音频采集模块加载超时');
      source = audioContext.createMediaStreamSource(stream);
      processor = new AudioWorkletNode(audioContext, 'bili-pcm-capture', {
        processorOptions: {
          sampleRate: BiliVoiceConfig.sampleRate,
          frameSize: onOverload ? sampleRate * 0.08 : BiliVoiceConfig.frameSize
        },
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit'
      });
      processor.port.onmessage = (event) => {
        if (event.data?.type === 'flush-complete') {
          resolveFlush?.();
          resolveFlush = null;
          return;
        }
        if (event.data?.type !== 'pcm') return;
        if (forwardingFailed) return;
        lastFrame = performance.now();
        const samples = new Float32Array(event.data.pcm);
        queue.push(samples);
        queued += samples.length;
        if (onOverload && queued > maxQueued) {
          const before = queued;
          while (queue.length > 1 && queued > resumeAt) queued -= queue.shift().length;
          discontinuity = true;
          onOverload((before - queued) / sampleRate);
        }
        if (!forwarding) forwarding = drain();
      };
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      if (audioContext) await withTimeout(audioContext.close(), 2000, '音频上下文关闭超时').catch(() => {});
      throw error;
    }

    return {
      sessionId,
      async start() {
        await withTimeout(audioContext.resume(), 8000, '音频上下文启动超时');
        source.connect(processor);
        processor.connect(audioContext.destination);
      },
      activate() {
        BiliDanmaku.content.rememberPlayer(player);
        processor.port.postMessage({ type: 'activate' });
        if (onOverload) {
          lastFrame = performance.now();
          monitor = setInterval(checkHealth, 2000);
          track.addEventListener('ended', checkHealth);
          stream.addEventListener('removetrack', checkHealth);
          for (const type of mediaEvents) player.addEventListener(type, checkHealth);
          document.addEventListener('visibilitychange', checkHealth);
          document.addEventListener('resume', checkHealth);
          processor.onprocessorerror = () => fail(new Error('音频采集线程异常'));
        }
      },
      async stop(abort = false) {
        closing = true;
        clearInterval(monitor);
        track.removeEventListener('ended', checkHealth);
        stream.removeEventListener('removetrack', checkHealth);
        for (const type of mediaEvents) player.removeEventListener(type, checkHealth);
        document.removeEventListener('visibilitychange', checkHealth);
        document.removeEventListener('resume', checkHealth);
        processor.onprocessorerror = null;
        try {
          if (abort) return;
          if (audioContext.state === 'running' && !forwardingFailed) {
            const flushed = new Promise((resolve) => { resolveFlush = resolve; });
            processor.port.postMessage({ type: 'deactivate' });
            processor.port.postMessage({ type: 'flush' });
            await withTimeout(flushed, 2000, '音频采集停止超时');
          }
          if (forwarding) await withTimeout(forwarding, 15000, '音频队列停止超时');
          if (forwardingError) throw forwardingError;
        } finally {
          forwardingFailed = true;
          queue.length = 0;
          processor.disconnect();
          processor.port.close();
          source.disconnect();
          for (const track of stream.getTracks()) track.stop();
          if (audioContext.state !== 'closed') await withTimeout(audioContext.close(), 2000, '音频上下文关闭超时');
        }
      }
    };
  }

  globalThis.BiliDanmaku.content.prepareVideoAudioCapture = prepareVideoAudioCapture;
  globalThis.BiliDanmaku.content.withVoiceTimeout = withTimeout;
})();
