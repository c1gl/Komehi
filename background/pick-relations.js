(() => {
  const app = globalThis.BiliDanmaku ??= {};
  const background = app.background ??= {};
  // Message keys are global and stable. Reuse the key when replacing a decision.
  function relation(sessionId, messageId, transcriptId, type, source, pickedAt, createdAt = Date.now()) {
    return { id: messageId, sessionId, messageId, transcriptId, type, source, pickedAt, createdAt };
  }

  function project(messages, transcripts, relations) {
    const byMessage = new Map(), byTranscript = new Map();
    for (const r of relations) {
      byMessage.set(r.messageId, r);
      if (r.transcriptId != null) byTranscript.set(r.transcriptId, r);
    }
    for (const m of messages) {
      const r = byMessage.get(m.id);
      m.picked = !!r && r.type !== 'manual_reject';
      if (r) m.pickInfo = r.source === 'manual' ? { ...r, adjustedAt: r.createdAt } : r;
      else delete m.pickInfo;
    }
    for (const t of transcripts) {
      const r = byTranscript.get(t.id);
      t.matchedId = r?.messageId ?? null;
      t.matchType = r?.type ?? 'none';
    }
  }

  function removeSession(tx, sessionId) {
    const request = tx.objectStore('pickRelations').index('bySession').openCursor(sessionId);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) { cursor.delete(); cursor.continue(); }
    };
  }

  background.picks = { relation, project, removeSession };
})();
