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
    window.themes = [];
    window.Native = {
      theme(id) { window.themes.push(id); },
      toggleMic() { window.actions.push('mic'); },
      settings() { window.actions.push('settings'); }
    };
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../web/phone.html')).href);
  assert(await waiting.isVisible());
  assert.equal(await waiting.locator('button').count(),1);
  assert.equal(await waiting.locator('#reason').textContent(),'正在等待重连...');
  assert(!/麦克风/.test(await waiting.textContent()));
  const power = (mode, seconds=0) => page.evaluate(([m,s]) => window.powerState(m,s), [mode,seconds]);
  const powerHint = page.locator('#powerHint');
  const settings = page.locator('#settings');
  assert.equal(await settings.textContent(), '连接与显示');
  assert(await powerHint.isHidden(), 'legacy Android host may omit the power callback');
  await power('normal');
  assert.equal(await powerHint.textContent(), '普通模式 · 前台常亮');
  await power('dedicated',30);
  assert.match(await powerHint.textContent(),/按系统息屏时间息屏/);
  assert.doesNotMatch(await powerHint.textContent(),/秒后|30/);
  await power('dedicated',true);
  assert.match(await powerHint.textContent(), /等待电脑启动/);
  await power('locked',true);
  assert.match(await powerHint.textContent(), /已锁屏.*等待电脑启动/);
  assert(await settings.isHidden());
  await power('dedicated',0);
  assert.match(await powerHint.textContent(),/按系统息屏时间息屏/);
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

  const hint = page.locator('#hint');
  const mic = page.locator('#microphone');
  assert(await hint.isHidden(), 'No onboarding or preset strip covers the graphs');
  assert(await mic.isHidden(), 'A disabled microphone has no hit target');
  await page.touchscreen.tap(621,39);
  assert.deepEqual(await page.evaluate(() => window.actions),[]);
  frame.voice = true;
  await feed();
  assert.match(await mic.getAttribute('aria-label'), /连接/);
  for (const state of ['disconnected','muted','live']) {
    await page.evaluate(([f,mic]) => window.receive({...f,mic}),[frame,state]);
    assert(await mic.isVisible());
    await mic.evaluate(button => button.click());
    assert.deepEqual(await page.evaluate(() => window.actions.splice(0)),['mic'],state);
  }
  frame.mic = 'ready';
  await feed();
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
  assert(await hint.isHidden(), 'Switching presets never shows the preset title or its number');
  await swipe(540,925);
  assert.equal(await page.evaluate(() => localStorage.getItem('preset')),'日常');

  await page.mouse.move(900,38);
  await page.mouse.down();
  await page.clock.fastForward(2400);
  assert(await hint.isVisible());
  const holdColors = () => hint.evaluate(node => [
    getComputedStyle(node).borderTopColor, getComputedStyle(node.querySelector('span')).backgroundColor
  ]);
  assert.deepEqual(await holdColors(), ['rgb(134, 239, 173)','rgb(228, 237, 133)']);
  assert.deepEqual(await page.evaluate(() => window.actions),['mic']);
  await feed();
  await page.clock.fastForward(620);
  assert(await hint.isHidden());
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings']);
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');

  // Holding a chart or the mic must not fire the underlying tap.
  async function hold(x,y,ms) {
    await feed();
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.clock.fastForward(ms);
    await page.mouse.up();
  }
  await hold(338,381,3010);
  await hold(621,39,3010);
  assert.deepEqual(await page.evaluate(() => window.actions.splice(2)),['settings','settings']);
  await hold(621,39,1100);
  await hold(912,39,1100);
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'1');
  assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings']);

  for (const scenario of ['movement','secondPointer','cancel','blur']) {
    await feed();
    await page.mouse.move(110,212);
    await page.mouse.down();
    if (scenario === 'movement') await page.mouse.move(110,245);
    else if (scenario === 'secondPointer') {
      await page.evaluate(() => document.querySelector('#phone').dispatchEvent(
        new PointerEvent('pointerdown',{bubbles:true,pointerId:99,isPrimary:false})));
    } else if (scenario === 'cancel') {
      await page.evaluate(() => document.querySelector('#phone').dispatchEvent(
        new PointerEvent('pointercancel',{bubbles:true})));
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    }
    await page.clock.fastForward(3100);
    await page.mouse.up();
    assert(await hint.isHidden());
    assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings'],scenario);
  }
  await feed();
  await page.mouse.move(900,38);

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

  for (const expected of [2,3,4,0]) {
    await page.touchscreen.tap(912,39);
    assert.equal(await page.evaluate(() => localStorage.getItem('theme')), String(expected));
  }
  assert.deepEqual(await page.evaluate(() => window.themes),[0,1,2,3,4,0]);
  await page.evaluate(() => window.setTheme(2));
  assert.deepEqual(await holdColors(), ['rgb(255, 255, 255)','rgb(255, 255, 255)']);
  await page.evaluate(() => { window.setTheme(3); window.setTheme(-1); window.setTheme(100); });
  assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'3');

  await page.evaluate(f => window.receive({...f,online:false}),frame);
  assert(await waiting.isHidden(), 'AIDA64 unavailable while LAN remains connected');
  await page.evaluate(() => window.receive({online:false,presets:[],sensors:[]}));
  assert(await waiting.isVisible());
  await power('locked');
  assert(await settings.isHidden());
  await power('dedicated',28);
  assert.match(await page.locator('#reason').textContent(),/等待重连/);
  assert(await powerHint.isVisible());
  assert.doesNotMatch(await powerHint.textContent(),/秒后|28/);
  const buttonRect = await settings.boundingBox();
  const powerRect = await powerHint.boundingBox();
  assert(buttonRect.y >= powerRect.y + powerRect.height);
  assert(Math.abs(buttonRect.x + buttonRect.width/2 - page.viewportSize().width/2) < 1);
  await settings.tap();
  assert.deepEqual(await page.evaluate(() => window.actions),['mic','settings','mic','settings']);
  await feed();
  assert(await waiting.isHidden());
  await page.clock.fastForward(4600);
  assert(await waiting.isVisible(), 'Stale connection must hide the last sensor frame');
  assert(await mic.isHidden());
  await page.evaluate(f => {
    window.receive({...f,voice:false,mic:'live'});
    window.receive(null);
  },frame);
  assert(await waiting.isVisible());
  assert(!/麦克风/.test(await waiting.textContent()));
  await page.reload();
  assert.deepEqual(await page.evaluate(() => window.themes),[3],'A restart restores the selected palette');

  for (const [width,height] of [[960,540],[1200,540],[1260,540]]) {
    await page.setViewportSize({width,height});
    await feed();
    await page.clock.runFor(50);
    const bounds = await page.evaluate(() => {
      const panel = document.querySelector('#phone');
      const rect = panel.getBoundingClientRect();
      const time = document.querySelector('#clock').getBoundingClientRect();
      return [rect.x,rect.y,rect.width,rect.height,panel.width,panel.height,time.height];
    });
    assert.deepEqual(bounds.slice(0,4),[0,0,width,height]);
    assert(Math.abs(bounds[4]/bounds[5]-width/height)<0.002);
    assert(Math.abs(bounds[6]-144*width/2160)<1, 'The clock hotspot must stay aligned with its rendered row');
    await page.touchscreen.tap(width*0.88,bounds[6]+12);
    assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'3');
  }
  await page.setViewportSize({width:1080,height:540});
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
    canvas.getBoundingClientRect = () => ({left:10,top:40,width:540,height:270});
    const tap = (x,y) => canvas.dispatchEvent(new MouseEvent('click',{clientX:10+x,clientY:40+y}));
    tap(82,70); // First click before the browser has rendered a frame.
    const text = ctx.fillText.bind(ctx), line = ctx.lineTo.bind(ctx);
    ctx.fillText = (...args) => { labels.push(args[0]); text(...args); };
    ctx.lineTo = (x,y) => {
      if (!ctx.getLineDash().length && x >= 46 && x <= 698 && y >= 225 && y <= 550) segments.push([x,y]);
      line(x,y);
    };
    const slot = {name:'test',slots:[[],[],[],[],['A']]};
    const update = async (at,id,value,unit='%',online=true) => {
      labels.length = segments.length = 0;
      panel.update(slot,[{id,label:id,unit,value}],{at,online,mic:'ready'});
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
  assert.deepEqual(results.events,[4,0,1,2,3,4,5,6,7,8,9,'mute','theme']);
}

async function checkNetworkAndReadings(page) {
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    const panel = ShellPanel.create(canvas);
    const ctx = canvas.getContext('2d');
    const tips = [], labels = [];
    const arc = ctx.arc.bind(ctx), text = ctx.fillText.bind(ctx);
    ctx.arc = (x,y,r,...rest) => {
      if (r===4.5 && x===698) tips.push(y);
      arc(x,y,r,...rest);
    };
    ctx.fillText = (...args) => { labels.push(args[0]); text(...args); };
    const preset = {slots:[['U'],[],['D'],[],['U','D']]};
    let at = Date.now();
    async function read(upload,download,maxUp,maxDown) {
      tips.length = labels.length = 0;
      panel.update(preset,[
        {id:'U',label:'上传',unit:'MB/s',value:upload,maxRate:maxUp},
        {id:'D',label:'下载',unit:'MB/s',value:download,maxRate:maxDown}
      ],{at:at+=500,online:true});
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return {tips:tips.slice(),labels:labels.slice()};
    }
    const equal = await read(5,50,10,100);
    const clamped = await read(15,0,10,100);
    const independent = await read(5,25,10,100);
    preset.slots[1]=['U'];
    const reset = await read(5,25,null,-1);
    const mixed = await read(5,25,5,null);
    panel.destroy();
    return {equal,clamped,independent,reset,mixed};
  });
  assert(!result.equal.labels.includes('+') && !result.equal.labels.includes('/'));
  assert.equal(result.reset.labels.filter(label=>label==='/').length,2);
  const [top,bottom] = result.clamped.tips;
  assert(top < bottom);
  assert.deepEqual(result.equal.tips,[(top+bottom)/2,(top+bottom)/2]);
  assert(result.clamped.labels.includes('15.0 MB/s'), 'Clipping the curve retains the measured reading');
  assert.deepEqual(result.independent.tips,[(top+bottom)/2,bottom-(bottom-top)/4]);
  assert(result.reset.tips[0]>result.reset.tips[1], 'Invalid maxima fall back to the shared auto scale');
  assert.deepEqual(result.mixed.tips,[top,result.reset.tips[1]]);
}

async function checkAudioAndPalettes(page) {
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    const panel = ShellPanel.create(canvas);
    const ctx = canvas.getContext('2d');
    const words = [], bars = [], palette = [], patterns = [], inks = [];
    const guides = [], curves = [], fills = [], borders = [];
    const rounded = ctx.roundRect.bind(ctx);
    const red = [];
    ctx.roundRect = (...args) => { borders.push(args); rounded(...args); };
    const text = ctx.fillText.bind(ctx), line = ctx.lineTo.bind(ctx), stroke = ctx.stroke.bind(ctx);
    const fill = ctx.fill.bind(ctx);
    ctx.fill = () => {
      if (ctx.getTransform().e === 1080) fills.push(ctx.fillStyle);
      fill();
    };
    ctx.fillText = (...args) => { words.push(args[0]); inks.push(ctx.fillStyle); text(...args); };
    ctx.lineTo = (x,y) => {
      if (x >= 50 && x <= 327 && ctx.getTransform().e === 1080 && y > 0) bars.push(y);
      line(x,y);
    };
    ctx.stroke = () => {
      if (ctx.strokeStyle === '#ff3333') red.push(ctx.strokeStyle);
      if (ctx.lineWidth === 2.5) guides.push(ctx.getLineDash());
      if (ctx.lineWidth === 3.5 && ctx.getTransform().e !== 1080) curves.push(ctx.strokeStyle);
      inks.push(ctx.strokeStyle);
      if (ctx.lineWidth === 3.5) patterns.push(ctx.getLineDash());
      stroke();
    };
    const preset = {slots:[['A'],['B'],[],[],['A','B']]};
    const data = [{id:'A',label:'CPU',unit:'%',value:55},{id:'B',label:'风扇',unit:'%',value:42}];
    let at = Date.now();
    async function sample(mic,level,theme=0,sensors=data) {
      words.length = bars.length = patterns.length = guides.length = curves.length = fills.length = 0;
      panel.update(preset,sensors,{mic,level,at:at+=500,online:true,theme});
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return {words:words.slice(),bars:bars.slice(),patterns:patterns.slice(),guides:guides.slice(),curves:curves.slice(),fills:fills.slice()};
    }
    const off = await sample('off');
    const missing = await sample('disconnected');
    const muted = await sample('muted');
    const ready = await sample('ready');
    const live = await sample('live',0.25);
    const quiet = await sample('live',0);
    bars.length = 0;
    panel.level(1.5);
    panel.level(-1);
    panel.level(NaN);
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if (bars.length) throw Error('bad audio sample caused a false waveform');
    const legacy = await sample('off',0,0,[data[0],{id:'B',label:'风扇',unit:'RPM',value:1600}]);
    const mono = await sample('off',0,2);
    for(let i=0;i<5;i++){
      inks.length = 0;
      const standby = await sample('ready',0,i);
      if (standby.bars.length !== 31 || standby.bars.some(value=>value!==3)) throw Error('standby level must be flat');
      await sample('muted',0,i);
      await sample('live',0.25,i);
      await sample('disconnected',0,i);
      palette.push(inks.join());
      if (i===2) {
        // Chrome may use RGB subpixel antialiasing on opaque canvases.
        // Check the actual paint inks independently of the display driver.
        for (const ink of inks) {
          if (!['#000000','#999999','#ffffff'].includes(ink)) throw Error('unexpected monochrome ink: '+ink);
        }
      }
    }
    for (let i=0; i<10; i++) {
      panel.select(i);
      await sample('off',0,2);
      if (borders.length !== i+1 || red.length !== i+1) throw Error('missing selection '+i);
    }
    panel.destroy();
    return {off,missing,muted,ready,live,quiet,legacy,mono,palette};
  });
  assert.equal(result.off.bars.length,0);
  assert(!result.ready.words.includes('+'));
  assert.equal(result.ready.words.filter(word=>word==='/').length,1);
  for (const state of [result.ready,result.muted,result.missing,result.live,result.quiet]) {
    assert(!state.words.some(word=>/麦克风/.test(word)));
    assert.equal(state.bars.length,31);
  }
  assert(!result.ready.fills.length);
  assert(result.ready.bars.every(peak => peak===3));
  assert.deepEqual(result.live.bars.slice(-2),[3,19], 'Only the measured peak adds height above standby');
  assert.deepEqual(result.quiet.bars.slice(-2),[19,3], 'A silent capture interval adds no fake peak');
  assert(result.quiet.fills.length, 'A filled microphone still signals active capture during silence');
  assert(result.ready.words.includes('42%'));
  assert(!result.legacy.words.some(t=>/RPM|1600/.test(t)));
  assert(result.mono.patterns.length >= 2 && result.mono.patterns.every(pattern=>pattern.length===0));
  assert.deepEqual(result.mono.curves,['#ffffff','#999999']);
  assert(result.mono.guides.some(pattern=>pattern.join() === '11,9'));
  assert.equal(new Set(result.palette).size,5);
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
    await checkNetworkAndReadings(page);
    await checkAudioAndPalettes(page);
    assert.deepEqual(errors,[]);
    console.log('ShellPanel display: full-bleed layouts, input guards, five themes, live levels, hit testing, independent network limits, history and disconnect passed');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
