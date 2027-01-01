// Run with Node.js + Playwright and an installed Chrome or Edge browser.
// Only local assets and synthetic readings are used.
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

async function checkPhone(page) {
  const frame = {
    presets:[
      {name:'日常',slots:[['TCPU'],['X'],['Y'],['Z'],['TCPU','FCPU'],['A'],['B'],['C'],['SRTSSFPS'],['D']]},
      {name:'游戏',slots:[['Y'],['X'],['Z'],['TCPU'],['SRTSSFPS'],['C'],['B'],['A'],['D'],['TCPU','FCPU']]}
    ],
    at:Date.now(), online:true, mic:'off',
    sensors:[
      {id:'TCPU',label:'CPU 温度',value:53,unit:'°C'},
      {id:'FCPU',label:'风扇',value:1570,unit:'RPM'},
      {id:'SRTSSFPS',label:'游戏帧率',value:120,unit:'FPS'}
    ]
  };
  const waiting = page.locator('#disconnected');
  const feed = () => page.evaluate(f => window.receive(f),frame);
  await page.clock.install();
  await page.addInitScript(() => {
    window.actions = [];
    window.Native = {
      toggleMic() { window.actions.push('mic'); },
      settings() { window.actions.push('settings'); }
    };
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../web/phone.html')).href);
  assert(await waiting.isVisible());
  const power = (mode, seconds=0) => page.evaluate(([m,s]) => window.powerState(m,s), [mode,seconds]);
  const powerHint = page.locator('#powerHint');
  const settings = page.locator('#settings');
  assert.equal(await settings.textContent(), '连接与显示');
  assert(await powerHint.isHidden(), 'legacy Android host may omit the power callback');
  await power('normal');
  assert.equal(await powerHint.textContent(), '普通模式 · 前台常亮');
  await power('dedicated',30);
  assert((await powerHint.textContent()).includes('30 秒后取消常亮'));
  await power('dedicated',1);
  assert((await powerHint.textContent()).includes(' 1 秒后取消常亮'));
  await power('dedicated',0);
  assert((await powerHint.textContent()).includes('按系统设置息屏'));
  await power('locked');
  assert(await settings.isHidden());
  await settings.evaluate(button => button.click());
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  await power('normal');
  assert(await settings.isVisible());
  await feed();
  assert(await powerHint.isHidden(), 'power hint must not cover the live monitor');
  assert(await waiting.isHidden());
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const loaded = await page.evaluate(() => [...document.fonts].map(face=>face.status));
  assert.deepEqual(loaded,['loaded','loaded','loaded']);

  await page.touchscreen.tap(621,39);
  assert.deepEqual(await page.evaluate(() => window.actions),['mic']);
  await page.touchscreen.tap(912,39);
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');
  async function swipe(from, to) {
    await page.mouse.move(from,42);
    await page.mouse.down();
    await page.mouse.move(to,42,{steps:12});
    await page.mouse.up();
  }

  // A swipe can start over the clock and end on the mic without activating either.
  await swipe(925,540);
  assert.deepEqual(await page.evaluate(() => window.actions),['mic']);
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');
  assert.equal(await page.evaluate(() => localStorage.getItem('preset')),'游戏');
  await feed();
  assert.equal(await page.evaluate(() => document.querySelector('#hint').textContent),'2 / 2　游戏');
  await swipe(540,925);
  assert.equal(await page.evaluate(() => localStorage.getItem('preset')),'日常');

  await page.mouse.move(900,38);
  await page.mouse.down();
  await page.clock.fastForward(2600);
  await feed();
  await page.clock.fastForward(2500);
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings']);
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');

  // Locking midway through a long press must cancel settings and all subsequent input.
  await page.mouse.down();
  await page.clock.fastForward(2000);
  await power('locked');
  await feed();
  await page.clock.fastForward(3100);
  await page.mouse.up();
  assert(await page.locator('#clock').isHidden());
  assert(await page.locator('#microphone').isHidden());
  assert(await page.locator('#hint').isHidden());
  await page.touchscreen.tap(621,39);
  await swipe(925,540);
  await page.evaluate(() => {
    document.querySelector('#clock').click();
    document.querySelector('#microphone').click();
  });
  assert.deepEqual(await page.evaluate(() => window.actions), ['mic','settings']);
  assert.equal(await page.evaluate(() => localStorage.getItem('preset')),'日常');
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');
  await power('normal');
  await feed();
  assert(await page.locator('#clock').isVisible());
  assert(await page.locator('#microphone').isVisible());
  await page.touchscreen.tap(621,39);
  assert.deepEqual(await page.evaluate(() => window.actions), ['mic','settings','mic']);
  await swipe(925,540);
  assert.equal(await page.evaluate(() => localStorage.getItem('preset')),'游戏');

  await page.evaluate(f => window.receive({...f,online:false}),frame);
  assert(await waiting.isHidden(), 'AIDA64 unavailable while LAN remains connected');
  await page.evaluate(() => window.receive({online:false,presets:[],sensors:[]}));
  assert(await waiting.isVisible());
  await power('dedicated',28);
  assert.match(await page.locator('#reason').textContent(),/等待重连/);
  assert(await powerHint.isVisible());
  assert((await powerHint.textContent()).includes('28 秒后取消常亮'));
  await settings.tap();
  assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings','mic','settings']);
  await feed();
  assert(await waiting.isHidden());
  await page.clock.fastForward(4600);
  assert(await waiting.isVisible(), 'Stale connection must hide the last sensor frame');
}

async function checkRenderer(page) {
  await page.clock.resume();
  const results = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const labels = [], segments = [], events = [];
    const panel = ShellPanel.create(canvas,{
      onSlot: i=>events.push(i),onTheme:()=>events.push('theme'),onMute:()=>events.push('mute')
    });
    const text = ctx.fillText.bind(ctx), line = ctx.lineTo.bind(ctx);
    ctx.fillText = (...args) => { labels.push(args[0]); text(...args); };
    ctx.lineTo = (x,y) => {
      if (!ctx.getLineDash().length && x >= 46 && x <= 698 && y >= 225 && y <= 550) segments.push([x,y]);
      line(x,y);
    };
    const slot = {name:'test',slots:[[],[],[],[],['A']]};
    const update = async (at,id,value,unit='%',online=true) => {
      labels.length = segments.length = 0;
      panel.update(slot,[{id,label:id,unit,value}],{at,online});
      await new Promise(resolve => requestAnimationFrame(resolve));
      return {labels:[...labels],segments:[...segments]};
    };
    const t = Date.now();
    await update(t,'A',45);
    const connected = await update(t+500,'A',79);
    slot.slots[4] = ['B'];
    const changed = await update(t+1000,'B',32);
    const missing = await update(t+1500,'B',null);
    const resumed = await update(t+2000,'B',0);
    const units = await update(t+2500,'B',28,'°C');
    const offline = await update(t+3000,'B',77,'°C',false);
    const restored = await update(t+3500,'B',77,'°C');
    canvas.getBoundingClientRect = () => ({left:10,top:40,width:540,height:270});
    const tap = (x,y) => canvas.dispatchEvent(new MouseEvent('click',{clientX:10+x,clientY:40+y}));
    for (const x of [25,72,110,160]) tap(x,20);
    for (const y of [70,180]) for (const x of [82,270,480]) tap(x,y);
    tap(310,20);
    tap(474,20);
    panel.destroy();
    tap(82,70);
    return {connected,changed,missing,resumed,units,offline,restored,events};
  });
  assert.equal(results.connected.segments.length,1);
  assert(results.connected.labels.includes('79%'));
  assert.equal(results.changed.segments.length,0,'A newly selected sensor starts a separate line');
  assert(results.changed.labels.includes('32%'));
  assert(results.missing.labels.includes('--'));
  assert(results.resumed.labels.includes('0%'));
  assert.equal(results.resumed.segments.length,0,'A missing sample breaks the curve');
  assert.equal(results.units.segments.length,0,'A changed unit clears the previous history');
  assert(results.units.labels.includes('28°'));
  assert(results.offline.labels.includes('等待 AIDA64 监控数据'));
  assert(!results.offline.labels.includes('77°'));
  assert.equal(results.restored.segments.length,0);
  assert.deepEqual(results.events,[0,1,2,3,4,5,6,7,8,9,'mute','theme']);
}

async function main() {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1080,height:540},isMobile:true,hasTouch:true,offline:true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type()==='error' || message.type()==='warning') errors.push(message.text());
    });
    await checkPhone(page);
    await checkRenderer(page);
    assert.deepEqual(errors,[]);
    console.log('ShellPanel display: rendering, hit testing, swipe, mute, clock, data gaps and disconnect passed');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
