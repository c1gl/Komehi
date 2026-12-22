(() => {
  function createVoiceManager(send, list, deleteAll) {
    let profiles;
    let active;
    let revision = 0;

    function render() {
      deleteAll.disabled = Boolean(active);
      for (const button of list.querySelectorAll('.room-voice')) {
        const roomId = button.dataset.room;
        const enrolled = profiles?.has(roomId);
        const busy = active?.roomId === roomId;
        button.dataset.enrolled = String(Boolean(enrolled));
        button.disabled = !profiles || Boolean(active);
        button.textContent = busy ? active.label : !profiles ? '检查中' : enrolled ? '删除声纹' : '上传声纹';
        const group = button.closest('.room-group');
        for (const control of group.querySelectorAll('.room-delete, .session-delete')) {
          control.disabled = busy;
        }
      }
    }

    async function refresh() {
      const version = ++revision;
      render();
      try {
        const rooms = await send('voice-profile-rooms');
        if (version !== revision) return;
        profiles = new Set(rooms.map(String));
        render();
      } catch (error) {
        if (version !== revision) return;
        profiles = null;
        render();
        for (const button of list.querySelectorAll('.room-voice')) {
          button.disabled = false;
          button.textContent = '重试';
          button.title = error.message;
        }
      }
    }

    async function upload(roomId, file) {
      const tab = await chrome.tabs.getCurrent();
      const sessionId = crypto.randomUUID();
      const session = { roomId, sessionId, enrolling: true, managementTabId: tab?.id };
      let started = false;
      let finish;
      const done = new Promise((resolve, reject) => {
        finish = error => error ? reject(error) : resolve();
      });
      const capture = BiliDanmaku.content.prepareFileAudioCapture(roomId, sessionId, finish, file, fraction => {
        const prefix = capture.truncated ? '前' + BiliVoiceConfig.enrollment.maxFileSeconds + '秒 ' : '分析 ';
        const label = prefix + Math.floor(fraction * 100) + '%';
        if (label !== active.label) {
          active.label = label;
          render();
        }
      });
      try {
        await capture.start();
        if (capture.truncated) {
          active.label = '仅取前' + BiliVoiceConfig.enrollment.maxFileSeconds + '秒';
          render();
        }
        await send('voice-recognition-start', session);
        started = true;
        capture.activate();
        await done;
        active.label = '校验中';
        render();
        await send('voice-recognition-stop', session);
        started = false;
      } finally {
        capture.stop();
        if (started) await send('voice-recognition-stop', { ...session, cancel: true }).catch(() => {});
      }
    }

    async function change(roomId, file) {
      if (active) return;
      active = { roomId, label: file ? '读取中' : '删除中' };
      render();
      try {
        if (file) {
          const rooms = await send('voice-profile-rooms');
          if (rooms.some(id => String(id) === roomId)) throw new Error('该直播间已有声纹，请先删除原声纹');
          await upload(roomId, file);
        } else {
          await send('voice-forget', { roomId });
        }
      } catch (error) {
        alert('房间 ' + roomId + ' · ' + error.message);
      } finally {
        active = null;
        await refresh();
      }
    }

    function createButton(id) {
      const roomId = String(id);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'room-voice';
      button.dataset.room = roomId;
      button.addEventListener('click', () => {
        if (!profiles) return refresh();
        if (profiles.has(roomId)) {
          if (confirm('确定删除直播间 ' + roomId + ' 的主播声纹吗？场次和弹幕记录将保留。')) change(roomId);
          return;
        }
        BiliDanmaku.content.chooseVoiceAudio(file => change(roomId, file));
      });
      return button;
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    return { createButton, refresh };
  }

  globalThis.BiliDanmaku.createVoiceManager = createVoiceManager;
})();
