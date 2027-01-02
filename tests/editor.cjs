// Run with Node 22+ and a Chromium browser. CHROME may point to an alternate executable.
// Exercise the real editor in file mode and against a loopback-only fixture, without touching user settings.
'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {pathToFileURL} = require('node:url');
const {setTimeout:pause} = require('node:timers/promises');
const web = path.join(__dirname, '..', 'web');
const failures = [];
const totals = {save:0, pair:0, cancel:0, revoke:0};
let stale = false, offline = false;
const capture = {starts:0, stops:0, lease:null, busy:false};
const state = {
  revision:1, hotkey:'F8', voice:false, device:'', online:true, paired:false, connected:false, mic:'off',
  presets:[{name:'Desk', slots:[['TCPU'],[],[],[],['TCPU'],[],[],[],[],[]]}],
  addresses:['192.0.2.1'], devices:['Demo'],
  sensors:[
    {id:'TCPU', label:'CPU', unit:'°C', value:50},
    {id:'TGPU1', label:'<img src=x>', unit:'°C', value:39},
    {id:'FCPU', label:'CPU 风扇', unit:'%', value:null, needsMax:true, rpm:1200},
    {id:'FGPU1', label:'GPU 风扇', unit:'%', value:31, needsMax:true, nativePercent:true, rpm:1900},
    {id:'SNIC1ULRATE', label:'上传', unit:'MB/s', value:7},
    {id:'SNIC1DLRATE', label:'下载', unit:'MB/s', value:84}
  ]
};

async function serve(req, res) {
  const route = req.url.slice(1) || 'index.html';
  const respond = (data, code = 200) => {
    res.writeHead(code, {'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  };
  const types = {'index.html':'text/html', 'editor.css':'text/css', 'editor.js':'text/javascript',
    'panel.js':'text/javascript', 'clock.ttf':'font/ttf', 'mono.ttf':'font/ttf', 'han.woff2':'font/woff2'};
  if (Object.hasOwn(types, route)) {
    res.writeHead(200, {
      'Content-Type':types[route] + '; charset=utf-8',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
      'Cache-Control':'no-store'
    });
    res.end(fs.readFileSync(path.join(web, route)));
    return;
  }
  if (!route.startsWith('api/')) {
    res.writeHead(404);
    res.end();
    return;
  }
  assert.equal(req.headers['x-sp'], 'fixture');
  if (route === 'api/state') {
    assert.equal(req.method, 'GET');
    if (offline) return respond({error:'offline'}, 503);
    return respond({...state, at:Date.now()});
  }
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['content-type'], 'application/json');
  let data = '';
  for await (const chunk of req) data += chunk;
  const body = JSON.parse(data);
  switch (route) {
    case 'api/hotkey-capture':
      assert.deepEqual(body, {});
      if (capture.busy) return respond({error:'another editor is recording'}, 409);
      assert.equal(capture.lease, null, 'overlapping captures');
      capture.lease = String(++capture.starts).padStart(32, '0');
      return respond({ok:true, lease:capture.lease});
    case 'api/hotkey-release':
      assert.ok(capture.lease, 'unexpected release');
      assert.deepEqual(body, {lease:capture.lease});
      capture.lease = null;
      capture.stops++;
      break;
    case 'api/save':
      if (stale) {
        state.revision++;
        stale = false;
        return respond({error:'edit conflict'}, 409);
      }
      assert.deepEqual(Object.keys(body).sort(), ['aliases','device','fanMax','hotkey','modeHotkey','netMax','presets','revision','talkMode','voice']);
      assert.equal(body.revision, state.revision);
      totals.save++;
      Object.assign(state, body);
      state.revision++;
      return respond({...state, at:Date.now()});
    case 'api/pair':
      totals.pair++;
      assert.equal(body.address, state.addresses[0]);
      await pause(180);
      return respond({
        qr:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aI0AAAAASUVORK5CYII=',
        expires:Date.now() + 120000
      });
    case 'api/cancel':
      totals.cancel++;
      break;
    case 'api/revoke':
      totals.revoke++;
      state.paired = state.connected = false;
      break;
    default:
      throw Error('Unexpected route ' + route);
  }
  respond({ok:true});
}

async function until(predicate, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (failures.length) throw failures[0];
    if (await predicate()) return;
    await pause(75);
  }
  throw Error('Timeout: ' + label);
}

async function openBrowser(profile) {
  const chrome = process.env.CHROME || ['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe']
    .flatMap(name => [process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(base => path.join(base, name)))
    .find(name => fs.existsSync(name));
  assert.ok(chrome, 'Set CHROME to a Chromium executable');
  const processHandle = spawn(chrome, ['--headless=new','--disable-background-networking','--disable-extensions',
    '--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank'],
    {windowsHide:true, stdio:'ignore'});
  processHandle.on('error', error => failures.push(error));
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => fs.existsSync(portFile), 'Chrome');
  const port = fs.readFileSync(portFile, 'utf8').split(/\s+/)[0];
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  const requests = new Map();
  let nextId = 0;
  await new Promise((resolve,reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  socket.onmessage = event => {
    const reply = JSON.parse(event.data);
    if (reply.method === 'Runtime.exceptionThrown') {
      const details = reply.params.exceptionDetails;
      failures.push(Error(details.exception?.description || details.text));
    }
    if (!requests.has(reply.id)) return;
    const entry = requests.get(reply.id);
    requests.delete(reply.id);
    clearTimeout(entry.timeout);
    if (reply.error) entry.reject(Error(reply.error.message));
    else entry.resolve(reply.result);
  };
  function send(method, params = {}) {
    return new Promise((resolve,reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => reject(Error('Timeout: ' + method)), 8000);
      requests.set(id, {resolve, reject, timeout});
      socket.send(JSON.stringify({id, method, params}));
    });
  }
  await send('Runtime.enable');
  await send('Page.enable');
  async function ui(fn) {
    const expression = '(' + fn.toString() + ')(id => document.getElementById(id))';
    const reply = await send('Runtime.evaluate', {expression, returnByValue:true, userGesture:true});
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function load(url) {
    await send('Page.navigate', {url});
    await until(async () => (await ui(() => location.href)) === url && await ui($ => !!$('pages')?.children.length && document.readyState === 'complete' &&
      $('mode').textContent === (location.protocol === 'file:' ? '离线演示' : '')), 'editor');
  }
  async function close() {
    await send('Browser.close');
    socket.close();
    await until(() => processHandle.exitCode !== null || processHandle.signalCode !== null, 'browser close');
  }
  return {send, ui, load, close};
}
async function exerciseHotkeys({ui, send, load}) {
  const current = () => ui($ => $('hotkeyValue').textContent.replace(/\s/g, ''));
  const recording = () => ui($ => $('captureHotkey').textContent.includes('取消'));
  async function startCapture() {
    await ui($ => $('captureHotkey').click());
    await until(recording, 'capture ready');
    assert.ok(capture.lease);
  }
  async function released() {
    await until(async () => !capture.lease && !(await recording()), 'capture release');
    assert.equal(capture.stops, capture.starts);
    assert.equal(await ui($ => $('sheet').open), true);
  }
  async function press(key, code, windowsVirtualKeyCode, modifiers=0) {
    const params = {key, code, windowsVirtualKeyCode, modifiers};
    await send('Input.dispatchKeyEvent', {...params, type:'rawKeyDown'});
    await send('Input.dispatchKeyEvent', {...params, type:'keyUp'});
  }
  await ui($ => $('openVoice').click());
  assert.equal(await current(), 'F8');
  assert.equal(await ui($ => $('enabled').checked || $('hotkey').disabled), false);
  await ui($ => {
    $('hotkey').value = 'F11';
    $('hotkey').dispatchEvent(new Event('change', {bubbles:true}));
  });
  assert.equal(await current(), 'F11');
  await ui($ => {
    $('hotkeyMods').querySelector('[data-mod="Shift"]').click();
    $('hotkeyMods').querySelector('[data-mod="Ctrl"]').click();
  });
  assert.equal(await current(), 'Ctrl+Shift+F11');
  await ui($ => {
    $('hotkey').value = 'F4';
    $('hotkey').dispatchEvent(new Event('change', {bubbles:true}));
    $('hotkeyMods').querySelector('[data-mod="Alt"]').click();
    $('voiceBox').requestSubmit();
  });
  assert.equal(await ui($ => $('sheet').open), true, 'block the system close shortcut');
  assert.equal(await ui($ => $('dirty').hidden), true);
  // Wait for the dialog's queued close before simulating the next interaction.
  await ui($ => {
    $('sheet').addEventListener('close', () => { window.voiceClosed = true; }, {once:true});
    $('voiceBox').querySelector('[data-close]').click();
  });
  await until(() => ui(() => window.voiceClosed), 'voice close event');
  assert.equal(await ui($ => $('dirty').hidden), true, 'cancel restores original settings');
  await ui($ => $('openVoice').click());
  assert.equal(await current(), 'F8');

  capture.busy = true;
  await ui($ => $('captureHotkey').click());
  await until(() => ui($ => $('hotkeyHint').textContent.includes('another editor is recording')), 'capture refused');
  assert.equal(await recording(), false);
  assert.equal(capture.starts, 0);
  capture.busy = false;

  await startCapture();
  await press('Escape', 'Escape', 27);
  await released();
  assert.equal(await current(), 'F8');
  await startCapture();
  await ui($ => $('captureHotkey').click());
  await released();
  assert.equal(await current(), 'F8');
  await startCapture();
  await ui(() => window.dispatchEvent(new Event('blur')));
  await released();
  assert.equal(await current(), 'F8');

  await startCapture();
  const space = {key:' ', code:'Space', windowsVirtualKeyCode:32};
  await send('Input.dispatchKeyEvent', {...space, type:'rawKeyDown'});
  await send('Input.dispatchKeyEvent', {...space, type:'rawKeyDown', autoRepeat:true});
  await send('Input.dispatchKeyEvent', {...space, type:'keyUp'});
  await released();
  assert.equal(await ui($ => $('hotkey').value), 'Space', 'held key cannot restart capture');

  await startCapture();
  await press('F9', 'F9', 120);
  await released();
  assert.equal(await current(), 'F9');
  await startCapture();
  await press('Control', 'ControlLeft', 17, 2);
  assert.equal(await recording(), true, 'a modifier alone cannot finish recording');
  await press('V', 'KeyV', 86, 2|8); // CDP modifier bits for Ctrl and Shift.
  await released();
  assert.equal(await current(), 'Ctrl+Shift+V');
  assert.equal(await ui($ => $('hotkey').value), 'V');
  await ui($ => {
    if ($('modeHotkey').value || $('talkMode').value !== 'hold') throw Error('legacy settings');
    $('talkMode').value = 'toggle';
    $('modeHotkey').value = 'V';
    $('modeHotkey').dispatchEvent(new Event('change'));
    $('modeMods').querySelector('[data-mod="Ctrl"]').click();
    $('modeMods').querySelector('[data-mod="Shift"]').click();
    $('voiceBox').requestSubmit();
    if (!$('sheet').open || $('modalError').hidden) throw Error('shortcut conflict');
    $('modeMods').querySelector('[data-mod="Shift"]').click();
    if ($('modeValue').textContent !== 'Ctrl + V') throw Error('mode menu');
    $('captureMode').click();
  });
  await until(() => ui($ => $('captureMode').textContent.includes('取消')), 'mode capture ready');
  await press('F10', 'F10', 121);
  await released();
  assert.equal(await ui($ => $('modeValue').textContent), 'F10');
  assert.equal(await current(), 'Ctrl+Shift+V', 'mode capture preserves talk shortcut');
  await ui($ => $('voiceBox').requestSubmit());
  await until(() => ui($ => !$('sheet').open && !$('saveAll').disabled), 'hotkey in draft');
  assert.equal(state.hotkey, 'F8');
  assert.equal(totals.save, 1);
  await ui($ => $('saveAll').click());
  await until(() => ui($ => $('dirty').hidden), 'shortcut save');
  assert.equal(state.hotkey, 'Ctrl+Shift+V');
  assert.equal(state.modeHotkey, 'F10');
  assert.equal(state.talkMode, 'toggle');
  assert.equal(state.voice, false);
  await load('http://127.0.0.1:' + fixture.address().port + '/#fixture');
  await ui($ => $('openVoice').click());
  assert.equal(await current(), state.hotkey);
  assert.equal(await ui($ => $('modeHotkey').value), 'F10');
  assert.equal(await ui($ => $('talkMode').value), 'toggle');
  await ui($ => {
    $('sheet').close();
    $('create').click();
    $('openVoice').click();
  });
  state.talkMode = 'hold';
  state.revision++;
  await until(() => ui($ => $('talkMode').value === 'hold'), 'mode switch during draft');
  assert.ok(await ui($ => $('error').hidden && !$('dirty').hidden && !$('saveAll').disabled && $('pages').children.length === 2));
  await ui($ => { $('sheet').close(); $('discard').click(); });
  console.log('Hotkey menu, keyboard capture, cancellation, mute, save and reload passed.');
}

async function exerciseTalkStatus({ui}) {
  Object.assign(state, {paired:true, connected:true, voice:true, device:'Demo', inputMode:'shared', mic:'ready', modeHotkey:''});
  state.revision++;
  await until(() => ui($ => $('micStatus').textContent === '麦克风待命'), 'ready for speech');
  await ui($ => $('openVoice').click());
  const result = () => ui($ => $('talkResult').hidden ? '' : $('talkResult').textContent);
  assert.equal(await result(), '', 'older servers omit diagnostics');
  assert.equal(await ui($ => $('inputMode').textContent), '当前按键状态 · 同键监听');
  state.talkStatus = 'modeError';
  await until(async () => (await result()).includes('切换模式未保存'), 'mode persistence failure');
  for (const [status, message] of [
    ['pressed','已识别按键，等待手机'], ['capturing','手机已启动，等待音频'], ['audio','已接收音频'],
    ['released','已松键，收到音频'], ['short','已松键，未收到音频'],
    ['outputError','播放设备不可用，请检查通道'], ['interrupted','传音中断，请松键重试']
  ]) {
    state.talkStatus = status;
    state.talkMs = 338;
    const elapsed = ['pressed','capturing','audio'].includes(status) ? '' : ' · 按住 338 毫秒';
    await until(async () => await result() === '最近一次 · ' + message + elapsed, 'talk result ' + status);
  }
  delete state.talkMs;
  await until(async () => await result() === '最近一次 · 传音中断，请松键重试', 'optional hold time');
  await ui($ => $('enabled').click());
  assert.equal(await result(), '', 'disable voice in the dialog');
  await ui($ => $('enabled').click());
  assert.ok(await result());
  for (const change of [{talkStatus:''}, {talkStatus:'toString'}, {connected:false}, {voice:false}]) {
    Object.assign(state, change);
    await until(async () => await result() === '', 'hide stale diagnostics ' + JSON.stringify(change));
    Object.assign(state, {connected:true, voice:true, talkStatus:'audio'});
    await until(async () => (await result()).includes('已接收音频'), 'resume diagnostics');
  }
  offline = true;
  await until(async () => await result() === '' && await ui($ => $('openVoice').disabled), 'editor disconnected');
  offline = false;
  await until(async () => (await result()).includes('已接收音频'), 'editor reconnected');
  await ui($ => $('sheet').close());
  console.log('Push-to-talk status, hold duration, disabled voice and disconnect recovery passed.');
}

async function exercise({ui, load, send}) {
  await load(pathToFileURL(path.join(web, 'index.html')).href);
  for (const width of [320,390,768,1024,1280,1440,1920]) {
    await send('Emulation.setDeviceMetricsOverride', {width, height:800, deviceScaleFactor:1, mobile:false});
    assert.equal(await ui(() => document.documentElement.scrollWidth <= innerWidth), true, 'overflow at ' + width);
    await ui($ => {
      const bar = document.querySelector('.bar').getBoundingClientRect();
      const preview = $('panel').parentNode.getBoundingClientRect();
      const inspector = document.querySelector('.inspector').getBoundingClientRect();
      const close = (a,b) => Math.abs(a-b) < 1.1;
      if (bar.top < 8 || !close(bar.left, preview.left) || !close(bar.right, inspector.right)) throw Error('header alignment ' + innerWidth);
      if (innerWidth > 940 ? !close(preview.height, inspector.height) || !close(preview.top, inspector.top)
          : !close(preview.width, inspector.width)) throw Error('panel alignment ' + innerWidth);
      if (innerHeight > inspector.bottom + 80 && !close(bar.top, innerHeight-inspector.bottom)) throw Error('vertical centering');
      if (getComputedStyle(document.querySelector('.bar')).borderTopWidth !== '2px') throw Error('header frame');
      $('openVoice').click();
      if ($('sheet').scrollWidth > $('sheet').clientWidth) throw Error('voice overflow ' + innerWidth);
      $('sheet').close();
    });
  }
  // Chart hit boxes are laid out during painting. Wait for the initial paint after resizing.
  await ui(() => { window.firstPaint = false; requestAnimationFrame(() => { window.firstPaint = true; }); });
  await until(() => ui(() => window.firstPaint), 'chart layout');
  await ui($ => {
    if ($('pages').children.length !== 3) throw Error('missing offline presets');
    if ($('sourceLabel').closest('header') === null || $('sync').closest('header') === null ||
        $('micStatus').closest('header') === null || getComputedStyle($('panel').parentNode).borderTopWidth !== '2px') {
      throw Error('status header or display border');
    }
    if ($('pages').closest('.heading') !== $('saveAll').closest('.heading') ||
        getComputedStyle($('panel').parentNode).borderTopColor !== 'rgb(255, 201, 53)' ||
        getComputedStyle(document.querySelector('.inspector')).backgroundColor !== 'rgb(0, 0, 0)') {
      throw Error('preset toolbar and phone frame');
    }
    for (let i = 0; i < 10; i++) {
      const cell = i < 4 ? $('readouts').children[i] : $('charts').children[i - 4];
      cell.click();
      if (cell.getAttribute('aria-pressed') !== 'true' || $('secondBox').hidden !== (i < 4) ||
          getComputedStyle(cell).borderTopColor !== 'rgb(255, 51, 51)') {
        throw Error('incorrect limits at slot ' + i);
      }
    }
    const bounds = $('panel').getBoundingClientRect();
    $('panel').dispatchEvent(new MouseEvent('click', {
      clientX:bounds.left + bounds.width * .1, clientY:bounds.top + bounds.height * .4
    }));
    if ($('charts').firstChild.getAttribute('aria-pressed') !== 'true') throw Error('preview picker');
    $('second').value = '';
    $('second').dispatchEvent(new Event('change'));
    if ($('saveAll').disabled || $('second').value) throw Error('single line');
    $('resetSlot').click();
    if (!$('saveAll').disabled || !$('second').value) throw Error('reset slot');
    $('create').click();
    if ($('sheet').open || $('pages').lastChild.textContent !== '4') throw Error('one-click copy');
    if ($('viewSaved') || $('savedPanel') || $('pageCount')) throw Error('duplicate preview controls');
    if ($('saveAll').disabled || $('dirty').hidden) throw Error('copy should be a draft');
    $('saveAll').click();
    if (!$('saveAll').disabled || !$('dirty').hidden) throw Error('saved copy still dirty');
    $('remove').click();
    $('confirmAction').click();
    if ($('pages').children.length !== 3) throw Error('delete');
    $('discard').click();
    if ($('pages').children.length !== 4) throw Error('undo');
    $('openPair').click();
    if (!$('pairAction').disabled || !$('code').hidden) throw Error('offline pairing');
    $('sheet').close();
  });
  await ui($ => {
    const pageLabels = () => [...$('pages').children].map(a => a.textContent).join(',');
    if (pageLabels() !== '1,2,3,4') throw Error('numeric pages');
    for (let i = 4; i < 12; i++) $('create').click();
    if ($('pages').children.length !== 10 || !$('create').disabled) throw Error('ten presets max');
    $('discard').click();
    if ($('pages').children.length !== 4 || $('create').disabled) throw Error('copy rollback');
    $('openGuide').click();
    if (!$('sheet').open || $('guideBox').hidden || !$('guideBox').textContent.includes('3 秒')) throw Error('guide');
    for (const box of ['guideBox','sourceBox']) {
      const links = $(box).querySelectorAll('a');
      if (links.length < 2 || [...links].some(a => !/^https:\/\//.test(a.href) ||
        a.target !== '_blank' || !a.relList.contains('noreferrer') || !a.relList.contains('noopener') ||
        !getComputedStyle(a).textDecorationLine.includes('underline'))) throw Error('guide links');
    }
    $('sheet').close();
    $('openSupport').click();
    if (!$('sheet').open || $('supportBox').hidden || !$('supportLink').hidden) throw Error('optional donation');
    $('sheet').close();
    $('openVoice').click();
    if (!$('inputMode').textContent.includes('未待命')) throw Error('input mode');
    if (!$('talkResult').hidden) throw Error('offline talk result');
    $('sheet').close();
    if (!$('firstEdit').disabled && $('first').value) {
      $('firstEdit').click();
      $('alias').value = '显示别名';
      $('sensorForm').requestSubmit();
      if (!$('first').selectedOptions[0].text.includes('显示别名')) throw Error('preview updated');
      $('discard').click();
      if ($('first').selectedOptions[0].text.includes('显示别名')) throw Error('alias rollback');
    }
  });
  console.log('Offline editor, responsive layout, preset drafts and panel editing passed.');

  await load('http://127.0.0.1:' + fixture.address().port + '/#fixture');
  await ui($ => {
    if ($('first').querySelector('img')) throw Error('label markup');
    if (!$('secondEdit').disabled) throw Error('empty curve edit');
    $('firstEdit').click();
    if (!$('fanBox').hidden || !$('netBox').hidden) throw Error('unexpected custom limits');
    $('alias').value = 'CPU<>';
    $('sensorForm').requestSubmit();
    if (!$('sheet').open || $('modalError').hidden) throw Error('unsafe label');
    $('alias').value = '处理器';
    $('sensorForm').requestSubmit();
    if (!$('first').selectedOptions[0].text.includes('处理器')) throw Error('label in draft');
    $('second').value = 'FCPU';
    $('second').dispatchEvent(new Event('change'));
    if (!$('secondValue').textContent.includes('待标定')) throw Error('unrated fan');
    $('secondEdit').click();
    if ($('fanBox').hidden) throw Error('missing fan calibration');
    $('fanMax').value = '100001';
    $('sensorForm').requestSubmit();
    if (!$('sheet').open || $('modalError').hidden) throw Error('bad fan limit');
    $('fanMax').value = '2400';
    $('fanMax').dispatchEvent(new Event('input'));
    if ($('sampleValue').textContent !== '50 %') throw Error('incorrect fan estimate');
    $('sensorForm').requestSubmit();
    if ($('secondValue').textContent !== '50 %') throw Error('fan draft');
    $('second').value = 'FGPU1';
    $('second').dispatchEvent(new Event('change'));
    $('secondEdit').click();
    $('fanMax').value = '2000';
    $('fanMax').dispatchEvent(new Event('input'));
    if ($('sampleValue').textContent !== '31 %') throw Error('native percent must take precedence');
    $('sheet').close();
    $('second').value = '';
    $('second').dispatchEvent(new Event('change'));
    $('charts').lastElementChild.click();
    $('first').value = 'SNIC1ULRATE';
    $('first').dispatchEvent(new Event('change'));
    $('second').value = 'SNIC1DLRATE';
    $('second').dispatchEvent(new Event('change'));
    $('firstEdit').click();
    if ($('netBox').hidden || !$('fanBox').hidden) throw Error('network limits missing');
    for (const value of ['0', '-1', '1e9', '1,5', 'NaN', '1000001']) {
      $('netMax').value = value;
      $('sensorForm').requestSubmit();
      if (!$('sheet').open || $('modalError').hidden) throw Error('invalid rate ' + value);
    }
    $('netMax').value = '8.25';
    $('sensorForm').requestSubmit();
    $('secondEdit').click();
    if ($('netMax').value) throw Error('upload rate leaked to download');
    $('netMax').value = '100';
    $('sensorForm').requestSubmit();
    $('charts').firstElementChild.click();
    $('first').value = 'TGPU1';
    $('first').dispatchEvent(new Event('change'));
  });
  await pause(1250); // Polling must preserve the draft.
  assert.equal(totals.save, 0);
  await ui($ => $('saveAll').click());
  await until(() => ui($ => $('dirty').hidden), 'save');
  assert.equal(totals.save, 1);
  assert.deepEqual(state.presets[0].slots[4], ['TGPU1']);
  assert.deepEqual(state.aliases, {TCPU:'处理器'});
  assert.deepEqual(state.fanMax, {FCPU:2400});
  assert.deepEqual(state.netMax, {SNIC1ULRATE:8.25, SNIC1DLRATE:100});
  assert.equal(state.talkMode, 'hold');
  assert.equal(state.modeHotkey, '');
  await ui($ => {
    $('charts').lastElementChild.click();
    $('firstEdit').click();
    if ($('netMax').value !== '8.25') throw Error('missing saved rate');
    $('netMax').value = '';
    $('sensorForm').requestSubmit();
    $('firstEdit').click();
    if ($('netMax').value !== '') throw Error('clear automatic upper limit');
    $('sheet').close();
    $('discard').click();
    $('charts').firstElementChild.click();
  });
  assert.equal(state.presets[0].name, 'Desk', 'keep legacy internal key');
  assert.equal(await ui($ => $('pages').firstChild.textContent), '1', 'legacy name hidden');

  // Close before the request returns, then close with a visible code. Both offers must be cancelled.
  await ui($ => { $('openPair').click(); $('pairAction').click(); $('sheet').close(); });
  await until(() => totals.cancel === 1, 'cancel late reply');
  await ui($ => $('openPair').click());
  await until(() => ui($ => !$('pairAction').disabled), 'pair action');
  await ui($ => $('pairAction').click());
  await until(() => ui($ => !$('code').hidden && $('qrImage').src.startsWith('data:image/png;')), 'QR visible');
  await ui($ => $('sheet').close());
  await until(() => totals.cancel === 2, 'cancel on close');
  await ui($ => $('openPair').click());
  await until(() => ui($ => !$('pairAction').disabled), 'new offer');
  await ui($ => $('pairAction').click());
  await until(() => ui($ => !$('code').hidden), 'active offer');
  state.paired = state.connected = true;
  await until(() => ui($ => !$('sheet').open && $('code').hidden && !$('qrImage').hasAttribute('src')), 'clear QR');
  const sync = () => ui($ => $('sync').textContent);
  assert.equal(await sync(), '手机已连接', 'a previous client does not report a display mode');
  await ui($ => $('openPair').click());
  assert(await ui($ => $('displayHelp').hidden), 'older clients have no mode selector');
  for (const [mode, label] of [
    ['normal','普通模式 · 前台'], ['dedicated','专用副屏 · 前台'], ['background','普通模式 · 后台已停麦'],
    ['standby','专用副屏 · 息屏待机'], ['locked','锁屏只读'], ['toString',''], ['','']
  ]) {
    state.phoneView = mode;
    const expected = '手机已连接' + (label ? ' · ' + label : '');
    await until(async () => await sync() === expected &&
      (await ui($ => $('pairHint').textContent)).startsWith(expected + '。'), 'phone status ' + mode);
    assert.equal(await ui($ => $('displayHelp').hidden), !label);
    if (mode === 'dedicated') {
      assert(await ui($ => $('displayHelp').textContent.includes('开机自启') &&
        $('displayHelp').textContent.includes('连接与显示')));
    }
  }
  state.phoneView = 'locked';
  state.connected = false;
  await until(async () => (await sync()).includes('手机离线') &&
    (await ui($ => $('pairHint').textContent)).includes('正在等待连接'), 'ignore stale view');
  await ui($ => { $('pairAction').click(); $('confirmAction').click(); });
  await until(() => totals.revoke === 1 && !state.paired, 'unlink');
  await until(async () => await sync() === '尚未配对手机', 'clear phone state after unlink');
  console.log('Phone foreground, background, standby, lock and legacy connection labels passed.');

  stale = true;
  await ui($ => {
    $('first').value = 'TCPU';
    $('first').dispatchEvent(new Event('change'));
    $('saveAll').click();
  });
  await until(() => ui($ => $('saveAll').disabled && !$('error').hidden && $('first').value === 'TCPU'), 'conflicting edit');
  await ui($ => { $('error').querySelector('button').click(); $('confirmAction').click(); });
  await until(() => ui($ => $('first').value === 'TGPU1' && $('dirty').hidden), 'reload after conflict');
  assert.deepEqual(totals, {save:1, pair:3, cancel:2, revoke:1});
  console.log('HTTP fixture, explicit save, QR lifecycle, revoke and stale revision passed.');
  await exerciseHotkeys({ui, load, send});
  const original = state.presets[0];
  state.presets = Array.from({length:12}, (_,i) => ({...original, name:'Old ' + i}));
  state.revision++;
  await until(() => ui($ => $('pages').children.length === 12), 'all legacy presets');
  await ui($ => {
    if ($('pages').children.length !== 12 || !$('create').disabled) throw Error('legacy pages lost');
    if (![...$('first').options].some(option => option.text.includes('处理器'))) throw Error('alias reload');
    for (let i = 0; i < 3; i++) {
      $('remove').click();
      $('confirmAction').click();
      if ($('create').disabled !== (i < 2)) throw Error('legacy limit');
    }
    $('discard').click();
    if ($('pages').children.length !== 12) throw Error('legacy rollback');
  });
  console.log('Fan calibration, nickname drafts, saved mappings and old presets passed.');
  await exerciseTalkStatus({ui});
}

const fixture = http.createServer((req, res) => serve(req, res).catch(error => {
  failures.push(error);
  res.destroy();
}));
async function run() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-headless-'));
  let browser;
  try {
    await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
    browser = await openBrowser(profile);
    await exercise(browser);
    if (failures.length) throw failures[0];
  } finally {
    fixture.closeAllConnections();
    fixture.close();
    if (browser) await browser.close();
    fs.rmSync(profile, {recursive:true, force:true, maxRetries:4, retryDelay:250});
  }
}
run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
