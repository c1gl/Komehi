(() => {
  const $ = id => document.querySelector('#analysis-' + id);
  const open = $('open'), dialog = $('dialog'), form = $('form');
  const fields = form.elements, status = form.querySelector('output');
  const select = $('profile'), save = $('save'), apply = $('apply');
  const api = BiliDanmaku.llm;
  const storage = chrome.storage.local;
  const keys = ['voiceAnalysis', 'voiceAnalysisBackups'];
  let profiles = [], activeId, selected, snapshot, initial, dirty, busy;

  function updateLabel(config) {
    open.textContent = 'API配置 · ' + (config?.profileName || config?.model || '配置 API');
    open.title = config?.model ? '当前模型：' + config.model : '配置 API';
  }
  storage.get('voiceAnalysis').then(data => updateLabel(data.voiceAnalysis));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.voiceAnalysis) updateLabel(changes.voiceAnalysis.newValue);
  });

  function readProfiles(data) {
    snapshot = data;
    const current = data.voiceAnalysis;
    activeId = current?.profileId || null;
    const backups = data.voiceAnalysisBackups || [];
    profiles = activeId ? [current, ...backups] : backups;
  }

  function edit(profile, copy = false) {
    selected = copy ? null : profile?.profileId || null;
    initial = profile || {};
    select.replaceChildren();
    if (!selected) select.add(new Option('新配置', ''));
    for (const p of profiles) {
      select.add(new Option((p.profileId === activeId ? '使用中 · ' : '') + p.profileName, p.profileId));
    }
    select.value = selected || '';
    fields.profileName.value = copy ? initial.profileName.slice(0, 55) + ' 副本' : initial.profileName || '';
    fields.base.value = initial.base || '';
    fields.model.value = initial.model || '';
    fields.disableThinking.checked = initial.disableThinking !== false;
    fields.key.value = initial.key || '';
    $('delete').disabled = $('copy').disabled = !selected;
    save.hidden = !!selected && selected === activeId;
    dirty = copy;
    updateAction();
    status.textContent = '';
  }

  function updateAction() {
    apply.textContent = selected && selected === activeId ? '保存设置' : selected && !dirty ? '应用配置' : '保存并应用';
  }
  function discard() {
    return !dirty || confirm('放弃尚未保存的修改？');
  }
  form.oninput = event => {
    if (event.target !== select) {
      dirty = true;
      updateAction();
    }
  };
  open.onclick = async () => {
    readProfiles(await storage.get(keys));
    edit(profiles[0]);
    dialog.showModal();
  };
  select.onchange = () => {
    if (!discard()) { select.value = selected || ''; return; }
    edit(profiles.find(p => p.profileId === select.value));
  };
  $('new').onclick = () => { if (discard()) edit(null); };
  $('copy').onclick = () => { if (discard()) edit(initial, true); };
  $('close').onclick = () => { if (discard()) dialog.close(); };
  dialog.oncancel = event => { if (busy || !discard()) event.preventDefault(); };
  dialog.onclose = () => {
    fields.key.value = '';
    profiles = [];
    initial = snapshot = null;
  };

  async function persist(list, id) {
    await storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    await navigator.locks.request('voice-analysis-profiles', async () => {
      const latest = await storage.get(keys);
      if (keys.some(key => JSON.stringify(latest[key]) !== JSON.stringify(snapshot[key]))) {
        throw new Error('其他页面已修改配置，请关闭此窗口后重新打开');
      }
      const current = list.find(p => p.profileId === id);
      const changes = { voiceAnalysisBackups: list.filter(p => p.profileId !== id) };
      if (id !== activeId || (id && selected === activeId)) changes.voiceAnalysis = current || {};
      if (activeId && !id) {
        for (const key of await storage.getKeys()) {
          if (key.startsWith('voiceAnalysisEnabled:')) changes[key] = false;
        }
      }
      await storage.set(changes);
      readProfiles(await storage.get(keys));
    });
  }

  async function run(action) {
    if (busy) return;
    if (action !== 'delete' && !form.reportValidity()) return;
    busy = true;
    form.inert = true;
    try {
      if (action === 'delete') {
        const isActive = selected === activeId;
        if (!selected || !confirm('删除配置“' + initial.profileName + '”？' +
          (isActive ? '这会关闭所有直播间的 LLM。若要保留开关，请先应用其他配置。' : ''))) return;
        await persist(profiles.filter(p => p.profileId !== selected), isActive ? null : activeId);
        edit(profiles[0]);
        status.textContent = isActive ? '已删除当前配置并关闭各房间 LLM' : '已删除配置';
        return;
      }
      const model = fields.model.value.trim();
      const config = {
        profileId: selected || crypto.randomUUID(),
        profileName: fields.profileName.value.trim() || model,
        disableThinking: fields.disableThinking.checked, base: fields.base.value.trim(),
        key: fields.key.value.trim(), model
      };
      const url = api.endpoint(config.base);
      if (initial.key && config.key === initial.key && api.endpoint(initial.base).origin !== url.origin) {
        throw new Error('更换服务地址时请同时更换或清除旧密钥');
      }
      if (!model) throw new Error('请填写模型名称');
      if (action !== 'test' && profiles.some(p => p.profileId !== selected && p.profileName === config.profileName)) {
        throw new Error('配置名称已存在，请修改名称');
      }
      const origins = [url.protocol + '//' + url.hostname + '/*'];
      if (!await chrome.permissions.request({ origins })) throw new Error('未获得所选 API 的访问权限');
      if (action === 'test') {
        status.textContent = '正在测试模型和返回格式…';
        const start = performance.now();
        await api.analyze(config, '测试主播', { timestamp: 0, text: '大家好' }, [], [], AbortSignal.timeout(8000));
        status.textContent = '连接成功，完整响应 ' + Math.round(performance.now() - start) + ' ms';
        return;
      }
      const list = profiles.filter(p => p.profileId !== selected);
      list.push(config);
      await persist(list, action === 'apply' ? config.profileId : activeId);
      edit(profiles.find(p => p.profileId === config.profileId));
      status.textContent = action === 'apply' ? '已应用：' + config.profileName : '已保存，当前使用的配置未改变';
    } catch (error) {
      status.textContent = error.name === 'TimeoutError' ? '请求超过 8 秒' : error.message;
    } finally {
      busy = false;
      form.inert = false;
    }
  }

  form.onsubmit = event => { event.preventDefault(); return run('apply'); };
  $('test').onclick = () => run('test');
  save.onclick = () => run('save');
  $('delete').onclick = () => run('delete');
})();
