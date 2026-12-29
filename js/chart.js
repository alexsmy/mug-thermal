/* Термика кружки — график температур на Canvas 2D. */
(function (root) {
  'use strict';

  var W = 760;
  var H = 280;
  var FONT = '"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
  var TIME_WINDOWS = [60, 180, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400, 172800, 345600];
  var TIME_STEPS = [5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 14400, 21600, 43200, 86400, 172800, 345600, 604800, 1209600];
  var Y_STEPS = [5, 10, 15, 20, 25, 50];
  var SERIES = [
    { key: 'solid', color: '#c59bff', width: 2.2 },
    { key: 'wall', color: '#5cc8ff', width: 2.4 },
    { key: 'bottom', color: '#ff7b54', width: 2.4 },
    { key: 'top', color: '#ffcf4a', width: 2.8 }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function fmtTime(sec) {
    var s = Math.max(0, Math.round(sec));
    var m = Math.floor(s / 60);
    var r = s % 60;
    if (m >= 60) {
      var h = Math.floor(m / 60);
      return h + ' ч' + (m % 60 ? ' ' + (m % 60) + ' мин' : '');
    }
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function chooseTimeAxis(lastT) {
    var maxT = 60;
    for (var i = 0; i < TIME_WINDOWS.length; i++) {
      if (lastT <= TIME_WINDOWS[i]) {
        maxT = TIME_WINDOWS[i];
        break;
      }
      if (i === TIME_WINDOWS.length - 1) maxT = Math.ceil(lastT / 3600) * 3600;
    }
    var step = 0;
    for (var k = 0; k < TIME_STEPS.length; k++) {
      if (maxT / TIME_STEPS[k] <= 6) {
        step = TIME_STEPS[k];
        break;
      }
    }
    if (!step || step > maxT) {
      // Очень долгие опыты: не больше 6 делений даже вне таблицы «круглых» шагов.
      step = niceStep(maxT / 6);
      if (step > maxT) step = maxT;
    }
    return { maxT: maxT, step: step };
  }

  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    var pow = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var m = raw / pow;
    var nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10;
    return nice * pow;
  }

  function chooseYAxis(values) {
    var lo = Infinity;
    var hi = -Infinity;
    for (var i = 0; i < values.length; i++) {
      if (typeof values[i] === 'number' && isFinite(values[i])) {
        if (values[i] < lo) lo = values[i];
        if (values[i] > hi) hi = values[i];
      }
    }
    if (!isFinite(lo) || !isFinite(hi)) {
      lo = 15;
      hi = 100;
    }
    var rough = Math.max(20, hi - lo + 8);
    var step = 20;
    for (var k = 0; k < Y_STEPS.length; k++) {
      if (rough / Y_STEPS[k] <= 6) {
        step = Y_STEPS[k];
        break;
      }
    }
    var yMin = Math.max(0, Math.floor((lo - 3) / step) * step);
    var yMax = Math.min(110, Math.ceil((hi + 3) / step) * step);
    if (yMax - yMin < step * 2) yMax = Math.min(110, yMin + step * 2);
    return { min: yMin, max: yMax, step: step };
  }

  function createChartRenderer(canvas) {
    var ctx = canvas.getContext('2d');
    var size = { w: W, h: H, pxRatio: 1 };

    // Рисуем в CSS-пикселях: тогда подписи осей читаемы и на узком смартфоне,
    // где canvas шириной ~300 px (а не 760 логических).
    function ensureSize() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var cssW = canvas.clientWidth || W;
      var cssH = canvas.clientHeight || cssW * H / W;
      var pxRatio = Math.min(dpr, Math.sqrt(1100000 / Math.max(1, cssW * cssH)));
      pxRatio = Math.max(pxRatio, 0.75);
      var pw = Math.max(1, Math.round(cssW * pxRatio));
      var ph = Math.max(1, Math.round(cssH * pxRatio));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      size.w = cssW;
      size.h = cssH;
      size.pxRatio = canvas.width / cssW;
    }

    function render(model) {
      ensureSize();
      model = model || {};
      var samples = model.samples || [];
      var ambient = typeof model.ambientC === 'number' ? model.ambientC : 21;
      var lastT = samples.length ? samples[samples.length - 1].t : 0;
      var timeAxis = chooseTimeAxis(lastT);

      var values = [ambient];
      var hasSolid = false;
      for (var i = 0; i < samples.length; i++) {
        var s = samples[i];
        values.push(s.top, s.bottom, s.wall);
        if (typeof s.solid === 'number') {
          values.push(s.solid);
          hasSolid = true;
        }
      }
      var yAxis = chooseYAxis(values);

      var cw = size.w;
      var ch = size.h;
      var narrow = cw < 430;
      var padL = narrow ? 33 : 46;
      var padR = narrow ? 8 : 16;
      var padT = narrow ? 12 : 16;
      var padB = narrow ? 27 : 36;
      var tickFont = narrow ? 10.5 : 11.5;
      var tickFill = '#8796a6';
      var lineK = narrow ? 0.82 : 1;

      ctx.setTransform(size.pxRatio, 0, 0, size.pxRatio, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      var plotL = padL;
      var plotR = cw - padR;
      var plotT = padT;
      var plotB = ch - padB;
      var plotW = Math.max(10, plotR - plotL);
      var plotH = Math.max(10, plotB - plotT);

      function xOf(t) {
        return plotL + clamp(t / timeAxis.maxT, 0, 1) * plotW;
      }

      function yOf(temp) {
        return plotT + (1 - clamp((temp - yAxis.min) / (yAxis.max - yAxis.min), 0, 1)) * plotH;
      }

      // Сетка и подписи осей.
      ctx.font = '600 ' + tickFont + 'px ' + FONT;
      ctx.fillStyle = tickFill;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      ctx.lineWidth = 1;
      for (var yv = yAxis.min; yv <= yAxis.max + 0.001; yv += yAxis.step) {
        var gy = Math.round(yOf(yv)) + 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.065)';
        ctx.beginPath();
        ctx.moveTo(plotL, gy);
        ctx.lineTo(plotR, gy);
        ctx.stroke();
        ctx.fillText(Math.round(yv) + '°', plotL - (narrow ? 6 : 9), gy);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = tickFill;
      for (var tv = 0; tv <= timeAxis.maxT + 0.001; tv += timeAxis.step) {
        var gx = xOf(tv);
        ctx.strokeStyle = 'rgba(255,255,255,0.045)';
        ctx.beginPath();
        ctx.moveTo(Math.round(gx) + 0.5, plotT);
        ctx.lineTo(Math.round(gx) + 0.5, plotB);
        ctx.stroke();
        var label = fmtTime(tv);
        if (tv === 0) {
          ctx.textAlign = 'left';
        } else if (tv >= timeAxis.maxT - 0.001) {
          ctx.textAlign = 'right';
        } else {
          ctx.textAlign = 'center';
        }
        ctx.fillText(label, gx, plotB + (narrow ? 7 : 10));
      }

      // Оси.
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotL + 0.5, plotT);
      ctx.lineTo(plotL + 0.5, plotB + 0.5);
      ctx.lineTo(plotR, plotB + 0.5);
      ctx.stroke();

      // Линия комнатной температуры.
      var roomY = yOf(ambient);
      if (roomY > plotT && roomY < plotB) {
        ctx.save();
        ctx.strokeStyle = 'rgba(150,165,182,0.55)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(plotL + 2, roomY);
        ctx.lineTo(plotR, roomY);
        ctx.stroke();
        ctx.restore();
      }

      if (!samples.length) {
        ctx.fillStyle = '#93a2b2';
        ctx.font = '600 ' + (narrow ? 12 : 14) + 'px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('График появится после начала заливки', plotL + plotW / 2, plotT + plotH / 2);
        return;
      }

      // Кривые температур.
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotL, plotT - 2, plotW, plotH + 4);
      ctx.clip();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      var stride = Math.max(1, Math.ceil(samples.length / 900));
      for (var si = 0; si < SERIES.length; si++) {
        var def = SERIES[si];
        if (def.key === 'solid' && !hasSolid) continue;
        var started = false;
        ctx.beginPath();
        for (var k = 0; k < samples.length; k += stride) {
          var sm = samples[k];
          var val = sm[def.key];
          if (typeof val !== 'number' || !isFinite(val)) {
            started = false;
            continue;
          }
          var px = xOf(sm.t);
          var py = yOf(val);
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        var last = samples[samples.length - 1];
        var lastVal = last[def.key];
        if (typeof lastVal === 'number' && isFinite(lastVal)) {
          if (!started) ctx.moveTo(xOf(last.t), yOf(lastVal));
          else ctx.lineTo(xOf(last.t), yOf(lastVal));
        }
        ctx.strokeStyle = def.color;
        ctx.lineWidth = def.width * lineK;
        ctx.stroke();
      }
      ctx.restore();

      // Точки на концах линий.
      var lastSample = samples[samples.length - 1];
      for (var ei = 0; ei < SERIES.length; ei++) {
        var d = SERIES[ei];
        if (d.key === 'solid' && !hasSolid) continue;
        var lv = lastSample[d.key];
        if (typeof lv !== 'number' || !isFinite(lv)) continue;
        var ex = xOf(lastSample.t);
        var ey = yOf(lv);
        ctx.beginPath();
        ctx.arc(ex, ey, 4.6 * lineK, 0, Math.PI * 2);
        ctx.fillStyle = '#0d141c';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(ex, ey, 3.1 * lineK, 0, Math.PI * 2);
        ctx.fillStyle = d.color;
        ctx.fill();
      }
    }

    return { render: render, getLogicalSize: function () { return { width: W, height: H }; } };
  }

  root.MugChart = { createChartRenderer: createChartRenderer, SERIES: SERIES, chooseTimeAxis: chooseTimeAxis };
})(typeof window !== 'undefined' ? window : globalThis);
