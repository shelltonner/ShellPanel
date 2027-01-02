// Shared chart renderer for the desktop editor and the full-screen landscape display.
(function () {
  'use strict';

  var width = 2160, headerHeight = 144;
  var chartWidth = 652, historyMs = 108000;
  var themes = [
    {primary:'#4baaff', secondary:'#c080ff', accent:'#32e2cb', date:'#b573ff',
     time:'#69e3ff', label:'#acbed6', rule:'#283240', reference:'#53647b'},
    {primary:'#86efad', secondary:'#60d6eb', accent:'#e4ed85', date:'#60d6eb',
     time:'#93ffd9', label:'#adc9bc', rule:'#283b33', reference:'#4c665c'},
    {primary:'#ffffff', secondary:'#999999', accent:'#ffffff', date:'#999999',
     time:'#ffffff', label:'#999999', rule:'#999999', reference:'#999999', mono:true},
    {primary:'#ffb454', secondary:'#ff7865', accent:'#ffe69d', date:'#ffa65b',
     time:'#ffda8c', label:'#dbc6b1', rule:'#443226', reference:'#775946'},
    {primary:'#ff74c4', secondary:'#57c5ff', accent:'#67f8e7', date:'#ff89d4',
     time:'#7edaff', label:'#cabeed', rule:'#382a50', reference:'#665781'}
  ];
  var type = 'SPMono, SPHan, "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  var fonts = null;
  function loadFonts() {
    if (!document.fonts || !window.FontFace) return Promise.resolve();
    if (!fonts) {
      fonts = Promise.all([['SPMono', 'mono.ttf'], ['SPHan', 'han.woff2'], ['SPClock', 'clock.ttf']]
        .map(function (entry) {
          var face = new FontFace(entry[0], 'url("' + entry[1] + '")');
          document.fonts.add(face);
          return face.load().catch(function () { return null; });
        }));
    }
    return fonts;
  }

  function sensorUnit(unit) {
    return unit === '°C' || unit === '℃' ? '°' : unit;
  }

  function format(value, unit) {
    if (!Number.isFinite(value)) return '--';
    var suffix = sensorUnit(unit);
    var decimal = /\/s$|^V$|^A$|^GHz$|^GB$|^GiB$|^ms$/i.test(suffix) && Math.abs(value) < 1000;
    var label = decimal ? value.toFixed(1) : String(Math.round(value));
    if (suffix === 'FPS') return label;
    return label + (!suffix || suffix === '%' || suffix === '°' ? '' : ' ') + suffix;
  }

  function isFPS(sensor) {
    return sensor.id === 'SRTSSFPS' || sensor.unit === 'FPS';
  }

  // Auto-scaled curves share a baseline and an upper limit when their units match.
  function range(unit, peak) {
    var minimum = {'°':100, '%':100, FPS:180, RPM:3000, Hz:120, W:100}[unit] || 1;
    if (peak <= minimum) return minimum;
    if (unit === 'FPS') return Math.ceil(peak / 60) * 60;
    var power = Math.pow(10, Math.floor(Math.log10(peak)));
    return Math.ceil(peak / power * 4) * power / 4;
  }

  function create(canvas, callbacks) {
    callbacks = callbacks || {};
    var phone = canvas.id === 'phone';
    var height = 1080, rowHeight, chartHeight;
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d', {alpha:false});
    var samples = [];
    var sensors = new Map();
    var current = Object.create(null);
    var at = 0, online = false, preset = {slots:[]}, mic = 'off', colors = themes[0];
    var selected = -1, pending = 0, destroyed = false;

    var barCount = 31;
    var levels = [], lastLevelAt = 0, quietTimer, levelPaint = 0;
    // Keep the header and labels proportional. Give the two rows of plots all
    // remaining vertical space, including the old preset strip on the phone.
    function layout() {
      var previousHeight = canvas.height;
      if (phone && canvas.clientWidth && canvas.clientHeight) {
        height = Math.max(620,Math.min(2160,Math.round(width*canvas.clientHeight/canvas.clientWidth)));
        if (canvas.height !== height) canvas.height = height;
      }
      rowHeight = Math.floor((height-headerHeight-(online ? 18 : 80))/2);
      chartHeight = rowHeight-100;
      if (phone && canvas.parentElement && (previousHeight !== height || !canvas.parentElement.style.getPropertyValue('--header-height'))) {
        canvas.parentElement.style.setProperty('--header-height',String(100*headerHeight/height)+'%');
      }
    }

    function box(index) {
      if (index < 4) return [36 + index * 181, 25, 174, 111];
      var cell = index - 4;
      return [24 + cell % 3 * 708, 156 + Math.floor(cell / 3) * rowHeight, 696, rowHeight-24];
    }

    function region(x, y) {
      if (y < headerHeight && x >= 1430) return 'time';
      if (y < headerHeight && x >= 1030 && x < 1420) return 'mic';
      for (var i = 0; i < 10; i++) {
        var b = box(i);
        if (x >= b[0] && x < b[0]+b[2] && y >= b[1] && y < b[1]+b[3]) return i;
      }
      return -1;
    }

    function text(value, x, y, size, color, align, limit) {
      ctx.font = size + 'px ' + type;
      ctx.textBaseline = 'middle';
      ctx.textAlign = align || 'left';
      ctx.fillStyle = color;
      ctx.fillText(value, x, y, limit || width);
    }

    function line(x, y, x2, y2, color, thickness) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      ctx.lineWidth = thickness;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    function selectedSlot() {
      if (selected < 0) return;
      var b = box(selected);
      var scale = width / (canvas.clientWidth || width);
      var radius = parseFloat(getComputedStyle(canvas).getPropertyValue('--phone-radius')) || 14;
      ctx.beginPath();
      ctx.roundRect(b[0], b[1], b[2], b[3], radius * scale);
      ctx.strokeStyle = '#ff3333';
      ctx.lineWidth = Math.max(4, 2 * scale);
      ctx.stroke();
    }

    function clock(date) {
      function pad(n) { return ('0'+n).slice(-2); }
      var day = [pad(date.getFullYear()),pad(date.getMonth()+1),pad(date.getDate())].join('-')+'-';
      var time = pad(date.getHours())+':'+pad(date.getMinutes());
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.font = '90px SPClock, SPMono, monospace';
      var dateEdge = 2114 - Math.min(226, ctx.measureText('88:88').width);
      function group(value, ghost, edge, max, color) {
        if (!colors.mono) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.07;
          ctx.fillText(ghost,edge,122,max);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = color;
        ctx.fillText(value,edge,122,max);
      }
      group(day,'888888888',dateEdge,dateEdge-1445,colors.date);
      group(time,'88:88',2114,226,colors.time);
      ctx.restore();
    }

    function microphone() {
      if (mic === 'off') return;
      var live = mic === 'live';
      var muted = mic === 'muted' || mic === 'disconnected';
      var color = muted ? colors.reference : colors.accent;
      if (live && !colors.mono) color = '#ff6368';
      ctx.save();
      ctx.translate(1080,84);
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0,-15,10,Math.PI,2*Math.PI);
      ctx.lineTo(10,0);
      ctx.arc(0,0,10,0,Math.PI);
      ctx.closePath();
      if (live) {
        // Keep active capture visible during silence, including in monochrome.
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0,0,19,0,Math.PI);
      ctx.stroke();
      line(0,19,0,27,color,4);
      line(-10,27,10,27,color,4);
      if (muted) {
        line(-24,23,24,-25,'#000',12);
        line(-24,23,24,-25,color,4);
      }
      // Short, uniform bars in standby. Only real PCM peaks extend the bars.
      ctx.beginPath();
      for (var i = 0; i < barCount; i++) {
        var peak = levels[levels.length-barCount+i] || 0;
        var radius = 3 + 32*Math.sqrt(peak);
        var x = 52 + i*8;
        ctx.moveTo(x,-radius);
        ctx.lineTo(x,radius);
      }
      ctx.lineWidth = 4;
      ctx.strokeStyle = muted ? colors.reference : colors.accent;
      ctx.stroke();
      ctx.restore();
    }

    function resetLevels() {
      clearTimeout(quietTimer);
      levels.length = 0;
      lastLevelAt = 0;
    }

    function updateLevel(value) {
      if (destroyed || mic !== 'live' || !Number.isFinite(value) || value < 0 || value > 1) return;
      var now = Date.now();
      if (!lastLevelAt || now-lastLevelAt >= 35 || value <= 0) {
        levels.push(value);
        if (levels.length > barCount) levels.shift();
        lastLevelAt = now;
      } else {
        levels[levels.length-1] = Math.max(levels[levels.length-1],value);
      }
      clearTimeout(quietTimer);
      quietTimer = setTimeout(function () {
        resetLevels();
        drawMicOnly();
      },650);
      if (!pending && !levelPaint) levelPaint = window.requestAnimationFrame(drawMicOnly);
    }

    // Audio samples arrive much faster than sensor frames. Redraw only their
    // small area so a speech session does not replot six charts on every tick.
    function drawMicOnly() {
      levelPaint = 0;
      if (destroyed || pending) return;
      ctx.save();
      ctx.fillStyle = '#000';
      ctx.fillRect(1030,20,390,115);
      microphone();
      ctx.restore();
    }

    function readings(index) {
      var list = preset.slots[index] || [];
      return list.slice(0,index < 4 ? 1 : 2).filter(Boolean).map(function (id) {
        return sensors.get(id) || {id:id, label:id, unit:id === 'SRTSSFPS' ? 'FPS' : ''};
      });
    }

    function header() {
      // Keep all four readings on a common baseline. Long titles share a second row.
      var top = [0,1,2,3].map(function (index) {
        var item = readings(index)[0];
        if (!item) return null;
        var value = format(current[item.id],item.unit);
        ctx.font = '27px '+type;
        var nameWidth = ctx.measureText(item.label).width;
        ctx.font = '33px '+type;
        return {label:item.label, value:value, nameWidth:nameWidth, valueWidth:ctx.measureText(value).width};
      });
      var stack = top.some(function (item) {
        return item && (item.nameWidth+item.valueWidth > 148 || item.valueWidth > 108);
      });
      top.forEach(function (item,i) {
        var x = 46 + 181*i;
        var color = i < 2 ? colors.primary : colors.secondary;
        if (!item) return;
        if (stack) {
          text(item.label,x+78,55,25,colors.label,'center',156);
          text(item.value,x+78,101,34,color,'center',156);
        } else {
          var nameWidth = Math.min(item.nameWidth,148-item.valueWidth);
          var left = x+(148-nameWidth-item.valueWidth)/2;
          text(item.label,left,84,27,colors.label,'left',nameWidth);
          text(item.value,left+nameWidth+8,84,33,color);
        }
        if (top[i+1]) text('/',x+167,84,27,colors.reference,'center');
      });
      text('刷新率',777,84,28,colors.label);
      text(format(current.SVREFRATE,'Hz'),1010,84,33,colors.mono ? '#fff' : '#e5edf5','right',141);
      microphone();
      clock(new Date(at || Date.now()));
    }

    function colorFor(sensor, slot, index) {
      if (isFPS(sensor) || (/fan|风扇/i.test(sensor.label) && index === 1)) return colors.accent;
      if (index || (slot === 7 && /GPU/i.test(sensor.label))) return colors.secondary;
      return colors.primary;
    }

    function metric(sensor, x, y, right, color, max) {
      var number = format(current[sensor.id],sensor.unit);
      var size = number.length <= 6 ? 36 : 32;
      ctx.font = size+'px '+type;
      var valueWidth = Math.min(max*0.52, ctx.measureText(number).width);
      ctx.font = '28px '+type;
      var nameWidth = Math.min(max-valueWidth-16, ctx.measureText(sensor.label).width);
      var edge = right ? x-nameWidth-16 : x+nameWidth+16;
      text(sensor.label,x,y,28,colors.label,right?'right':'left',nameWidth);
      text(number,edge,y,size,color,right?'right':'left',valueWidth);
    }

    function fpsHeader(sensor, x, y) {
      var min = Infinity, sum = 0, count = 0;
      for (var i = 0; i < samples.length; i++) {
        var value = samples[i].values[sensor.id];
        if (!Number.isFinite(value)) continue;
        min = Math.min(min,value);
        sum += value;
        count++;
      }
      text(sensor.label || 'FPS',x,y,30,colors.label,'left',165);
      text('AVG',x+186,y,25,colors.label);
      text(format(count ? sum/count : null,''),x+337,y,30,colors.primary,'right',95);
      text('MIN',x+370,y,25,colors.label);
      text(format(count ? min : null,''),x+508,y,30,colors.secondary,'right',82);
      text(format(current[sensor.id],''),x+652,y,40,colors.accent,'right',138);
    }

    function guide(x, bottom, ratio, label) {
      var y = bottom-chartHeight*ratio;
      ctx.setLineDash([11,9]);
      line(x,y,x+chartWidth,y,colors.reference,2.5);
      ctx.setLineDash([]);
      return {x:x,y:y-19,label:label};
    }

    function plot(sensor, x, bottom, limits, color) {
      var previousAt = null, px, py;
      ctx.beginPath();
      for (var i = 0; i < samples.length; i++) {
        var row = samples[i];
        var value = row.values[sensor.id];
        if (!Number.isFinite(value)) {
          previousAt = null;
          continue;
        }
        px = x+chartWidth-(at-row.at)*chartWidth/historyMs;
        // Clamp only the plotted coordinate so the numeric readout stays exact.
        var ratio = (value-limits.low)/(limits.high-limits.low);
        py = bottom-chartHeight*Math.max(0,Math.min(1,ratio));
        if (previousAt === null || row.at-previousAt > 2100) ctx.moveTo(px,py);
        else ctx.lineTo(px,py);
        previousAt = row.at;
      }
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = color;
      ctx.stroke();
      if (previousAt === at) {
        ctx.beginPath();
        ctx.arc(px,py,4.5,0,Math.PI*2);
        ctx.fillStyle = color;
        ctx.fill();
      }
    }

    function chart(slot) {
      var x = 46+((slot-4)%3)*708;
      var y = headerHeight + 47 + (slot < 7 ? 0 : rowHeight), bottom = y+34+chartHeight;
      var list = readings(slot), single = list.length === 1;
      if (!list.length) {
        text('未选择监控项目',x+326,y+chartHeight/2+17,27,colors.reference,'center');
        return;
      }
      var limits = new Map(), scales = [], ink = [];
      for (var i = 0; i < list.length; i++) {
        var sensor = list[i], unit = sensorUnit(sensor.unit);
        // Upload and download can each have a fixed upper limit in MB/s.
        if (sensor.maxRate) {
          scales.push({low:0,high:sensor.maxRate});
        } else {
          var bounds = limits.get(unit) || {low:0,high:0};
          for (var j = 0; j < samples.length; j++) {
            var v = samples[j].values[sensor.id];
            if (!Number.isFinite(v)) continue;
            bounds.low = Math.min(bounds.low,v);
            bounds.high = Math.max(bounds.high,v);
          }
          limits.set(unit,bounds);
          scales.push(bounds);
        }
        var color = colors.mono ? (i ? colors.secondary : colors.primary) : colorFor(sensor,slot,i);
        if (i && color === ink[0]) color = ink[0] === colors.primary ? colors.secondary : colors.primary;
        ink.push(color);
        if (single && isFPS(sensor)) fpsHeader(sensor,x,y);
        else metric(sensor,x+(i ? chartWidth : 0),y,i===1,color,single?chartWidth:310);
      }
      limits.forEach(function (bounds, unit) {
        bounds.high = range(unit,bounds.high);
      });
      var references = [];
      if (single && isFPS(list[0])) {
        var max = scales[0].high;
        references.push(guide(x,bottom,60/max,'60'));
        references.push(guide(x,bottom,120/max,'120'));
      } else if (limits.has('%') && limits.get('%').high === 100) {
        references.push(guide(x,bottom,0.7,'70%'));
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x-3,y+31,chartWidth+7,chartHeight+8);
      ctx.clip();
      ctx.lineJoin = 'round';
      for (var n = 0; n < list.length; n++) {
        plot(list[n],x,bottom,scales[n],ink[n]);
      }
      ctx.restore();
      // Keep reference numbers legible when a busy curve crosses the guide.
      references.forEach(function (mark) {
        ctx.font = '22px '+type;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 7;
        ctx.strokeText(mark.label,mark.x,mark.y);
        text(mark.label,mark.x,mark.y,22,colors.label);
      });
      if (single && isFPS(list[0]) && !Number.isFinite(current[list[0].id]) && online) {
        text('等待游戏帧率',x+326,y+chartHeight/2+17,24,colors.label,'center');
      }
    }

    function draw() {
      pending = 0;
      if (destroyed) return;
      layout();
      ctx.fillStyle = '#000';
      ctx.fillRect(0,0,width,height);
      ctx.save();
      if (canvas.id === 'phone') {
        // Move by at most one physical panel unit to limit persistent edge marks.
        var step = Math.floor(Date.now()/120000);
        ctx.translate(step%3-1,Math.floor(step/3)%3-1);
      }
      header();
      line(46,headerHeight,2114,headerHeight,colors.rule,2);
      line(46,headerHeight+rowHeight,2114,headerHeight+rowHeight,colors.rule,2);
      for (var slot=4; slot<10; slot++) chart(slot);
      selectedSlot();
      if (!online) text('等待 AIDA64 监控数据',1080,height-40,27,colors.label,'center');
      ctx.restore();
    }

    function repaint() {
      if (!destroyed && !pending) pending = window.requestAnimationFrame(draw);
    }

    function update(next, items, status) {
      if (destroyed) return;
      status = status || {};
      if (!next) sensors.clear();
      preset = next && Array.isArray(next.slots) ? next : {slots:[]};
      var now = Number.isFinite(status.at) ? status.at : Date.now();
      online = !!status.online;
      mic = status.mic || 'off';
      if (mic !== 'live') resetLevels();
      else if (Number.isFinite(status.level)) updateLevel(status.level);
      colors = validTheme(status.theme) ? themes[status.theme] : themes[0];
      if (!online || now < at || now-at > 4500) samples.length = 0;
      at = now;
      current = Object.create(null);
      (items || []).forEach(function (sensor) {
        if (!sensor || !sensor.id) return;
        var unit = sensor.unit || '';
        var label = sensor.label || sensor.name || sensor.id;
        var value = sensor.value;
        if (/^rpm$/i.test(unit)) {
          // Legacy peers cannot provide a calibrated fan percentage.
          unit = '%';
          value = null;
        }
        var prior = sensors.get(sensor.id);
        if (prior && prior.unit !== unit) {
          samples.forEach(function (row) { delete row.values[sensor.id]; });
        }
        var manualRate = unit === 'MB/s' && Number.isFinite(sensor.maxRate) && sensor.maxRate > 0;
        sensors.set(sensor.id,{id:sensor.id, label:label, unit:unit, maxRate:manualRate ? sensor.maxRate : 0});
        if (online && Number.isFinite(value)) current[sensor.id] = value;
      });
      if (online) {
        if (samples.length && samples[samples.length-1].at === at) samples.pop();
        samples.push({at:at,values:current});
        while (samples.length > 450 || samples[0].at < at-historyMs) samples.shift();
      }
      repaint();
    }

    function click(event) {
      var bounds = canvas.getBoundingClientRect();
      var target = region((event.clientX-bounds.left)*width/bounds.width,
                          (event.clientY-bounds.top)*height/bounds.height);
      if (target === 'mic' && mic !== 'off' && callbacks.onMute) callbacks.onMute();
      else if (target === 'time' && callbacks.onTheme) callbacks.onTheme();
      else if (typeof target === 'number' && target >= 0 && callbacks.onSlot) callbacks.onSlot(target);
    }

    // The editor can receive a tap before fonts load or the first frame runs.
    layout();
    if (phone) window.addEventListener('resize',repaint);
    canvas.addEventListener('click',click);
    loadFonts().then(repaint);
    return {
      update:update,
      level:updateLevel,
      select:function (index) {
        selected = Number.isInteger(index) && index >= 0 && index < 10 ? index : -1;
        repaint();
      },
      destroy:function () {
        destroyed = true;
        canvas.removeEventListener('click',click);
        if (phone) window.removeEventListener('resize',repaint);
        resetLevels();
        if (levelPaint) window.cancelAnimationFrame(levelPaint);
        if (pending) window.cancelAnimationFrame(pending);
        samples.length = 0;
        sensors.clear();
      }
    };
  }

  window.ShellPanel = {create:create};

  function validTheme(value) {
    return Number.isInteger(value) && value >= 0 && value < themes.length;
  }

  function startPhone(canvas) {
    var view = create(canvas, {});
    var display = document.getElementById('display');
    var offline = document.getElementById('disconnected');
    var reason = document.getElementById('reason');
    var settings = document.getElementById('settings');
    var powerHint = document.getElementById('powerHint');
    var locked = false;
    var clockButton = document.getElementById('clock');
    var micButton = document.getElementById('microphone');
    var hint = document.getElementById('hint');
    var frame = null, page = 0, pressed = null, longPress, expiry;
    var theme = Number(restore('theme'));
    if (!validTheme(theme)) theme = 0;
    var chosen = restore('preset');

    function restore(key) {
      try { return localStorage.getItem(key); } catch (e) { return null; }
    }
    function remember(key, value) {
      try { localStorage.setItem(key,value); } catch (e) { /* Temporary display session. */ }
    }

    function publishTheme() {
      hint.style.setProperty('--hint-border',themes[theme].primary);
      hint.style.setProperty('--hint-progress',themes[theme].accent);
      if (window.Native && window.Native.theme) window.Native.theme(theme);
    }

    window.setTheme = function (index) {
      if (locked || !validTheme(index) || index === theme) return;
      theme = index;
      remember('theme',String(theme));
      publishTheme();
      paint();
    };
    publishTheme();

    window.micLevel = function (value) {
      if (frame && !locked) view.level(value);
    };

    function showSettings() {
      if (locked) return;
      cancel();
      if (window.Native && window.Native.settings) window.Native.settings();
      else reason.textContent = '请在 Android 应用中打开「连接与显示」';
    }

    function controls() {
      settings.hidden = locked;
      clockButton.hidden = locked || !frame;
      micButton.hidden = locked || !frame || frame.mic === 'off';
      if (!micButton.hidden) {
        var label = frame.mic === 'muted' ? '取消麦克风静音' :
                    frame.mic === 'live' ? '正在传音，点按静音' : '麦克风待命，点按静音';
        if (frame.mic === 'disconnected') label = '检查麦克风连接与录音权限';
        micButton.setAttribute('aria-label',label);
      }
    }

    function paint() {
      controls();
      if (!frame) return;
      var active = frame.presets[page];
      view.update(active,frame.sensors,{at:frame.at,online:frame.online,
          mic:locked ? 'off' : frame.mic,level:frame.level,theme:theme});
    }

    function switchPage(delta) {
      if (!frame || frame.presets.length < 2) return;
      page = (page+delta+frame.presets.length)%frame.presets.length;
      chosen = frame.presets[page].name;
      remember('preset',chosen);
      paint();
    }

    function cancel() {
      clearTimeout(longPress);
      pressed = null;
      hint.hidden = true;
    }

    // A legacy numeric grace value must never start a new waiting period.
    window.powerState = function (mode, starting) {
      if (mode !== 'normal' && mode !== 'dedicated' && mode !== 'locked') return;
      var changed = locked !== (mode === 'locked');
      locked = mode === 'locked';
      if (locked) cancel();
      if (changed) paint();
      else controls();
      powerHint.hidden = false;
      if (starting === true && mode !== 'normal')
        powerHint.textContent = (locked ? '已锁屏 · ' : '') + '已接通电源，等待电脑启动';
      else if (locked) powerHint.textContent = '已锁屏 · 解锁后可操作';
      else if (mode === 'normal') powerHint.textContent = '普通模式 · 前台常亮';
      else powerHint.textContent = '按系统息屏时间息屏';
    };

    function disconnect() {
      if (!frame) return;
      cancel();
      frame = null;
      controls();
      offline.hidden = false;
      reason.textContent = '正在等待重连...';
      view.update(null,[],{online:false,mic:'off'});
    }

    window.receive = function (next) {
      if (!next || !Array.isArray(next.presets) || !next.presets.length || !Array.isArray(next.sensors)) {
        disconnect();
        return;
      }
      clearTimeout(expiry);
      expiry = setTimeout(disconnect,4500);
      if (!frame) cancel();
      var names = next.presets.map(function (item) { return item.name; });
      var index = names.indexOf(chosen);
      page = index >= 0 ? index : Math.min(page,names.length-1);
      chosen = names[page];
      var state = next.voice === false ? 'off' : next.mic || 'off';
      var effective = next.voice && state === 'off' ? 'disconnected' : state;
      frame = Object.assign({},next,{mic:effective});
      offline.hidden = true;
      paint();
    };

    function begin(event) {
      if (locked || pressed || !event.isPrimary || event.button !== 0 || event.target === settings) {
        cancel();
        return;
      }
      pressed = {id:event.pointerId,x:event.clientX,y:event.clientY,target:event.target,moved:false,
                 started:Date.now()};
      hint.hidden = false;
      longPress = setTimeout(function () {
        cancel();
        if (!document.hidden) showSettings();
      },3000);
    }

    settings.addEventListener('click',showSettings);
    display.addEventListener('contextmenu',function (event) { event.preventDefault(); });
    display.addEventListener('pointerdown',begin);
    display.addEventListener('pointermove',function (event) {
      if (!pressed || event.pointerId !== pressed.id) return;
      if (Math.abs(event.clientX-pressed.x) > 12 || Math.abs(event.clientY-pressed.y) > 12) {
        pressed.moved = true;
        clearTimeout(longPress);
        hint.hidden = true;
      }
    });
    display.addEventListener('pointercancel',cancel);
    display.addEventListener('pointerup',function (event) {
      if (!pressed || event.pointerId !== pressed.id) return;
      var gesture = pressed;
      cancel();
      if (!frame || locked) return;
      var dx = event.clientX-gesture.x, dy = event.clientY-gesture.y;
      if (Math.abs(dx) > Math.max(40,display.clientWidth*0.08) && Math.abs(dx) > Math.abs(dy)*1.6) {
        switchPage(dx < 0 ? 1 : -1);
      } else if (!gesture.moved && Date.now()-gesture.started < 650 && Math.abs(dx) < 13 && Math.abs(dy) < 13 &&
                 document.elementFromPoint(event.clientX,event.clientY) === gesture.target) {
        if (gesture.target === clockButton || gesture.target === micButton) activate(gesture.target);
      }
    });

    function activate(target) {
      if (locked || !frame) return;
      if (target === clockButton) {
        window.setTheme((theme+1)%themes.length);
      } else if (target === micButton && frame.mic !== 'off' && window.Native && window.Native.toggleMic) {
        window.Native.toggleMic();
      }
    }

    // A keyboard or TalkBack click has no pointer sequence.
    [clockButton,micButton].forEach(function (button) {
      button.addEventListener('click',function (event) {
        if (event.detail === 0) activate(button);
      });
    });
    document.addEventListener('visibilitychange',function () {
      if (document.hidden) cancel();
    });
    window.addEventListener('blur',cancel);
    window.addEventListener('pagehide',cancel);
    controls();
  }

  var phone = document.getElementById('phone');
  if (phone) startPhone(phone);

})();
