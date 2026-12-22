(() => {
  const name = 'komehi';
  let databasePromise;

  async function exists() {
    return (await indexedDB.databases()).some(db => db.name === name);
  }

  function open() {
    if (!databasePromise) {
      databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          const sessions = database.createObjectStore('sessions', { keyPath: 'id' });
          sessions.createIndex('byRoomStartedAt', ['roomId', 'startedAt']);

          const messages = database.createObjectStore('messages', { keyPath: 'id', autoIncrement: true });
          messages.createIndex('bySessionTime', ['sessionId', 'timestamp']);
          messages.createIndex('bySessionUserTime', ['sessionId', 'userId', 'timestamp']);

          const users = database.createObjectStore('users', { keyPath: ['sessionId', 'userId'] });
          users.createIndex('bySessionLastSpoke', ['sessionId', 'lastSpokeAt']);

          const picks = database.createObjectStore('pickRelations', { keyPath: 'id' });
          picks.createIndex('bySession', 'sessionId');
          picks.createIndex('byTranscript', 'transcriptId', { unique: true });

          database.createObjectStore('transcripts', { keyPath: ['sessionId', 'timestamp', 'id'] });
          database.createObjectStore('speaker-profiles', { keyPath: 'roomId' });
        };

        request.onsuccess = () => {
          request.result.onversionchange = () => request.result.close();
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error);
        };
        request.onblocked = () => {
          reject(new Error('数据库升级被其他页面阻止'));
        };
      });
    }

    return databasePromise;
  }

  globalThis.BiliDanmaku.background.database = { open, exists };
})();
