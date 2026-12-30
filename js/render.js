/* Термика кружки — псевдо-3D рендерер сцены на Canvas 2D (без внешних зависимостей). */
(function (root) {
  'use strict';

  var TAU = Math.PI * 2;
  var SCENE_W = 760;
  var SCENE_H = 600;
  var CX = 420;
  var BASE_Y = 512;
  var PX = 3000;          // пикселей на метр по горизонтали
  var ZPX = 2500;         // пикселей на метр по вертикали
  var DEPTH = 0.34;       // сжатие эллипса глубины
  var ALPHA = 50 * Math.PI / 180; // половина угла вырезанного сектора
  var SIN_A = Math.sin(ALPHA);
  var COS_A = Math.cos(ALPHA);
  var FONT = '"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
  // На узком канвасе (< CROP_WIDTH CSS px) показываем увеличенный кадр вокруг кружки.
  var CROP_WIDTH = 420;
  var MINI_FRAME = { x: 205, y: 138, w: 490, h: 430 };
  var FULL_FRAME = { x: 0, y: 0, w: SCENE_W, h: SCENE_H };

  // Тепловая палитра: 0 °C — глубокий синий, 21 °C — фиолетовый, 55–75 °C — оранжевый, 85–100 °C — жёлтый/кремовый.
  var T_STOPS = [
    [0, [10, 26, 79]],
    [8, [24, 58, 158]],
    [16, [63, 56, 173]],
    [24, [108, 44, 160]],
    [34, [160, 40, 126]],
    [46, [212, 47, 88]],
    [58, [239, 96, 42]],
    [72, [247, 148, 26]],
    [86, [255, 212, 64]],
    [100, [255, 247, 214]]
  ];

  var LUT = (function () {
    var out = [];
    for (var i = 0; i <= 1000; i++) {
      var t = i / 10;
      var k = 0;
      while (k < T_STOPS.length - 2 && t > T_STOPS[k + 1][0]) k++;
      var a = T_STOPS[k];
      var b = T_STOPS[k + 1];
      var f = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
      out.push([
        a[1][0] + (b[1][0] - a[1][0]) * f,
        a[1][1] + (b[1][1] - a[1][1]) * f,
        a[1][2] + (b[1][2] - a[1][2]) * f
      ]);
    }
    return out;
  })();

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function thermalRgb(tempC) {
    var x = clamp(tempC, 0, 100) * 10;
    var i = Math.min(999, Math.floor(x));
    var f = x - i;
    var a = LUT[i];
    var b = LUT[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  function shade(rgb, mul, white) {
    mul = mul === undefined ? 1 : mul;
    white = white || 0;
    return [
      Math.round(clamp(rgb[0] * mul + (255 - rgb[0]) * white, 0, 255)),
      Math.round(clamp(rgb[1] * mul + (255 - rgb[1]) * white, 0, 255)),
      Math.round(clamp(rgb[2] * mul + (255 - rgb[2]) * white, 0, 255))
    ];
  }

  function css(rgb, alpha) {
    alpha = alpha === undefined ? 1 : alpha;
    return 'rgba(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ',' + alpha + ')';
  }

  function thermalCss(tempC, mul, white, alpha) {
    return css(shade(thermalRgb(tempC), mul, white), alpha);
  }

  function colorScale(rgb, mul, alpha) {
    return css(shade(rgb, mul === undefined ? 1 : mul, 0), alpha);
  }

  // Проекция: x — вправо, y — вглубь (положительное — дальше от зрителя), z — вверх от внешнего основания.
  function proj(x, y, z) {
    return [CX + x * PX, BASE_Y - y * DEPTH * PX - z * ZPX];
  }

  function polar(r, phi, z) {
    return proj(r * Math.sin(phi), -r * Math.cos(phi), z);
  }

  function yAt(z) {
    return BASE_Y - z * ZPX;
  }

  function arcPts(r, z, steps) {
    steps = steps || 44;
    var pts = [];
    for (var i = 0; i <= steps; i++) {
      var phi = ALPHA + (TAU - 2 * ALPHA) * (i / steps);
      pts.push(polar(r, phi, z));
    }
    return pts;
  }

  function tracePoly(ctx, pts) {
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
      else ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
  }

  function bandPoly(r, zLo, zHi, steps) {
    var top = arcPts(r, zHi, steps);
    var bot = arcPts(r, zLo, steps);
    return top.concat(bot.reverse());
  }

  function pointInPoly(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1];
      var xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fmtT(temp) {
    return Math.round(temp) + '°';
  }

  // Ломаная по кубической кривой Безье (для ручки и струи переменной толщины).
  function appendCubic(out, p0, c1, c2, p3, n, skipFirst) {
    for (var i = skipFirst ? 1 : 0; i <= n; i++) {
      var t = i / n, u = 1 - t;
      out.push([
        u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1]
      ]);
    }
    return out;
  }

  function sampleQuad(p0, c, p1, n) {
    var out = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n, u = 1 - t;
      out.push([
        u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0],
        u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1]
      ]);
    }
    return out;
  }

  // Полигон «ленты» вокруг ломаной: widthAt(t) — полная толщина в долях 0…1.
  function ribbonPoly(pts, widthAt) {
    var left = [], right = [];
    var n = pts.length;
    for (var i = 0; i < n; i++) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var nx = -dy / len, ny = dx / len;
      var hw = (typeof widthAt === 'function' ? widthAt(n > 1 ? i / (n - 1) : 0) : widthAt) / 2;
      left.push([pts[i][0] + nx * hw, pts[i][1] + ny * hw]);
      right.push([pts[i][0] - nx * hw, pts[i][1] - ny * hw]);
    }
    return left.concat(right.reverse());
  }

  function traceOpen(ctx, pts) {
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
      else ctx.lineTo(pts[i][0], pts[i][1]);
    }
  }

  function createSceneRenderer(canvas) {
    var ctx = canvas.getContext('2d', { alpha: false });
    var state = {
      ctx: ctx,
      highlightKey: null,
      streamAlpha: 0,
      regions: [],
      regionPolys: {},
      frame: FULL_FRAME,
      narrow: false,
      scaleX: 1,
      scaleY: 1
    };

    function ensureSize() {
      var cssW = canvas.clientWidth || SCENE_W;
      var cssH = canvas.clientHeight || (cssW * SCENE_H / SCENE_W);
      var narrow = cssW > 0 && cssW < CROP_WIDTH;
      var frame = narrow ? MINI_FRAME : FULL_FRAME;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var scale = Math.min(dpr, Math.sqrt(1400000 / Math.max(1, cssW * cssH)));
      scale = Math.max(scale, 0.65);
      var w = Math.max(1, Math.round(cssW * scale));
      var h = Math.max(1, Math.round(cssH * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      state.frame = frame;
      state.narrow = narrow;
      state.scaleX = canvas.width / frame.w;
      state.scaleY = canvas.height / frame.h;
      // Класс кропа — единый источник истины для CSS-соотношения сторон и выбора типа подсказки.
      var wrap = canvas.parentElement;
      if (wrap && wrap.classList && wrap.classList.contains('is-crop') !== narrow) {
        wrap.classList.toggle('is-crop', narrow);
      }
    }

    function addRegion(key, label, tempC, detail, poly) {
      var b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      for (var i = 0; i < poly.length; i++) {
        var px = poly[i][0], py = poly[i][1];
        if (px < b.minX) b.minX = px;
        if (px > b.maxX) b.maxX = px;
        if (py < b.minY) b.minY = py;
        if (py > b.maxY) b.maxY = py;
      }
      var reg = { id: state.regions.length, key: key, label: label, tempC: tempC, detail: detail, poly: poly, bounds: b };
      state.regions.push(reg);
      if (!state.regionPolys[key]) state.regionPolys[key] = [];
      state.regionPolys[key].push(poly);
    }

    function drawBackground() {
      var g = ctx.createLinearGradient(0, 0, 0, SCENE_H);
      g.addColorStop(0, '#121c28');
      g.addColorStop(0.55, '#0c131c');
      g.addColorStop(1, '#080d13');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);

      var glow = ctx.createRadialGradient(CX, 250, 20, CX, 300, 400);
      glow.addColorStop(0, 'rgba(255,150,70,0.11)');
      glow.addColorStop(0.5, 'rgba(80,125,190,0.055)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);

      // Едва заметная студийная линия стола.
      var line = ctx.createLinearGradient(80, 0, SCENE_W - 80, 0);
      line.addColorStop(0, 'rgba(255,255,255,0)');
      line.addColorStop(0.5, 'rgba(255,255,255,0.055)');
      line.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(90, 556);
      ctx.lineTo(SCENE_W - 60, 556);
      ctx.stroke();

      var v = ctx.createRadialGradient(SCENE_W / 2, SCENE_H * 0.48, SCENE_H * 0.25, SCENE_W / 2, SCENE_H * 0.5, SCENE_W * 0.74);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(0,0,0,0.4)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
    }

    function drawShadow(geo) {
      var rOutPx = geo.outerRadiusM * PX;
      ctx.save();
      ctx.translate(CX + 16, BASE_Y + 16);
      ctx.scale(1, 0.34);
      var g = ctx.createRadialGradient(0, 0, rOutPx * 0.45, 0, 0, rOutPx * 1.75);
      g.addColorStop(0, 'rgba(0,0,0,0.62)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.3)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rOutPx * 1.75, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    function drawHandle(summary, geo, isGlass) {
      var t = geo.wallThicknessM;
      var x0 = CX + geo.outerRadiusM * PX - 9;
      var yT = yAt(t + geo.innerHeightM * 0.82);
      var yB = yAt(t + geo.innerHeightM * 0.16);
      var ext = geo.outerRadiusM * PX * 0.72;
      var wall = summary.wallTemps;
      var hgt = yB - yT;

      // Ручка переменной толщины: 24 px у корпуса, 18 px на внешней дуге.
      var pts = [];
      appendCubic(pts, [x0, yT], [x0 + ext * 1.05, yT - 6], [x0 + ext * 1.22, yT + hgt * 0.24], [x0 + ext, yT + hgt * 0.5], 18, false);
      appendCubic(pts, [x0 + ext, yT + hgt * 0.5], [x0 + ext * 0.84, yT + hgt * 0.78], [x0 + ext * 0.6, yB + 3], [x0, yB], 18, true);

      function widthAt(s) {
        return 24 - 6 * Math.sin(Math.PI * s);
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      tracePoly(ctx, ribbonPoly(pts, function (s) { return widthAt(s) + 7; }));
      ctx.fillStyle = 'rgba(3,7,11,0.58)';
      ctx.fill();

      var g = ctx.createLinearGradient(0, yT, 0, yB);
      g.addColorStop(0, thermalCss(wall[6], isGlass ? 0.95 : 1.02, isGlass ? 0.08 : 0));
      g.addColorStop(0.32, thermalCss(wall[5], 0.92, isGlass ? 0.06 : 0));
      g.addColorStop(0.68, thermalCss(wall[3], 0.86, 0));
      g.addColorStop(1, thermalCss(wall[1], 0.8, 0));
      tracePoly(ctx, ribbonPoly(pts, widthAt));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(3,7,11,0.28)';
      ctx.lineWidth = 1.2;
      tracePoly(ctx, ribbonPoly(pts, widthAt));
      ctx.stroke();

      // Мягкий блик вдоль верхней кромки ручки.
      ctx.strokeStyle = 'rgba(255,255,255,' + (isGlass ? 0.32 : 0.2) + ')';
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      for (var i = 0; i < pts.length; i++) {
        var hx = pts[i][0] - 4, hy = pts[i][1] - 5;
        if (i === 0) ctx.moveTo(hx, hy);
        else ctx.lineTo(hx, hy);
      }
      ctx.stroke();

      // Небольшие «наплывы» в местах крепления к корпусу.
      ctx.fillStyle = thermalCss(wall[6], isGlass ? 0.98 : 1.04, isGlass ? 0.08 : 0.02);
      ctx.beginPath();
      ctx.ellipse(x0 - 3, yT + 3, 12, 14, -0.12, 0, TAU);
      ctx.fill();
      ctx.fillStyle = thermalCss(wall[1], 0.86, 0);
      ctx.beginPath();
      ctx.ellipse(x0 - 3, yB - 2, 11.5, 12.5, 0.1, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    function bandGradient(rgb, x0, x1, kind, alpha) {
      var g = ctx.createLinearGradient(x0, 0, x1, 0);
      if (kind === 'inner') {
        g.addColorStop(0, colorScale(rgb, 0.46, alpha));
        g.addColorStop(0.3, colorScale(rgb, 0.68, alpha));
        g.addColorStop(0.62, colorScale(rgb, 0.6, alpha));
        g.addColorStop(1, colorScale(rgb, 0.44, alpha));
      } else {
        g.addColorStop(0, colorScale(rgb, 0.64, alpha));
        g.addColorStop(0.26, colorScale(rgb, 0.92, alpha));
        g.addColorStop(0.5, colorScale(rgb, 1.02, alpha));
        g.addColorStop(0.76, colorScale(rgb, 0.86, alpha));
        g.addColorStop(1, colorScale(rgb, 0.66, alpha));
      }
      return g;
    }

    function drawOuterBody(summary, geo, mat) {
      var wall = summary.wallTemps;
      var T = geo.bottomThicknessM;
      var H = geo.innerHeightM;
      var rOut = geo.outerRadiusM;
      var dz = H / wall.length;
      var rOutPx = rOut * PX;
      var hat = mat.id === 'glass';
      var alpha = hat ? 0.8 : 1;

      // Наружная поверхность рисуется одним гладким силуэтом (без «ступенек» на зонах):
      // температура вдоль высоты задаётся вертикальным градиентом по 8 зонам стенки.
      var zTop = T + H + 0.0001;
      var outerPoly = bandPoly(rOut, 0, zTop, 64);
      var yBottom = yAt(0);
      var yTopPx = yAt(zTop);
      var wallGrad = ctx.createLinearGradient(0, yTopPx, 0, yBottom);
      var footFrac = T / zTop;
      wallGrad.addColorStop(0, thermalCss(wall[wall.length - 1], 1.04, 0.04, alpha));
      for (var jj = wall.length - 1; jj >= 0; jj--) {
        var midZ = T + (jj + 0.5) * dz;
        var frac = clamp((zTop - midZ) / zTop, 0.001, 0.999);
        wallGrad.addColorStop(frac, thermalCss(wall[jj], jj % 2 ? 0.98 : 0.93, 0.02, alpha));
      }
      wallGrad.addColorStop(clamp(1 - footFrac * 0.55, 0.98, 0.995), thermalCss(wall[0], 0.84, 0, alpha));
      wallGrad.addColorStop(1, thermalCss(wall[0], 0.7, 0, alpha));
      ctx.fillStyle = wallGrad;
      tracePoly(ctx, outerPoly);
      ctx.fill();
      ctx.strokeStyle = 'rgba(3,7,11,0.42)';
      ctx.lineWidth = 1.2;
      tracePoly(ctx, outerPoly);
      ctx.stroke();

      // Зоны стенки для наведения/нажатия: 1 основание + 8 зон по высоте.
      addRegion('wall-0', 'Стенка · зона 1 из 8 (снизу)', wall[0], 'основание кружки', bandPoly(rOut, 0, T + 0.0001, 48));
      for (var j = 0; j < wall.length; j++) {
        var zLo = T + j * dz;
        var zHi = zLo + dz;
        addRegion('wall-' + j, 'Стенка · зона ' + (j + 1) + ' из 8 (снизу)', wall[j], 'наружная поверхность', bandPoly(rOut, zLo, zHi, 64));
      }

      // Материальный блик, цилиндрическая светотень и текстура поверх тепловой карты.
      ctx.save();
      tracePoly(ctx, outerPoly);
      ctx.clip();
      var cyl = ctx.createLinearGradient(CX - rOutPx, 0, CX + rOutPx, 0);
      cyl.addColorStop(0, 'rgba(3,6,10,0.42)');
      cyl.addColorStop(0.12, 'rgba(3,6,10,0.1)');
      cyl.addColorStop(0.3, 'rgba(255,255,255,0.05)');
      cyl.addColorStop(0.55, 'rgba(255,255,255,0.0)');
      cyl.addColorStop(0.8, 'rgba(3,6,10,0.12)');
      cyl.addColorStop(1, 'rgba(3,6,10,0.46)');
      ctx.fillStyle = cyl;
      ctx.fillRect(CX - rOutPx - 4, yAt(zTop) - rOutPx * DEPTH - 4, rOutPx * 2 + 8, zTop * ZPX + rOutPx * DEPTH * 2 + 12);
      var shine;
      if (mat.id === 'steel') {
        shine = 'rgba(255,255,255,0.34)';
      } else if (mat.id === 'glass') {
        shine = 'rgba(255,255,255,0.28)';
      } else if (mat.id === 'paper') {
        shine = 'rgba(255,255,255,0.04)';
      } else {
        shine = 'rgba(255,255,255,0.11)';
      }
      var hg = ctx.createLinearGradient(CX - rOutPx, 0, CX + rOutPx, 0);
      hg.addColorStop(0, 'rgba(255,255,255,0)');
      hg.addColorStop(0.14, shine);
      hg.addColorStop(0.2, 'rgba(255,255,255,0)');
      hg.addColorStop(0.72, 'rgba(255,255,255,0)');
      hg.addColorStop(0.84, shine);
      hg.addColorStop(0.9, 'rgba(255,255,255,0)');
      ctx.fillStyle = hg;
      ctx.fillRect(CX - rOutPx, yAt(T + H) - rOutPx * DEPTH - 4, rOutPx * 2, T * ZPX + H * ZPX + rOutPx * DEPTH * 2 + 12);

      // Материальные акценты, чтобы керамика, стекло, сталь и бумага различались не только бликом.
      var boxTop = yAt(zTop) - rOutPx * DEPTH - 4;
      var boxH = zTop * ZPX + rOutPx * DEPTH * 2 + 16;
      function stripe(xc, sw, alpha) {
        var sg = ctx.createLinearGradient(xc - sw / 2, 0, xc + sw / 2, 0);
        sg.addColorStop(0, 'rgba(255,255,255,0)');
        sg.addColorStop(0.5, 'rgba(255,255,255,' + alpha + ')');
        sg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sg;
        ctx.fillRect(xc - sw / 2, boxTop, sw, boxH);
      }
      if (mat.id === 'steel') {
        // Холодный металлический отлив и узкие вертикальные блики.
        ctx.fillStyle = 'rgba(160,210,255,0.07)';
        ctx.fillRect(CX - rOutPx, boxTop, rOutPx * 2, boxH);
        stripe(CX - rOutPx * 0.46, rOutPx * 0.1, 0.2);
        stripe(CX - rOutPx * 0.24, rOutPx * 0.045, 0.16);
        stripe(CX + rOutPx * 0.28, rOutPx * 0.07, 0.16);
        stripe(CX + rOutPx * 0.47, rOutPx * 0.035, 0.11);
        ctx.strokeStyle = 'rgba(225,242,255,0.2)';
        ctx.lineWidth = 1;
        for (var st = 0; st < 9; st++) {
          var sxp = CX - rOutPx * 0.7 + st * rOutPx * 0.175;
          ctx.beginPath();
          ctx.moveTo(sxp, boxTop + 18);
          ctx.lineTo(sxp + 1, boxTop + boxH * 0.82);
          ctx.stroke();
        }
      } else if (mat.id === 'glass') {
        // Голубоватая кромка и мягкий световой столб — стекло читается как прозрачное.
        ctx.fillStyle = 'rgba(140,205,255,0.075)';
        ctx.fillRect(CX - rOutPx, boxTop, rOutPx * 2, boxH);
        stripe(CX - rOutPx * 0.18, rOutPx * 0.2, 0.12);
        stripe(CX + rOutPx * 0.62, rOutPx * 0.08, 0.18);
        tracePoly(ctx, outerPoly);
        ctx.strokeStyle = 'rgba(170,225,255,0.36)';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(CX - rOutPx + 7, yAt(T + H * 0.2));
        ctx.lineTo(CX - rOutPx + 9, yAt(T + H * 0.86));
        ctx.stroke();
      } else if (mat.id === 'paper') {
        // Матовая бумага: частые горизонтальные рёбра и короткие волокна.
        ctx.strokeStyle = 'rgba(0,0,0,0.16)';
        ctx.lineWidth = 1.2;
        for (var f = 0; f < 10; f++) {
          var yy = yAt(T + H * (0.09 + f * 0.088)) + f * 1.6;
          ctx.beginPath();
          ctx.moveTo(CX - rOutPx - 6, yy);
          ctx.lineTo(CX + rOutPx + 6, yy + 2);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.055)';
        ctx.lineWidth = 1;
        for (var fb = 0; fb < 16; fb++) {
          var fx = CX - rOutPx * 0.75 + fb * rOutPx * 0.1;
          var fy = yAt(T + H * (0.18 + ((fb * 0.37) % 0.62)));
          ctx.beginPath();
          ctx.moveTo(fx, fy);
          ctx.lineTo(fx + 3, fy + 5);
          ctx.stroke();
        }
      } else {
        // Керамика: широкий мягкий глянцевый отблеск.
        var cg = ctx.createLinearGradient(CX - rOutPx * 0.7, 0, CX - rOutPx * 0.05, 0);
        cg.addColorStop(0, 'rgba(255,255,255,0)');
        cg.addColorStop(0.45, 'rgba(255,255,255,0.1)');
        cg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = cg;
        ctx.fillRect(CX - rOutPx * 0.7, boxTop, rOutPx * 0.65, boxH);
      }
      ctx.restore();
    }

    function contentTopZ(summary, geo) {
      return geo.bottomThicknessM + clamp(summary.fillHeightM, 0, geo.fillHeightM);
    }

    function drawInnerSurfaces(summary, geo, mat) {
      var wall = summary.wallTemps;
      var T = geo.bottomThicknessM;
      var H = geo.innerHeightM;
      var rIn = geo.innerRadiusM;
      var rOut = geo.outerRadiusM;
      var dz = H / wall.length;
      var topZ = contentTopZ(summary, geo);
      var isGlass = mat.id === 'glass';
      var alpha = isGlass ? 0.72 : 1;
      var rInPx = rIn * PX;

      // Внутренняя поверхность задней стенки — видна только выше содержимого.
      // Рисуется одним гладким силуэтом: температура по высоте берётся из 8 зон стенки,
      // а цилиндрическая светотень накладывается горизонтальным градиентом внутри клипа.
      var zInnerHi = T + H - 0.0003;
      if (zInnerHi - topZ > 0.0005) {
        var innerPoly = bandPoly(rIn, topZ, zInnerHi, 64);
        var inGrad = ctx.createLinearGradient(0, yAt(zInnerHi), 0, yAt(topZ));
        var inSpan = zInnerHi - topZ;
        for (var j = wall.length - 1; j >= 0; j--) {
          var zMid = T + (j + 0.5) * dz;
          var fMid = clamp((zInnerHi - zMid) / inSpan, 0, 1);
          inGrad.addColorStop(fMid, thermalCss(wall[j], 0.88, 0, alpha));
        }
        ctx.fillStyle = inGrad;
        tracePoly(ctx, innerPoly);
        ctx.fill();
        ctx.save();
        tracePoly(ctx, innerPoly);
        ctx.clip();
        var inShade = ctx.createLinearGradient(CX - rInPx, 0, CX + rInPx, 0);
        inShade.addColorStop(0, 'rgba(3,6,12,0.52)');
        inShade.addColorStop(0.24, 'rgba(3,6,12,0.3)');
        inShade.addColorStop(0.46, 'rgba(255,255,255,0.1)');
        inShade.addColorStop(0.7, 'rgba(3,6,12,0.12)');
        inShade.addColorStop(1, 'rgba(3,6,12,0.34)');
        ctx.fillStyle = inShade;
        ctx.fillRect(CX - rInPx - 2, yAt(zInnerHi) - rInPx * DEPTH - 4, rInPx * 2 + 4, inSpan * ZPX + rInPx * DEPTH * 2 + 12);
        ctx.restore();
      }

      // Верхний торец (ободок) кружки.
      var rimZ = T + H;
      var rimPoly = arcPts(rOut, rimZ, 44).concat(arcPts(rIn, rimZ, 44).reverse());
      ctx.fillStyle = thermalCss(wall[wall.length - 1], 1.14, isGlass ? 0.2 : 0.1, isGlass ? 0.94 : 1);
      tracePoly(ctx, rimPoly);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      tracePoly(ctx, rimPoly);
      ctx.stroke();
      // Внутренняя фаска ободка: тёмная линия у внутренней кромки отделяет стенку от жидкости.
      traceOpen(ctx, arcPts(rIn, rimZ, 44));
      ctx.strokeStyle = 'rgba(0,0,0,0.36)';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      traceOpen(ctx, arcPts(rIn * 0.985, rimZ - 0.0002, 44));
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
      addRegion('wall-' + (wall.length - 1), 'Стенка · зона ' + wall.length + ' из 8 (снизу)', wall[wall.length - 1], 'верхний ободок кружки', rimPoly);
    }

    function drawSpeckles(ctx, poly, baseTemp, wet, kind) {
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (var i = 0; i < poly.length; i++) {
        if (poly[i][0] < minX) minX = poly[i][0];
        if (poly[i][0] > maxX) maxX = poly[i][0];
        if (poly[i][1] < minY) minY = poly[i][1];
        if (poly[i][1] > maxY) maxY = poly[i][1];
      }
      var rgb = thermalRgb(baseTemp);
      var w = maxX - minX;
      var h = maxY - minY;
      ctx.save();
      tracePoly(ctx, poly);
      ctx.clip();
      function dot(x, y, r, light) {
        ctx.fillStyle = light ? css(shade(rgb, 1.34, 0.08), wet ? 0.45 : 0.62) : css(shade(rgb, 0.5, 0), wet ? 0.5 : 0.68);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
      }
      if (kind === 'tea') {
        // Чай: редкие продолговатые чаинки-штрихи.
        ctx.lineCap = 'round';
        for (var t = 0; t < 26; t++) {
          var tx = minX + ((t * 0.618034 + 0.11) % 1) * w;
          var ty = minY + ((t * 0.414214 + 0.29) % 1) * h;
          var ang = (t * 1.37) % Math.PI;
          var len = 3 + ((t * 0.53) % 1) * 4.5;
          ctx.strokeStyle = t % 3 === 0 ? css(shade(rgb, 1.3, 0.08), wet ? 0.4 : 0.55) : css(shade(rgb, 0.48, 0), wet ? 0.48 : 0.64);
          ctx.lineWidth = 1.2 + ((t * 0.27) % 1) * 0.9;
          ctx.beginPath();
          ctx.moveTo(tx - Math.cos(ang) * len / 2, ty - Math.sin(ang) * len / 2);
          ctx.lineTo(tx + Math.cos(ang) * len / 2, ty + Math.sin(ang) * len / 2);
          ctx.stroke();
        }
      } else if (kind === 'cocoa') {
        // Какао: мелкая пудра.
        for (var c = 0; c < 86; c++) {
          var cx = minX + ((c * 0.754877 + 0.137) % 1) * w;
          var cy = minY + ((c * 0.569840 + 0.271) % 1) * h;
          dot(cx, cy, 0.55 + ((c * 0.371 + 0.13) % 1) * 0.9, c % 3 === 0);
        }
      } else {
        // Кофе (и запасной вариант): мелкая плотная крупа.
        for (var k = 0; k < 52; k++) {
          var bx = minX + ((k * 0.754877 + 0.137) % 1) * w;
          var by = minY + ((k * 0.569840 + 0.271) % 1) * h;
          dot(bx, by, 0.9 + ((k * 0.371 + 0.13) % 1) * 1.9, k % 3 === 0);
        }
      }
      ctx.restore();
    }

    function drawInnerBottom(summary, geo, mat, fillKind) {
      var hasLiquid = summary.totalLiquidMl > 0.02;
      if (hasLiquid) return;
      var T = geo.bottomThicknessM;
      var rIn = geo.innerRadiusM;
      var rInPx = rIn * PX;
      var ry = rInPx * DEPTH;
      var bedH = geo.bedHeightM || 0;
      var bottom = summary.bottomTemps;
      var avg = (bottom[0] + bottom[1]) / 2;

      // Внутреннее дно.
      var floorPoly = [proj(0, 0, T)].concat(arcPts(rIn, T, 40));
      var rgb = thermalRgb(avg);
      var g = ctx.createLinearGradient(CX - rInPx, yAt(T) - ry, CX + rInPx, yAt(T) + ry);
      g.addColorStop(0, css(shade(rgb, 0.72, 0), 1));
      g.addColorStop(0.5, css(shade(rgb, 0.95, 0.03), 1));
      g.addColorStop(1, css(shade(rgb, 0.6, 0), 1));
      ctx.fillStyle = g;
      tracePoly(ctx, floorPoly);
      ctx.fill();
      addRegion('bottom-inner', 'Внутренняя поверхность дна', avg, 'сухая · тепло идёт в основание', floorPoly);

      if (bedH > 0 && summary.solidTempC != null) {
        var zBed = T + bedH;
        var topPoly = [proj(0, 0, zBed)].concat(arcPts(rIn, zBed, 40));
        var sRgb = thermalRgb(summary.solidTempC);
        var sg = ctx.createLinearGradient(CX - rInPx, yAt(zBed) - ry, CX + rInPx, yAt(zBed) + ry);
        sg.addColorStop(0, css(shade(sRgb, 1.1, 0.1), 1));
        sg.addColorStop(0.55, css(shade(sRgb, 1.0, 0.04), 1));
        sg.addColorStop(1, css(shade(sRgb, 0.8, 0), 1));
        ctx.fillStyle = sg;
        tracePoly(ctx, topPoly);
        ctx.fill();
        drawSpeckles(ctx, topPoly, summary.solidTempC, false, fillKind);
        addRegion('solid', summary.solidName || 'Наполнитель', summary.solidTempC, 'сухой наполнитель на дне', topPoly);
      }
    }

    function drawCutFaces(summary, geo, mat, fillKind) {
      var T = geo.bottomThicknessM;
      var H = geo.innerHeightM;
      var rIn = geo.innerRadiusM;
      var rOut = geo.outerRadiusM;
      var dz = H / summary.wallTemps.length;
      var bedH = geo.bedHeightM || 0;
      var liqH = geo.liquidLayerHeightM || 0;
      var wall = summary.wallTemps;
      var liq = summary.liquidTemps;
      var bottom = summary.bottomTemps;
      var layerFill = summary.layerFill01;
      var sides = [1, -1];
      var isGlass = mat.id === 'glass';
      var wallAlpha = isGlass ? 0.95 : 1;
      var rBoundary = rIn / Math.SQRT2;

      function facePoly(side, r0, r1, z0, z1) {
        var phi = side * ALPHA;
        return [polar(r0, phi, z1), polar(r1, phi, z1), polar(r1, phi, z0), polar(r0, phi, z0)];
      }

      function fillFace(side, r0, r1, z0, z1, rgb, light, alpha) {
        var poly = facePoly(side, r0, r1, z0, z1);
        var xa = CX + side * r0 * SIN_A * PX;
        var xb = CX + side * r1 * SIN_A * PX;
        var g = ctx.createLinearGradient(xa, 0, xb, 0);
        var c0 = shade(rgb, light * (side > 0 ? 1.02 : 0.92));
        var c1 = shade(rgb, light * (side > 0 ? 0.87 : 0.72));
        g.addColorStop(0, css(c0, alpha));
        g.addColorStop(1, css(c1, alpha));
        ctx.fillStyle = g;
        ctx.strokeStyle = g;
        ctx.lineWidth = 0.65;
        tracePoly(ctx, poly);
        ctx.fill();
        ctx.stroke();
        return poly;
      }

      // 1. Дно в разрезе: 2 температурные зоны + нижний поясок стенки.
      for (var si = 0; si < sides.length; si++) {
        var s = sides[si];
        var light = s > 0 ? 1.06 : 0.84;
        var pCenter = fillFace(s, 0, rBoundary, 0, T, thermalRgb(bottom[0]), light, 1);
        addRegion('bottom-center', 'Дно · центральная зона', bottom[0], 'нижняя поверхность под содержимым', pCenter);
        var pOuter = fillFace(s, rBoundary, rIn, 0, T, thermalRgb(bottom[1]), s > 0 ? 1.0 : 0.8, 1);
        addRegion('bottom-outer', 'Дно · периферийная зона', bottom[1], 'нижняя поверхность у стенок', pOuter);
        var pFoot = fillFace(s, rIn, rOut, 0, T, thermalRgb(wall[0]), s > 0 ? 0.78 : 0.6, wallAlpha);
        addRegion('wall-0', 'Стенка · зона 1 из 8 (снизу)', wall[0], 'нижний поясок у дна', pFoot);
      }
      // Светлая кромка нижнего среза: убирает ощущение «бумажного самолётика» на стыке дна.
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 1.3;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (var se = 0; se < sides.length; se++) {
        var phiB = sides[se] * ALPHA;
        var b0 = polar(0, phiB, 0);
        var b1 = polar(rOut, phiB, 0);
        ctx.beginPath();
        ctx.moveTo(b0[0], b0[1]);
        ctx.lineTo(b1[0], b1[1]);
        ctx.stroke();
      }
      ctx.restore();

      // 2. Слой наполнителя у дна (сухой или намокший).
      if (bedH > 0 && summary.solidTempC != null) {
        for (var sb = 0; sb < sides.length; sb++) {
          var sbSide = sides[sb];
          var solidPoly = fillFace(sbSide, 0, rIn, T, T + bedH, thermalRgb(summary.solidTempC), sbSide > 0 ? 1.05 : 0.82, 1);
          drawSpeckles(ctx, solidPoly, summary.solidTempC, !!summary.solidWet, fillKind);
          addRegion('solid', summary.solidName || 'Наполнитель', summary.solidTempC,
            summary.solidWet ? 'наполнитель у дна · намок и отдаёт тепло' : 'наполнитель у дна · пока сухой', solidPoly);
        }
      }

      // 3. Слои жидкости.
      if (liqH > 0) {
        for (var sl = 0; sl < sides.length; sl++) {
          var ls = sides[sl];
          for (var i = 0; i < liq.length; i++) {
            var f = clamp(layerFill[i] || 0, 0, 1);
            if (f <= 0.001) continue;
            var z0 = T + bedH + i * liqH;
            var z1 = z0 + liqH * f;
            var lp = fillFace(ls, 0, rIn, z0, z1, thermalRgb(liq[i]), ls > 0 ? 1.06 : 0.8, 1);
            var detail = f < 0.995 ? 'заполнен на ' + Math.round(f * 100) + '%' : (i === 0 ? 'самый нижний слой, у дна' : 'слой ' + (i + 1) + ' из 8, снизу вверх');
            addRegion('liq-' + i, 'Жидкость · слой ' + (i + 1) + ' из 8 (снизу)', liq[i], detail, lp);
          }
        }
      }

      // 4. Стенка в разрезе: 8 зон по высоте.
      for (var sw = 0; sw < sides.length; sw++) {
        var ws = sides[sw];
        for (var j = 0; j < wall.length; j++) {
          var wz0 = T + j * dz;
          var wz1 = wz0 + dz;
          // Срез стенки темнее соседних слоёв жидкости — толщина стенки читается даже на жёлтом.
          var wp = fillFace(ws, rIn, rOut, wz0, wz1, thermalRgb(wall[j]), ws > 0 ? 0.82 : 0.62, wallAlpha);
          var wet = summary.wetWallFraction[j] || 0;
          var wetText = wet > 0.97 ? 'смочена жидкостью' : wet > 0.03 ? 'смочена частично' : 'сухая';
          addRegion('wall-' + j, 'Стенка · зона ' + (j + 1) + ' из 8 (снизу)', wall[j], wetText, wp);
        }
        // Тонкие швы между зонами на срезе стенки.
        ctx.save();
        ctx.strokeStyle = 'rgba(0,0,0,0.24)';
        ctx.lineWidth = 1;
        for (var k = 0; k <= wall.length; k++) {
          var zz = T + k * dz;
          var a = polar(rIn, ws * ALPHA, zz);
          var b = polar(rOut, ws * ALPHA, zz);
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
        }
        // Светлый кант по внутренней кромке среза — граница «жидкость–стенка».
        var e0 = polar(rIn, ws * ALPHA, T);
        var e1 = polar(rIn, ws * ALPHA, T + H);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(e0[0], e0[1]);
        ctx.lineTo(e1[0], e1[1]);
        ctx.stroke();
        ctx.restore();
      }
    }

    function drawLiquidTop(summary, geo, visualTime) {
      var hasLiquid = summary.totalLiquidMl > 0.02;
      if (!hasLiquid) return;
      var rIn = geo.innerRadiusM;
      var rInPx = rIn * PX;
      var ry = rInPx * DEPTH;
      var zTop = contentTopZ(summary, geo);
      var yc = yAt(zTop);
      var center = [CX, yc];
      var arc = arcPts(rIn, zTop, 48);
      var poly = [center].concat(arc);
      var rgb = thermalRgb(summary.topLiquidTempC);
      var g = ctx.createLinearGradient(CX - rInPx, yc - ry, CX + rInPx, yc + ry);
      g.addColorStop(0, css(shade(rgb, 1.1, 0.14), 1));
      g.addColorStop(0.5, css(shade(rgb, 1.02, 0.06), 1));
      g.addColorStop(1, css(shade(rgb, 0.82, 0), 1));

      ctx.save();
      tracePoly(ctx, poly);
      ctx.fillStyle = g;
      ctx.fill();
      tracePoly(ctx, poly);
      ctx.clip();

      // Мягкий блик у дальней кромки поверхности.
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(CX, yc, rInPx * 0.86, ry * 0.86, 0, Math.PI * 1.12, Math.PI * 1.86);
      ctx.stroke();

      // Круги от струи.
      if (summary.pouring && state.streamAlpha > 0.03) {
        for (var k = 0; k < 3; k++) {
          var ph = ((visualTime * 1.7 + k / 3) % 1 + 1) % 1;
          var rx = 8 + ph * 46;
          ctx.strokeStyle = 'rgba(255,255,255,' + (0.42 * (1 - ph) * state.streamAlpha).toFixed(3) + ')';
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.ellipse(CX + 4, yc + 1.5, rx, rx * DEPTH, 0, 0, TAU);
          ctx.stroke();
        }
      }
      ctx.restore();

      addRegion('liquid-top', 'Поверхность жидкости', summary.topLiquidTempC, 'верхний слой · испарение и теплоотдача в воздух', poly);
    }

    function drawSteam(summary, geo, visualTime) {
      if (summary.topLiquidTempC == null) return;
      // Пар привязан к температуре поверхности: плавно появляется после ~45 °C и усиливается к 90 °C.
      var sK = clamp((summary.topLiquidTempC - 42) / 48, 0, 1);
      if (sK < 0.025) return;
      var rInPx = geo.innerRadiusM * PX;
      var zTop = contentTopZ(summary, geo);
      var baseY = yAt(zTop) - rInPx * DEPTH * 0.58;
      ctx.save();
      ctx.lineCap = 'round';
      for (var k = 0; k < 5; k++) {
        var ph = ((visualTime * 0.12 + k * 0.21) % 1 + 1) % 1;
        var bx = CX + (k - 2) * rInPx * 0.29 + Math.sin(ph * TAU + k * 1.9) * 10;
        var topY = baseY - 24 - ph * (112 + sK * 30);
        var a = Math.sin(Math.PI * ph) * (0.03 + sK * 0.3);
        ctx.strokeStyle = 'rgba(238,246,255,' + a.toFixed(3) + ')';
        ctx.lineWidth = 5 + ph * 8 + sK * 3;
        ctx.beginPath();
        ctx.moveTo(bx, baseY + 4);
        ctx.bezierCurveTo(bx - 10, baseY - 26 - ph * 18, bx + 18 + Math.sin(ph * TAU + k) * 14, topY + 38, bx - 4 + Math.sin(ph * TAU + k * 2) * 13, topY);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawStream(summary, geo, sim, visualTime) {
      if (state.streamAlpha <= 0.02) return;
      var a = state.streamAlpha;
      var topZ = contentTopZ(summary, geo);
      var impactX = CX + 4;
      var impactY = yAt(topZ) + 2;
      var startX = CX + 46;
      // Струя начинается у верхней кромки текущего кадра: на мобильном кадр обрезан сверху.
      var frameTop = state.frame.y;
      var startY = frameTop + 16;
      var w = 4.5 + clamp((sim.config.flowMlS || 15) / 6, 1, 7);
      var wob = Math.sin(visualTime * 19) * 1.5 * a;
      var wob2 = Math.sin(visualTime * 13 + 1.1) * 0.9 * a;
      var midY = (startY + impactY) / 2;
      var pts = sampleQuad([startX, startY], [startX - 10 + wob, midY], [impactX, impactY], 20);

      function taper(t) {
        return w * (1.08 - 0.36 * t) * (1 + 0.06 * Math.sin(visualTime * 11 + t * 8) * a);
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Небольшой носик-источник у верхней кромки кадра.
      var spTop = frameTop - 12;
      var spoutPts = sampleQuad([startX + 76, spTop], [startX + 58, startY - 18 + wob2], [startX + 4, startY + 4], 14);
      tracePoly(ctx, ribbonPoly(spoutPts, function (t) { return 28 - 15 * t; }));
      var spoutGrad = ctx.createLinearGradient(startX + 10, spTop, startX + 50, startY + 10);
      spoutGrad.addColorStop(0, 'rgba(66,82,100,0.97)');
      spoutGrad.addColorStop(0.55, 'rgba(120,138,158,0.96)');
      spoutGrad.addColorStop(1, 'rgba(190,206,222,0.94)');
      ctx.fillStyle = spoutGrad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(3,7,12,0.5)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      traceOpen(ctx, spoutPts.map(function (p) { return [p[0] - 2, p[1] - 5]; }));
      ctx.strokeStyle = 'rgba(255,255,255,0.26)';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Голубоватая тень и тёплая кремовая струя с сужением к точке удара.
      tracePoly(ctx, ribbonPoly(pts, function (t) { return taper(t) + 7; }));
      ctx.fillStyle = 'rgba(120,185,245,' + (0.2 * a).toFixed(3) + ')';
      ctx.fill();

      var sg = ctx.createLinearGradient(0, startY, 0, impactY);
      sg.addColorStop(0, css([255, 244, 224], 0.92 * a));
      sg.addColorStop(0.55, css([255, 230, 190], 0.82 * a));
      sg.addColorStop(1, css([255, 245, 225], 0.92 * a));
      tracePoly(ctx, ribbonPoly(pts, taper));
      ctx.fillStyle = sg;
      ctx.fill();

      tracePoly(ctx, ribbonPoly(pts, function (t) { return Math.max(1.4, taper(t) * 0.3); }));
      ctx.fillStyle = 'rgba(255,255,255,' + (0.42 * a).toFixed(3) + ')';
      ctx.fill();

      // Тёплые брызги в точке удара.
      for (var k = 0; k < 8; k++) {
        var p = ((visualTime * 2.6 + k * 0.17) % 1 + 1) % 1;
        var dx = impactX + (k - 3.5) * 8.5 * (0.35 + p * 0.85);
        var dy = impactY - 10 - 26 * p + 48 * p * p;
        ctx.fillStyle = 'rgba(255,238,212,' + (0.56 * (1 - p) * a).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(dx, dy, 2.5 - 1.5 * p, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawHighlight() {
      if (!state.highlightKey) return;
      var polys = state.regionPolys[state.highlightKey];
      if (!polys || !polys.length) return;
      ctx.save();
      ctx.lineJoin = 'round';
      for (var i = 0; i < polys.length; i++) {
        tracePoly(ctx, polys[i]);
        ctx.strokeStyle = 'rgba(4,8,12,0.65)';
        ctx.lineWidth = 4.5;
        ctx.stroke();
        tracePoly(ctx, polys[i]);
        ctx.strokeStyle = 'rgba(255,255,255,0.94)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawLeader(fromX, fromY, toX, toY) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(fromX, fromY);
      ctx.lineTo(fromX + 12, fromY);
      ctx.lineTo(toX, toY);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.beginPath();
      ctx.arc(toX, toY, 2.6, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    function drawPill(x, y, text, accentTemp) {
      ctx.save();
      ctx.font = '700 21px ' + FONT;
      var textW = ctx.measureText(text).width;
      var h = 37;
      var padL = 13;
      var dot = 8;
      var gap = 8;
      var padR = 14;
      var w = padL + dot + gap + textW + padR;
      if (x + w > SCENE_W - 10) x = SCENE_W - 10 - w;
      if (x < 10) x = 10;
      if (y < 8) y = 8;
      var ar = thermalRgb(accentTemp);
      roundRect(ctx, x, y, w, h, 12);
      ctx.fillStyle = 'rgba(7,11,16,0.82)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = css(shade(ar, 1.06, 0.08), 1);
      ctx.beginPath();
      ctx.arc(x + padL + dot / 2, y + h / 2, dot / 2, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.38)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#f4f7fa';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(text, x + padL + dot + gap, y + h / 2 + 0.5);
      ctx.restore();
      return { x: x, y: y, w: w, h: h };
    }

    function drawLabels(summary, geo, sim) {
      // На узком экране пилюли дублируют полосу показаний и занимают треть кадра — не рисуем их.
      if (state.narrow) return;
      var T = geo.bottomThicknessM;
      var H = geo.innerHeightM;
      var rIn = geo.innerRadiusM;
      var rOut = geo.outerRadiusM;
      var rInPx = rIn * PX;
      var ry = rInPx * DEPTH;
      var hasLiquid = summary.totalLiquidMl > 0.02;
      var bedH = geo.bedHeightM || 0;
      var hasSolid = bedH > 0 && summary.solidTempC != null;
      var topZ = contentTopZ(summary, geo);
      var topText, topTemp, topAnchor, topY;

      if (hasLiquid) {
        topText = 'Верх · ' + fmtT(summary.topLiquidTempC);
        topTemp = summary.topLiquidTempC;
        topAnchor = [CX - rInPx * 0.5, yAt(topZ) - ry * 0.42];
        topY = clamp(yAt(topZ) - ry - 52, 10, 336);
      } else if (hasSolid) {
        var shortName = ({ coffee: 'Кофе', tea: 'Чай', cocoa: 'Какао' })[sim.config.presetId] || 'Наполнитель';
        topText = shortName + ' (сухой) · ' + fmtT(summary.solidTempC);
        topTemp = summary.solidTempC;
        topAnchor = [CX - rInPx * 0.42, yAt(T + bedH) - ry * 0.22];
        topY = clamp(yAt(T + H) - ry - 54, 10, 336);
      } else {
        topText = 'Кружка пустая · ' + fmtT(sim.config.roomTempC);
        topTemp = sim.config.roomTempC;
        topAnchor = [CX - rInPx * 0.38, yAt(T + H) - ry * 0.38];
        topY = clamp(yAt(T + H) - ry - 54, 10, 336);
      }

      var topPill = drawPill(16, topY, topText, topTemp);

      var zW = T + H * 0.5;
      var targetW = polar((rIn + rOut) / 2, -ALPHA, zW);
      var wallY = clamp(yAt(zW) - 22, topPill.y + topPill.h + 14, 438);
      var wallPill = drawPill(16, wallY, 'Стенка · ' + fmtT(summary.wallAvgC), summary.wallAvgC);

      var zB = T * 0.52;
      var targetB = polar(rIn * 0.62, -ALPHA, zB);
      var botY = clamp(targetB[1] - 28, wallPill.y + wallPill.h + 12, 488);
      var botPill = drawPill(16, botY, 'Дно · ' + fmtT(summary.bottomAvgC), summary.bottomAvgC);

      // Линии-выноски от подписей к зонам.
      drawLeader(wallPill.x + wallPill.w, wallPill.y + wallPill.h / 2, targetW[0], targetW[1]);
      drawLeader(botPill.x + botPill.w, botPill.y + botPill.h / 2, targetB[0], targetB[1]);
      drawLeader(topPill.x + topPill.w, topPill.y + topPill.h - 8, topAnchor[0], topAnchor[1]);

      ctx.save();
      ctx.font = '600 21px ' + FONT;
      ctx.fillStyle = 'rgba(255,255,255,0.56)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('наведите или коснитесь зоны → °C', 16, 13);
      ctx.restore();
    }

    function reset() {
      state.streamAlpha = 0;
      state.highlightKey = null;
      state.regions = [];
      state.regionPolys = {};
      state.lastRegions = [];
    }

    function render(sim, summary, opts) {
      opts = opts || {};
      ensureSize();
      state.regions = [];
      state.regionPolys = {};
      var target = summary.pouring ? 1 : 0;
      var dtReal = clamp(opts.dtReal || 0, 0, 0.1);
      if (dtReal > 0) {
        state.streamAlpha += (target - state.streamAlpha) * Math.min(1, dtReal * 13);
        if (target === 0 && state.streamAlpha < 0.015) state.streamAlpha = 0;
        state.streamAlpha = clamp(state.streamAlpha, 0, 1);
      } else if (summary.phase === 'ready') {
        state.streamAlpha = 0;
      }

      var geo = summary.geometry;
      var mat = sim.material || { id: 'ceramic' };
      var visualTime = opts.visualTime || 0;

      // Кадр: полный (760×600) или мобильный кроп 490×430 вокруг кружки.
      ctx.setTransform(state.scaleX, 0, 0, state.scaleY, -state.frame.x * state.scaleX, -state.frame.y * state.scaleY);
      ctx.globalAlpha = 1;
      drawBackground();
      drawShadow(geo);
      drawHandle(summary, geo, mat.id === 'glass');
      drawOuterBody(summary, geo, mat);
      drawInnerSurfaces(summary, geo, mat);
      drawInnerBottom(summary, geo, mat, sim.config.presetId);
      drawCutFaces(summary, geo, mat, sim.config.presetId);
      drawLiquidTop(summary, geo, visualTime);
      drawSteam(summary, geo, visualTime);
      drawStream(summary, geo, sim, visualTime);
      drawHighlight();
      drawLabels(summary, geo, sim);
      state.lastRegions = state.regions;
    }

    function toLogical(clientX, clientY) {
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      var f = state.frame;
      return {
        x: f.x + (clientX - rect.left) / rect.width * f.w,
        y: f.y + (clientY - rect.top) / rect.height * f.h,
        rect: rect,
        frame: f
      };
    }

    function hitTest(clientX, clientY) {
      var regions = state.lastRegions || [];
      if (!regions.length) return null;
      var pt = toLogical(clientX, clientY);
      if (!pt) return null;
      for (var i = regions.length - 1; i >= 0; i--) {
        if (pointInPoly(pt.x, pt.y, regions[i].poly)) return regions[i];
      }
      return null;
    }

    // Ближайшая зона в пределах maxCssPx от пальца/курсора: спасает тонкие стенки и дно.
    function nearestRegion(clientX, clientY, maxCssPx) {
      var regions = state.lastRegions || [];
      if (!regions.length) return null;
      var pt = toLogical(clientX, clientY);
      if (!pt) return null;
      var maxLogical = (maxCssPx == null ? 18 : maxCssPx) * pt.frame.w / pt.rect.width;
      var best = null, bestD = Infinity;
      for (var i = regions.length - 1; i >= 0; i--) {
        var reg = regions[i];
        var b = reg.bounds;
        if (!b) continue;
        var dx = pt.x < b.minX ? b.minX - pt.x : (pt.x > b.maxX ? pt.x - b.maxX : 0);
        var dy = pt.y < b.minY ? b.minY - pt.y : (pt.y > b.maxY ? pt.y - b.maxY : 0);
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) {
          bestD = d;
          best = reg;
        }
      }
      if (best && bestD <= maxLogical) return best;
      return null;
    }

    return {
      render: render,
      hitTest: hitTest,
      nearestRegion: nearestRegion,
      reset: reset,
      setHighlight: function (key) {
        state.highlightKey = key || null;
      },
      // preferId — индекс конкретного полигона, по которому попал курсор/палец:
      // у одного ключа (стенка, дно) бывает несколько областей с разными пояснениями.
      getRegion: function (key, preferId) {
        var regions = state.lastRegions || [];
        if (typeof preferId === 'number' && regions[preferId] && regions[preferId].key === key) {
          return regions[preferId];
        }
        for (var i = regions.length - 1; i >= 0; i--) {
          if (regions[i].key === key) return regions[i];
        }
        return null;
      },
      getLogicalSize: function () {
        return { width: SCENE_W, height: SCENE_H };
      },
      getFrame: function () {
        return { x: state.frame.x, y: state.frame.y, width: state.frame.w, height: state.frame.h, narrow: state.narrow };
      },
      isNarrow: function () { return state.narrow; }
    };
  }

  root.MugRender = {
    createSceneRenderer: createSceneRenderer,
    thermalRgb: thermalRgb,
    thermalCss: thermalCss,
    T_STOPS: T_STOPS,
    CROP_WIDTH: CROP_WIDTH,
    MINI_FRAME: MINI_FRAME
  };
})(typeof window !== 'undefined' ? window : globalThis);
