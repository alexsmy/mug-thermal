'use strict';
/*
 * tests/physics.test.js — проверка физического ядра «Термика кружки» (js/physics.js).
 * Чистый Node, без фреймворков и npm-зависимостей. Запуск:  node tests/physics.test.js
 * Код выхода 0 — все проверки прошли, 1 — есть ошибки.
 */
var path = require('path');
var MP = require(path.join(__dirname, '..', 'js', 'physics.js'));

var passed = 0;
var failed = 0;
var notes = [];   // ключевые измеренные числа для итогового отчёта

function fail(msg) { throw new Error(msg); }
function assert(cond, msg) { if (!cond) fail(msg); }
function fmt(v, d) {
  if (typeof v !== 'number' || !isFinite(v)) return String(v);
  return v.toFixed(d == null ? 2 : d);
}
function section(title, fn) {
  try {
    fn();
    passed++;
    console.log('  OK   ' + title);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + title);
    console.log('       ' + (e && e.message ? e.message : String(e)));
  }
}
function note(line) { notes.push(line); }

// ---------- общие помощники ----------
function checkFiniteSummary(s) {
  var arrs = [s.liquidTemps, s.wallTemps, s.bottomTemps, s.layerFill01, s.wetWallFraction];
  for (var a = 0; a < arrs.length; a++) {
    for (var i = 0; i < arrs[a].length; i++) {
      if (typeof arrs[a][i] !== 'number' || !isFinite(arrs[a][i])) fail('нечисловое значение в массиве summary: ' + arrs[a][i]);
    }
  }
  var scalars = [s.t, s.pouredMl, s.plannedMl, s.remainingMl, s.pourProgress01, s.totalLiquidMl,
    s.fillLevel01, s.bulkTempC, s.wallAvgC, s.wallMinC, s.wallMaxC, s.bottomAvgC, s.bottomMinC, s.bottomMaxC,
    s.mugHeatGainJ, s.liquidEnergyJ, s.solidEnergyJ, s.mugEnergyJ, s.storedEnergyJ,
    s.ambientLossW, s.evapLossW, s.evapRateGPerHour, s.evaporatedG, s.netLossW, s.bulkRateCPerMin];
  for (var k = 0; k < scalars.length; k++) {
    if (typeof scalars[k] !== 'number' || !isFinite(scalars[k])) {
      fail('нечисловое или бесконечное скалярное поле summary (индекс ' + k + '): ' + scalars[k]);
    }
  }
  if (!s.energy || !isFinite(s.energy.balanceErrorJ) || !isFinite(s.energy.storedJ)) fail('energy: нечисловые поля');
}

function checkRange(s, acc, where) {
  var vals = [].concat(s.liquidTemps, s.wallTemps, s.bottomTemps, [s.bulkTempC, s.wallAvgC, s.bottomAvgC]);
  if (s.topLiquidTempC != null) vals.push(s.topLiquidTempC, s.bottomLiquidTempC, s.meanLiquidTempC, s.minLiquidTempC, s.maxLiquidTempC);
  if (s.solidTempC != null) vals.push(s.solidTempC);
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i];
    if (!(v >= -2 && v <= 105)) fail('температура вне физических пределов [−2, 105]: ' + v + ' (' + where + ')');
    if (v < acc.min) acc.min = v;
    if (v > acc.max) acc.max = v;
  }
}

function massBalanceKg(s) {
  return s.liquidMassKgTotal + s.evaporatedG * 1e-3 - (s.initialLiquidMl * 1e-3 + s.pouredMl * 1e-3);
}

function relBalance(s) {
  var e = s.energy;
  var total = Math.max(1, Math.abs(e.initialJ) + Math.abs(e.inputJ));
  return Math.abs(e.balanceErrorJ) / total;
}

// Проверка энергобаланса по критерию задания: <1 % или <0.5 Дж для малых энергий.
function assertEnergyBalance(s, where) {
  var e = s.energy;
  var direct = e.storedJ + e.ambientLossJ + e.evapLossJ - e.initialJ - e.inputJ;
  assert(Math.abs(direct - e.balanceErrorJ) < 1e-6, 'energy.balanceErrorJ не согласован с полями energy (' + where + ')');
  assert(Math.abs(e.storedJ - s.storedEnergyJ) < 1e-6, 'energy.storedJ ≠ storedEnergyJ (' + where + ')');
  assert(Math.abs(s.storedEnergyJ - (s.liquidEnergyJ + s.solidEnergyJ + s.mugEnergyJ)) < 1e-6, 'storedEnergyJ ≠ сумме энергий (' + where + ')');
  var rel = relBalance(s);
  assert(rel < 0.01 || Math.abs(e.balanceErrorJ) < 0.5,
    'баланс энергии нарушен (' + where + '): ошибка ' + fmt(e.balanceErrorJ, 4) + ' Дж (' + fmt(rel * 100, 4) + ' %)');
}

function assertMassBalanceKgt(s, where, tolKg) {
  var mb = massBalanceKg(s);
  var lim = tolKg == null ? 1e-6 : tolKg;
  assert(Math.abs(mb) < lim, 'баланс массы нарушен (' + where + '): ' + mb.toExponential(2) + ' кг');
}

function runUntilCooling(sim, step, onSample) {
  var s = sim.getSummary();
  for (var i = 0; i < 400000 && s.phase !== 'cooling'; i++) {
    sim.advance(step);
    s = sim.getSummary();
    if (onSample) onSample(s);
  }
  if (s.phase !== 'cooling') fail('заливка не завершилась за разумное число шагов');
  return s;
}

// =====================================================================
// 1. Константы, пресеты, материалы, нормализация конфига, API
// =====================================================================
section('1. Константы, пресеты, материалы, нормализация конфига', function () {
  assert(MP.N_ZONES === 8, 'N_ZONES должно быть 8');
  assert(MP.BOTTOM_ZONES === 2, 'BOTTOM_ZONES должно быть 2');
  assert(MP.NOMINAL_ML === 400, 'NOMINAL_ML должно быть 400');

  // Материалы
  var matSpec = {
    ceramic: [2300, 880, 1.5, 0.9, 4],
    glass: [2230, 830, 1.2, 0.9, 3],
    steel: [7900, 500, 15, 0.25, 2],
    paper: [600, 1400, 0.08, 0.9, 3]
  };
  Object.keys(matSpec).forEach(function (id) {
    var m = MP.MATERIALS[id];
    assert(!!m, 'нет материала ' + id);
    var sp = matSpec[id];
    assert(m.id === id, 'material.id ≠ ключу для ' + id);
    assert(m.rho === sp[0] && m.cp === sp[1] && m.k === sp[2] && m.emissivity === sp[3] && m.defaultThicknessMm === sp[4],
      'свойства материала ' + id + ' не совпадают со спецификацией');
    assert(typeof m.label === 'string' && m.label.length > 0 && typeof m.shortLabel === 'string' && m.shortLabel.length > 0,
      'у материала ' + id + ' нет label/shortLabel');
  });

  // Пресеты
  ['empty', 'coffee', 'tea', 'cocoa', 'cold'].forEach(function (id) {
    var p = MP.PRESETS[id];
    assert(!!p, 'нет пресета ' + id);
    assert(typeof p.label === 'string' && p.label.length > 0, 'нет label у пресета ' + id);
    assert(typeof p.shortLabel === 'string' && p.shortLabel.length > 0, 'нет shortLabel у пресета ' + id);
    assert(typeof p.defaultWaterTempC === 'number' && typeof p.defaultWaterVolumeMl === 'number' && typeof p.defaultFlowMlS === 'number',
      'нет default*-полей у пресета ' + id);
    assert(typeof p.note === 'string' && p.note.length > 0, 'нет note у пресета ' + id);
  });
  assert(MP.PRESETS.empty.solid === null && MP.PRESETS.empty.initialLiquid === null, 'empty: solid/initialLiquid должны быть null');
  assert(MP.PRESETS.cold.solid === null && MP.PRESETS.cold.initialLiquid.volumeMl === 200 && MP.PRESETS.cold.initialLiquid.tempC === 5, 'cold: ожидается 200 мл при 5 °C');
  assert(MP.PRESETS.coffee.solid.massG === 18 && MP.PRESETS.coffee.solid.cpJkgK === 1700 && MP.PRESETS.coffee.solid.bulkDensityGPerMl === 0.40, 'coffee: свойства твёрдого тела');
  assert(MP.PRESETS.tea.solid.massG === 5 && MP.PRESETS.tea.solid.bulkDensityGPerMl === 0.22 && MP.PRESETS.cocoa.solid.massG === 15 && MP.PRESETS.cocoa.solid.bulkDensityGPerMl === 0.50, 'tea/cocoa: свойства твёрдого тела');
  assert(Math.abs(MP.PRESETS.coffee.solid.massG / MP.PRESETS.coffee.solid.bulkDensityGPerMl - 45) < 1e-9, 'bedVolume кофе должен быть 45 мл');

  // DEFAULT_CONFIG
  var d = MP.DEFAULT_CONFIG;
  assert(d.presetId === 'coffee' && d.materialId === 'ceramic' && d.roomTempC === 21 && d.wallThicknessMm === 4 &&
    d.waterTempC === 93 && d.waterVolumeMl === 350 && d.flowMlS === 15, 'DEFAULT_CONFIG не совпадает со спецификацией');

  // Нормализация
  var n = MP.normalizeConfig({ presetId: 'coffee', waterVolumeMl: 100000 });
  assert(n.waterVolumeMl === 355, 'coffee: объём должен зажиматься до 355 мл, получено ' + n.waterVolumeMl);
  n = MP.normalizeConfig({ presetId: 'cold', waterVolumeMl: 100000 });
  assert(n.waterVolumeMl === 200, 'cold: объём должен зажиматься до 200 мл, получено ' + n.waterVolumeMl);
  n = MP.normalizeConfig({ presetId: 'cold' });
  assert(n.waterVolumeMl === 150 && n.waterTempC === 90 && n.flowMlS === 15, 'cold: значения по умолчанию пресета');
  n = MP.normalizeConfig({ presetId: 'tea' });
  assert(n.waterTempC === 90 && n.waterVolumeMl === 350, 'tea: по умолчанию 90 °C и 350 мл');
  n = MP.normalizeConfig({ presetId: 'cocoa' });
  assert(n.waterTempC === 92, 'cocoa: по умолчанию 92 °C');
  n = MP.normalizeConfig({ wallThicknessMm: 0.1, waterTempC: 5, roomTempC: -50, flowMlS: 1000, waterVolumeMl: 0 });
  assert(n.wallThicknessMm === 2, 'толщина стенки должна зажиматься снизу в 2 мм');
  assert(n.waterTempC === 40, 'температура воды должна зажиматься снизу в 40 °C');
  assert(n.roomTempC === 10, 'комнатная температура должна зажиматься снизу в 10 °C');
  assert(n.flowMlS === 60, 'расход должен зажиматься сверху в 60 мл/с');
  assert(n.waterVolumeMl === 10, 'объём воды должен зажиматься снизу в 10 мл');
  n = MP.normalizeConfig({ wallThicknessMm: 50, waterTempC: 500, roomTempC: 500, flowMlS: 0.01 });
  assert(n.wallThicknessMm === 8 && n.waterTempC === 100 && n.roomTempC === 35 && n.flowMlS === 2, 'верхние/нижние пределы нормализации');
  n = MP.normalizeConfig({ presetId: 'unknown', materialId: 'unknown', roomTempC: NaN, waterTempC: 'abc', flowMlS: null });
  assert(n.presetId === 'coffee' && n.materialId === 'ceramic', 'неизвестные id должны заменяться на значения по умолчанию');
  assert(n.roomTempC === 21 && n.waterTempC === 93 && n.flowMlS === 15, 'нечисловые параметры → значения по умолчанию');
  assert(MP.normalizeConfig({ materialId: 'steel' }).wallThicknessMm === 2, 'без wallThicknessMm берётся defaultThicknessMm материала (сталь 2 мм)');

  // Объект симуляции
  var sim = MP.createSimulation({});
  assert(sim.preset === MP.PRESETS.coffee && sim.material === MP.MATERIALS.ceramic, 'sim.preset / sim.material');
  assert(sim.config.presetId === 'coffee' && sim.config.wallThicknessMm === 4 && sim.config.waterVolumeMl === 350, 'sim.config');
  assert(sim.bedVolumeMl === 45 && sim.liquidCapacityMl === 355 && sim.availableWaterMl === 355, 'кофе: 45 мл/355 мл/355 мл');
  assert(sim.liquidMassKg instanceof Float64Array && sim.liquidMassKg.length === 8, 'liquidMassKg — Float64Array(8)');
  assert(sim.liquidTempC.length === 8 && sim.wallTempC.length === 8 && sim.bottomTempC.length === 2, 'размерности массивов состояния');
  assert(sim.phase === 'ready' && sim.t === 0 && sim.pouredMl === 0 && sim.remainingMl === 350, 'начальное состояние coffee');
  assert(sim.solidTempC === 21, 'сухой кофе при комнатной температуре');
  assert(sim.inputJ === 0 && sim.lostAmbientJ === 0 && sim.lostEvapJ === 0 && sim.evaporatedKg === 0, 'нулевые накопленные величины до старта');

  // До startPour() время не идёт
  assert(sim.advance(5) === 0 && sim.t === 0 && sim.phase === 'ready', 'advance до startPour не должен менять состояние');
  var g0 = sim.getSummary();
  assert(g0.phase === 'ready' && g0.topLiquidTempC === null && g0.topLayerIndex === -1 && g0.totalLiquidMl === 0, 'summary пустой кружки до старта');
  assert(g0.fillHeightM === sim.getSummary().geometry.bedHeightM, 'fillHeightM сухого слоя = bedHeightM');
  var line400 = 400e-6 / (Math.PI * 0.036 * 0.036);
  assert(Math.abs(g0.geometry.bedHeightM - 45e-6 / (Math.PI * 0.036 * 0.036)) < 1e-9, 'bedHeightM = bedVolume/A');
  assert(Math.abs(g0.geometry.liquidLayerHeightM - (line400 - g0.geometry.bedHeightM) / 8) < 1e-9, 'liquidLayerHeightM = (линия 400 мл − bed)/8');
  assert(Math.abs(line400 - 0.098245) < 1e-5, 'линия 400 мл ≈ 0.09825 м');
  assert(Math.abs(g0.geometry.fillHeightM - g0.geometry.bedHeightM) < 1e-12, 'без жидкости geometry.fillHeightM = bedHeightM');
  assert(Math.abs(g0.geometry.bottomThicknessM - 0.004 * 1.25) < 1e-12, 'толщина дна = 1.25 × толщины стенки');
  assert(Math.abs(g0.geometry.outerRadiusM - 0.040) < 1e-12 && Math.abs(g0.geometry.outerHeightM - 0.105) < 1e-12, 'наружные радиус и высота');
  assert(Math.abs(g0.geometry.innerRadiusM - 0.036) < 1e-12 && Math.abs(g0.geometry.innerHeightM - 0.1) < 1e-12, 'внутренние радиус и высота');

  // cold: начальная жидкость уже в слоях
  var cold = MP.createSimulation({ presetId: 'cold' });
  assert(cold.bedVolumeMl === 0 && cold.liquidCapacityMl === 400 && cold.availableWaterMl === 200, 'cold: 0 / 400 / 200 мл');
  var coldMass = 0;
  for (var k = 0; k < 8; k++) coldMass += cold.liquidMassKg[k];
  assert(Math.abs(coldMass - 0.2) < 1e-12, 'cold: в слоях 200 г жидкости');
  for (k = 0; k < 4; k++) assert(Math.abs(cold.liquidMassKg[k] - 0.05) < 1e-12 && cold.liquidTempC[k] === 5, 'cold: нижние 4 слоя по 50 мл при 5 °C');
  for (k = 4; k < 8; k++) assert(cold.liquidMassKg[k] === 0, 'cold: верхние слои пусты');

  // startPour: повторный вызов безопасен; отрицательные/NaN advance игнорируются
  sim.startPour();
  sim.startPour();
  assert(sim.phase === 'pouring', 'после startPour фаза pouring');
  assert(sim.advance(-1) === 0 && sim.advance(NaN) === 0 && sim.advance(Infinity) === 0 && sim.advance('2') === 0, 'некорректные advance должны возвращать 0');
  assert(sim.t === 0, 'некорректные advance не меняют t');
});

// =====================================================================
// 2. Классический сценарий: coffee / ceramic / 4 мм / 21 °C / 93 °C / 350 мл / 15 мл/с
// =====================================================================
section('2. Классический сценарий (кофе, керамика 4 мм, 350 мл, 93 °C, 15 мл/с)', function () {
  var sim = MP.createSimulation({ presetId: 'coffee', materialId: 'ceramic', roomTempC: 21, wallThicknessMm: 4, waterTempC: 93, waterVolumeMl: 350, flowMlS: 15 });
  sim.startPour();
  var acc = { min: Infinity, max: -Infinity };
  var step = 0.05;
  var mid = null;
  var maxNetW = 0;
  var end = null;
  var last = sim.getSummary();
  for (var i = 0; i < 4000 && !end; i++) {
    sim.advance(step);
    var s = sim.getSummary();
    checkFiniteSummary(s);
    checkRange(s, acc, 'заливка, t=' + fmt(s.t, 2));
    if (s.netLossW > maxNetW) maxNetW = s.netLossW;
    if (mid === null && s.t >= 11.9 && s.phase === 'pouring') {
      mid = { t: s.t, top: s.topLiquidTempC, bot: s.bottomLiquidTempC };
    }
    last = s;
    if (s.phase === 'cooling') end = s;
  }
  assert(!!end, 'фаза cooling не наступила');
  var tPour = 350 / 15;
  assert(Math.abs(end.t - tPour) <= 0.11, 'заливка должна закончиться около ' + fmt(tPour, 2) + ' с, а не ' + fmt(end.t, 3));
  assert(Math.abs(end.pouredMl - 350) < 1e-9 && end.remainingMl === 0, 'залито ровно 350 мл, остаток 0');
  assert(end.pourProgress01 === 1 && end.pouring === false, 'pourProgress01 = 1 после заливки');

  // Температура содержимого после заливки
  assert(end.bulkTempC >= 75 && end.bulkTempC <= 88, 'bulkTempC после заливки должен быть в 75…88 °C, получено ' + fmt(end.bulkTempC, 2));
  assert(end.topLiquidTempC != null && end.bottomLiquidTempC != null, 'после заливки есть жидкость');

  // Во время заливки верхний слой не холоднее нижнего
  assert(!!mid, 'не удалось снять середину заливки');
  assert(mid.top >= mid.bot - 0.01, 'в середине заливки верхний слой холоднее нижнего: top=' + fmt(mid.top, 2) + ', bottom=' + fmt(mid.bot, 2));

  // Геометрия после заливки
  var liquidCol = 350e-6 / (Math.PI * 0.036 * 0.036);
  var geo = end.geometry;
  // fillLevel01 = (bed + жидкость)/400: 45 мл кофе + ~350 мл воды ≈ 0.987 (испарение чуть уменьшает)
  var expectedFill = (45 + end.totalLiquidMl) / 400;
  assert(Math.abs(end.fillLevel01 - expectedFill) < 1e-9, 'fillLevel01 = (bed + жидкость)/400, получено ' + fmt(end.fillLevel01, 4) + ' вместо ' + fmt(expectedFill, 4));
  assert(Math.abs(end.fillLevel01 - 0.9875) < 0.004 && end.fillLevel01 <= 1, 'fillLevel01 после заливки ≈ 0.987, получено ' + fmt(end.fillLevel01, 4));
  assert(Math.abs(end.totalLiquidMl - 350) < 0.3, 'в кружке ~350 мл воды (минус испарённое), получено ' + fmt(end.totalLiquidMl, 2));
  assert(Math.abs(geo.fillHeightM - (geo.bedHeightM + liquidCol)) < 0.002, 'fillHeightM ≈ bed + столб жидкости');
  assert(geo.fillHeightM <= 400e-6 / (Math.PI * 0.036 * 0.036) + 1e-9, 'fillHeightM не выше линии 400 мл');
  assert(end.topLayerIndex === 7, 'при 350 мл верхний слой — 8-й (индекс 7), получено ' + end.topLayerIndex);
  assert(end.layerFill01[7] > 0.5 && end.layerFill01[7] < 1 && end.layerFill01[0] === 1, 'верхний слой частичный, нижние полные');
  var wetSum = 0;
  for (var j = 0; j < 8; j++) wetSum += end.wetWallFraction[j];
  assert(Math.abs(wetSum * (0.1 / 8) - liquidCol) < 0.002, 'сумма смоченных долей × высоту зоны ≈ столб жидкости');
  assert(end.geometry.bedHeightM > 0 && end.solidTempC != null && end.solidWet === true && end.solidMassG === 18 && end.solidName === 'Молотый кофе', 'мокрый кофе 18 г');
  assert(end.mugHeatGainJ > 0, 'кружка и кофе получили тепло при заливке');

  // Остывание за 10 минут
  sim.advance(600);
  var s10 = sim.getSummary();
  checkFiniteSummary(s10);
  checkRange(s10, acc, 'остывание 10 мин');
  var drop = end.bulkTempC - s10.bulkTempC;
  assert(drop >= 10, 'за 10 минут после заливки температура должна упасть минимум на 10 °C, упала на ' + fmt(drop, 2));
  assert(s10.bulkRateCPerMin < 0, 'через 10 минут скорость изменения bulkTemp отрицательна (остывает)');
  assert(s10.topLiquidTempC != null && s10.topLiquidTempC > 21 && s10.topLiquidTempC < 100, 'верх жидкости в разумных пределах');
  assert(maxNetW >= 15 && maxNetW <= 55, 'максимальная суммарная потеря мощности сразу после заливки в диапазоне ~20–50 Вт, получено ' + fmt(maxNetW, 1));
  assertEnergyBalance(s10, 'классический сценарий, +10 мин');
  assertMassBalanceKgt(s10, 'классический сценарий, +10 мин');

  note('Классика: заливка завершена t=' + fmt(end.t, 2) + ' с; bulk=' + fmt(end.bulkTempC, 2) + ' °C; ' +
    'top/bottom в середине заливки ' + fmt(mid.top, 2) + '/' + fmt(mid.bot, 2) + ' °C; через 10 мин bulk=' + fmt(s10.bulkTempC, 2) +
    ' °C (падение ' + fmt(drop, 2) + ' °C); баланс ' + s10.energy.balanceErrorJ.toExponential(2) + ' Дж; макс. потеря ' + fmt(maxNetW, 1) + ' Вт');
});

// =====================================================================
// 3. Все пресеты × все материалы: заливка + 60 с остывания
// =====================================================================
section('3. Все пресеты × все материалы: заливка + 60 с остывания, балансы', function () {
  var presets = Object.keys(MP.PRESETS);
  var materials = Object.keys(MP.MATERIALS);
  var combos = 0;
  var worstRel = 0, worstAbs = 0, worstMass = 0, worstAt = '';
  presets.forEach(function (pid) {
    materials.forEach(function (mid) {
      combos++;
      var where = pid + '/' + mid;
      var sim = MP.createSimulation({ presetId: pid, materialId: mid });
      sim.startPour();
      var acc = { min: Infinity, max: -Infinity };
      var step = 0.1;
      var end = runUntilCooling(sim, step, function (s) {
        checkFiniteSummary(s);
        checkRange(s, acc, where + ', t=' + fmt(s.t, 1));
      });
      checkFiniteSummary(end);
      checkRange(end, acc, where + ', конец заливки');
      sim.advance(60);
      var s = sim.getSummary();
      checkFiniteSummary(s);
      checkRange(s, acc, where + ', +60 с');

      assert(s.phase === 'cooling', where + ': после заливки и 60 с фаза cooling');
      assert(Math.abs(s.pouredMl - s.plannedMl) < 1e-9, where + ': залито ' + s.pouredMl + ' вместо ' + s.plannedMl);
      assert(s.pouredMl <= sim.availableWaterMl + 1e-9, where + ': залито больше доступного объёма');
      assert(s.totalLiquidMl <= sim.liquidCapacityMl + 1e-6, where + ': жидкости больше ёмкости кружки');
      assert(s.fillLevel01 > 0 && s.fillLevel01 <= 1 + 1e-9, where + ': fillLevel01 вне (0, 1]');
      assert(s.fillHeightM <= 400e-6 / (Math.PI * 0.036 * 0.036) + 1e-9, where + ': fillHeightM выше линии 400 мл');
      for (var k = 0; k < 8; k++) {
        assert(s.layerFill01[k] >= 0 && s.layerFill01[k] <= 1, where + ': layerFill01[' + k + '] вне [0, 1]');
        assert(s.wetWallFraction[k] >= 0 && s.wetWallFraction[k] <= 1 + 1e-12, where + ': wetWallFraction[' + k + '] вне [0, 1]');
        assert(sim.liquidMassKg[k] >= 0, where + ': отрицательная масса слоя ' + k);
      }
      assert(s.topLiquidTempC != null && s.bottomLiquidTempC != null && s.meanLiquidTempC != null, where + ': нет температур жидкости');
      assert(s.minLiquidTempC <= s.meanLiquidTempC + 1e-9 && s.meanLiquidTempC <= s.maxLiquidTempC + 1e-9, where + ': min/mean/max жидкости не упорядочены');
      assert(s.wallMinC <= s.wallAvgC + 1e-9 && s.wallAvgC <= s.wallMaxC + 1e-9, where + ': wall min/avg/max не упорядочены');
      assert(s.bottomMinC <= s.bottomAvgC + 1e-9 && s.bottomAvgC <= s.bottomMaxC + 1e-9, where + ': bottom min/avg/max не упорядочены');
      if (MP.PRESETS[pid].solid) {
        assert(s.solidTempC != null && s.solidWet === true && s.solidMassG === MP.PRESETS[pid].solid.massG, where + ': наполнитель должен быть мокрым');
        assert(s.solidTempC > 30, where + ': наполнитель должен нагреться, получено ' + fmt(s.solidTempC, 1));
      } else {
        assert(s.solidTempC === null && s.solidMassG === 0 && s.solidName === null && s.solidWet === false, where + ': без наполнителя solid*-поля должны быть пустыми');
      }
      assertEnergyBalance(s, where);
      assertMassBalanceKgt(s, where);
      var rel = relBalance(s), abs = Math.abs(s.energy.balanceErrorJ), mb = Math.abs(massBalanceKg(s));
      if (rel > worstRel) worstRel = rel;
      if (abs > worstAbs) { worstAbs = abs; worstAt = where; }
      if (mb > worstMass) worstMass = mb;
    });
  });
  assert(combos === 20, 'ожидалось 20 комбинаций пресет×материал');
  note('20 комбинаций: макс. относительная ошибка баланса ' + worstRel.toExponential(2) + ', макс. абс. ' + worstAbs.toExponential(2) + ' Дж (' + worstAt + '), макс. дисбаланс массы ' + worstMass.toExponential(2) + ' кг');
});

// =====================================================================
// 4. Холодный напиток: 200 мл при 5 °C + 150 мл при 90 °C
// =====================================================================
section('4. Холодный напиток (200 мл 5 °C + 150 мл 90 °C)', function () {
  var room = 21;
  var sim = MP.createSimulation({ presetId: 'cold', materialId: 'ceramic', roomTempC: room, waterTempC: 90, waterVolumeMl: 150, flowMlS: 15 });
  sim.startPour();
  var acc = { min: Infinity, max: -Infinity };
  var minWall = Infinity, tMinWall = 0;
  var minZone = Infinity;
  var end = null;
  var step = 0.05;
  for (var i = 0; i < 4000 && !end; i++) {
    sim.advance(step);
    var s = sim.getSummary();
    checkFiniteSummary(s);
    checkRange(s, acc, 'cold, t=' + fmt(s.t, 2));
    if (s.wallAvgC < minWall) { minWall = s.wallAvgC; tMinWall = s.t; }
    for (var j = 0; j < 8; j++) if (s.wallTemps[j] < minZone) minZone = s.wallTemps[j];
    if (s.phase === 'cooling') end = s;
  }
  assert(!!end, 'cold: заливка не завершилась');
  assert(Math.abs(end.t - 10) <= 0.11, 'cold: заливка 150 мл при 15 мл/с должна занять ~10 с, получено ' + fmt(end.t, 3));
  assert(Math.abs(end.pouredMl - 150) < 1e-9, 'cold: залито 150 мл');
  assert(minWall < room - 0.2, 'cold: стенки в начале должны охладиться ниже комнаты (мин. средняя ' + fmt(minWall, 2) + ' °C при комнате ' + room + ')');
  assert(tMinWall < 5, 'cold: минимум температуры стенки должен достигаться в первые секунды, а не в t=' + fmt(tMinWall, 2));
  assert(minZone < room - 3, 'cold: нижние зоны стенки должны заметно охладиться ниже комнаты (мин. зона ' + fmt(minZone, 2) + ' °C)');
  assert(end.bulkTempC > 5 && end.bulkTempC < 55, 'cold: bulk после заливки должен быть между 5 и 55 °C, получено ' + fmt(end.bulkTempC, 2));
  assert(end.wallAvgC > room + 0.5, 'cold: после заливки стенки должны прогреться выше комнаты, получено ' + fmt(end.wallAvgC, 2));
  assert(end.topLiquidTempC > end.bottomLiquidTempC, 'cold: сверху горячее, чем снизу (сразу после заливки)');
  var bulkEnd = end.bulkTempC;

  // Через 10 минут
  sim.advance(600);
  var s10 = sim.getSummary();
  checkFiniteSummary(s10);
  checkRange(s10, acc, 'cold, +10 мин');
  assert(s10.bulkTempC > 5 && s10.bulkTempC < bulkEnd, 'cold: через 10 мин содержимое холоднее, чем сразу после заливки (' + fmt(s10.bulkTempC, 2) + ' vs ' + fmt(bulkEnd, 2) + ')');
  assert(s10.wallAvgC > s10.bulkTempC - 6 && s10.wallAvgC > room, 'cold: стенки через 10 мин ещё теплее комнаты');
  assertEnergyBalance(s10, 'cold, +10 мин');
  assertMassBalanceKgt(s10, 'cold, +10 мин');

  // Через 2 и 4 часа: стенки и содержимое возвращаются к комнатной температуре — «стремятся обратно».
  // Суммарная энергия системы ниже комнатной (в ней 200 мл холодного напитка), поэтому в конце
  // температура подходит к комнате снизу (чуть ниже 21 °C).
  sim.advance(7200 - 600);
  var s2h = sim.getSummary();
  checkFiniteSummary(s2h);
  checkRange(s2h, acc, 'cold, +2 ч');
  assert(Math.abs(s2h.wallAvgC - room) < 2.0, 'cold: через 2 ч средняя температура стенки должна приблизиться к комнате, получено ' + fmt(s2h.wallAvgC, 2));
  assert(Math.abs(s2h.wallAvgC - room) < Math.abs(s10.wallAvgC - room) * 0.25, 'cold: через 2 ч стенка должна быть заметно ближе к комнате, чем через 10 мин');
  assert(Math.abs(s2h.bulkTempC - room) < 2.0, 'cold: через 2 ч содержимое должно приблизиться к комнате, получено ' + fmt(s2h.bulkTempC, 2));
  assert(s2h.phase === 'cooling' && s2h.bulkTempC < s10.bulkTempC, 'cold: содержимое продолжает остывать к комнате');
  assertEnergyBalance(s2h, 'cold, +2 ч');
  assertMassBalanceKgt(s2h, 'cold, +2 ч');

  sim.advance(7200);
  var s4h = sim.getSummary();
  checkFiniteSummary(s4h);
  checkRange(s4h, acc, 'cold, +4 ч');
  assert(Math.abs(s4h.wallAvgC - room) < 1.0, 'cold: через 4 ч средняя температура стенки должна вернуться к комнате, получено ' + fmt(s4h.wallAvgC, 2));
  assert(Math.abs(s4h.bulkTempC - room) < 1.0, 'cold: через 4 ч содержимое должно вернуться к комнате, получено ' + fmt(s4h.bulkTempC, 2));
  assertEnergyBalance(s4h, 'cold, +4 ч');
  assertMassBalanceKgt(s4h, 'cold, +4 ч');

  // Для остальных материалов — краткая проверка сценария
  ['glass', 'steel', 'paper'].forEach(function (mid) {
    var sm = MP.createSimulation({ presetId: 'cold', materialId: mid });
    sm.startPour();
    var e = runUntilCooling(sm, 0.1);
    sm.advance(60);
    var q = sm.getSummary();
    checkFiniteSummary(q);
    assert(q.bulkTempC > 5 && q.bulkTempC < 55, 'cold/' + mid + ': bulk после заливки вне (5, 55): ' + fmt(q.bulkTempC, 2));
    assertEnergyBalance(q, 'cold/' + mid);
    assertMassBalanceKgt(q, 'cold/' + mid);
  });
  note('Cold: мин. средняя T стенки ' + fmt(minWall, 2) + ' °C на t=' + fmt(tMinWall, 2) + ' с (мин. зона ' + fmt(minZone, 2) +
    ' °C); после заливки bulk=' + fmt(bulkEnd, 2) + ' °C, стенка=' + fmt(end.wallAvgC, 2) + ' °C; через 10 мин bulk=' + fmt(s10.bulkTempC, 2) +
    ' °C; через 2 ч стенка=' + fmt(s2h.wallAvgC, 2) + ' °C, bulk=' + fmt(s2h.bulkTempC, 2) + ' °C; через 4 ч стенка=' + fmt(s4h.wallAvgC, 2) + ' °C, bulk=' + fmt(s4h.bulkTempC, 2) + ' °C');
});

// =====================================================================
// 5. Устойчивость и скорость: 3600 с шагами по 2 с (×60)
// =====================================================================
section('5. Устойчивость и скорость: 3600 с шагами по 2.0 с (режим ×60)', function () {
  function runLong(cfg, label) {
    var sim = MP.createSimulation(cfg);
    sim.startPour();
    var acc = { min: Infinity, max: -Infinity };
    var t0 = process.hrtime.bigint();
    var calls = 0;
    var sawPouring = false;
    while (sim.t < 3600 - 1e-9) {
      var dt = Math.min(2.0, 3600 - sim.t);
      var ret = sim.advance(dt);
      assert(Math.abs(ret - dt) < 1e-9, label + ': advance вернул ' + ret + ' вместо ' + dt);
      calls++;
      var s = sim.getSummary();
      checkFiniteSummary(s);
      checkRange(s, acc, label + ', t=' + fmt(s.t, 1));
      if (s.phase === 'pouring') sawPouring = true;
      assert(sim.liquidMassKg[0] >= 0 && sim.liquidMassKg[7] >= 0, label + ': отрицательная масса слоя');
    }
    var ms = Number(process.hrtime.bigint() - t0) / 1e6;
    var s = sim.getSummary();
    checkFiniteSummary(s);
    checkRange(s, acc, label + ', финал');
    assert(sawPouring, label + ': фаза pouring не наблюдалась');
    assert(Math.abs(s.t - 3600) <= 1e-6, label + ': t должно быть 3600, получено ' + s.t);
    assert(s.phase === 'cooling', label + ': в конце фаза cooling');
    assert(Math.abs(s.pouredMl - s.plannedMl) < 1e-9, label + ': залито не всё: ' + fmt(s.pouredMl, 3) + ' из ' + fmt(s.plannedMl, 3));
    assertEnergyBalance(s, label);
    assertMassBalanceKgt(s, label);
    assert(ms < 1500, label + ': слишком медленно — ' + fmt(ms, 1) + ' мс на 3600 с (лимит 1500 мс)');
    assert(s.bulkTempC < 75 && s.bulkTempC > 21, label + ': за час содержимое должно остыть к комнате, получено ' + fmt(s.bulkTempC, 2));
    return { ms: ms, calls: calls, bulk: s.bulkTempC, wall: s.wallAvgC, errJ: s.energy.balanceErrorJ, rel: relBalance(s), evapG: s.evaporatedG, min: acc.min, max: acc.max };
  }

  var a = runLong({}, 'coffee/ceramic ×60');
  note('3600 с шагами 2.0 с (кофе/керамика): ' + fmt(a.ms, 1) + ' мс, 1800 вызовов advance; bulk=' + fmt(a.bulk, 2) + ' °C, стенка=' + fmt(a.wall, 2) + ' °C; ошибка баланса ' + a.errJ.toExponential(2) + ' Дж (' + a.rel.toExponential(2) + ')');

  var b = runLong({ presetId: 'coffee', materialId: 'steel', wallThicknessMm: 2, waterTempC: 100, waterVolumeMl: 355, flowMlS: 40 }, 'coffee/steel 100 °C 40 мл/с макс. объём');
  assert(b.max <= 105, 'макс. температура не должна превышать 105 °C');
  note('3600 с, сталь 2 мм, 100 °C, 40 мл/с, 355 мл (максимум): ' + fmt(b.ms, 1) + ' мс; bulk=' + fmt(b.bulk, 2) + ' °C; ошибка баланса ' + b.errJ.toExponential(2) + ' Дж');

  var c = runLong({ presetId: 'tea', materialId: 'paper', wallThicknessMm: 3, waterTempC: 100, waterVolumeMl: 1000, flowMlS: 40 }, 'tea/paper 100 °C 40 мл/с макс. объём');
  note('3600 с, чай/бумага, 100 °C, 40 мл/с, объём зажат до ' + fmt(400 - 5 / 0.22, 2) + ' мл: ' + fmt(c.ms, 1) + ' мс; ошибка баланса ' + c.errJ.toExponential(2) + ' Дж');

  // Ускорение времени не меняет физику скачками: шаг 2.0 с vs 0.05 с на отрезке 300 с
  function runChunks(chunk) {
    var sim = MP.createSimulation({});
    sim.startPour();
    var done = 0;
    while (done < 300 - 1e-9) {
      var dt = Math.min(chunk, 300 - done);
      sim.advance(dt);
      done += dt;
    }
    return sim.getSummary();
  }
  var big = runChunks(2.0), small = runChunks(0.05);
  assert(Math.abs(big.t - small.t) < 1e-6, 'разное время при разных шагах разбиения');
  assert(Math.abs(big.bulkTempC - small.bulkTempC) < 0.2, 'шаг 2.0 с и 0.05 с дают разный bulk: ' + fmt(big.bulkTempC, 3) + ' vs ' + fmt(small.bulkTempC, 3));
  assert(Math.abs(big.wallAvgC - small.wallAvgC) < 0.2, 'шаг 2.0 с и 0.05 с дают разную стенку: ' + fmt(big.wallAvgC, 3) + ' vs ' + fmt(small.wallAvgC, 3));
  note('Независимость от разбиения (300 с): bulk при шаге 2.0 с = ' + fmt(big.bulkTempC, 3) + ' °C, при шаге 0.05 с = ' + fmt(small.bulkTempC, 3) + ' °C (разница ' + fmt(Math.abs(big.bulkTempC - small.bulkTempC), 3) + ' °C)');
});

// =====================================================================
// 6. Физические тенденции
// =====================================================================
section('6. Физические тенденции: материалы, кофе vs пустая, испарение', function () {
  // 6.1. Материалы дают разные профили температуры стенки (через 60 с после заливки)
  var mats = {};
  ['ceramic', 'glass', 'steel', 'paper'].forEach(function (mid) {
    var sim = MP.createSimulation({ presetId: 'coffee', materialId: mid });
    sim.startPour();
    runUntilCooling(sim, 0.05);
    sim.advance(60);
    var s = sim.getSummary();
    checkFiniteSummary(s);
    mats[mid] = { wall: s.wallAvgC, bulk: s.bulkTempC, top: s.topLiquidTempC };
  });
  var vals = Object.keys(mats).map(function (m) { return mats[m].wall; });
  var spread = Math.max.apply(null, vals) - Math.min.apply(null, vals);
  assert(spread > 0.5, 'профили материалов должны отличаться больше чем на 0.5 °C, разброс ' + fmt(spread, 2));
  assert(Math.abs(mats.paper.wall - mats.steel.wall) > 0.5, 'бумага и сталь должны заметно отличаться по температуре стенки: ' + fmt(mats.paper.wall, 2) + ' vs ' + fmt(mats.steel.wall, 2));
  note('Стенка через 60 с после заливки (кофе): керамика ' + fmt(mats.ceramic.wall, 2) + ', стекло ' + fmt(mats.glass.wall, 2) +
    ', сталь ' + fmt(mats.steel.wall, 2) + ', бумага ' + fmt(mats.paper.wall, 2) + ' °C (разброс ' + fmt(spread, 2) + ' °C)');

  // 6.2. Пустая кружка vs 18 г кофе при равном объёме воды (350 мл)
  // Физически холодный сухой кофе добавляет теплоёмкость и СНИЖАЕТ температуру; в модели это устойчиво
  // воспроизводится (обратное утверждение из брифа не подтверждается — см. отчёт).
  function drinkTemp(presetId, extraSeconds) {
    var sim = MP.createSimulation({ presetId: presetId, materialId: 'ceramic', waterVolumeMl: 350, waterTempC: 93, flowMlS: 15 });
    sim.startPour();
    var e = runUntilCooling(sim, 0.05);
    sim.advance(extraSeconds);
    return { end: e.bulkTempC, later: sim.getSummary().bulkTempC };
  }
  var empty = drinkTemp('empty', 600);
  var coffee = drinkTemp('coffee', 600);
  assert(coffee.end < empty.end - 0.5, 'с кофе сразу после заливки должно быть холоднее пустой: ' + fmt(coffee.end, 2) + ' vs ' + fmt(empty.end, 2));
  assert(coffee.later < empty.later - 0.5, 'с кофе и через 10 мин должно быть холоднее пустой: ' + fmt(coffee.later, 2) + ' vs ' + fmt(empty.later, 2));
  note('Пустая vs 18 г кофе (350 мл, керамика): после заливки ' + fmt(empty.end, 2) + ' vs ' + fmt(coffee.end, 2) + ' °C; через 10 мин ' + fmt(empty.later, 2) + ' vs ' + fmt(coffee.later, 2) + ' °C (с кофе холоднее — вклад теплоёмкости кофе)');

  // 6.3. Испарение идёт при горячей воде и падает при остывании
  var sim = MP.createSimulation({ presetId: 'coffee', materialId: 'ceramic' });
  sim.startPour();
  var e = runUntilCooling(sim, 0.05);
  assert(e.evaporatedG > 0 && e.evapRateGPerHour > 1, 'при горячей воде испарение должно быть заметным: ' + fmt(e.evaporatedG, 3) + ' г, ' + fmt(e.evapRateGPerHour, 2) + ' г/ч');
  assert(e.evapLossW > 0 && e.ambientLossW > 0, 'потери в комнату и на испарение должны быть положительными');
  var rateHot = e.evapRateGPerHour, evapHot = e.evaporatedG, TtopHot = e.topLiquidTempC;
  sim.advance(600);
  var s10 = sim.getSummary();
  assert(s10.evaporatedG > evapHot + 0.5, 'за 10 минут должно испариться заметное количество воды: ' + fmt(s10.evaporatedG, 3) + ' г');
  assert(s10.topLiquidTempC < TtopHot - 5, 'верх жидкости должен остыть');
  assert(s10.evapRateGPerHour > 0, 'испарение при остывании не прекращается полностью за 10 мин');
  assert(s10.evapRateGPerHour < rateHot * 0.7, 'скорость испарения должна падать при остывании: ' + fmt(rateHot, 2) + ' → ' + fmt(s10.evapRateGPerHour, 2) + ' г/ч');
  assert(s10.totalLiquidMl < 350 && s10.totalLiquidMl > 340, 'объём жидкости должен немного уменьшиться из-за испарения');
  note('Испарение: у конца заливки ' + fmt(rateHot, 2) + ' г/ч (испарено ' + fmt(evapHot, 3) + ' г), через 10 мин ' + fmt(s10.evapRateGPerHour, 2) + ' г/ч; всего испарено ' + fmt(s10.evaporatedG, 2) + ' г; потеря на испарение ' + fmt(s10.evapLossW, 2) + ' Вт');
});

// =====================================================================
// 7. Частичный верхний слой (100 мл) и отсутствие отрицательных масс
// =====================================================================
section('7. 100 мл воды: частичный верхний слой, нет отрицательных масс', function () {
  var R = 0.036, A = Math.PI * R * R;
  var sim = MP.createSimulation({ presetId: 'coffee', materialId: 'ceramic', waterVolumeMl: 100, flowMlS: 15 });
  sim.startPour();
  var capMl = sim.liquidCapacityMl / 8;      // 44.375 мл
  var minMass = Infinity;
  var end = null;
  for (var i = 0; i < 4000 && !end; i++) {
    sim.advance(0.05);
    for (var k = 0; k < 8; k++) if (sim.liquidMassKg[k] < minMass) minMass = sim.liquidMassKg[k];
    var s = sim.getSummary();
    checkFiniteSummary(s);
    if (s.phase === 'cooling') end = s;
  }
  assert(!!end, 'заливка 100 мл не завершилась');
  assert(minMass >= 0, 'обнаружена отрицательная масса слоя: ' + minMass);
  assert(Math.abs(end.t - (100 / 15)) <= 0.11, '100 мл при 15 мл/с должны заливаться ~6.67 с, получено ' + fmt(end.t, 3));
  assert(Math.abs(end.totalLiquidMl - 100) < 0.2, 'в кружке около 100 мл (с учётом испарения), получено ' + fmt(end.totalLiquidMl, 3));
  assert(end.topLayerIndex === 2, 'верхний слой при 100 мл кофе — индекс 2, получено ' + end.topLayerIndex);
  assert(end.layerFill01[0] === 1 && end.layerFill01[1] === 1, 'слои 0 и 1 полные');
  var expectedTop = (100 - 2 * capMl + (100 - end.totalLiquidMl)) / capMl;
  assert(end.layerFill01[2] > 0.15 && end.layerFill01[2] < 0.45, 'слой 2 должен быть частичным (~0.25), получено ' + fmt(end.layerFill01[2], 3));
  assert(Math.abs(end.layerFill01[2] - expectedTop) < 0.02, 'доля заполнения слоя 2 согласуется с объёмом');
  for (k = 3; k < 8; k++) {
    assert(end.layerFill01[k] === 0, 'слои выше верхнего должны быть пустыми (слой ' + k + '): ' + end.layerFill01[k]);
    assert(sim.liquidMassKg[k] === 0, 'масса пустого слоя ' + k + ' должна быть 0');
  }
  for (k = 0; k < 8; k++) assert(sim.liquidMassKg[k] >= 0, 'отрицательная масса слоя ' + k);

  // Согласованность геометрии и долей
  var geo = end.geometry;
  var colH = end.totalLiquidMl * 1e-6 / A;
  assert(Math.abs(geo.fillHeightM - (geo.bedHeightM + colH)) < 1e-6, 'fillHeightM = bedHeightM + столб жидкости');
  assert(Math.abs(geo.liquidLayerHeightM * 8 + geo.bedHeightM - 400e-6 / A) < 1e-7, '8 слоёв + bed = линия 400 мл');
  var fromLayers = 0;
  for (k = 0; k < 8; k++) fromLayers += end.layerFill01[k] * capMl;
  assert(Math.abs(fromLayers - end.totalLiquidMl) < 0.02, 'сумма layerFill01 × ёмкость слоя ≈ объём жидкости');
  assert(Math.abs(end.fillLevel01 - (sim.bedVolumeMl + end.totalLiquidMl) / 400) < 1e-9, 'fillLevel01 = (bed + жидкость) / 400');
  var wetSum = 0;
  for (k = 0; k < 8; k++) wetSum += end.wetWallFraction[k];
  assert(Math.abs(wetSum * (0.1 / 8) - colH) < 1e-4, 'сумма смоченных долей соответствует высоте жидкости');
  assert(end.wetWallFraction[0] > 0 && end.wetWallFraction[0] < 1, 'нижняя зона стенки смочена частично (слой 0 невысок)');
  assertEnergyBalance(end, '100 мл');
  assertMassBalanceKgt(end, '100 мл');

  // Быстрая заливка 100 мл (40 мл/с) — верхний слой всё ещё частичный, тот же индекс
  var fast = MP.createSimulation({ presetId: 'coffee', materialId: 'ceramic', waterVolumeMl: 100, flowMlS: 40 });
  fast.startPour();
  fast.advance(2.5);
  fast.advance(1.0);
  var fs = fast.getSummary();
  checkFiniteSummary(fs);
  assert(fs.phase === 'cooling' && fs.topLayerIndex === 2, 'быстрая заливка 100 мл: фаза cooling и верхний слой 2');
  assert(fs.layerFill01[2] > 0.15 && fs.layerFill01[2] < 0.45, 'быстрая заливка: слой 2 частичный');
  assertEnergyBalance(fs, '100 мл быстро');
  note('100 мл (кофе): верхний слой index=' + end.topLayerIndex + ', layerFill01=[' + end.layerFill01.slice(0, 4).map(function (v) { return fmt(v, 3); }).join(', ') +
    ', …], totalMl=' + fmt(end.totalLiquidMl, 3) + ', fillHeight=' + fmt(geo.fillHeightM, 5) + ' м, мин. масса слоя ' + minMass.toExponential(2) + ' кг');
});

// =====================================================================
// Итог
// =====================================================================
console.log('');
notes.forEach(function (line) { console.log('  · ' + line); });
console.log('');
console.log('Пройдено разделов: ' + passed + ', провалено: ' + failed);
if (failed > 0) {
  process.exitCode = 1;
} else {
  console.log('Все проверки физического ядра пройдены.');
}
