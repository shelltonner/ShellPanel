(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const clone = data => JSON.parse(JSON.stringify(data));
  const demo = location.protocol === 'file:';
  const token = location.hash.slice(1);
  const sheet = $('sheet');
  const boxes = ['sensorForm', 'guideBox', 'supportBox', 'confirmBox', 'pairBox', 'voiceBox', 'sourceBox'];
  const fields = ['presets', 'revision', 'voice', 'hotkey', 'device', 'aliases', 'fanMax', 'netMax', 'talkMode', 'modeHotkey'];

  function settings(state) {
    return clone(Object.fromEntries(fields.map(key => [key, state[key]])));
  }

  // Only the standalone file uses simulated readings. Saving there lasts for this tab.
  function simulation() {
    const rows = [
      ['TDIMMTS1', '内存 1', '°C', 42, 2], ['TDIMMTS2', '内存 2', '°C', 44, 2],
      ['THDD1', '硬盘 1', '°C', 39, 3], ['THDD2', '硬盘 2', '°C', 37, 2],
      ['TCPU', 'CPU 温度', '°C', 58, 13], ['FCPU', 'CPU 风扇', 'RPM', 1260, 460],
      ['SCPUUTI', 'CPU 占用', '%', 32, 23], ['SGPU1UTI', 'GPU 1 占用', '%', 64, 29],
      ['SMEMUTI', '内存占用', '%', 49, 6], ['SVMEMUSAGE', '显存占用', '%', 34, 9],
      ['TGPU1', 'GPU 1 温度', '°C', 63, 8], ['DGPU1', 'GPU 1 风扇', '%', 39, 16],
      ['SRTSSFPS', '游戏帧率', 'FPS', 137, 26], ['SNIC1ULRATE', '网卡 1 上传', 'MB/s', 2, 1.9],
      ['SNIC1DLRATE', '网卡 1 下载', 'MB/s', 12, 11], ['PCPUPKG', 'CPU 封装功耗', 'W', 86, 46],
      ['SVREFRATE', '屏幕刷新率', 'Hz', 165, 0], ['FGPU1', 'GPU 1 风扇', 'RPM', 1560, 340]
    ];
    const defaults = [['TDIMMTS1'], ['TDIMMTS2'], ['THDD1'], ['THDD2'], ['TCPU','FCPU'],
      ['SCPUUTI','SGPU1UTI'], ['SMEMUTI','SVMEMUSAGE'], ['TGPU1','DGPU1'], ['SRTSSFPS'],
      ['SNIC1ULRATE','SNIC1DLRATE']];
    const games = clone(defaults);
    [games[4], games[8]] = [games[8], games[4]];
    games[5] = ['TCPU', 'TGPU1'];
    const cooling = clone(defaults);
    cooling[5] = ['THDD1', 'THDD2'];
    cooling[6] = ['TDIMMTS1', 'TDIMMTS2'];
    cooling[8] = ['TCPU', 'TGPU1'];
    cooling[9] = ['FCPU', 'FGPU1'];
    let saved = {
      presets: [{name:'1', slots:defaults}, {name:'2', slots:games}, {name:'3', slots:cooling}],
      aliases:{}, fanMax:{FCPU:2100}, netMax:{}, talkMode:'hold', modeHotkey:'',
      revision:1, hotkey:'F8', voice:false, device:''
    };
    return {
      save(next) {
        saved = clone(next);
        saved.revision++;
      },
      state(at) {
        const sensors = rows.map(([id, label, unit, base, spread], index) => {
          const t = at / 1000 + index * 29;
          const wave = .53 * Math.sin(t * .27) + .22 * Math.sin(t * .61)
                     + .12 * Math.sin(t * 1.6) + .13 * Math.sin(t * .08);
          const value = Number((base + spread * wave).toFixed(unit === 'MB/s' ? 2 : 0));
          if (unit === 'RPM') {
            const fan = {id, label, unit:'%', rpm:value, needsMax:true, value:null};
            return project(fan, {}, saved.fanMax);
          }
          return {id, label, unit, value};
        });
        return {...saved, sensors, at, defaults, online:true, paired:false, connected:false,
          mic:saved.voice ? 'ready' : 'off', level:0, devices:['CABLE Input (VB-Audio Virtual Cable)', '演示声卡 · 回环通道'], addresses:[]};
      }
    };
  }

  const mock = demo ? simulation() : null;
  let live, draft, active = 0, slot = 4;
  let editor, sourceSignature, toastTimer, conflict = false, disconnected = false;
  let saving = false, generation = 0, theme = 0;
  let originalSlots = new Map();
  let editingSensor = '';
  let saveError = '';
  const slotButtons = [];

  function toast(message) {
    clearTimeout(toastTimer);
    $('toast').textContent = message;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2800);
  }

  function banner(message, action, handler) {
    const node = $('error');
    node.textContent = message;
    node.hidden = !message;
    if (action) {
      const button = document.createElement('button');
      button.textContent = action;
      button.onclick = handler;
      node.append(button);
    }
  }

  function modalError(message) {
    $('modalError').textContent = message;
    $('modalError').hidden = !message;
  }

  function openBox(id, title) {
    for (const name of boxes) $(name).hidden = id !== name;
    $('sheetTitle').textContent = title;
    sheet.classList.toggle('guide', id === 'guideBox');
    modalError('');
    if (!sheet.open) sheet.showModal();
  }
  document.querySelectorAll('[data-close]').forEach(button => {
    button.onclick = () => sheet.close();
  });

  function confirmAction(message, label, action) {
    $('confirmText').textContent = message;
    $('confirmAction').textContent = label;
    $('confirmAction').onclick = () => {
      sheet.close();
      action();
    };
    openBox('confirmBox', label);
  }

  async function api(path, data) {
    if (demo || !token || location.hostname !== '127.0.0.1') {
      throw new Error('请从电脑上的 ShellPanel 重新打开编辑器。');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    try {
      const options = {
        signal:controller.signal, cache:'no-store', redirect:'error', credentials:'omit',
        keepalive:path === 'cancel' || path === 'hotkey-release',
        headers:{'X-SP':token}
      };
      if (data !== undefined) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(data);
      }
      const response = await fetch('/api/' + path, options);
      const result = await response.json();
      if (!response.ok) {
        const error = new Error(result.error || '操作失败，请重试。');
        error.status = response.status;
        throw error;
      }
      return result;
    } catch (error) {
      if (error.status) throw error;
      throw new Error('电脑端暂时没有响应，请检查 ShellPanel 是否正在运行。');
    } finally { clearTimeout(timer); }
  }

  function current() { return draft.presets[active]; }
  function changed() {
    return !!draft && fields.some(key => JSON.stringify(draft[key]) !== JSON.stringify(live[key]));
  }
  function reflectChanges() {
    const dirty = changed();
    $('dirty').hidden = !dirty;
    $('discard').disabled = !dirty || saving;
    $('saveAll').disabled = !dirty || saving || conflict || disconnected;
    $('saveAll').title = demo ? '仅保存到本次演示' : '保存布局、显示名称、风扇标定、网速上限和麦克风设置，刷新已配对的手机';
  }

  function resetDraft() {
    draft = settings(live);
    originalSlots = new Map(draft.presets.map(preset => [preset, clone(preset.slots)]));
    active = Math.min(active, draft.presets.length - 1);
    conflict = false;
    saveError = '';
    banner('');
    render();
  }

  // The same sensor shares its label and maximum across all presets.
  // Project the draft without mutating the sensor catalog.
  function isNetworkRate(sensor) {
    return sensor?.unit === 'MB/s' && /^SNIC[A-Z0-9_.:-]*RATE$/.test(sensor.id);
  }

  function project(sensor, aliases, fanMax, netMax = {}) {
    const id = sensor.id;
    const label = Object.hasOwn(aliases, id) ? aliases[id] : sensor.label || id;
    if (isNetworkRate(sensor)) {
      const rate = {...sensor, label};
      if (netMax[id] > 0) rate.maxRate = netMax[id];
      else delete rate.maxRate;
      return rate;
    }
    if (!sensor.needsMax || sensor.nativePercent) return {...sensor, label};
    const max = fanMax[id];
    const value = Number.isFinite(sensor.rpm) && Number.isInteger(max) && max > 0
      ? Math.min(100, Math.max(0, Math.round(1000 * sensor.rpm / max) / 10)) : null;
    return {...sensor, label, unit:'%', value};
  }
  const projected = (state, config) => state.sensors.map(sensor => project(sensor, config.aliases, config.fanMax, config.netMax));

  function micState() {
    if (!live.voice) return 'off';
    if (disconnected || (!demo && !live.connected) || live.mic === 'off') return 'disconnected';
    return live.mic;
  }

  function draw() {
    const mic = micState();
    const status = {at:live.at, online:live.online && !disconnected, mic, theme, level:live.level || 0};
    const draftMic = !draft.voice ? 'off' : live.voice ? mic : 'disconnected';
    editor.update(current(), projected(live, draft), {...status, mic:draftMic});
  }

  function render() {
    const tabs = draft.presets.map((item, index) => {
      const button = document.createElement('button');
      button.textContent = String(index + 1);
      button.setAttribute('aria-label', '预设 ' + (index + 1));
      button.setAttribute('aria-pressed', String(active === index));
      button.onclick = () => {
        active = index;
        render();
        $('pages').children[index].focus();
      };
      return button;
    });
    $('pages').replaceChildren(...tabs);
    $('create').disabled = tabs.length >= 10;
    $('create').title = tabs.length > 10 ? '保留旧版预设，少于 10 套后可以新增'
      : tabs.length === 10 ? '已达到 10 套上限' : '复制当前预设';
    $('remove').disabled = tabs.length === 1;
    renderSlot();
    reflectChanges();
    draw();
  }

  function selectSlot(index) {
    slot = index;
    renderSlot();
  }

  function buildPicker() {
    for (let i = 0; i < 10; i++) {
      const button = document.createElement('button');
      button.textContent = String(i < 4 ? i + 1 : i - 3);
      button.setAttribute('aria-label', (i < 4 ? '顶部读数 ' : '曲线图 ') + button.textContent);
      button.onclick = () => selectSlot(i);
      $(i < 4 ? 'readouts' : 'charts').append(button);
      slotButtons.push(button);
    }
  }

  function populate(select, selected, exclude) {
    const options = [new Option('不显示', '')];
    const seen = new Set();
    const repeated = new Set();
    const sensors = projected(live, draft);
    for (const {label} of sensors) {
      if (seen.has(label)) repeated.add(label);
      seen.add(label);
    }
    for (const sensor of sensors) {
      if (sensor.id === exclude) continue;
      const suffix = sensor.unit ? ' · ' + sensor.unit : '';
      const name = sensor.label || sensor.id;
      const detail = repeated.has(name) ? ' · ' + sensor.id : '';
      const prompt = sensor.needsMax && !sensor.nativePercent && !draft.fanMax[sensor.id] ? ' · 待标定' : '';
      const option = new Option(name + suffix + detail + prompt, sensor.id);
      option.title = sensor.id;
      options.push(option);
    }
    if (selected && !options.some(item => item.value === selected)) {
      options.push(new Option(selected + ' · 暂无读数', selected));
    }
    select.replaceChildren(...options);
    select.value = selected || '';
  }

  function reading(sensor) {
    if (!sensor || !Number.isFinite(sensor.value) || disconnected || !live.online) return '—';
    return sensor.value.toLocaleString('zh-CN', {maximumFractionDigits:2}) + (sensor.unit ? ' ' + sensor.unit : '');
  }

  function readings() {
    const lines = current().slots[slot];
    const selected = lines.map(id => live.sensors.find(sensor => sensor.id === id));
    ['first','second'].forEach((key, i) => {
      const sensor = selected[i];
      const configure = $(key + 'Edit');
      const calibration = sensor && sensor.needsMax && !sensor.nativePercent;
      const pending = calibration && !draft.fanMax[sensor.id];
      configure.disabled = !lines[i];
      configure.title = calibration ? '设置显示名称与额定最高转速'
        : isNetworkRate(sensor) ? '设置显示名称与曲线上限' : '设置显示名称';
      configure.setAttribute('aria-label', configure.title + (lines[i] ? ' · ' + lines[i] : ''));
      configure.classList.toggle('pending', !!pending);
      $(key + 'Value').textContent = pending ? '待标定' : lines[i]
        ? reading(sensor && project(sensor, draft.aliases, draft.fanMax)) : '';
    });
    let hint = '每格可选一项读数，预设之间独立保存。';
    if (slot >= 4) {
      hint = !lines.length ? '选择监控项目后，这里会显示实时曲线。'
        : lines.length === 1 ? '只显示一条曲线。可再选一项进行对比。'
        : selected[0] && selected[1] && selected[0].unit !== selected[1].unit
          ? '两条曲线按各自单位缩放。交点仅表示图上位置相同。' : '';
      if (selected.some(isNetworkRate)) hint = '点铅笔可分别设置上传和下载的曲线上限。';
    }
    if (selected.some(sensor => sensor && sensor.needsMax && !sensor.nativePercent && !draft.fanMax[sensor.id])) {
      hint = '点亮色铅笔，填写风扇额定最高转速后显示百分比。';
    }
    $('scale').textContent = hint;
  }

  function renderSlot() {
    const lines = current().slots[slot];
    slotButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === slot)));
    editor.select(slot);
    $('firstLabel').textContent = slot < 4 ? '监控项目' : '第一条曲线';
    $('secondBox').hidden = slot < 4;
    populate($('first'), lines[0], lines[1]);
    populate($('second'), lines[1], lines[0]);
    $('second').disabled = !lines[0];
    $('resetSlot').disabled = JSON.stringify(lines) === JSON.stringify(originalSlots.get(current())[slot]);
    readings();
  }

  function assign(lines) {
    current().slots[slot] = lines;
    renderSlot();
    reflectChanges();
    draw();
  }
  $('first').onchange = () => {
    const first = $('first').value;
    const other = current().slots[slot][1];
    assign([first, other].filter(Boolean));
    if (!first && other) toast('第二条曲线已移到第一条');
  };
  $('second').onchange = () => assign([$('first').value, $('second').value].filter(Boolean));
  $('resetSlot').onclick = () => assign(clone(originalSlots.get(current())[slot]));
  $('discard').onclick = () => {
    resetDraft();
    toast('已恢复上次保存的设置');
  };

  function editSensor(index) {
    editingSensor = current().slots[slot][index];
    if (!editingSensor) return;
    const sensor = live.sensors.find(s => s.id === editingSensor);
    const label = sensor?.label || editingSensor;
    $('originalName').textContent = label + ' · ' + editingSensor;
    $('alias').value = draft.aliases[editingSensor] || '';
    $('alias').placeholder = label;
    $('fanBox').hidden = !sensor?.needsMax && !draft.fanMax[editingSensor];
    $('fanMax').value = draft.fanMax[editingSensor] || '';
    $('netBox').hidden = !isNetworkRate(sensor) && !draft.netMax[editingSensor];
    $('netMax').value = draft.netMax[editingSensor] || '';
    $('fanHelp').textContent = sensor?.nativePercent
      ? '当前优先读取硬件百分比。硬件未提供百分比时才会用此值换算。'
      : '按风扇型号查找最高转速。填写 1 至 100000 的整数，留空取消标定。';
    openBox('sensorForm', !$('netBox').hidden ? '网速名称与上限'
      : $('fanBox').hidden ? '监控项目名称' : '风扇名称与标定');
    sample();
    if (!$('netBox').hidden) $('netMax').select();
    else ($('fanBox').hidden || $('fanMax').value ? $('alias') : $('fanMax')).select();
  }

  function sample() {
    const id = editingSensor;
    const sensor = live.sensors.find(s => s.id === id);
    const alias = $('alias').value.trim();
    const max = $('fanMax').value.trim();
    $('sampleLabel').textContent = alias || sensor?.label || id;
    const limit = /^\d+$/.test(max) && Number(max) <= 100000 ? Number(max) : 0;
    $('sampleValue').textContent = reading(sensor && project(sensor, {}, {[id]:limit}));
  }

  $('firstEdit').onclick = () => editSensor(0);
  $('secondEdit').onclick = () => editSensor(1);
  $('alias').oninput = $('fanMax').oninput = $('netMax').oninput = () => { modalError(''); sample(); };
  $('sensorForm').onsubmit = event => {
    event.preventDefault();
    const id = editingSensor;
    const alias = $('alias').value.trim();
    const max = $('fanMax').value.trim();
    if (!/^[A-Z0-9_.:-]{1,64}$/.test(id)) {
      modalError('监控项目编号无效，请重新选择。');
      return;
    }
    if (alias.length > 20 || /[<>\p{Cc}\p{Cf}]/u.test($('alias').value)) {
      modalError('名称最多 20 个字符，不能包含尖括号或控制字符。');
      $('alias').focus();
      return;
    }
    if (max && (!/^\d+$/.test(max) || Number(max) < 1 || Number(max) > 100000)) {
      modalError('最高转速须为 1 至 100000 的整数。');
      $('fanMax').focus();
      return;
    }
    const rate = $('netBox').hidden ? '' : $('netMax').value.trim();
    if (rate && (!/^(?:\d+\.?\d*|\.\d+)$/.test(rate) || Number(rate) <= 0 || Number(rate) > 1000000)) {
      modalError('曲线上限须为大于 0 且不超过 1000000 的数，留空可恢复自动缩放。');
      $('netMax').focus();
      return;
    }
    if ((rate && !Object.hasOwn(draft.netMax, id) && Object.keys(draft.netMax).length >= 512) ||
        (alias && !Object.hasOwn(draft.aliases, id) && Object.keys(draft.aliases).length >= 512) ||
        (max && !Object.hasOwn(draft.fanMax, id) && Object.keys(draft.fanMax).length >= 512)) {
      modalError('名称、网速上限或风扇标定已达 512 项，请先清除不用的设置。');
      return;
    }
    if (rate) draft.netMax[id] = Number(rate);
    else delete draft.netMax[id];
    if (alias) draft.aliases[id] = alias;
    else delete draft.aliases[id];
    if (max) draft.fanMax[id] = Number(max);
    else delete draft.fanMax[id];
    sheet.close();
    renderSlot();
    reflectChanges();
    draw();
  };

  $('create').onclick = () => {
    if (draft.presets.length >= 10) return;
    // Preserve pre-upgrade names as stable keys. Only the order is shown on screen.
    const used = new Set(draft.presets.map(item => item.name));
    let number = 1;
    while (used.has(String(number))) number++;
    const item = {name:String(number), slots:clone(current().slots)};
    originalSlots.set(item, clone(item.slots));
    active = draft.presets.push(item) - 1;
    render();
    $('pages').children[active].focus();
  };
  $('remove').onclick = () => {
    if (draft.presets.length < 2) return;
    confirmAction('要从草稿中删除预设 ' + (active + 1) + ' 吗？保存前可以点「取消」恢复所有修改。', '删除预设', () => {
      originalSlots.delete(current());
      draft.presets.splice(active, 1);
      active = Math.min(active, draft.presets.length - 1);
      render();
    });
  };

  const phoneLabels = new Map([
    ['normal', '普通模式 · 前台'],
    ['dedicated', '专用副屏 · 前台'],
    ['background', '普通模式 · 后台已停麦'],
    ['standby', '专用副屏 · 息屏待机'],
    ['locked', '锁屏只读']
  ]);
  function connectedPhone() {
    const mode = phoneLabels.get(live.phoneView);
    return mode ? '手机已连接 · ' + mode : '手机已连接';
  }

  function statusLine() {
    $('sourceDot').className = 'dot' + (demo ? ' sim' : live.online && !disconnected ? ' on' : '');
    $('sourceLabel').textContent = demo ? 'AIDA64 模拟数据'
      : disconnected ? '数据源已断开' : live.online ? 'AIDA64 已连接' : '等待 AIDA64';
    $('pairLabel').textContent = live.paired ? '管理手机' : '配对手机';
    const mic = micState();
    $('micStatus').textContent = {off:'麦克风已关', ready:'麦克风待命', muted:'麦克风静音',
      disconnected:'麦克风未连接', live:'正在传音'}[mic] || '麦克风未连接';
    $('openVoice').dataset.mic = mic;
    $('phoneDot').className = 'dot' + (!disconnected && live.connected ? ' on' : '');
    $('sync').textContent = disconnected ? '正在重连电脑…'
      : live.connected ? connectedPhone() : live.paired ? '手机离线' : '尚未配对手机';
    $('openPair').disabled = disconnected || saving;
    $('openVoice').disabled = disconnected || saving;
  }

  function catalogSignature(state) {
    return JSON.stringify(state.sensors.map(sensor => [sensor.id, sensor.label, sensor.unit, sensor.needsMax, sensor.nativePercent]));
  }

  function accept(state, force = false) {
    state.aliases ??= {};
    state.fanMax ??= {};
    state.netMax ??= {};
    state.talkMode ||= 'hold';
    state.modeHotkey ??= '';
    // A global mode shortcut can update the saved mode while a different preset is being edited.
    if (!force && live && state.revision !== live.revision && draft.revision === live.revision &&
        state.talkMode !== live.talkMode && fields.every(key => key === 'revision' || key === 'talkMode' ||
          JSON.stringify(live[key]) === JSON.stringify(state[key]))) {
      const followMode = draft.talkMode === live.talkMode;
      if (followMode && sheet.open && !$('voiceBox').hidden && $('talkMode').value === live.talkMode) {
        $('talkMode').value = state.talkMode;
      }
      if (followMode) draft.talkMode = state.talkMode;
      draft.revision = state.revision;
      toast('SP 已切换为' + (state.talkMode === 'toggle' ? '点按说话' : '按住说话'));
    }
    const replace = force || !live || (!changed() && !(sheet.open && (!$('sensorForm').hidden || !$('voiceBox').hidden)) &&
      (state.revision !== draft.revision || (state.revision === 0 && JSON.stringify(state.presets) !== JSON.stringify(draft.presets))));
    live = state;
    disconnected = false;
    if (replace) {
      $('loading').hidden = true;
      $('workspace').hidden = false;
      resetDraft();
    } else {
      conflict = state.revision !== draft.revision;
      if (conflict) {
        banner('另一窗口已保存更改。当前草稿仍可预览。', '载入最新设置', reloadConflict);
      } else banner(saveError);
      const nextSignature = catalogSignature(live);
      if (nextSignature !== sourceSignature) renderSlot();
      else readings();
      reflectChanges();
      draw();
    }
    sourceSignature = catalogSignature(live);
    statusLine();
    if (sheet.open && !$('sensorForm').hidden) sample();
    if (sheet.open && !$('pairBox').hidden) refreshPair();
    if (sheet.open && !$('voiceBox').hidden) updateVoiceDevices();
  }

  function markOffline(error) {
    disconnected = true;
    banner(error.message);
    if (live) {
      statusLine();
      reflectChanges();
      readings();
      draw();
    } else $('loading').textContent = '正在尝试重新连接…';
    if (sheet.open && !$('voiceBox').hidden) updateVoiceDevices();
    if (sheet.open && !$('pairBox').hidden) {
      cancelOffer();
      $('pairHint').textContent = '正在重新连接电脑端…';
      modalError('连接已断开。请关闭窗口，连接恢复后重新配对。');
      $('pairAction').disabled = true;
    }
  }

  // Ignore state requests started before a mutation, including delayed replies.
  async function poll() {
    const tick = generation;
    try {
      if (!saving) {
        const result = demo ? mock.state(Date.now()) : await api('state');
        if (tick === generation) accept(result);
      }
    } catch (error) {
      if (tick === generation) markOffline(error);
    } finally {
      setTimeout(poll, 1000);
    }
  }

  $('saveAll').onclick = async () => {
    if (saving || disconnected || conflict || !changed()) return;
    generation++;
    saving = true;
    saveError = '';
    $('workspace').inert = true;
    reflectChanges();
    $('openVoice').disabled = $('openPair').disabled = true;
    try {
      if (demo) mock.save(draft);
      const next = demo ? mock.state(Date.now()) : await api('save', draft);
      accept(next, true);
      toast(demo ? '演示预设已保存' : next.connected ? '已保存，手机正在同步' : '已保存到电脑');
    } catch (error) {
      if (error.status === 409) {
        conflict = true;
        banner(error.message, '载入最新设置', reloadConflict);
      } else {
        saveError = error.message;
        banner(saveError);
      }
    } finally {
      saving = false;
      $('workspace').inert = false;
      reflectChanges();
      statusLine();
    }
  };

  function reloadConflict() {
    confirmAction('载入电脑上的最新设置会丢弃当前草稿。继续吗？', '载入最新设置', async () => {
      try { accept(await api('state'), true); }
      catch (error) { markOffline(error); }
    });
  }

  $('openGuide').onclick = () => openBox('guideBox', '使用手册');
  $('openSupport').onclick = () => {
    const address = document.querySelector('meta[name="shellpanel-support"]').content.trim();
    // Only a maintainer-configured HTTPS page can be opened, and only after a second click.
    if (/^https:\/\//i.test(address) && URL.canParse?.(address)) {
      const url = new URL(address);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        $('supportLink').href = url.href;
        $('supportLink').hidden = false;
        $('supportHint').textContent = '点击下方链接后，在新页面核对收款方和金额。';
      }
    }
    openBox('supportBox', '捐赠与支持');
  };
  $('openSource').onclick = () => {
    $('sourceHint').textContent = demo ? '这里用模拟读数演示。实际使用时，请在 Windows 上运行 ShellPanel。'
      : live && live.online ? '共享已开启，正在自动读取 AIDA64。' : '请确认 AIDA64 正在运行，并检查共享设置。';
    openBox('sourceBox', 'AIDA64 硬件监控');
  };

  function keyControls(select, mods, preview, button, hint) {
    return {select:$(select), mods:[...$(mods).querySelectorAll('button')],
      preview:$(preview), button:$(button), hint:$(hint)};
  }
  const talkKeys = keyControls('hotkey','hotkeyMods','hotkeyValue','captureHotkey','hotkeyHint');
  const modeKeys = keyControls('modeHotkey','modeMods','modeValue','captureMode','modeHint');
  const shortcuts = [talkKeys, modeKeys];
  const labels = {
    Space:'空格', Enter:'回车', Backspace:'退格', PageUp:'Page Up', PageDown:'Page Down',
    Left:'←', Right:'→', Up:'↑', Down:'↓', CapsLock:'Caps Lock', ScrollLock:'Scroll Lock',
    NumLock:'Num Lock', NumAdd:'小键盘 +', NumSubtract:'小键盘 −', NumMultiply:'小键盘 ×',
    NumDivide:'小键盘 ÷', NumDecimal:'小键盘 .', Minus:'-', Equal:'=', BracketLeft:'[',
    BracketRight:']', Backslash:'\\', Semicolon:';', Quote:"'", Comma:',', Period:'.', Slash:'/', Backquote:'\x60'
  };

  function buildHotkeyMenu() {
    const addGroup = (name, items) => {
      const group = document.createElement('optgroup');
      group.label = name;
      for (const key of items) group.append(new Option(labels[key] || key, key));
      talkKeys.select.append(group);
      modeKeys.select.append(group.cloneNode(true));
    };
    addGroup('功能键', Array.from({length:24}, (_,i) => 'F' + (i + 1)));
    addGroup('字母', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    addGroup('数字', '0123456789');
    addGroup('常用键', ['Space','Tab','Enter','Backspace','Insert','Delete','Home','End','PageUp','PageDown']);
    addGroup('方向键', ['Left','Right','Up','Down']);
    addGroup('锁定与暂停', ['CapsLock','ScrollLock','Pause','NumLock']);
    const digits = Array.from({length:10}, (_,i) => 'Num' + i);
    for (const key of digits) labels[key] = '小键盘 ' + key.slice(3);
    addGroup('小键盘', digits.concat(['NumAdd','NumSubtract','NumMultiply','NumDivide','NumDecimal']));
    addGroup('标点', ['Minus','Equal','BracketLeft','BracketRight','Backslash','Semicolon','Quote','Comma','Period','Slash','Backquote']);
  }

  function selectedKeys(field) {
    if (!field.select.value) return [];
    return field.mods.filter(b => b.getAttribute('aria-pressed') === 'true')
      .map(b => b.dataset.mod).concat(field.select.value);
  }

  function reservedHotkey(keys) {
    const main = keys[keys.length - 1];
    return (keys.includes('Alt') && (main === 'Tab' || main === 'F4' ||
      (main === 'Delete' && keys.includes('Ctrl')))) || (keys.includes('Win') && main === 'L');
  }

  function keyHint(field, message, state = '') {
    field.hint.dataset.state = state;
    field.hint.textContent = message;
  }

  function showHotkey(field) {
    const keys = selectedKeys(field);
    field.preview.textContent = keys.length ? keys.map(key => labels[key] || key).join(' + ') : '未设置';
    if (reservedHotkey(keys)) keyHint(field, '该组合由系统占用，请换一个快捷键。', 'error');
    else if (field === modeKeys) keyHint(field, '可选，切换方式时将停止当前传音。');
    else keyHint(field, keys.length === 1 ? '只选主键即可使用单键，也可以点选多个修饰键。' :
      '系统或浏览器可能占用组合键。若录入失败，请用上方菜单选择。');
  }

  function setHotkey(field, keys) {
    for (const button of field.mods) {
      button.setAttribute('aria-pressed', String(keys.includes(button.dataset.mod)));
    }
    field.select.value = keys[keys.length - 1];
    showHotkey(field);
  }
  for (const field of shortcuts) {
    for (const button of field.mods) {
      button.onclick = () => {
        button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
        showHotkey(field);
      };
    }
    field.select.onchange = () => {
      if (!field.select.value) setHotkey(field, ['']);
      else showHotkey(field);
    };
    field.button.onclick = () => startCapture(field);
    field.button.addEventListener('blur', () => stopCapture('焦点已移开，已取消录入。'));
  }

  const keyCodes = {
    ArrowUp:'Up', ArrowDown:'Down', ArrowLeft:'Left', ArrowRight:'Right',
    ControlLeft:'Ctrl', ControlRight:'Ctrl', AltLeft:'Alt', AltRight:'Alt',
    ShiftLeft:'Shift', ShiftRight:'Shift', MetaLeft:'Win', MetaRight:'Win'
  };
  function mainKey(code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (code === 'NumpadEnter') return 'Enter';
    if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
    return keyCodes[code] || code;
  }

  let capture = null;
  function release(lease) {
    if (!demo) api('hotkey-release', {lease}).catch(() => {
      toast('电脑端暂时未响应，语音快捷键会在几秒后自动恢复。');
    });
  }

  function captureControls(active) {
    $('voiceBox').querySelector('.primary').disabled = !!active;
    for (const field of shortcuts) {
      for (const control of [...field.mods, field.select]) control.disabled = !!active;
      field.button.disabled = !!active && field !== active;
    }
  }

  function stopCapture(message, state) {
    if (!capture) return;
    const session = capture;
    capture = null;
    clearTimeout(session.timer);
    window.removeEventListener('keydown', recordKey, true);
    session.field.button.textContent = '按键录入';
    captureControls(null);
    if (session.ready) release(session.lease);
    showHotkey(session.field);
    if (message) keyHint(session.field, message, state);
  }

  // Hold the captured key away from the focused button and browser until keyup.
  // In particular, a held Space or Enter must not click the record button again.
  function suppressUntilUp(code) {
    const remove = () => {
      window.removeEventListener('keydown', block, true);
      window.removeEventListener('keyup', block, true);
      window.removeEventListener('blur', remove);
    };
    function block(event) {
      if (event.code !== code) return;
      if (event.type === 'keydown' && !event.repeat) { remove(); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keyup') remove();
    }
    window.addEventListener('keydown', block, true);
    window.addEventListener('keyup', block, true);
    window.addEventListener('blur', remove);
  }

  function recordKey(event) {
    if (!capture) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat && event.code) suppressUntilUp(event.code);
    if (event.code === 'Escape' || event.key === 'Escape') {
      stopCapture('已取消录入，保留原快捷键。');
      return;
    }
    if (event.repeat || event.isComposing || event.keyCode === 229) return;
    if (!capture.ready) {
      keyHint(capture.field, '正在暂停语音快捷键，请等提示后重新按键。', 'active');
      return;
    }
    if (performance.now() >= capture.deadline) {
      stopCapture('录入超时，请重新录入。');
      return;
    }
    const key = mainKey(event.code || '');
    const flags = {Ctrl:event.ctrlKey, Alt:event.altKey, Shift:event.shiftKey, Win:event.metaKey};
    const field = capture.field;
    const mods = field.mods.map(button => button.dataset.mod).filter(mod => flags[mod]);
    if (field.mods.some(b => b.dataset.mod === key)) {
      keyHint(field, '请再按一个主键，例如 V 或 F8。按 Esc 取消。', 'active');
      return;
    }
    if (![...field.select.options].some(option => option.value === key)) {
      stopCapture('暂不支持此按键，请从菜单选择。', 'error');
      return;
    }
    const keys = mods.concat(key);
    if (reservedHotkey(keys)) {
      stopCapture('该组合由系统占用，请换一个快捷键。', 'error');
      return;
    }
    setHotkey(field, keys);
    stopCapture('已录入，点击「加入草稿」后再保存并同步预设。');
  }

  async function startCapture(field) {
    if (capture) { stopCapture('已取消录入，保留原快捷键。'); return; }
    const recordButton = field.button;
    const session = {field, ready:false, deadline:performance.now() + 8000};
    capture = session;
    modalError('');
    recordButton.focus();
    recordButton.textContent = '准备中…';
    captureControls(field);
    window.addEventListener('keydown', recordKey, true);
    session.timer = setTimeout(() => stopCapture('录入超时，请重新录入。'), 8000);
    keyHint(field, '正在暂停语音快捷键，请稍候。', 'active');
    try {
      const reply = demo ? {ok:true} : await api('hotkey-capture', {});
      if (!reply || reply.ok !== true) throw new Error('录入准备失败，请重试。');
      // A late reply belongs only to the canceled session, even if another tab is now recording.
      if (session !== capture) { release(reply.lease); return; }
      session.lease = reply.lease;
      session.ready = true;
      recordButton.textContent = '取消录入';
      keyHint(field, '请按下单键或组合键，例如 Ctrl + Shift + V。按 Esc 取消。', 'active');
    } catch (error) {
      if (session === capture) stopCapture(error.message, 'error');
    }
  }
  window.addEventListener('blur', () => stopCapture('窗口失去焦点，已取消录入。'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCapture(); });
  sheet.addEventListener('click', event => {
    if (event.target !== sheet || capture) return;
    const rect = sheet.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right ||
        event.clientY < rect.top || event.clientY >= rect.bottom) sheet.close();
  });
  sheet.addEventListener('cancel', event => {
    if (capture) { event.preventDefault(); stopCapture('已取消录入，保留原快捷键。'); }
  });
  // A previous dialog's queued close can arrive after the user opens a new one.
  sheet.addEventListener('close', () => { if (!sheet.open) stopCapture(); });

  const talkLabels = new Map([
    ['modeError', '切换模式未保存，请检查磁盘'],
    ['pressed', '已识别按键，等待手机'],
    ['capturing', '手机已启动，等待音频'],
    ['audio', '已接收音频'],
    ['released', '已松键，收到音频'],
    ['short', '已松键，未收到音频'],
    ['outputError', '播放设备不可用，请检查通道'],
    ['interrupted', '传音中断，请松键重试']
  ]);
  function updateTalkResult(enabled) {
    const {talkStatus, talkMs} = live;
    const toggled = live.talkMode === 'toggle';
    const label = !demo && !disconnected && live.voice && enabled &&
      (live.connected || talkStatus === 'modeError') && talkLabels.get(talkStatus);
    const ended = ['released', 'short', 'interrupted', 'outputError'].includes(talkStatus);
    const elapsed = ended && Number.isSafeInteger(talkMs) && talkMs >= 0
      ? (toggled ? ' · 传音 ' : ' · 按住 ') + talkMs + ' 毫秒' : '';
    const result = $('talkResult');
    const summary = toggled && label ? label.replace('已松键', '已停止').replace('请松键重试', '请重新按键') : label;
    const message = summary ? '最近一次 · ' + summary + elapsed : '';
    result.hidden = !message;
    if (result.textContent !== message) result.textContent = message;
  }

  function updateVoiceDevices() {
    const mode = {shared:'同键监听', raw:'原始输入', poll:'兼容轮询'}[live.inputMode] || '未待命';
    $('inputMode').textContent = '当前按键状态 · ' + (disconnected ? '未待命' : mode)
      + (live.modeHotkey && !disconnected ? ' · ' + (live.talkMode === 'toggle' ? '点按说话' : '按住说话') : '');

    const devices = $('device');
    const enabled = $('enabled').checked;
    updateTalkResult(enabled);
    const chosen = devices.value;
    if (devices.dataset.list !== JSON.stringify(live.devices)) {
      devices.dataset.list = JSON.stringify(live.devices);
      devices.replaceChildren(new Option('请选择播放设备', ''), ...live.devices.map(name => new Option(name, name)));
      if (chosen && !live.devices.includes(chosen)) devices.add(new Option(chosen + ' · 已断开', chosen));
      devices.value = chosen;
    }
    devices.disabled = !enabled;
    $('voiceHint').textContent = !live.devices.length ? '没有找到播放设备。请先接入声卡或虚拟音频设备。'
      : '声音会送到指定的电脑播放设备。选择扬声器时，请注意回声。';
  }

  $('openVoice').onclick = () => {
    $('enabled').checked = draft.voice;
    $('device').replaceChildren(new Option(draft.device, draft.device));
    delete $('device').dataset.list;
    $('talkMode').value = draft.talkMode;
    setHotkey(talkKeys, draft.hotkey.split('+'));
    setHotkey(modeKeys, draft.modeHotkey.split('+'));
    updateVoiceDevices();
    openBox('voiceBox', '手机麦克风');
  };
  $('enabled').onchange = updateVoiceDevices;
  $('voiceBox').onsubmit = event => {
    event.preventDefault();
    if (capture) return;
    for (const field of shortcuts) {
      if (reservedHotkey(selectedKeys(field))) {
        field.select.focus();
        keyHint(field, '该组合由系统占用，请换一个快捷键。', 'error');
        return;
      }
    }
    const talkKey = selectedKeys(talkKeys).join('+');
    const modeKey = selectedKeys(modeKeys).join('+');
    if (!talkKey || talkKey === modeKey) {
      modalError('请为传音和切换方式设置不同的快捷键。');
      modeKeys.select.focus();
      return;
    }
    const device = $('device').value;
    if ($('enabled').checked && (!device || live.devices.filter(name => name === device).length !== 1)) {
      modalError('请选择已连接、名称唯一的播放设备。');
      return;
    }
    draft.voice = $('enabled').checked;
    draft.device = device;
    draft.hotkey = talkKey;
    draft.modeHotkey = modeKey;
    draft.talkMode = $('talkMode').value;
    sheet.close();
    reflectChanges();
    if (changed()) toast('点击「保存并同步预设」后，麦克风设置一同生效');
  };

  // Keep the QR only in the open dialog. Cancel a pending offer even if its reply arrived late.
  let pendingCode = false, expiry = 0, pairTimer, pairBusy = false, cancelBusy = false, offerId = 0;
  function hideCode() {
    clearInterval(pairTimer);
    $('qrImage').removeAttribute('src');
    $('code').hidden = true;
    $('expires').textContent = '';
    expiry = 0;
  }
  function cancelOffer() {
    offerId++;
    hideCode();
    if (!pendingCode) return;
    pendingCode = false;
    cancelBusy = true;
    api('cancel', {}).catch(() => {
      banner('配对码取消结果未知，请等待两分钟让旧码失效，或检查手机配对状态。');
    }).finally(() => {
      cancelBusy = false;
      if (sheet.open && !$('pairBox').hidden) refreshPair();
    });
  }
  function countdown() {
    const seconds = Math.ceil((expiry - Date.now()) / 1000);
    if (seconds > 0) $('expires').textContent = seconds + ' 秒后失效，请勿分享或截图';
    else {
      hideCode();
      pendingCode = false;
      refreshPair();
      modalError('二维码已过期，请重新生成。');
    }
  }
  function refreshPair() {
    const paired = live.paired;
    if (paired && pendingCode) {
      pendingCode = false;
      hideCode();
      toast('手机已配对');
      sheet.close();
      return;
    }
    const addresses = $('address');
    if (addresses.dataset.list !== JSON.stringify(live.addresses)) {
      const prior = addresses.value;
      addresses.dataset.list = JSON.stringify(live.addresses);
      addresses.replaceChildren(...live.addresses.map(ip => new Option(ip, ip)));
      if (live.addresses.includes(prior)) addresses.value = prior;
      else if (expiry) cancelOffer();
    }
    $('network').hidden = demo || paired || !live.addresses.length;
    addresses.disabled = pairBusy || cancelBusy || !!expiry;
    $('displayHelp').hidden = !paired || demo || (live.connected && !phoneLabels.has(live.phoneView));
    $('pairHint').textContent = demo ? '离线演示只有模拟数据。请启动电脑端 ShellPanel，在同一局域网用手机端扫码。'
      : paired ? (live.connected ? connectedPhone() + '。' : '手机已配对，正在等待连接。') + '更换手机时，先解除配对。'
      : !live.addresses.length ? '没有找到可用的局域网地址，请检查电脑的网络连接。'
      : '手机和电脑连接同一局域网。选择手机能访问的电脑地址，然后用 ShellPanel 手机端扫码。';
    $('pairAction').textContent = paired ? '解除配对' : expiry ? '取消配对码' : '生成配对码';
    $('pairAction').className = paired ? 'destructive' : 'primary';
    $('pairAction').disabled = pairBusy || cancelBusy || demo || disconnected || (!paired && !addresses.value);
  }
  $('openPair').onclick = () => {
    refreshPair();
    openBox('pairBox', demo ? '手机配对 · 离线演示' : '手机配对');
  };
  $('pairAction').onclick = async () => {
    if (pairBusy || cancelBusy || demo || disconnected) return;
    if (live.paired) {
      confirmAction('手机的数据和语音连接将立即停止。下次连接需要重新扫码。', '解除配对', async () => {
        generation++;
        try {
          await api('revoke', {});
          toast('已解除配对');
          accept(await api('state'));
        } catch (error) { banner(error.message); }
      });
      return;
    }
    modalError('');
    if (expiry) {
      cancelOffer();
      refreshPair();
      return;
    }
    const address = $('address').value;
    const requestId = ++offerId;
    pairBusy = true;
    refreshPair();
    try {
      const offer = await api('pair', {address});
      pendingCode = true;
      if (requestId !== offerId || !sheet.open || $('pairBox').hidden || disconnected || live.paired ||
          !live.addresses.includes(address) || !offer.qr.startsWith('data:image/png;base64,') ||
          !Number.isFinite(offer.expires) || offer.expires <= Date.now()) {
        cancelOffer();
        return;
      }
      expiry = offer.expires;
      $('qrImage').src = offer.qr;
      $('code').hidden = false;
      countdown();
      pairTimer = setInterval(countdown, 1000);
    } catch (error) {
      if (sheet.open && !$('pairBox').hidden) modalError(error.message);
      else banner(error.message);
    } finally {
      pairBusy = false;
      if (sheet.open && !$('pairBox').hidden) refreshPair();
    }
  };

  sheet.onclose = () => {
    if (!$('pairBox').hidden) cancelOffer();
  };
  window.addEventListener('pagehide', () => {
    stopCapture();
    if (pendingCode) cancelOffer();
  });
  window.addEventListener('beforeunload', event => {
    if (!demo && changed()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  function seed(panel, preset) {
    for (let i = 108; i > 0; i--) {
      const frame = mock.state(live.at - i * 1000);
      panel.update(preset, projected(frame, frame), frame);
    }
  }
  function start() {
    $('mode').hidden = !demo;
    $('mode').textContent = demo ? '离线演示' : '';
    if (!window.ShellPanel) {
      $('loading').textContent = '未找到面板组件。请确认 panel.js 与编辑器位于同一目录。';
      return;
    }
    editor = ShellPanel.create($('panel'), {
      onSlot:selectSlot,
      onTheme() { theme = (theme + 1) % 5; draw(); },
      onMute() { $('openVoice').click(); }
    });
    buildPicker();
    buildHotkeyMenu();
    if (demo) {
      live = mock.state(Date.now());
      seed(editor, live.presets[0]);
      accept(live, true);
    }
    poll();
  }
  start();
})();
