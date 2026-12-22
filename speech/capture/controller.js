(() => {
  const content = globalThis.BiliDanmaku.content;

  function attachSpeechControls(roomId, view, sendRequest) {
    let capture = null;
    let phase = 'checking';
    let availability = {};
    let transcript = null;
    let lastReviewed = null;
    const pending = new Set();

    function resetTranscripts() {
      transcript = lastReviewed = null;
      pending.clear();
    }

    function visibleTranscript() {
      // Keep the last completed sentence readable during the next API call.
      if (transcript?.llmStatus === 'pending' && lastReviewed
        && transcript.sessionId === lastReviewed.sessionId
        && transcript.timestamp - lastReviewed.timestamp < 10000) return lastReviewed;
      return transcript;
    }
    let skippedSeconds = 0;
    let revision = 0;
    let selectedSeconds = 0;
    let progress = null;
    let retryTimer;
    let retries = 0;
    let wanted = false;
    let startedAt = 0;

    function retry(error) {
      if (!wanted) return;
      const seconds = Math.min(30, 2 ** Math.min(++retries, 5));
      console.warn('[Komehi][voice] 自动恢复', { reason: error.message, seconds });
      show('recovering', error.message + '，' + seconds + ' 秒后重试');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(reconnect, seconds * 1000);
    }

    function reconnect() {
      if (!wanted || phase !== 'recovering') return;
      clearTimeout(retryTimer);
      start(false, null, true);
    }

    function cancelRetry() {
      wanted = false;
      clearTimeout(retryTimer);
      if (phase === 'recovering') show('ready');
      else if (phase === 'reconnecting') show('stopping');
    }

    function show(next, error) {
      phase = next;
      view.renderVoiceRecognition({
        phase, error, ...availability, transcript: visibleTranscript(), selectedSeconds, skippedSeconds,
        fileLimit: capture?.truncated ? BiliVoiceConfig.enrollment.maxFileSeconds : null,
        progress
      });
    }

    function idle() {
      return ['checking', 'error', 'ready'].includes(phase);
    }

    async function refresh() {
      if (!idle()) return;
      const current = ++revision;
      try {
        const result = await sendRequest('voice-room-status', { roomId });
        if (current !== revision || !idle()) return;
        availability = result;
        show('ready');
      } catch (error) {
        if (current === revision && idle()) show('error', error.message);
      }
    }

    async function stop(failure, cancel = false) {
      if (!capture || !['recording', 'importing', 'recognizing'].includes(phase)) return;
      const recording = phase !== 'recognizing';
      const recover = !recording && failure && wanted;
      if (recover && performance.now() - startedAt > 60000) retries = 0;
      show(recording ? 'encoding' : recover ? 'reconnecting' : 'stopping');
      const { sessionId } = capture;
      try {
        await capture.stop(Boolean(failure));
      } catch (error) {
        failure ||= error;
      }
      try {
        const command = sendRequest('voice-recognition-stop', {
          roomId, sessionId, enrolling: recording, cancel: cancel || Boolean(failure)
        });
        const result = recording ? await command
          : await content.withVoiceTimeout(command, failure ? 3000 : 20000, '语音识别停止超时');
        if (recording && result?.seconds) selectedSeconds = result.seconds;
      } catch (error) {
        failure ||= error;
      } finally {
        capture = null;
        progress = null;
      }
      if (recover && wanted) retry(failure);
      else if (failure && !recover) show('error', failure.message);
      else {
        show('checking');
        await refresh();
      }
    }

    function reportOverload(seconds) {
      skippedSeconds += seconds;
      show(phase);
    }

    async function start(recording, file, recovering = false) {
      if (capture || (!idle() && !recovering)) return;
      if (!recording && !recovering) {
        wanted = true;
        retries = 0;
      }
      ++revision;
      const sessionId = crypto.randomUUID();
      let prepared;
      let started = false;
      show(recovering ? 'reconnecting' : file ? 'decoding' : 'starting');
      try {
        prepared = file
          ? content.prepareFileAudioCapture(roomId, sessionId, stop, file)
          : await content.prepareVideoAudioCapture(roomId, sessionId, error => {
            if (capture?.sessionId === sessionId) stop(error);
          }, recording ? null : reportOverload);
        await prepared.start();
        if (!recording && !wanted) throw new Error('识别已取消');
        const command = sendRequest('voice-recognition-start', { roomId, sessionId, enrolling: recording });
        if (recording) await command;
        else await content.withVoiceTimeout(command, 60000, '识别模型启动超时');
        started = true;
        if (!recording && !wanted) throw new Error('识别已取消');
        selectedSeconds = 0;
        progress = null;
        if (!recovering) skippedSeconds = 0;
        if (!recording && !recovering) resetTranscripts();
        startedAt = performance.now();
        capture = prepared;
        show(file ? 'importing' : recording ? 'recording' : 'recognizing');
        capture.activate();
      } catch (error) {
        if (prepared) await Promise.resolve(prepared.stop(true)).catch(() => {});
        if (started || !recording && prepared) {
          sendRequest('voice-recognition-stop', { roomId, sessionId, cancel: true }).catch(() => {});
        }
        capture = null;
        if (recovering && wanted && !/其他标签页|请先录入|请重新录入|内置模型|语音运行文件|context invalidated/i.test(error.message)) {
          retry(error);
        } else {
          const cancelled = !recording && !wanted;
          wanted = false;
          show(cancelled ? 'ready' : 'error', error.message);
        }
      }
    }

    chrome.runtime.onMessage.addListener((message, sender) => {
      if (sender.id === chrome.runtime.id && message.type === 'voice-analysis-result'
        && message.roomId === roomId) {
        const result = message.transcript;
        if (!pending.delete(result.id) || result.sessionId !== transcript?.sessionId) return;
        if (result.id === transcript.id) transcript = result;
        if (result.llmStatus === 'completed' && (!lastReviewed || result.timestamp > lastReviewed.timestamp
          || result.id === transcript.id)) lastReviewed = result;
        if (visibleTranscript() === result && ['recognizing', 'stopping', 'ready'].includes(phase)) show(phase);
        return;
      }
      if (sender.id !== chrome.runtime.id || message.type !== 'voice-recognition-update'
        || message.roomId !== roomId || !capture || message.sessionId !== capture.sessionId) return;
      if (message.error) {
        stop(new Error(message.error));
      } else if (message.progress && (phase === 'recording' || phase === 'importing')) {
        progress = message.progress;
        show(phase);
      } else if (message.transcript) {
        if (message.transcript.sessionId !== transcript?.sessionId) resetTranscripts();
        transcript = message.transcript;
        if (transcript.llmStatus === 'pending') {
          pending.add(transcript.id);
          if (pending.size > 32) pending.delete(pending.values().next().value);
        }
        show(phase);
      }
    });

    view.onVoiceAction(async (action, file) => {
      if (action === 'upload' && file && !availability.enrolled) return start(true, file);
      if (action === 'recognition-start') return start(false);
      if (action === 'enroll') return start(true);
      if (action === 'cancel') return stop(null, true);
      if (action === 'stop') {
        cancelRetry();
        return stop();
      }
      if (action === 'forget' && idle() && confirm('删除本房间的主播声纹？删除后需要重新录入才能识别。')) {
        ++revision;
        show('checking');
        try {
          await sendRequest('voice-forget', { roomId });
          resetTranscripts();
          await refresh();
        } catch (error) {
          show('error', error.message);
        }
      }
    });
    content.onPlayerPlaying(reconnect);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        reconnect();
        refresh();
      }
    });
    window.addEventListener('pagehide', () => {
      cancelRetry();
      if (capture && phase === 'recognizing') {
        stop();
      }
      if (capture && (phase === 'recording' || phase === 'importing')) {
        sendRequest('voice-recognition-stop', { roomId, sessionId: capture.sessionId, cancel: true }).catch(() => {});
      }
    });
    refresh();
  }

  content.attachSpeechControls = attachSpeechControls;
})();
