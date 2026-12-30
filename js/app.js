/* Термика кружки — интерфейс, управление опытом и связь физики с рендером. */
(function () {
  'use strict';

  var MP = window.MugPhysics;
  var MR = window.MugRender;
  var MC = window.MugChart;

  function byId(id) { return document.getElementById(id); }
  function all(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function isMobileLayout() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 1020px)').matches);
  }

  function fail(message) {
    var box = document.createElement('div');
    box.className = 'noscript';
    box.textContent = message;
    document.body.appendChild(box);
  }

  if (!MP || !MR || !MC) {
    fail('Не удалось загрузить модули симулятора. Проверьте, что папка js загружена полностью.');
    return;
  }

  var els = {
    setupFields: byId('setupFields'), presetChips: byId('presetChips'), materialChips: byId('materialChips'),
    presetNote: byId('presetNote'), materialNote: byId('materialNote'),
    waterTemp: byId('waterTemp'), waterVolume: byId('waterVolume'), flow: byId('flow'),
    wallThickness: byId('wallThickness'), roomTemp: byId('roomTemp'),
    waterTempOut: byId('waterTempOut'), waterVolumeOut: byId('waterVolumeOut'), flowOut: byId('flowOut'),
    wallThicknessOut: byId('wallThicknessOut'), roomTempOut: byId('roomTempOut'),
    volumeMaxHint: byId('volumeMaxHint'), pourTimeHint: byId('pourTimeHint'),
    setupHint: byId('setupHint'), sheetCloseBtn: byId('sheetCloseBtn'), sheetDoneBtn: byId('sheetDoneBtn'),
    sheetBackdrop: byId('sheetBackdrop'),
    setupSummary: byId('setupSummary'), summaryParams: byId('summaryParams'), summaryMeta: byId('summaryMeta'),
    summaryEyebrow: byId('summaryEyebrow'), previewHint: byId('previewHint'), summaryActionBtn: byId('summaryActionBtn'),
    sceneCard: byId('sceneCard'), setupCard: byId('setupCard'), canvasWrap: byId('canvasWrap'),
    sceneCanvas: byId('sceneCanvas'), tooltip: byId('zoneTooltip'), tooltipTitle: byId('tooltipTitle'),
    tooltipTemp: byId('tooltipTemp'), tooltipDetail: byId('tooltipDetail'),
    zoneInfo: byId('zoneInfo'), zoneInfoTitle: byId('zoneInfoTitle'), zoneInfoTemp: byId('zoneInfoTemp'),
    zoneInfoDetail: byId('zoneInfoDetail'),
    chartCard: byId('chartCard'), chartCanvas: byId('chartCanvas'), legendSolid: byId('legendSolid'),
    pourResult: byId('pourResult'), pourResultTitle: byId('pourResultTitle'), pourResultText: byId('pourResultText'),
    speedUpBtn: byId('speedUpBtn'),
    energyCard: byId('energyCard'), energyPreview: byId('energyPreview'),
    mugHeatLabel: byId('mugHeatLabel'), mugHeat: byId('mugHeat'), mugHeatSub: byId('mugHeatSub'),
    heatLost: byId('heatLost'), heatLostSub: byId('heatLostSub'),
    energyStored: byId('energyStored'), energyInput: byId('energyInput'),
    balanceNote: byId('balanceNote'), methodCard: byId('methodCard'),
    siteHeader: byId('siteHeader'), colVisual: byId('colVisual'), siteFooter: byId('siteFooter'),
    bottomBar: byId('bottomBar'), barStartBtn: byId('barStartBtn'),
    confirmDialog: byId('confirmDialog'), confirmTitle: byId('confirmTitle'), confirmText: byId('confirmText'),
    confirmCancelBtn: byId('confirmCancelBtn'), confirmOkBtn: byId('confirmOkBtn'),
    srStatus: byId('srStatus')
  };

  // ---------- Конфигурация (то, что выбирает пользователь) ----------
  var def = MP.DEFAULT_CONFIG || {};
  var cfg = {
    presetId: def.presetId || 'coffee',
    materialId: def.materialId || 'ceramic',
    roomTempC: def.roomTempC != null ? def.roomTempC : 21,
    wallThicknessMm: def.wallThicknessMm != null ? def.wallThicknessMm : 4,
    waterTempC: def.waterTempC != null ? def.waterTempC : 93,
    waterVolumeMl: def.waterVolumeMl != null ? def.waterVolumeMl : 350,
    flowMlS: def.flowMlS != null ? def.flowMlS : 15
  };
  if (!MP.PRESETS[cfg.presetId]) cfg.presetId = Object.keys(MP.PRESETS)[0];
  if (!MP.MATERIALS[cfg.materialId]) cfg.materialId = Object.keys(MP.MATERIALS)[0];

  // ---------- Состояние опыта ----------
  var rt = {
    sim: null, summary: null, started: false, paused: false, finished: false, speed: 1,
    history: [], nextSampleT: 0, pourDone: false, pourSnap: null, pourText: '',
    visualTime: 0, rafId: 0, lastTs: 0, lastScene: 0, lastChart: 0, chartDirty: true,
    stickyKey: null, hoverKey: null, activeRegionId: null, lastTooltipKey: null, lastProgress: -1
  };
  var previewTimer = 0;

  var sceneRenderer = MR.createSceneRenderer(els.sceneCanvas);
  var chartRenderer = MC.createChartRenderer(els.chartCanvas);
  var textCache = Object.create(null);

  var MATERIAL_SUBS = { ceramic: 'плотная, 4 мм', glass: 'прозрачная, 3 мм', steel: 'металл, 2 мм', paper: 'пористая, 3 мм' };
  var SHORT_SOLID = { coffee: 'Кофе', tea: 'Чай', cocoa: 'Какао' };
  var DEFAULT_HINT = 'Параметры фиксируются на время опыта. Чтобы изменить их, нажмите «Сброс».';
  var LOCKED_HINT = 'Параметры зафиксированы на время опыта.';
  var SPEED_TITLES = {
    1: '×1 — обычная скорость',
    10: '×10 — 10 секунд опыта за 1 секунду',
    60: '×60 — 1 минута опыта за 1 секунду'
  };

  // ---------- Форматирование ----------
  function fmtNum(v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return v.toFixed(digits).replace('.', ',');
  }
  function fmtIntTemp(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return Math.round(v) + '°';
  }
  function fmtDegC(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return Math.round(v) + ' °C';
  }
  function fmtRate(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    if (Math.abs(v) < 0.05) return '0,0 °C/мин';
    return (v < 0 ? '−' : '+') + Math.abs(v).toFixed(1).replace('.', ',') + ' °C/мин';
  }
  function fmtRateAbs(v) {
    if (typeof v !== 'number' || !isFinite(v) || Math.abs(v) < 0.05) return '0,0';
    return Math.abs(v).toFixed(1).replace('.', ',');
  }
  function fmtKjAbs(j) {
    if (typeof j !== 'number' || !isFinite(j)) return '0,0 кДж';
    return (Math.abs(j) / 1000).toFixed(1).replace('.', ',') + ' кДж';
  }
  function fmtSignedKj(j) {
    if (typeof j !== 'number' || !isFinite(j) || Math.abs(j) < 50) return '0,0 кДж';
    return (j < 0 ? '−' : '+') + (Math.abs(j) / 1000).toFixed(1).replace('.', ',') + ' кДж';
  }
  function fmtGrams(g) {
    if (typeof g !== 'number' || !isFinite(g) || g <= 0) return '0';
    if (g < 0.1) return '<0,1';
    if (g < 10) return g.toFixed(2).replace('.', ',');
    return g.toFixed(1).replace('.', ',');
  }
  function fmtTimer(t) {
    var total = Math.max(0, Math.floor((t || 0) + 1e-6));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return m + ':' + String(s).padStart(2, '0');
  }
  function setText(id, text) {
    if (textCache[id] === text) return;
    textCache[id] = text;
    var node = byId(id);
    if (node) node.textContent = text;
  }
  function setAllText(selector, text) {
    all(selector).forEach(function (node) {
      if (node.textContent !== text) node.textContent = text;
    });
  }
  function shortSolidName(s) {
    return SHORT_SOLID[cfg.presetId] || (s && s.solidName) || 'Наполнитель';
  }

  // ---------- Пресеты и доступные объёмы ----------
  function presetStats(presetId) {
    var p = MP.PRESETS[presetId] || MP.PRESETS[cfg.presetId];
    var bed = p.solid ? p.solid.massG / p.solid.bulkDensityGPerMl : 0;
    var liquidCap = (typeof MP.NOMINAL_ML === 'number' ? MP.NOMINAL_ML : 400) - bed;
    var initMl = p.initialLiquid ? p.initialLiquid.volumeMl : 0;
    var available = Math.max(0, liquidCap - initMl);
    return {
      bedMl: bed, liquidCapMl: liquidCap, initMl: initMl, availableMl: available,
      uiMaxMl: Math.max(50, Math.floor((available + 1e-6) / 5) * 5)
    };
  }

  function currentConfig() {
    return {
      presetId: cfg.presetId, materialId: cfg.materialId, roomTempC: cfg.roomTempC,
      wallThicknessMm: cfg.wallThicknessMm, waterTempC: cfg.waterTempC,
      waterVolumeMl: cfg.waterVolumeMl, flowMlS: cfg.flowMlS
    };
  }

  function makeChip(container, className, title, sub, role) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip ' + className;
    b.setAttribute('role', role || 'radio');
    b.setAttribute('aria-checked', 'false');
    var t = document.createElement('span');
    t.className = 'chip__title';
    t.textContent = title;
    var s = document.createElement('span');
    s.className = 'chip__sub';
    s.textContent = sub;
    b.appendChild(t);
    b.appendChild(s);
    container.appendChild(b);
    return b;
  }

  function enableArrowNav(container) {
    container.addEventListener('keydown', function (e) {
      var keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
      if (keys.indexOf(e.key) === -1) return;
      var chips = Array.prototype.slice.call(container.querySelectorAll('.chip:not(:disabled)'));
      var idx = chips.indexOf(document.activeElement);
      if (idx < 0) return;
      e.preventDefault();
      var dir = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
      var next = chips[(idx + dir + chips.length) % chips.length];
      next.focus();
      next.click();
    });
  }

  function buildControls() {
    Object.keys(MP.PRESETS).forEach(function (id) {
      var p = MP.PRESETS[id];
      var stats = presetStats(id);
      var sub;
      if (p.initialLiquid) sub = p.initialLiquid.volumeMl + ' мл при ' + p.initialLiquid.tempC + ' °C';
      else if (p.solid) sub = p.solid.massG + ' г · до ' + stats.uiMaxMl + ' мл воды';
      else sub = 'до ' + stats.uiMaxMl + ' мл воды';
      var b = makeChip(els.presetChips, 'chip--preset', p.shortLabel || p.label, sub);
      b.dataset.preset = id;
      b.setAttribute('aria-label', p.label + ', ' + sub);
      b.addEventListener('click', function () { onPresetClick(id); });
    });
    enableArrowNav(els.presetChips);

    Object.keys(MP.MATERIALS).forEach(function (id) {
      var m = MP.MATERIALS[id];
      var b = makeChip(els.materialChips, 'chip--material', m.label, MATERIAL_SUBS[id] || '');
      b.dataset.material = id;
      b.addEventListener('click', function () { onMaterialClick(id); });
    });
    enableArrowNav(els.materialChips);
  }

  function buildParamsText() {
    var p = MP.PRESETS[cfg.presetId];
    var mat = MP.MATERIALS[cfg.materialId];
    return (p.shortLabel || p.label) + ' · ' + mat.shortLabel + ' ' +
      String(cfg.wallThicknessMm).replace('.', ',') + ' мм · ' +
      Math.round(cfg.waterVolumeMl) + ' мл · ' + Math.round(cfg.waterTempC) + ' °C · ' +
      Math.round(cfg.flowMlS) + ' мл/с';
  }

  // Короткий прогноз для состояния покоя: считаем на упрощённой сетке шагов.
  function estimatePreview() {
    var sim = MP.createSimulation(currentConfig());
    sim.startPour();
    var s = sim.getSummary();
    var guard = 0;
    while (s.phase !== 'cooling' && guard++ < 400) {
      sim.advance(0.5);
      s = sim.getSummary();
    }
    var pourSec = s.t;
    var after = s.bulkTempC;
    var targetT = s.t + 600;
    guard = 0;
    while (s.t < targetT - 1e-6 && guard++ < 200) {
      sim.advance(10);
      s = sim.getSummary();
    }
    return { pourSec: pourSec, after: after, in10: s.bulkTempC };
  }

  function updatePreviewHint() {
    var p = MP.PRESETS[cfg.presetId];
    var est = null;
    try { est = estimatePreview(); } catch (e) { est = null; }
    if (!est) {
      setText('previewHint', 'После заливки под сценой появятся график, итог и энергобаланс.');
      return;
    }
    var pour = Math.max(1, Math.round(est.pourSec));
    var tail = ' После заливки средняя температура — ' + fmtDegC(est.after) +
      ', через 10 минут — около ' + fmtDegC(est.in10) + '.';
    if (p.initialLiquid) {
      var liq = p.initialLiquid;
      setText('previewHint',
        Math.round(cfg.waterVolumeMl) + ' мл при ' + Math.round(cfg.waterTempC) + ' °C дольют в холодный напиток (' +
        liq.volumeMl + ' мл, ' + liq.tempC + ' °C) за ~' + pour + ' с.' + tail);
      return;
    }
    var what = p.solid ? (p.shortLabel || p.label).toLowerCase() : 'кружку';
    setText('previewHint',
      Math.round(cfg.waterVolumeMl) + ' мл при ' + Math.round(cfg.waterTempC) + ' °C зальют ' + what +
      ' за ~' + pour + ' с.' + tail);
  }

  // Прогноз считается симуляцией, поэтому при перетаскивании ползунка обновляем его с задержкой.
  function schedulePreviewHint() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      previewTimer = 0;
      updatePreviewHint();
    }, 90);
  }

  function updateSetupSummaryUI() {
    setText('summaryParams', buildParamsText());
    setText('summaryEyebrow', rt.started ? 'Параметры опыта' : 'Что произойдёт');
    setText('summaryMeta', rt.started
      ? (rt.finished ? 'Опыт завершён · параметры сохранены' : 'Параметры зафиксированы на время опыта')
      : '');
    setText('summaryActionBtn', rt.started ? 'Сброс' : 'Изменить');
    els.summaryActionBtn.setAttribute('aria-label', rt.started ? 'Сбросить опыт' : 'Изменить параметры заливки');
    els.summaryActionBtn.classList.toggle('setup-summary__action--reset', rt.started);
  }

  function syncControlsToDom(skipPreview) {
    var p = MP.PRESETS[cfg.presetId];
    var stats = presetStats(cfg.presetId);
    var mat = MP.MATERIALS[cfg.materialId];

    // Пресеты.
    Array.prototype.forEach.call(els.presetChips.children, function (chip) {
      var active = chip.dataset.preset === cfg.presetId;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    // Материалы.
    Array.prototype.forEach.call(els.materialChips.children, function (chip) {
      var active = chip.dataset.material === cfg.materialId;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    // Объём: максимум зависит от наполнения.
    cfg.waterVolumeMl = clamp(cfg.waterVolumeMl, 50, stats.uiMaxMl);
    els.waterVolume.min = '50';
    els.waterVolume.max = String(stats.uiMaxMl);
    els.waterVolume.step = '5';
    els.waterVolume.value = String(cfg.waterVolumeMl);

    els.waterTemp.min = '40';
    els.waterTemp.max = '100';
    els.waterTemp.step = '1';
    els.waterTemp.value = String(cfg.waterTempC);

    els.flow.min = '5';
    els.flow.max = '40';
    els.flow.step = '5';
    els.flow.value = String(cfg.flowMlS);

    els.wallThickness.min = '2';
    els.wallThickness.max = '8';
    els.wallThickness.step = '0.5';
    els.wallThickness.value = String(cfg.wallThicknessMm);

    els.roomTemp.min = '15';
    els.roomTemp.max = '30';
    els.roomTemp.step = '1';
    els.roomTemp.value = String(cfg.roomTempC);

    [els.waterTemp, els.waterVolume, els.flow, els.wallThickness, els.roomTemp].forEach(function (input) {
      var mn = parseFloat(input.min), mx = parseFloat(input.max), val = parseFloat(input.value);
      input.style.setProperty('--fill', ((val - mn) / (mx - mn) * 100).toFixed(1) + '%');
    });

    setText('waterTempOut', Math.round(cfg.waterTempC) + ' °C');
    setText('waterVolumeOut', Math.round(cfg.waterVolumeMl) + ' мл');
    setText('flowOut', Math.round(cfg.flowMlS) + ' мл/с');
    setText('wallThicknessOut', String(cfg.wallThicknessMm).replace('.', ',') + ' мм');
    setText('roomTempOut', Math.round(cfg.roomTempC) + ' °C');
    setText('volumeMaxHint', 'макс. ' + stats.uiMaxMl + ' мл');
    setText('pourTimeHint', 'заливка ≈ ' + Math.max(1, Math.round(cfg.waterVolumeMl / cfg.flowMlS)) + ' с');

    // Короткое пояснение к наполнению — только уникальная часть, без повтора чипа.
    var note;
    if (p.solid) {
      note = 'Слой у дна ≈ ' + Math.round(stats.bedMl) + ' мл · можно влить до ' + stats.uiMaxMl + ' мл';
    } else if (p.initialLiquid) {
      note = 'В кружке уже ' + p.initialLiquid.volumeMl + ' мл при ' + p.initialLiquid.tempC + ' °C · можно влить до ' + stats.uiMaxMl + ' мл';
    } else {
      note = 'Кружка пустая · можно влить до ' + stats.uiMaxMl + ' мл';
    }
    setText('presetNote', note);

    var props = 'ρ ' + mat.rho + ' кг/м³ · c ' + mat.cp + ' Дж/(кг·К) · λ ' + String(mat.k).replace('.', ',') + ' Вт/(м·К) · ε ' + String(mat.emissivity).replace('.', ',');
    setText('materialNote', props);

    updateSetupSummaryUI();
    if (!skipPreview) updatePreviewHint();
  }

  // ---------- Обновление интерфейса ----------
  function phaseInfo(s) {
    if (!rt.started) return { text: 'Готово к заливке', shortText: 'Готово', phase: 'ready' };
    if (rt.finished) return { text: 'Сравнялось с комнатой', shortText: 'Комната', phase: 'done' };
    if (rt.paused) return { text: 'Пауза', shortText: 'Пауза', phase: 'paused' };
    if (s.phase === 'pouring') {
      var pct = clamp(Math.round((s.pourProgress01 || 0) * 100), 0, 100);
      return { text: 'Заливка · ' + pct + '%', shortText: 'Заливка ' + pct + '%', phase: 'pouring' };
    }
    if (s.phase === 'cooling') return { text: 'Остывание', shortText: 'Остывание', phase: 'cooling' };
    return { text: 'Готово', shortText: 'Готово', phase: 'ready' };
  }

  function isEquilibrium(s) {
    return !!(rt.started && s && s.phase === 'cooling' && typeof s.bulkTempC === 'number' &&
      Math.abs(s.bulkTempC - cfg.roomTempC) < 0.3);
  }

  function updateReadouts(s) {
    var hasLiquid = s.topLiquidTempC != null;
    var hasSolid = s.solidTempC != null;

    setText('topTemp', hasLiquid ? fmtIntTemp(s.topLiquidTempC) : '—');
    setText('topSub', hasLiquid
      ? 'слой ' + ((s.topLayerIndex != null ? s.topLayerIndex : 0) + 1) + ' из 8 · поверхность'
      : 'жидкости пока нет');

    setText('bottomTemp', hasLiquid ? fmtIntTemp(s.bottomLiquidTempC) : '—');
    setText('bottomSub', hasLiquid
      ? 'нижний слой · у дна'
      : (hasSolid ? 'жидкости нет · наполнитель ' + fmtIntTemp(s.solidTempC) : 'жидкости пока нет'));

    setText('wallTemp', fmtIntTemp(s.wallAvgC));
    var spread = Math.round(s.wallMaxC) - Math.round(s.wallMinC);
    setText('wallSub', spread >= 1
      ? 'диапазон ' + Math.round(s.wallMinC) + '–' + Math.round(s.wallMaxC) + '° по 8 зонам'
      : 'все 8 зон: ' + fmtIntTemp(s.wallAvgC));

    setText('baseTemp', fmtIntTemp(s.bottomAvgC));
    var baseParts = ['2 зоны дна'];
    if (hasSolid) baseParts.push(shortSolidName(s) + ' ' + fmtIntTemp(s.solidTempC));
    setText('baseSub', baseParts.join(' · '));
  }

  function lossEnergyJ(s) {
    var e = s.energy || {};
    var amb = typeof e.ambientLossJ === 'number' ? e.ambientLossJ : (s.ambientLossJ || 0);
    var evp = typeof e.evapLossJ === 'number' ? e.evapLossJ : (s.evapLossJ || 0);
    return amb + evp;
  }

  function updateSummary(s) {
    var hasLiquid = s.topLiquidTempC != null;
    var hasSolid = s.solidTempC != null;
    var pouring = s.phase === 'pouring';

    setText('bulkTemp', fmtIntTemp(s.bulkTempC));
    if (hasLiquid) setText('bulkSub', hasSolid ? 'жидкость и наполнитель' : 'жидкость в кружке');
    else if (hasSolid) setText('bulkSub', 'сухой наполнитель');
    else setText('bulkSub', 'кружка пустая · стенки и дно');

    // Во время заливки скорость перемешивания не имеет физического смысла для пользователя.
    setText('rateTemp', rt.started && !pouring ? fmtRate(s.bulkRateCPerMin) : '—');
    setText('rateSub', !rt.started ? 'появится после старта'
      : pouring ? 'во время заливки не показывается'
      : rt.finished ? 'температура сравнялась с комнатой'
      : 'минус — остывает, плюс — нагревается');

    // «Кружка получила / отдала» вместо двусмысленного «Тепло в кружке».
    var gain = typeof s.mugHeatGainJ === 'number' && isFinite(s.mugHeatGainJ) ? s.mugHeatGainJ : 0;
    if (gain > 50) {
      setText('mugHeatLabel', 'Кружка получила');
      setText('mugHeat', fmtKjAbs(gain));
      setText('mugHeatSub', hasSolid ? 'стенки, дно и наполнитель нагрелись' : 'стенки и дно нагрелись');
    } else if (gain < -50) {
      setText('mugHeatLabel', 'Кружка отдала');
      setText('mugHeat', fmtKjAbs(gain));
      setText('mugHeatSub', 'тепло ушло в комнату и напиток');
    } else {
      setText('mugHeatLabel', 'Тепло кружки');
      setText('mugHeat', '0,0 кДж');
      setText('mugHeatSub', hasSolid ? 'стенки, дно и наполнитель' : 'стенки и дно кружки');
    }

    var totalLoss = lossEnergyJ(s);
    setText('heatLost', fmtKjAbs(totalLoss));
    setText('heatLostSub', s.evaporatedG > 0.02
      ? 'испарилось ' + fmtGrams(s.evaporatedG) + ' г воды'
      : 'конвекция, излучение, испарение');

    // Энергобаланс: запасы, приход и расхождение.
    var e = s.energy || {};
    var initial = e.initialJ || 0;
    var input = e.inputJ || 0;
    var stored = typeof e.storedJ === 'number' ? e.storedJ : (s.storedEnergyJ || 0);
    var lossE = (e.ambientLossJ || 0) + (e.evapLossJ || 0);
    var err = typeof e.balanceErrorJ === 'number' ? Math.abs(e.balanceErrorJ) : Math.abs(stored + lossE - initial - input);
    var total = Math.max(1, Math.abs(initial) + Math.abs(input));
    var pct = err / total * 100;
    var pctText = pct < 0.05 ? '<0,05' : pct.toFixed(2).replace('.', ',');
    var errText = err < 1 ? err.toFixed(1).replace('.', ',') : String(Math.round(err));
    setText('energyStored', fmtKjAbs(stored));
    setText('energyInput', fmtKjAbs(Math.abs(initial) + Math.abs(input)));
    if (!rt.started) {
      setText('energyPreview', '—');
      setText('balanceNote', 'Проверка закона сохранения энергии: баланс рассчитывается по ходу опыта.');
    } else {
      setText('energyPreview', 'Δ кружки ' + fmtSignedKj(gain) + ' · расхождение ' + pctText + '%');
      setText('balanceNote', 'Закон сохранения энергии: расхождение ' + pctText + '% (' + errText + ' Дж) · запасено ' + fmtKjAbs(stored) + ' · пришло ' + fmtKjAbs(Math.abs(initial) + Math.abs(input)));
    }

    // Баннер итога над графиком.
    var stateName, title, text;
    if (!rt.started) {
      stateName = 'idle';
      title = 'Итог заливки';
      text = 'Появится, когда вся вода окажется в кружке.';
    } else if (rt.finished) {
      stateName = 'done';
      title = 'Температура сравнялась с комнатой';
      text = 'Напиток и кружка остыли до ' + fmtIntTemp(cfg.roomTempC) + '. Можно повторить опыт с теми же параметрами.';
    } else if (rt.pourDone && rt.pourSnap && s.phase === 'cooling') {
      stateName = 'done';
      title = 'Заливка завершена: ' + fmtDegC(rt.pourSnap.bulk);
      text = rt.pourText;
    } else {
      stateName = 'pouring';
      var pp = clamp(Math.round((s.pourProgress01 || 0) * 100), 0, 100);
      title = 'Идёт заливка · ' + pp + '%';
      text = 'В кружке ' + Math.round(s.pouredMl) + ' из ' + Math.round(s.plannedMl) + ' мл воды. Струя перемешивает слои и нагревает стенки.';
    }
    if (els.pourResult.dataset.state !== stateName) els.pourResult.dataset.state = stateName;
    var finFlag = rt.finished ? 'true' : 'false';
    if (els.pourResult.dataset.finished !== finFlag) els.pourResult.dataset.finished = finFlag;
    setText('pourResultTitle', title);
    setText('pourResultText', text);

    var offerSpeedUp = !!(rt.started && !rt.finished && rt.pourDone && s.phase === 'cooling' && rt.speed < 60);
    if (els.speedUpBtn.hidden === offerSpeedUp) els.speedUpBtn.hidden = !offerSpeedUp;
  }

  function updateTransport(s) {
    var timerText = fmtTimer(s.t);
    setAllText('.js-timer', timerText);
    var info = phaseInfo(s);
    all('.js-phase-badge').forEach(function (badge) {
      var text = badge.dataset.variant === 'bar' ? (info.shortText || info.text) : info.text;
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.dataset.phase !== info.phase) badge.dataset.phase = info.phase;
    });
    var pct = 0;
    if (rt.started) pct = rt.pourDone ? 100 : clamp(Math.round((s.pourProgress01 || 0) * 100), 0, 100);
    if (rt.lastProgress !== pct) {
      rt.lastProgress = pct;
      all('.js-progress').forEach(function (bar) {
        var fill = bar.querySelector('span');
        if (fill) fill.style.width = pct + '%';
        bar.setAttribute('aria-valuenow', String(pct));
        bar.classList.toggle('is-complete', pct >= 100);
      });
    }
  }

  function updateLegend(s) {
    var hasLiquid = s.topLiquidTempC != null;
    var hasSolid = s.solidTempC != null;
    setText('legendTopVal', hasLiquid ? fmtIntTemp(s.topLiquidTempC) : '—');
    setText('legendBottomVal', hasLiquid ? fmtIntTemp(s.bottomLiquidTempC) : '—');
    setText('legendWallVal', fmtIntTemp(s.wallAvgC));
    setText('legendSolidVal', hasSolid ? fmtIntTemp(s.solidTempC) : '—');
    if (els.legendSolid.hidden === hasSolid) els.legendSolid.hidden = !hasSolid;
  }

  function updateUI(s) {
    updateReadouts(s);
    updateSummary(s);
    updateTransport(s);
    updateLegend(s);
  }

  function updatePauseVisual() {
    all('.js-pause').forEach(function (btn) {
      var path = btn.querySelector('path');
      if (path) {
        if (rt.paused) {
          path.setAttribute('d', 'M7 4.6v10.8l8.4-5.4L7 4.6Z');
          path.setAttribute('fill', 'currentColor');
          path.setAttribute('stroke', 'none');
        } else {
          path.setAttribute('d', 'M6 4.5v11M14 4.5v11');
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '2.2');
          path.setAttribute('stroke-linecap', 'round');
        }
      }
      var label = rt.paused ? 'Продолжить' : 'Пауза';
      var textNode = btn.querySelector('.js-pause-label');
      if (textNode && textNode.textContent !== label) textNode.textContent = label;
      btn.setAttribute('aria-label', label);
      btn.title = label;
    });
  }

  function updateSpeedButtons() {
    var pouring = !!(rt.started && rt.summary && rt.summary.phase === 'pouring' && !rt.finished);
    all('.js-speed').forEach(function (btn) {
      var sp = Number(btn.dataset.speed);
      var active = sp === rt.speed;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      var locked60 = sp === 60 && pouring;
      btn.disabled = !rt.started || rt.finished || locked60;
      var title = SPEED_TITLES[sp] || '';
      if (locked60) title += '; доступно после окончания заливки';
      if (btn.title !== title) btn.title = title;
      if (btn.getAttribute('aria-label') !== title) btn.setAttribute('aria-label', title);
    });
    all('.js-pause').forEach(function (btn) {
      btn.disabled = !rt.started || rt.finished;
    });
  }

  function updateLockState(locked) {
    els.setupFields.disabled = locked;
    els.setupCard.classList.toggle('is-locked', locked);
    els.setupHint.textContent = locked ? LOCKED_HINT : DEFAULT_HINT;
    els.setupHint.classList.toggle('is-locked', locked);
    all('.js-start').forEach(function (btn) { btn.disabled = locked; });
  }

  function setBodyMode(running) {
    document.body.classList.toggle('is-running', running);
    document.body.classList.toggle('is-idle', !running);
  }

  // ---------- Шит «Параметры» на узких экранах ----------
  var sheetLastFocus = null;

  function sheetInertTargets() {
    return [els.siteHeader, els.colVisual, els.setupSummary, els.energyCard, els.methodCard, els.siteFooter, els.bottomBar];
  }
  function setSheetInert(on) {
    sheetInertTargets().forEach(function (el) {
      if (!el) return;
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
  }
  function openSetupSheet() {
    if (rt.started || !isMobileLayout()) return;
    if (document.body.classList.contains('is-sheet-open')) return;
    sheetLastFocus = document.activeElement;
    els.sheetBackdrop.hidden = false;
    document.body.classList.add('is-sheet-open');
    document.body.classList.add('sheet-open');
    els.setupCard.setAttribute('role', 'dialog');
    els.setupCard.setAttribute('aria-modal', 'true');
    setSheetInert(true);
    window.requestAnimationFrame(function () {
      if (document.body.classList.contains('is-sheet-open')) {
        els.sheetCloseBtn.focus({ preventScroll: true });
      }
    });
  }
  function closeSetupSheet(restoreFocus) {
    if (!document.body.classList.contains('is-sheet-open')) return;
    document.body.classList.remove('is-sheet-open');
    document.body.classList.remove('sheet-open');
    els.sheetBackdrop.hidden = true;
    els.setupCard.removeAttribute('role');
    els.setupCard.removeAttribute('aria-modal');
    setSheetInert(false);
    if (restoreFocus === false) return;
    var target = els.summaryActionBtn;
    if (target && target.offsetParent !== null) target.focus({ preventScroll: true });
    else if (sheetLastFocus && typeof sheetLastFocus.focus === 'function' && document.contains(sheetLastFocus)) {
      sheetLastFocus.focus({ preventScroll: true });
    }
  }
  function trapSheetFocus(e) {
    if (!document.body.classList.contains('is-sheet-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSetupSheet();
      return;
    }
    if (e.key !== 'Tab') return;
    var nodes = all('button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])', els.setupCard)
      .filter(function (node) { return node.offsetParent !== null; });
    if (!nodes.length) return;
    var first = nodes[0], last = nodes[nodes.length - 1];
    var activeInside = els.setupCard.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !activeInside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !activeInside)) {
      e.preventDefault();
      first.focus();
    }
  }

  // ---------- Подтверждение сброса ----------
  var confirmCallback = null;
  function openConfirm(opts) {
    setText('confirmTitle', opts.title || 'Сбросить опыт?');
    setText('confirmText', opts.text || '');
    els.confirmOkBtn.textContent = opts.confirmLabel || 'Сбросить';
    confirmCallback = opts.onConfirm || null;
    if (els.confirmDialog && typeof els.confirmDialog.showModal === 'function') {
      if (!els.confirmDialog.open) els.confirmDialog.showModal();
      els.confirmCancelBtn.focus({ preventScroll: true });
    } else if (window.confirm((opts.title || 'Сбросить опыт?') + '\n' + (opts.text || ''))) {
      var cb = confirmCallback;
      confirmCallback = null;
      if (cb) cb();
    }
  }
  function closeConfirm(confirmed) {
    var cb = confirmCallback;
    confirmCallback = null;
    if (els.confirmDialog && els.confirmDialog.open) {
      els.confirmDialog.close(confirmed ? 'ok' : 'cancel');
    }
    if (confirmed && cb) cb();
  }

  // ---------- Подготовка и отрисовка ----------
  // Режим кропа (класс .is-crop на обёртке канваса) выставляет сам рендерер в ensureSize().
  function refreshPreview() {
    if (rt.started) return;
    rt.sim = MP.createSimulation(currentConfig());
    rt.summary = rt.sim.getSummary();
  }

  function renderSceneNow(dtReal) {
    sceneRenderer.render(rt.sim, rt.summary, { dtReal: dtReal || 0, visualTime: rt.visualTime });
    updateTooltipLive();
  }

  // Открытая подсказка должна обновлять температуру вместе с ходом опыта (особенно на ×60).
  function updateTooltipLive() {
    if (els.tooltip.hidden && els.zoneInfo.hidden) return;
    var key = rt.stickyKey || rt.hoverKey;
    if (!key) return;
    var reg = sceneRenderer.getRegion(key, rt.activeRegionId);
    if (!reg) return;
    if (!els.tooltip.hidden) {
      setText('tooltipTitle', reg.label);
      setText('tooltipTemp', fmtIntTemp(reg.tempC));
      setText('tooltipDetail', reg.detail || '');
    }
    if (!els.zoneInfo.hidden) {
      setText('zoneInfoTitle', reg.label);
      setText('zoneInfoTemp', fmtIntTemp(reg.tempC));
      setText('zoneInfoDetail', reg.detail || '');
    }
  }

  function renderChartNow() {
    chartRenderer.render({ samples: rt.history, ambientC: cfg.roomTempC });
    rt.chartDirty = false;
    rt.lastChart = performance.now();
  }

  function renderIdle() {
    renderSceneNow(0);
    if (!els.chartCard.hidden) renderChartNow();
    updateUI(rt.summary);
  }

  function redrawIfStill() {
    if (!rt.started || rt.paused || rt.finished) renderSceneNow(0);
  }

  function sampleInterval(t) {
    return t < 120 ? 0.5 : 1;
  }

  function pushSample(s, force) {
    if (rt.history.length && !force && s.t < rt.nextSampleT - 1e-9) return false;
    rt.history.push({
      t: s.t,
      top: s.topLiquidTempC != null ? s.topLiquidTempC : null,
      bottom: s.bottomLiquidTempC != null ? s.bottomLiquidTempC : null,
      wall: s.wallAvgC,
      solid: s.solidTempC != null ? s.solidTempC : null
    });
    rt.nextSampleT = s.t + sampleInterval(s.t);
    if (rt.history.length > 7200) {
      var dec = [];
      for (var i = 0; i < rt.history.length; i += 2) dec.push(rt.history[i]);
      var last = rt.history[rt.history.length - 1];
      if (dec[dec.length - 1] !== last) dec.push(last);
      rt.history = dec;
    }
    rt.chartDirty = true;
    return true;
  }

  function capturePourSnapshot(s) {
    var snap = {
      bulk: s.bulkTempC,
      mugGainJ: s.mugHeatGainJ,
      lossJ: lossEnergyJ(s),
      rate: s.bulkRateCPerMin,
      hasLiquid: s.topLiquidTempC != null,
      hasSolid: s.solidTempC != null
    };
    rt.pourSnap = snap;
    var who = snap.hasSolid ? 'Кружка и наполнитель' : 'Кружка';
    var mugPhrase;
    if (snap.mugGainJ >= 0) {
      mugPhrase = who + (snap.hasSolid ? ' получили ' : ' получила ') + fmtKjAbs(snap.mugGainJ);
    } else {
      mugPhrase = who + (snap.hasSolid ? ' отдали ' : ' отдала ') + fmtKjAbs(-snap.mugGainJ);
    }
    var verb = (typeof snap.rate === 'number' && snap.rate > 0) ? 'нагревается' : 'остывает';
    rt.pourText = mugPhrase + '. В комнату ушло ' + fmtKjAbs(snap.lossJ) + '. Дальше ' +
      (snap.hasLiquid ? 'напиток' : 'кружка') + ' ' + verb + ' — ' + fmtRateAbs(snap.rate) + ' °C/мин.';
  }

  // ---------- Обработчики параметров ----------
  function onPresetClick(id) {
    if (rt.started) return;
    var p = MP.PRESETS[id];
    if (!p) return;
    hideTooltip(true);
    cfg.presetId = id;
    var stats = presetStats(id);
    cfg.waterTempC = clamp(p.defaultWaterTempC != null ? p.defaultWaterTempC : 93, 40, 100);
    cfg.waterVolumeMl = clamp(p.defaultWaterVolumeMl != null ? p.defaultWaterVolumeMl : Math.min(350, stats.uiMaxMl), 50, stats.uiMaxMl);
    cfg.flowMlS = clamp(p.defaultFlowMlS != null ? p.defaultFlowMlS : 15, 5, 40);
    syncControlsToDom();
    refreshPreview();
    renderIdle();
  }

  function onMaterialClick(id) {
    if (rt.started) return;
    var m = MP.MATERIALS[id];
    if (!m) return;
    hideTooltip(true);
    cfg.materialId = id;
    cfg.wallThicknessMm = clamp(m.defaultThicknessMm != null ? m.defaultThicknessMm : 4, 2, 8);
    syncControlsToDom();
    refreshPreview();
    renderIdle();
  }

  function handleRangeInput() {
    if (rt.started) return;
    hideTooltip(true);
    var stats = presetStats(cfg.presetId);
    cfg.waterTempC = clamp(parseFloat(els.waterTemp.value) || 93, 40, 100);
    cfg.waterVolumeMl = clamp(parseFloat(els.waterVolume.value) || 350, 50, stats.uiMaxMl);
    cfg.flowMlS = clamp(parseFloat(els.flow.value) || 15, 5, 40);
    cfg.wallThicknessMm = clamp(parseFloat(els.wallThickness.value) || 4, 2, 8);
    cfg.roomTempC = clamp(parseFloat(els.roomTemp.value) || 21, 15, 30);
    syncControlsToDom(true);
    schedulePreviewHint();
    refreshPreview();
    renderIdle();
  }

  // ---------- Запуск, пауза, сброс, скорость ----------
  function stopLoop() {
    if (rt.rafId) cancelAnimationFrame(rt.rafId);
    rt.rafId = 0;
    rt.lastTs = 0;
  }

  function startLoop() {
    if (rt.rafId) return;
    rt.lastTs = 0;
    rt.rafId = requestAnimationFrame(frame);
  }

  function scrollSceneIntoView() {
    if (!isMobileLayout()) return;
    els.sceneCard.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  function focusStartButton() {
    var target = isMobileLayout() ? els.barStartBtn : byId('startBtn');
    if (target && target.offsetParent !== null) target.focus({ preventScroll: true });
  }

  function startExperiment() {
    if (rt.started) return;
    closeSetupSheet(false);
    hideTooltip(true);
    clearTimeout(previewTimer);
    previewTimer = 0;
    rt.sim = MP.createSimulation(currentConfig());
    rt.sim.startPour();
    rt.summary = rt.sim.getSummary();
    rt.started = true;
    rt.paused = false;
    rt.finished = false;
    rt.speed = 1;
    rt.visualTime = 0;
    rt.history = [];
    rt.nextSampleT = 0;
    rt.pourDone = false;
    rt.pourSnap = null;
    rt.pourText = '';
    rt.chartDirty = true;
    rt.lastTs = 0;
    rt.lastScene = 0;
    rt.lastChart = 0;
    rt.lastProgress = -1;
    pushSample(rt.summary, true);
    rt.nextSampleT = rt.summary.t + 0.4;
    sceneRenderer.reset();
    sceneRenderer.setHighlight(null);

    els.chartCard.hidden = false;
    els.energyCard.hidden = false;
    els.pourResult.hidden = false;
    els.pourResult.dataset.state = 'pouring';
    els.pourResult.dataset.finished = 'false';
    setBodyMode(true);
    updateLockState(true);
    updateSpeedButtons();
    updatePauseVisual();
    updateSetupSummaryUI();
    renderSceneNow(0.016);
    renderChartNow();
    updateUI(rt.summary);
    els.srStatus.textContent = 'Заливка началась. Наблюдайте за нагревом кружки и остыванием напитка.';
    els.sceneCard.focus({ preventScroll: true });
    scrollSceneIntoView();
    startLoop();
  }

  function togglePause() {
    if (!rt.started || rt.finished) return;
    rt.paused = !rt.paused;
    updatePauseVisual();
    if (rt.paused) {
      stopLoop();
      rt.summary = rt.sim.getSummary();
      renderSceneNow(0);
      updateUI(rt.summary);
      els.srStatus.textContent = 'Пауза.';
    } else {
      rt.lastTs = 0;
      els.srStatus.textContent = 'Продолжаем.';
      startLoop();
    }
  }

  function doReset() {
    if (!rt.started) return;
    stopLoop();
    rt.started = false;
    rt.paused = false;
    rt.finished = false;
    rt.speed = 1;
    rt.history = [];
    rt.nextSampleT = 0;
    rt.pourDone = false;
    rt.pourSnap = null;
    rt.pourText = '';
    rt.visualTime = 0;
    rt.chartDirty = true;
    rt.lastTs = 0;
    rt.lastScene = 0;
    rt.lastChart = 0;
    rt.lastProgress = -1;
    rt.hoverKey = null;
    rt.stickyKey = null;
    rt.activeRegionId = null;
    rt.lastTooltipKey = null;
    els.tooltip.hidden = true;
    els.zoneInfo.hidden = true;
    sceneRenderer.reset();
    sceneRenderer.setHighlight(null);

    els.pourResult.hidden = true;
    els.chartCard.hidden = true;
    els.energyCard.hidden = true;
    els.pourResult.dataset.state = 'idle';
    els.pourResult.dataset.finished = 'false';

    setBodyMode(false);
    updateLockState(false);
    updatePauseVisual();
    updateSpeedButtons();
    updateSetupSummaryUI();
    refreshPreview();
    updatePreviewHint();
    renderIdle();
    els.srStatus.textContent = 'Опыт сброшен. Параметры сохранены — можно изменить их или начать заново.';
    focusStartButton();
  }

  function requestReset() {
    if (!rt.started) return;
    var t = rt.summary ? rt.summary.t : 0;
    if (t > 5) {
      openConfirm({
        title: 'Сбросить опыт?',
        text: 'Параметры сохранятся, а заливка и остывание начнутся заново. Текущий опыт (≈ ' + fmtTimer(t) + ') будет потерян.',
        confirmLabel: 'Сбросить',
        onConfirm: doReset
      });
    } else {
      doReset();
    }
  }

  function setSpeed(value) {
    if (!rt.started || rt.finished) return;
    if ([1, 10, 60].indexOf(value) === -1) return;
    var pouring = !!(rt.summary && rt.summary.phase === 'pouring');
    if (value === 60 && pouring) {
      els.srStatus.textContent = 'Ускорение ×60 станет доступно после окончания заливки.';
      return;
    }
    rt.speed = value;
    rt.lastTs = 0;
    updateSpeedButtons();
    // На паузе цикл не обновляет баннер, поэтому прячем оффер ×60 сразу после выбора скорости.
    if (rt.summary) updateSummary(rt.summary);
  }

  // ---------- Главный цикл ----------
  function frame(ts) {
    rt.rafId = 0;
    if (!rt.started || rt.paused || rt.finished || document.hidden) return;
    if (!rt.lastTs) rt.lastTs = ts;
    var elapsed = (ts - rt.lastTs) / 1000;
    rt.lastTs = ts;
    if (!(elapsed > 0)) elapsed = 0;
    elapsed = Math.min(elapsed, 0.1);
    if (elapsed <= 0) {
      rt.rafId = requestAnimationFrame(frame);
      return;
    }

    rt.sim.advance(elapsed * rt.speed);
    rt.summary = rt.sim.getSummary();
    rt.visualTime += elapsed;

    if (!rt.pourDone && rt.summary.phase === 'cooling') {
      rt.pourDone = true;
      capturePourSnapshot(rt.summary);
      updateSpeedButtons();
      els.srStatus.textContent = 'Заливка завершена. Средняя температура ' + fmtDegC(rt.pourSnap.bulk) + '. Напиток остывает.';
    }

    if (rt.started && !rt.finished && rt.pourDone && isEquilibrium(rt.summary)) {
      rt.finished = true;
      renderSceneNow(0);
      updateUI(rt.summary);
      updatePauseVisual();
      updateSpeedButtons();
      updateSetupSummaryUI();
      els.srStatus.textContent = 'Температура сравнялась с комнатой. Опыт завершён.';
      return;
    }

    var newSample = pushSample(rt.summary, false);
    var interval = rt.summary.phase === 'pouring' ? 33 : 46;
    if (!rt.lastScene || ts - rt.lastScene >= interval) {
      renderSceneNow(elapsed);
      rt.lastScene = ts;
      updateUI(rt.summary);
      if ((newSample || rt.chartDirty) && ts - rt.lastChart >= 240) renderChartNow();
    }
    rt.rafId = requestAnimationFrame(frame);
  }

  // ---------- Подсказки по зонам ----------
  function showRegion(reg, pointerType) {
    var domMode = els.canvasWrap.classList.contains('is-crop') || pointerType === 'touch';
    if (domMode) {
      els.tooltip.hidden = true;
      els.zoneInfo.hidden = false;
      setText('zoneInfoTitle', reg.label);
      setText('zoneInfoTemp', fmtIntTemp(reg.tempC));
      setText('zoneInfoDetail', reg.detail || '');
    } else {
      els.zoneInfo.hidden = true;
      els.tooltip.hidden = false;
      setText('tooltipTitle', reg.label);
      setText('tooltipTemp', fmtIntTemp(reg.tempC));
      setText('tooltipDetail', reg.detail || '');
    }
    rt.activeRegionId = reg.id;
    rt.lastTooltipKey = reg.key;
  }

  function hideTooltip(silent) {
    var had = !els.tooltip.hidden || !els.zoneInfo.hidden || !!rt.hoverKey || !!rt.stickyKey;
    els.tooltip.hidden = true;
    els.zoneInfo.hidden = true;
    rt.stickyKey = null;
    rt.hoverKey = null;
    rt.activeRegionId = null;
    rt.lastTooltipKey = null;
    sceneRenderer.setHighlight(null);
    if (!silent && had) redrawIfStill();
  }

  function bindCanvasEvents() {
    els.sceneCanvas.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      var reg = sceneRenderer.hitTest(e.clientX, e.clientY) || sceneRenderer.nearestRegion(e.clientX, e.clientY, 8);
      if (reg) {
        var changed = rt.lastTooltipKey !== reg.key || (els.tooltip.hidden && els.zoneInfo.hidden);
        rt.hoverKey = reg.key;
        showRegion(reg, e.pointerType || 'mouse');
        if (changed) {
          sceneRenderer.setHighlight(reg.key);
          redrawIfStill();
        }
      } else if (rt.hoverKey || !els.tooltip.hidden || !els.zoneInfo.hidden) {
        hideTooltip();
      }
    });

    els.sceneCanvas.addEventListener('pointerdown', function (e) {
      var pointerType = e.pointerType || 'mouse';
      var touch = pointerType === 'touch' || pointerType === 'pen';
      var reg = sceneRenderer.hitTest(e.clientX, e.clientY) ||
        sceneRenderer.nearestRegion(e.clientX, e.clientY, touch ? 26 : 14);
      if (!reg) {
        hideTooltip();
        return;
      }
      if (touch && rt.stickyKey === reg.key && !els.zoneInfo.hidden) {
        hideTooltip();
        return;
      }
      rt.stickyKey = reg.key;
      rt.hoverKey = reg.key;
      showRegion(reg, touch ? 'touch' : pointerType);
      sceneRenderer.setHighlight(reg.key);
      redrawIfStill();
    });

    els.sceneCanvas.addEventListener('pointerleave', function (e) {
      if (e.pointerType === 'touch') return;
      hideTooltip();
    });

    // Намеренно не скрываем подсказку по pointercancel: при малейшем движении пальца
    // браузер присылает его, и карточка исчезала бы сразу после касания.
    els.sceneCanvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    document.addEventListener('pointerdown', function (e) {
      if (!els.canvasWrap.contains(e.target)) hideTooltip();
    }, true);
  }

  function bindEvents() {
    [els.waterTemp, els.waterVolume, els.flow, els.wallThickness, els.roomTemp].forEach(function (input) {
      input.addEventListener('input', handleRangeInput);
    });
    all('.js-start').forEach(function (btn) {
      btn.addEventListener('click', startExperiment);
    });
    all('.js-pause').forEach(function (btn) {
      btn.addEventListener('click', togglePause);
    });
    all('.js-speed').forEach(function (btn) {
      btn.addEventListener('click', function () { setSpeed(Number(btn.dataset.speed)); });
    });
    els.speedUpBtn.addEventListener('click', function () { setSpeed(60); });
    els.summaryActionBtn.addEventListener('click', function () {
      if (rt.started) { requestReset(); return; }
      if (isMobileLayout()) { openSetupSheet(); return; }
      // На широком экране форма уже на странице: ведём к ней и ставим фокус на выбранный вариант.
      els.setupCard.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
      var activeChip = els.presetChips.querySelector('.chip.is-active') || els.presetChips.querySelector('.chip');
      if (activeChip) activeChip.focus({ preventScroll: true });
    });
    els.sheetCloseBtn.addEventListener('click', function () { closeSetupSheet(); });
    els.sheetDoneBtn.addEventListener('click', function () { closeSetupSheet(); });
    els.sheetBackdrop.addEventListener('click', function () { closeSetupSheet(); });
    // Слушаем на document в фазе перехвата: фокус может уйти на body после тапа по пустому месту шита.
    document.addEventListener('keydown', trapSheetFocus, true);
    els.confirmCancelBtn.addEventListener('click', function () { closeConfirm(false); });
    els.confirmOkBtn.addEventListener('click', function () { closeConfirm(true); });
    els.confirmDialog.addEventListener('cancel', function () { confirmCallback = null; });
    els.confirmDialog.addEventListener('close', function () { confirmCallback = null; });
    bindCanvasEvents();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopLoop();
      } else if (rt.started && !rt.paused && !rt.finished) {
        rt.lastTs = 0;
        startLoop();
      }
    });

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (!isMobileLayout() && document.body.classList.contains('is-sheet-open')) closeSetupSheet(false);
        if (rt.started && !rt.paused && !rt.finished) return; // следующий кадр сам подхватит новый размер и режим кропа
        renderSceneNow(0);
        if (!els.chartCard.hidden) renderChartNow();
      }, 140);
    });
  }

  // Точка входа.
  buildControls();
  bindEvents();
  syncControlsToDom();
  refreshPreview();
  updateLockState(false);
  updatePauseVisual();
  updateSpeedButtons();
  renderIdle();
})();
