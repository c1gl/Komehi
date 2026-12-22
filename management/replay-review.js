(() => {
  function mount(timeline, review, refresh) {
    const box = timeline.querySelector('.replay-review');
    const rerun = timeline.querySelector('.replay-recalculate');
    const status = timeline.querySelector('.replay-analysis-status');
    const { pending, lines } = review;
    const total = pending.length;
    if (!total) return;
    rerun.disabled = true;
    box.hidden = false;
    box.innerHTML = `
      <header class="review-bar">
        <strong class="review-kind"></strong>
        <span class="review-count" aria-live="polite"></span>
        <button data-action="next" title="暂不处理，循环查看剩余项">跳过</button>
        <select aria-label="批量处理差异">
          <option value="">批量处理</option>
          <optgroup label="仅独立转写，不含关联句">
            <option value="old-text">保留原转写</option>
            <option value="new-text">采用新转写</option>
          </optgroup>
          <optgroup label="所有剩余差异">
            <option value="old-all">全部保留原结果</option>
            <option value="new-all">全部采用新结果</option>
          </optgroup>
        </select>
      </header>
      <div class="review-progress"><div></div></div>
      <div class="review-prompt"></div>
      <div class="review-details"></div>
      <footer class="review-choices">
        <button data-action="old"></button>
        <button data-action="new"></button>
      </footer>
      <small>选择后立即保存，离开时未处理项保留原结果</small>`;
    const details = box.querySelector('.review-details');
    const batch = box.querySelector('select');
    // Keep both sides of a disputed match protected even after that match is resolved.
    const linked = new Set();
    for (const item of pending) {
      if (item.kind === 'match') for (const t of item.speech) linked.add(t.id);
    }
    const textOnly = new Set(pending.filter(item => item.kind === 'text' && !linked.has(item.anchor.id)));
    const time = row => new Date(row.timestamp).toTimeString().slice(0, 8);
    let index = 0, saving = false;
    const proposals = new Map(pending.filter(item => item.kind === 'text')
      .map(item => [item.anchor.id, item.edits[0].patch.correctedText]));
    const marked = [];
    function add(parent, tag, className, text = '') {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = text;
      parent.append(node);
      return node;
    }

    function card(parent, preview) {
      const node = add(parent, 'div', preview ? 'review-card proposed' : 'review-card');
      add(node, 'small', 'review-label', preview ? '本次重算' : '当前记录');
      return node;
    }

    function compareText(parent, row, patch) {
      const before = Array.from(row.correctedText || row.text);
      const after = Array.from(patch.correctedText || row.text);
      let start = 0, tail = 0;
      const limit = Math.min(before.length, after.length);
      while (start < limit && before[start] === after[start]) start++;
      while (tail < limit - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
      for (const value of [before, after]) {
        const node = card(parent, value === after);
        const end = value.length - tail;
        node.append(value.slice(0, start).join(''));
        if (start < end) add(node, 'mark', '', value.slice(start, end).join(''));
        node.append(value.slice(end).join(''));
      }
    }

    function reference(parent, value, preview) {
      const node = card(parent, preview);
      const info = value.pickInfo;
      const manual = info?.source === 'manual';
      const verdict = !value.picked ? '未被捡' : manual ? '已被捡'
        : info?.type === 'reply' ? '主播回应' : info?.type === 'read' ? '主播读出' : '已被捡';
      add(node, 'strong', value.picked ? 'picked' : 'unpicked', verdict + (manual ? ' · 手动' : ''));
      if (!value.picked || manual) return;
      const t = lines.get(info?.transcriptId);
      if (!t) return;
      const pendingText = preview && proposals.has(t.id);
      const text = pendingText ? proposals.get(t.id) : t.correctedText;
      add(node, 'small', 'review-time', time(t) + (pendingText ? ' · 转写待确认' : ''));
      add(node, 'div', '', text || t.text).title = '原始转写：' + t.text;
    }
    function mark(id, className) {
      const node = timeline.querySelector('[data-review-id="' + CSS.escape(id) + '"]');
      if (node) {
        node.classList.add(className);
        marked.push(node);
      }
      return node;
    }
    function show() {
      for (const node of marked) node.classList.remove('review-current', 'review-message');
      marked.length = 0;
      const item = pending[index];
      if (!item) {
        box.hidden = true;
        box.replaceChildren();
        box.onclick = null;
        rerun.disabled = false;
        status.textContent = `已处理全部 ${total} 项差异`;
        return;
      }
      const text = item.kind === 'text';
      const count = item.edits.length;
      box.dataset.kind = item.kind;
      box.querySelector('.review-kind').textContent = text ? '转写校对' : '捡弹幕判断';
      box.querySelector('.review-count').textContent = `已处理 ${total - pending.length} / ${total}`;
      box.querySelector('.review-progress div').style.width = (1 - pending.length / total) * 100 + '%';
      box.querySelector('[data-action="next"]').hidden = pending.length < 2;
      batch.hidden = pending.length < 2;
      const group = batch.querySelector('optgroup');
      group.hidden = group.disabled = !textOnly.size || textOnly.size === pending.length;
      group.label = `仅独立转写（${textOnly.size} 项，不含关联句）`;
      box.querySelector('.review-prompt').textContent = text
        ? '主播说了什么？只修改转写文字，不改变被捡标记。'
        : count > 1 ? `哪条弹幕被主播捡了？这 ${count} 条弹幕共用关联转写，需整组选择。`
          : '主播是否读出或回应了这条弹幕？只调整互动标记。';
      box.querySelector('[data-action="old"]').textContent = text ? '保留原转写' : '保留原判断';
      box.querySelector('[data-action="new"]').textContent = text ? '采用新转写' : '采用新判断';
      details.replaceChildren();
      let target;
      for (const { row, patch } of item.edits) {
        const block = add(details, 'div', 'review-block');
        const node = mark((text ? 't' : 'm') + row.id, text ? 'review-current' : 'review-message');
        target ||= node;
        const heading = add(block, node ? 'button' : 'div', 'review-source');
        add(heading, 'span', 'review-meta', time(row) + '  ·  ' + (text ? '原始转写' : row.userName));
        heading.append(text ? row.text : row.content);
        if (node) {
          heading.title = '在时间线中定位';
          heading.onclick = () => node.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
        const pair = add(block, 'div', 'review-pair');
        if (text) compareText(pair, row, patch);
        else {
          reference(pair, row, false);
          reference(pair, patch, true);
        }
      }
      details.scrollTop = 0;
      if (item.anchor.userId == null) {
        const speech = mark('t' + item.anchor.id, 'review-current');
        target ||= speech;
      }
      target?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    box.onclick = event => {
      const action = event.target.dataset.action;
      if (action) choose(action);
    };
    batch.onchange = () => {
      const action = batch.value;
      batch.value = '';
      if (action) choose(action);
    };
    async function choose(action) {
      if (saving) return;
      if (action === 'next') {
        index = (index + 1) % pending.length;
        return show();
      }
      const all = action.endsWith('-all');
      const onlyText = action.endsWith('-text');
      const useNew = action.startsWith('new');
      if (all && !confirm(`对剩余 ${pending.length} 项全部采用${useNew ? '新' : '原'}结果？已处理的选择不变。`)) return;
      if (onlyText && (!textOnly.size || !confirm(`对 ${textOnly.size} 项纯文本纠偏全部采用${useNew ? '新' : '原'}结果？弹幕判断冲突及其关联句的纠偏将保留供逐项处理。`))) return;
      const choices = onlyText ? [...textOnly] : all ? pending.slice() : [pending[index]];
      saving = true;
      box.inert = true;
      status.textContent = '';
      try {
        if (useNew) status.textContent = '正在保存…';
        if (useNew) await BiliDanmaku.replayAnalysisUI.commit(review, choices);
        for (const item of choices) if (item.kind === 'text') proposals.delete(item.anchor.id);
        if (onlyText) {
          let kept = 0, next = 0;
          for (let i = 0; i < pending.length; i++) {
            if (textOnly.has(pending[i])) continue;
            if (i < index) next++;
            pending[kept++] = pending[i];
          }
          pending.length = kept;
          index = next;
        } else {
          pending.splice(all ? 0 : index, choices.length);
        }
        for (const item of choices) textOnly.delete(item);
        if (!timeline.isConnected) return;
        if (index >= pending.length) index = 0;
        status.textContent = useNew ? '已保存新结果' : '已保留原结果';
        if (useNew) refresh(choices, review);
        show();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        saving = false;
        box.inert = false;
      }
    }
    show();
    return show;
  }

  BiliDanmaku.mountReplayReview = mount;
})();
