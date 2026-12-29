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

  function createSceneRenderer(canvas) {
    var ctx = canvas.getContext('2d', { alpha: false });
    var state = {
      ctx: ctx,
      highlightKey: null,
      streamAlpha: 0,
      regions: [],
      regionPolys: {},
      scale: 0
    };

    function ensureSize() {
      var cssW = canvas.clientWidth || SCENE_W;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var scale = Math.min(dpr, Math.sqrt(1400000 / (SCENE_W * SCENE_H)));
      if (cssW > 0) {
        var pxW = Math.round(cssW * dpr);
        scale = Math.min(dpr, pxW / SCENE_W, Math.sqrt(1400000 / (SCENE_W * SCENE_H)));
        scale = Math.max(scale, 0.6);
      }
      var w = Math.round(SCENE_W * scale);
      var h = Math.round(SCENE_H * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      state.scale = canvas.width / SCENE_W;
    }

    function addRegion(key, label, tempC, detail, poly) {
      var reg = { key: key, label: label, tempC: tempC, detail: detail, poly: poly };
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

      function path(ox, oy) {
        ctx.beginPath();
        ctx.moveTo(x0 + ox, yT + oy);
        ctx.bezierCurveTo(x0 + ext * 1.05 + ox, yT - 6 + oy, x0 + ext * 1.22 + ox, yT + (yB - yT) * 0.24 + oy, x0 + ext + ox, yT + (yB - yT) * 0.5 + oy);
        ctx.bezierCurveTo(x0 + ext * 0.84 + ox, yT + (yB - yT) * 0.78 + oy, x0 + ext * 0.6 + ox, yB + 3 + oy, x0 + ox, yB + oy);
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(3,7,11,0.6)';
      ctx.lineWidth = 31;
      path(0, 0);
      ctx.stroke();

      var g = ctx.createLinearGradient(0, yT, 0, yB);
      g.addColorStop(0, thermalCss(wall[6], isGlass ? 0.95 : 1.02, isGlass ? 0.08 : 0));
      g.addColorStop(0.32, thermalCss(wall[5], 0.92, isGlass ? 0.06 : 0));
      g.addColorStop(0.68, thermalCss(wall[3], 0.86, 0));
      g.addColorStop(1, thermalCss(wall[1], 0.8, 0));
      ctx.strokeStyle = g;
      ctx.lineWidth = 24;
      path(0, 0);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255,255,255,' + (isGlass ? 0.3 : 0.2) + ')';
      ctx.lineWidth = 4.5;
      path(-5, -5);
      ctx.stroke();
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
      if (mat.id === 'paper') {
        ctx.strokeStyle = 'rgba(0,0,0,0.1)';
        ctx.lineWidth = 1;
        for (var f = 0; f < 6; f++) {
          var yy = yAt(T + H * (0.14 + f * 0.145)) + f * 3;
          ctx.beginPath();
          ctx.moveTo(CX - rOutPx - 6, yy);
          ctx.lineTo(CX + rOutPx + 6, yy + 2);
          ctx.stroke();
        }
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
      addRegion('wall-' + (wall.length - 1), 'Стенка · зона ' + wall.length + ' из 8 (снизу)', wall[wall.length - 1], 'верхний ободок кружки', rimPoly);
    }

    function drawSpeckles(ctx, poly, baseTemp, wet) {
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
      for (var k = 0; k < 46; k++) {
        var bx = minX + ((k * 0.754877 + 0.137) % 1) * w;
        var by = minY + ((k * 0.569840 + 0.271) % 1) * h;
        var rr = 1.1 + ((k * 0.371 + 0.13) % 1) * 2.2;
        ctx.fillStyle = k % 3 === 0
          ? css(shade(rgb, 1.34, 0.08), wet ? 0.45 : 0.62)
          : css(shade(rgb, 0.5, 0), wet ? 0.5 : 0.68);
        ctx.beginPath();
        ctx.arc(bx, by, rr, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawInnerBottom(summary, geo, mat) {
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
        drawSpeckles(ctx, topPoly, summary.solidTempC, false);
        addRegion('solid', summary.solidName || 'Наполнитель', summary.solidTempC, 'сухой наполнитель на дне', topPoly);
      }
    }

    function drawCutFaces(summary, geo, mat) {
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
        var pFoot = fillFace(s, rIn, rOut, 0, T, thermalRgb(wall[0]), s > 0 ? 0.86 : 0.68, wallAlpha);
        addRegion('wall-0', 'Стенка · зона 1 из 8 (снизу)', wall[0], 'нижний поясок у дна', pFoot);
      }

      // 2. Слой наполнителя у дна (сухой или намокший).
      if (bedH > 0 && summary.solidTempC != null) {
        for (var sb = 0; sb < sides.length; sb++) {
          var sbSide = sides[sb];
          var solidPoly = fillFace(sbSide, 0, rIn, T, T + bedH, thermalRgb(summary.solidTempC), sbSide > 0 ? 1.05 : 0.82, 1);
          drawSpeckles(ctx, solidPoly, summary.solidTempC, !!summary.solidWet);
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
          var wp = fillFace(ws, rIn, rOut, wz0, wz1, thermalRgb(wall[j]), ws > 0 ? 1.05 : 0.78, wallAlpha);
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
      var sK = clamp((summary.evapRateGPerHour - 2.5) / 24, 0, 1);
      if (sK < 0.025) return;
      var rInPx = geo.innerRadiusM * PX;
      var zTop = contentTopZ(summary, geo);
      var baseY = yAt(zTop) - rInPx * DEPTH * 0.58;
      ctx.save();
      ctx.lineCap = 'round';
      for (var k = 0; k < 4; k++) {
        var ph = ((visualTime * 0.13 + k * 0.27) % 1 + 1) % 1;
        var bx = CX + (k - 1.5) * rInPx * 0.34 + Math.sin(ph * TAU + k * 1.9) * 10;
        var topY = baseY - 30 - ph * 122;
        var a = Math.sin(Math.PI * ph) * (0.07 + sK * 0.24);
        ctx.strokeStyle = 'rgba(236,245,255,' + a.toFixed(3) + ')';
        ctx.lineWidth = 6 + ph * 7;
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
      var startX = CX + 44;
      var startY = -6;
      var midY = (startY + impactY) / 2;
      var w = 5 + clamp((sim.config.flowMlS || 15) / 5, 1, 8);
      var wob = Math.sin(visualTime * 21) * 1.2 * a;

      function streamPath(ox) {
        ctx.beginPath();
        ctx.moveTo(startX + ox, startY);
        ctx.quadraticCurveTo(startX - 6 + ox + wob, midY, impactX + ox, impactY);
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      var sg = ctx.createLinearGradient(0, 0, 0, impactY);
      sg.addColorStop(0, 'rgba(215,240,255,0)');
      sg.addColorStop(0.08, css([215, 240, 255], 0.88 * a));
      sg.addColorStop(0.6, css([187, 226, 255], 0.72 * a));
      sg.addColorStop(1, css([232, 247, 255], 0.86 * a));

      streamPath(0);
      ctx.strokeStyle = 'rgba(140,205,255,' + (0.18 * a).toFixed(3) + ')';
      ctx.lineWidth = w + 7;
      ctx.stroke();

      streamPath(0);
      ctx.strokeStyle = sg;
      ctx.lineWidth = w;
      ctx.stroke();

      streamPath(-1.4);
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.62 * a).toFixed(3) + ')';
      ctx.lineWidth = Math.max(1.4, w * 0.3);
      ctx.stroke();

      for (var k = 0; k < 5; k++) {
        var p = ((visualTime * 2.6 + k * 0.21) % 1 + 1) % 1;
        var dx = impactX + (k - 2) * 10 * (0.35 + p * 0.8);
        var dy = impactY - 10 - 28 * p + 46 * p * p;
        ctx.fillStyle = 'rgba(214,242,255,' + (0.5 * (1 - p) * a).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(dx, dy, 2.3 - 1.3 * p, 0, TAU);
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
        topText = 'Верх жидкости · ' + fmtT(summary.topLiquidTempC);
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
      var wallPill = drawPill(16, wallY, 'Стенка · среднее ' + fmtT(summary.wallAvgC), summary.wallAvgC);

      var zB = T * 0.52;
      var targetB = polar(rIn * 0.62, -ALPHA, zB);
      var botY = clamp(targetB[1] - 28, wallPill.y + wallPill.h + 12, 488);
      var botPill = drawPill(16, botY, 'Дно · среднее ' + fmtT(summary.bottomAvgC), summary.bottomAvgC);

      // Линии-выноски от подписей к зонам.
      drawLeader(wallPill.x + wallPill.w, wallPill.y + wallPill.h / 2, targetW[0], targetW[1]);
      drawLeader(botPill.x + botPill.w, botPill.y + botPill.h / 2, targetB[0], targetB[1]);
      drawLeader(topPill.x + topPill.w, topPill.y + topPill.h - 8, topAnchor[0], topAnchor[1]);

      ctx.save();
      ctx.font = '600 21px ' + FONT;
      ctx.fillStyle = 'rgba(255,255,255,0.56)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText('нажмите на зону → °C', SCENE_W - 16, 13);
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

      ctx.setTransform(state.scale, 0, 0, state.scale, 0, 0);
      ctx.globalAlpha = 1;
      drawBackground();
      drawShadow(geo);
      drawHandle(summary, geo, mat.id === 'glass');
      drawOuterBody(summary, geo, mat);
      drawInnerSurfaces(summary, geo, mat);
      drawInnerBottom(summary, geo, mat);
      drawCutFaces(summary, geo, mat);
      drawLiquidTop(summary, geo, visualTime);
      drawSteam(summary, geo, visualTime);
      drawStream(summary, geo, sim, visualTime);
      drawHighlight();
      drawLabels(summary, geo, sim);
      state.lastRegions = state.regions;
    }

    function hitTest(clientX, clientY) {
      var regions = state.lastRegions || [];
      if (!regions.length) return null;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      var x = (clientX - rect.left) / rect.width * SCENE_W;
      var y = (clientY - rect.top) / rect.height * SCENE_H;
      for (var i = regions.length - 1; i >= 0; i--) {
        if (pointInPoly(x, y, regions[i].poly)) return regions[i];
      }
      return null;
    }

    return {
      render: render,
      hitTest: hitTest,
      reset: reset,
      setHighlight: function (key) {
        state.highlightKey = key || null;
      },
      getRegion: function (key) {
        var regions = state.lastRegions || [];
        for (var i = 0; i < regions.length; i++) {
          if (regions[i].key === key) return regions[i];
        }
        return null;
      },
      getLogicalSize: function () {
        return { width: SCENE_W, height: SCENE_H };
      }
    };
  }

  root.MugRender = {
    createSceneRenderer: createSceneRenderer,
    thermalRgb: thermalRgb,
    thermalCss: thermalCss,
    T_STOPS: T_STOPS
  };
})(typeof window !== 'undefined' ? window : globalThis);
