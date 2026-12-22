(() => {
  const { replayAnalysis, llm } = BiliDanmaku;

  async function loadSnapshot(sessionId) {
    const db = await BiliDanmaku.background.database.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['messages', 'transcripts', 'pickRelations'], 'readonly');
      const chat = tx.objectStore('messages').index('bySessionTime').getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]));
      const picks = tx.objectStore('pickRelations');
      const relations = picks.index('bySession').getAll(sessionId);
      const speech = tx.objectStore('transcripts').getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER, []]));
      tx.onabort = () => reject(tx.error || new Error('读取回放失败'));
      tx.oncomplete = () => {
        BiliDanmaku.background.picks.project(chat.result, speech.result, relations.result);
        resolve({ messages: chat.result, transcripts: speech.result });
      };
    });
  }

  const withoutPunctuation = text => text.replace(/\p{P}/gu, '');

  function textConflict(original, proposed, linked) {
    const before = withoutPunctuation(original), after = withoutPunctuation(proposed);
    if (before === after) return false;
    const a = [...before], b = [...after];
    if (!linked && Math.max(a.length, b.length) < 10) return true;

    // Only explore insertions, deletions and substitutions up to the two-edit limit.
    function within(i, j, remaining) {
      if (Math.abs((a.length - i) - (b.length - j)) > remaining) return false;
      while (i < a.length && j < b.length && a[i] === b[j]) {
        i++;
        j++;
      }
      if (i === a.length || j === b.length) return true;
      if (!remaining) return false;
      return within(i + 1, j + 1, remaining - 1)
        || within(i + 1, j, remaining - 1)
        || within(i, j + 1, remaining - 1);
    }
    return !within(0, 0, 2);
  }

  function compare(data, matches, model, candidateIds) {
    const lines = new Map(data.transcripts.map(t => [t.id, t]));
    const chat = new Map(data.messages.map(m => [m.id, m]));
    const pending = [], proposed = new Map();
    const { relation } = BiliDanmaku.background.picks;
    for (const [id, match] of matches) {
      const t = lines.get(id);
      if (!t) throw new Error('场次已变化，请重新打开回放');
      const m = chat.get(match.matchedId);
      if (m) {
        proposed.set(m.id, relation(m.sessionId, m.id, id, match.matchType, 'replay', t.timestamp));
      }
    }

    const owners = new Map(), changes = new Set();
    for (const m of chat.values()) {
      const before = m.pickInfo;
      if (before?.transcriptId != null) owners.set(before.transcriptId, m);
      if (before?.transcriptId != null && !matches.has(before.transcriptId)) continue;
      if (before?.source === 'manual' && (m.picked || (candidateIds && !candidateIds.has(m.id)))) continue;
      if (!!m.picked !== proposed.has(m.id)) changes.add(m);
    }

    // Keep old sources unless accepting a new pick requires moving an existing
    // owner. Follow that chain in the same transaction to preserve uniqueness.
    const byLine = new Map(), edits = [];
    for (const m of changes) {
      const before = m.pickInfo, after = proposed.get(m.id);
      const owner = after && owners.get(after.transcriptId);
      if (owner) changes.add(owner);
      const edit = { row: m, before, patch: { picked: !!after, pickInfo: after } };
      edits.push(edit);
      for (const id of [before?.transcriptId, after?.transcriptId]) {
        if (id == null) continue;
        if (!byLine.has(id)) byLine.set(id, new Set());
        byLine.get(id).add(edit);
      }
    }
    for (const [id, match] of matches) {
      const t = lines.get(id);
      const correctedText = match.correctedText ?? null;
      if (textConflict(t.correctedText || t.text, correctedText || t.text, byLine.has(id))) {
        pending.push({ kind: 'text', anchor: t, edits: [{ row: t, patch: { correctedText } }] });
      }
    }
    const visited = new Set();
    for (const edit of edits) {
      if (visited.has(edit)) continue;
      const group = new Set([edit]), linked = new Set();
      for (const entry of group) {
        visited.add(entry);
        for (const id of [entry.before?.transcriptId, entry.patch.pickInfo?.transcriptId]) {
          if (id == null) continue;
          if (lines.has(id)) linked.add(lines.get(id));
          for (const other of byLine.get(id)) group.add(other);
        }
      }
      const speech = [...linked].sort((a, b) => a.timestamp - b.timestamp);
      pending.push({ kind: 'match', anchor: speech[0] || edit.row, edits: [...group], speech });
    }
    pending.sort((a, b) => a.anchor.timestamp - b.anchor.timestamp);
    return { pending, lines, chat, model };
  }

  async function commit(review, choices) {
    if (!choices.length) return;
    const db = await BiliDanmaku.background.database.open();
    const edits = [], updates = new Map();
    const now = Date.now();
    for (const choice of choices) {
      if (choice.kind === 'text') {
        const { row, patch } = choice.edits[0];
        updates.set(row, { ...updates.get(row), ...patch });
      } else {
        edits.push(...choice.edits);
        for (const t of choice.speech) {
          updates.set(t, { ...updates.get(t), llmStatus: 'completed', llmMs: null, llmError: null });
        }
      }
    }
    const tx = db.transaction(['pickRelations', 'transcripts', 'messages'], 'readwrite');
    const picks = tx.objectStore('pickRelations'), speech = tx.objectStore('transcripts');
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('保存已中止'));
    });
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stale = () => { throw new Error('记录已变更，本次未保存。请保留原判断或重新打开回放'); };
    try {
      const writes = [];
      await Promise.all([
        ...edits.map(async ({ row, before }) => {
          const [current, message] = await Promise.all([read(picks.get(row.id)), read(tx.objectStore('messages').get(row.id))]);
          if (message?.sessionId !== row.sessionId || current?.type !== before?.type
            || current?.transcriptId !== before?.transcriptId || current?.createdAt !== before?.createdAt) stale();
        }),
        ...Array.from(updates, async ([t, patch]) => {
          const current = await read(speech.get([t.sessionId, t.timestamp, t.id]));
          if (!current || current.text !== t.text || current.correctedText !== t.correctedText
            || current.recalculatedAt !== t.recalculatedAt) stale();
          Object.assign(patch, { replayModel: review.model, recalculatedAt: now });
          writes.push({ ...current, ...patch });
        })
      ]);
      for (const { before } of edits) if (before) picks.delete(before.id);
      for (const { patch } of edits) if (patch.picked) picks.add({ ...patch.pickInfo, createdAt: now });
      for (const record of writes) speech.put(record);
      await done;
    } catch (error) {
      try { tx.abort(); } catch { /* already aborted */ }
      await done.catch(() => {});
      throw error;
    }
    for (const [t, patch] of updates) Object.assign(t, patch);
    for (const { row, patch, before } of edits) {
      const old = review.lines.get(before?.transcriptId);
      if (old) Object.assign(old, { matchedId: null, matchType: 'none' });
      Object.assign(row, patch);
    }
    for (const { row } of edits) {
      if (!row.pickInfo) continue;
      row.pickInfo.createdAt = now;
      Object.assign(review.lines.get(row.pickInfo.transcriptId), { matchedId: row.id, matchType: row.pickInfo.type });
    }
  }

  function attach(timeline, session, snapshot, onSaved) {
    const button = timeline.querySelector('.replay-recalculate');
    const status = timeline.querySelector('.replay-analysis-status');
    const parallel = timeline.querySelector('.replay-parallel select');
    button.disabled = !session?.id;
    button.title = '用原始转写重新纠偏并判断弹幕，始终保留手动标记为已被捡的弹幕';
    if (!snapshot.transcripts.length) {
      status.textContent = '回放缺少转写，点击重算可重新读取数据';
    }
    let controller;
    const cancel = () => controller?.abort();
    button.onclick = async () => {
      if (controller) return cancel();
      controller = new AbortController();
      const { signal } = controller;
      const concurrency = Number(parallel.value);
      parallel.disabled = true;
      button.textContent = '取消重算';
      status.textContent = '准备整场数据…';
      try {
        snapshot = await loadSnapshot(session.id);
        signal.throwIfAborted();
        if (!snapshot.transcripts.length) throw new Error('本场没有转写记录');
        snapshot.transcripts = snapshot.transcripts.filter(t => t.llmStatus !== 'pending' || Date.now() - t.timestamp > 60000);
        if (!snapshot.transcripts.length) throw new Error('转写仍在实时分析中，请稍后重试');
        const config = (await chrome.storage.local.get('voiceAnalysis')).voiceAnalysis;
        if (!config?.base || !config.model) throw new Error('请先在管理页配置 API 和模型');
        const url = llm.endpoint(config.base);
        if (!await chrome.permissions.contains({ origins: [url.protocol + '//' + url.hostname + '/*'] })) {
          throw new Error('请重新保存 API 配置并授权');
        }
        signal.throwIfAborted();
        const batches = replayAnalysis.plan(snapshot.messages, snapshot.transcripts);
        if (!confirm(`使用 ${config.model} 重算已入库的回放？可能产生费用。\n重算过程中请保持管理页打开。`)) {
          status.textContent = '';
          return;
        }
        const matches = await replayAnalysis.run(config, session.anchorName, batches, signal, (done, total, retry) => {
          status.textContent = `已完成 ${done}/${total} 批` + (retry ? ' · ' + retry : '');
        }, concurrency);
        const fresh = await loadSnapshot(session.id);
        signal.throwIfAborted();
        const candidateIds = new Set();
        for (const batch of batches) for (const m of batch.candidates) candidateIds.add(m.id);
        const review = compare(fresh, matches, config.model, candidateIds);
        status.textContent = review.pending.length ? '' : '重算完成，纠偏和弹幕判断均无差异';
        onSaved(fresh, review);
      } catch (error) {
        const reason = signal.aborted ? '已取消' : error.name === 'TimeoutError' ? '请求超时' : error.message;
        status.textContent = reason + '，未替换原结果';
      } finally {
        parallel.disabled = false;
        controller = null;
        button.textContent = 'LLM 重算整场';
      }
    };
    return cancel;
  }

  BiliDanmaku.replayAnalysisUI = { attach, commit };
})();
