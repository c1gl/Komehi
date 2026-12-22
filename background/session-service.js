(() => {
  const { open, exists } = globalThis.BiliDanmaku.background.database;

  async function hasRoom(roomId) {
    if (!/^\d+$/.test(roomId)) throw new Error('无效的直播间号');
    // Opening IndexedDB on a fresh install would create it before confirmation.
    if (!await exists()) return false;
    const database = await open();
    const range = IDBKeyRange.bound([roomId, 0], [roomId, Number.MAX_SAFE_INTEGER]);
    return new Promise((resolve, reject) => {
      const tx = database.transaction('sessions', 'readonly');
      const request = tx.objectStore('sessions').index('byRoomStartedAt').getKey(range);
      tx.oncomplete = () => resolve(request.result !== undefined);
      tx.onabort = () => reject(tx.error || new Error('读取直播间记录失败'));
    });
  }

  function createSession(roomId, startedAt, startSource, anchorName) {
    return {
      id: crypto.randomUUID(),
      roomId,
      anchorName: anchorName || '',
      startedAt,
      startSource,
      endedAt: null,
      status: 'active',
      messageCount: 0,
      uniqueUserCount: 0
    };
  }

  async function getOrCreate(roomId, platformStartedAt, anchorName) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readwrite');
      const sessions = transaction.objectStore('sessions');
      const range = IDBKeyRange.bound([roomId, 0], [roomId, Number.MAX_SAFE_INTEGER]);
      const request = sessions.index('byRoomStartedAt').openCursor(range, 'prev');
      let result;

      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor && cursor.value.status === 'active') {
          if (anchorName && cursor.value.anchorName !== anchorName) {
            cursor.value.anchorName = anchorName;
          }
          if (Number.isFinite(platformStartedAt) && cursor.value.startSource !== 'platform') {
            if (platformStartedAt > cursor.value.startedAt + 90_000) {
              cursor.value.status = 'completed';
              cursor.value.endedAt = platformStartedAt;
              sessions.put(cursor.value);
              result = createSession(roomId, platformStartedAt, 'platform', anchorName);
              sessions.add(result);
              return;
            }

            cursor.value.startedAt = platformStartedAt;
            cursor.value.startSource = 'platform';
            sessions.put(cursor.value);
            result = cursor.value;
            return;
          }

          const startTimeChanged = Number.isFinite(platformStartedAt)
            && Math.abs(cursor.value.startedAt - platformStartedAt) > 90_000;
          if (!startTimeChanged) {
            if (anchorName) sessions.put(cursor.value);
            result = cursor.value;
            return;
          }

          cursor.value.status = 'completed';
          cursor.value.endedAt = platformStartedAt;
          sessions.put(cursor.value);
          result = createSession(roomId, platformStartedAt, 'platform', anchorName);
          sessions.add(result);
          return;
        }
        if (cursor) {
          cursor.continue();
          return;
        }

        result = createSession(
          roomId,
          platformStartedAt || Date.now(),
          Number.isFinite(platformStartedAt) ? 'platform' : 'detected',
          anchorName
        );
        sessions.add(result);
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('创建场次失败'));
    });
  }

  async function endActive(roomId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readwrite');
      const range = IDBKeyRange.bound([roomId, 0], [roomId, Number.MAX_SAFE_INTEGER]);
      const request = transaction.objectStore('sessions')
        .index('byRoomStartedAt')
        .openCursor(range, 'prev');
      let result;
      let latestSession;

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          if (!result) result = latestSession;
          return;
        }
        if (!latestSession) latestSession = cursor.value;
        if (cursor.value.status === 'active') {
          result = cursor.value;
          result.status = 'completed';
          result.endedAt = Date.now();
          transaction.objectStore('sessions').put(result);
          return;
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('结束直播场次失败'));
    });
  }

  function transcriptRange(sessionId) {
    return IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER, []]);
  }

  async function getTranscripts(sessionId) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(['transcripts', 'pickRelations'], 'readonly');
      const request = tx.objectStore('transcripts').getAll(transcriptRange(sessionId));
      const relations = tx.objectStore('pickRelations').index('bySession').getAll(sessionId);
      tx.oncomplete = () => {
        BiliDanmaku.background.picks.project([], request.result, relations.result);
        resolve(request.result);
      };
      tx.onabort = () => reject(tx.error || new Error('读取转写失败'));
    });
  }

  // The voice worker's sessionId identifies a capture, not a live broadcast.
  async function recordTranscript(roomId, { text, timestamp }) {
    if (!text?.trim() || !Number.isFinite(timestamp)) return;
    const database = await open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(['sessions', 'transcripts'], 'readwrite');
      const range = IDBKeyRange.bound([roomId, 0], [roomId, timestamp]);
      let job;
      const request = tx.objectStore('sessions').index('byRoomStartedAt').openCursor(range, 'prev');
      request.onsuccess = () => {
        const session = request.result?.value;
        if (session?.status !== 'active') return;
        const transcript = {
          id: crypto.randomUUID(), sessionId: session.id, timestamp, text: text.trim(), llmStatus: 'pending'
        };
        tx.objectStore('transcripts').add(transcript);
        job = { transcript, roomId, anchorName: session.anchorName };
      };
      tx.oncomplete = () => resolve(job);
      tx.onabort = () => reject(tx.error || new Error('保存转写失败'));
    });
  }

  async function clear(sessionId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['sessions', 'messages', 'users', 'pickRelations', 'transcripts'], 'readwrite');
      BiliDanmaku.background.picks.removeSession(transaction, sessionId);
      transaction.objectStore('transcripts').delete(transcriptRange(sessionId));
      const sessions = transaction.objectStore('sessions');
      const messages = transaction.objectStore('messages');
      const users = transaction.objectStore('users');
      const messageRange = IDBKeyRange.bound(
        [sessionId, 0],
        [sessionId, Number.MAX_SAFE_INTEGER]
      );
      const userRange = IDBKeyRange.bound(
        [sessionId, 0],
        [sessionId, Number.MAX_SAFE_INTEGER]
      );
      const messageCursor = messages.index('bySessionTime').openCursor(messageRange);
      const userCursor = users.index('bySessionLastSpoke').openCursor(userRange);
      const sessionRequest = sessions.get(sessionId);

      messageCursor.onsuccess = () => {
        const cursor = messageCursor.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      userCursor.onsuccess = () => {
        const cursor = userCursor.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      sessionRequest.onsuccess = () => {
        const session = sessionRequest.result;
        if (session) {
          session.messageCount = 0;
          session.uniqueUserCount = 0;
          sessions.put(session);
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('清空场次失败'));
    });
  }

  async function list() {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readonly');
      const sessionsStore = transaction.objectStore('sessions');
      const sessionRequest = sessionsStore.getAll();
      let sessions;

      sessionRequest.onsuccess = () => {
        sessions = sessionRequest.result || [];
      };
      transaction.oncomplete = () => {
        resolve(sessions
          .sort((left, right) => right.startedAt - left.startedAt)
          .map((session) => ({
            ...session,
            messageCount: Number(session.messageCount) || 0,
            uniqueUserCount: Number(session.uniqueUserCount) || 0
          })));
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('读取场次失败'));
    });
  }

  async function remove(sessionId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['sessions', 'messages', 'users', 'pickRelations', 'transcripts'], 'readwrite');
      BiliDanmaku.background.picks.removeSession(transaction, sessionId);
      transaction.objectStore('transcripts').delete(transcriptRange(sessionId));
      const sessions = transaction.objectStore('sessions');
      const messages = transaction.objectStore('messages');
      const users = transaction.objectStore('users');

      sessions.delete(sessionId);

      const messageRange = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
      const messageCursor = messages.index('bySessionTime').openCursor(messageRange);
      messageCursor.onsuccess = () => {
        const cursor = messageCursor.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      const userRange = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
      const userCursor = users.index('bySessionLastSpoke').openCursor(userRange);
      userCursor.onsuccess = () => {
        const cursor = userCursor.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('删除场次失败'));
    });
  }

  function beginRemoval(database, roomId) {
    const stores = ['sessions', 'messages', 'users', 'pickRelations', 'transcripts', 'speaker-profiles'];
    const transaction = database.transaction(stores, 'readwrite');
    const profiles = transaction.objectStore('speaker-profiles');
    if (roomId === undefined) profiles.clear();
    else profiles.delete(roomId);
    return transaction;
  }

  async function removeRoom(roomId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = beginRemoval(database, String(roomId));
      const sessions = transaction.objectStore('sessions');
      const messages = transaction.objectStore('messages');
      const users = transaction.objectStore('users');
      const roomRange = IDBKeyRange.bound([roomId, 0], [roomId, Number.MAX_SAFE_INTEGER]);
      const sessionCursor = sessions.index('byRoomStartedAt').openCursor(roomRange);

      sessionCursor.onsuccess = () => {
        const cursor = sessionCursor.result;
        if (!cursor) return;
        const session = cursor.value;
        cursor.delete();
        BiliDanmaku.background.picks.removeSession(transaction, session.id);
        transaction.objectStore('transcripts').delete(transcriptRange(session.id));

        const messageRange = IDBKeyRange.bound([session.id, 0], [session.id, Number.MAX_SAFE_INTEGER]);
        const messageCursor = messages.index('bySessionTime').openCursor(messageRange);
        messageCursor.onsuccess = () => {
          if (messageCursor.result) {
            messageCursor.result.delete();
            messageCursor.result.continue();
          }
        };

        const userRange = IDBKeyRange.bound([session.id, 0], [session.id, Number.MAX_SAFE_INTEGER]);
        const userCursor = users.index('bySessionLastSpoke').openCursor(userRange);
        userCursor.onsuccess = () => {
          if (userCursor.result) {
            userCursor.result.delete();
            userCursor.result.continue();
          }
        };

        cursor.continue();
      };

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('删除直播间失败'));
    });
  }

  async function removeAll() {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = beginRemoval(database);
      transaction.objectStore('sessions').clear();
      transaction.objectStore('messages').clear();
      transaction.objectStore('pickRelations').clear();
      transaction.objectStore('transcripts').clear();
      transaction.objectStore('users').clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('清空数据库失败'));
    });
  }

  globalThis.BiliDanmaku.background.sessions = {
    hasRoom,
    getOrCreate,
    endActive,
    getTranscripts,
    recordTranscript,
    clear,
    list,
    remove,
    removeRoom,
    removeAll
  };
})();
