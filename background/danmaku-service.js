(() => {
  const { open } = globalThis.BiliDanmaku.background.database;

  async function record(sessionId, incomingMessage) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['sessions', 'messages', 'users'], 'readwrite');
      const sessions = transaction.objectStore('sessions');
      const messages = transaction.objectStore('messages');
      const users = transaction.objectStore('users');
      const sessionRequest = sessions.get(sessionId);
      let messageId;
      let failure;

      sessionRequest.onsuccess = () => {
        const session = sessionRequest.result;
        if (!session || session.status !== 'active') {
          failure = new Error('场次已结束，无法继续记录');
          transaction.abort();
          return;
        }

        const userRequest = users.get([sessionId, incomingMessage.userId]);
        userRequest.onsuccess = () => {
          const previousUser = userRequest.result;
          const timestamp = Number.isFinite(incomingMessage.timestamp)
            ? incomingMessage.timestamp
            : Date.now();
          const user = {
            sessionId,
            userId: incomingMessage.userId,
            userName: incomingMessage.userName,
            count: (previousUser?.count || 0) + 1,
            lastSpokeAt: timestamp
          };

          const { guardLevel, medalName, medalLevel } = incomingMessage;
          const insert = messages.add({
            sessionId,
            roomId: session.roomId,
            userId: user.userId,
            userName: user.userName,
            guardLevel: [0, 1, 2, 3].includes(guardLevel) ? guardLevel : null,
            medalName: typeof medalName === 'string' ? medalName.trim() || null : null,
            medalLevel: Number.isSafeInteger(medalLevel) && medalLevel >= 0 ? medalLevel : null,
            content: incomingMessage.content,
            textContent: incomingMessage.textContent ?? incomingMessage.content,
            messageType: incomingMessage.messageType || 'text',
            ...(incomingMessage.messageType === 'superChat' ? { scPrice: incomingMessage.scPrice || null } : {}),
            segments: Array.isArray(incomingMessage.segments) ? incomingMessage.segments : [],
            timestamp
          });
          insert.onsuccess = () => { messageId = insert.result; };
          users.put(user);
          session.messageCount += 1;
          if (!previousUser) session.uniqueUserCount += 1;
          sessions.put(session);
        };
        userRequest.onerror = () => {
          failure = userRequest.error;
          transaction.abort();
        };
      };
      sessionRequest.onerror = () => {
        failure = sessionRequest.error;
        transaction.abort();
      };
      transaction.oncomplete = () => resolve({ messageId });
      transaction.onerror = () => reject(failure || transaction.error);
      transaction.onabort = () => reject(failure || transaction.error || new Error('保存弹幕失败'));
    });
  }

  async function getSessionMessages(sessionId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['messages', 'pickRelations'], 'readonly');
      const relations = transaction.objectStore('pickRelations').index('bySession').getAll(sessionId);
      const range = IDBKeyRange.bound(
        [sessionId, 0],
        [sessionId, Number.MAX_SAFE_INTEGER]
      );
      const request = transaction.objectStore('messages')
        .index('bySessionTime')
        .getAll(range);
      let result;

      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => {
        BiliDanmaku.background.picks.project(result, [], relations.result);
        resolve(result);
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function getUserMessages(sessionId, userId) {
    const database = await open();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['messages', 'pickRelations'], 'readonly');
      const relations = transaction.objectStore('pickRelations').index('bySession').getAll(sessionId);
      const range = IDBKeyRange.bound(
        [sessionId, userId, 0],
        [sessionId, userId, Number.MAX_SAFE_INTEGER]
      );
      const request = transaction.objectStore('messages')
        .index('bySessionUserTime')
        .getAll(range);
      let result;

      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => {
        BiliDanmaku.background.picks.project(result, [], relations.result);
        resolve(result);
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function togglePicked(sessionId, messageId) {
    if (!sessionId || !Number.isSafeInteger(messageId)) throw new Error('无效的弹幕记录');
    const db = await open();
    const update = await new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'pickRelations'], 'readwrite');
      const relations = tx.objectStore('pickRelations');
      const previous = relations.get(messageId);
      const messages = tx.objectStore('messages');
      const request = messages.get(messageId);
      let result;
      request.onsuccess = () => {
        const row = request.result;
        if (!row || row.sessionId !== sessionId) return;
        const prior = previous.result;
        const picked = !prior || prior.type === 'manual_reject';
        const adjustedAt = Math.max(Date.now(), (prior?.createdAt || 0) + 1);
        const relation = BiliDanmaku.background.picks.relation(sessionId, messageId, null,
          picked ? 'manual' : 'manual_reject', 'manual', picked ? adjustedAt : null, adjustedAt);
        relations.put(relation);
        result = { sessionId, id: messageId, picked, pickInfo: { ...relation, adjustedAt } };
      };
      tx.oncomplete = () => result ? resolve(result) : reject(new Error('弹幕不存在或场次已变更'));
      tx.onabort = () => reject(tx.error || new Error('保存被捡状态失败'));
    });
    const event = { type: 'manual-pick-changed', update };
    chrome.runtime.sendMessage(event).catch(() => {});
    chrome.tabs.query({ url: 'https://live.bilibili.com/*' }).then(tabs => {
      for (const tab of tabs) chrome.tabs.sendMessage(tab.id, event).catch(() => {});
    }).catch(() => {});
    return update;
  }

  globalThis.BiliDanmaku.background.danmaku = { record, getSessionMessages, getUserMessages, togglePicked };
})();
