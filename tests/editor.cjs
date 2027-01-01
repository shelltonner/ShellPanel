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
let stale = false;
const state = {
  revision:1, hotkey:'F8', voice:false, device:'', online:true, paired:false, connected:false, mic:'off',
  presets:[{name:'Desk', slots:[['TCPU'],[],[],[],['TCPU'],[],[],[],[],[]]}],
  addresses:['192.0.2.1'], devices:['Demo'],
  sensors:[
    {id:'TCPU', label:'CPU', unit:'°C', value:50},
    {id:'TGPU1', label:'<img src=x>', unit:'°C', value:39}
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
    return respond({...state, at:Date.now()});
  }
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['content-type'], 'application/json');
  let data = '';
  for await (const chunk of req) data += chunk;
  const body = JSON.parse(data);
  switch (route) {
    case 'api/save':
      if (stale) {
        state.revision++;
        stale = false;
        return respond({error:'edit conflict'}, 409);
      }
      assert.deepEqual(Object.keys(body).sort(), ['device','hotkey','presets','revision','voice']);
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
      failures.push(Error(reply.params.exceptionDetails.exception.description));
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
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception.description);
    return reply.result.value;
  }
  async function load(url) {
    await send('Page.navigate', {url});
    await until(async () => (await ui(() => location.href)) === url && await ui($ => !!$('pages')?.children.length && document.readyState === 'complete' &&
      $('mode').textContent === (location.protocol === 'file:' ? '离线演示' : '电脑端')), 'editor');
  }
  async function close() {
    await send('Browser.close');
    socket.close();
    await until(() => processHandle.exitCode !== null || processHandle.signalCode !== null, 'browser close');
  }
  return {send, ui, load, close};
}
async function exercise({ui, load, send}) {
  await load(pathToFileURL(path.join(web, 'index.html')).href);
  for (const width of [320,390,768,1024,1280,1440,1920]) {
    await send('Emulation.setDeviceMetricsOverride', {width, height:800, deviceScaleFactor:1, mobile:false});
    assert.equal(await ui(() => document.documentElement.scrollWidth <= innerWidth), true, 'overflow at ' + width);
  }
  await ui($ => {
    if ($('pages').children.length !== 3) throw Error('missing offline presets');
    for (let i = 0; i < 10; i++) {
      const cell = i < 4 ? $('readouts').children[i] : $('charts').children[i - 4];
      cell.click();
      if (cell.getAttribute('aria-pressed') !== 'true' || $('secondBox').hidden !== (i < 4)) {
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
    $('name').value = 'Demo';
    $('nameOk').click();
    $('viewSaved').click();
    if (!$('savedName').textContent.endsWith(' / 3')) throw Error('draft escaped');
    $('sheet').close();
    $('saveAll').click();
    $('viewSaved').click();
    if (!$('savedName').textContent.includes('Demo')) throw Error('saved copy missing');
    $('sheet').close();
    $('remove').click();
    $('confirmAction').click();
    if ($('pages').children.length !== 3) throw Error('delete');
    $('discard').click();
    if ($('pages').children.length !== 4) throw Error('undo');
    $('openPair').click();
    if (!$('pairAction').disabled || !$('code').hidden) throw Error('offline pairing');
    $('sheet').close();
  });
  console.log('Offline editor, responsive layout, preset drafts and phone view passed.');

  await load('http://127.0.0.1:' + fixture.address().port + '/#fixture');
  await ui($ => {
    if ($('first').querySelector('img')) throw Error('label markup');
    $('first').value = 'TGPU1';
    $('first').dispatchEvent(new Event('change'));
  });
  await pause(1250); // Polling must preserve the draft.
  assert.equal(totals.save, 0);
  await ui($ => $('saveAll').click());
  await until(() => ui($ => $('dirty').hidden), 'save');
  assert.equal(totals.save, 1);
  assert.deepEqual(state.presets[0].slots[4], ['TGPU1']);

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
  await ui($ => { $('openPair').click(); $('pairAction').click(); $('confirmAction').click(); });
  await until(() => totals.revoke === 1 && !state.paired, 'unlink');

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
