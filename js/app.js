/* Термика кружки — интерфейс, управление опытом и связь физики с рендером. */
(function () {
  'use strict';

  var MP = window.MugPhysics;
  var MR = window.MugRender;
  var MC = window.MugChart;

  function byId(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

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
    startBtn: byId('startBtn'), setupHint: byId('setupHint'),
    pauseBtn: byId('pauseBtn'), pauseLabel: byId('pauseLabel'), resetBtn: byId('resetBtn'),
    phaseBadge: byId('phaseBadge'), timer: byId('timer'),
    sceneCard: byId('sceneCard'), setupCard: byId('setupCard'), canvasWrap: byId('canvasWrap'),
    sceneCanvas: byId('sceneCanvas'), tooltip: byId('zoneTooltip'), tooltipTitle: byId('tooltipTitle'),
    tooltipTemp: byId('tooltipTemp'), tooltipDetail: byId('tooltipDetail'),
    chartCanvas: byId('chartCanvas'),
    legendSolid: byId('legendSolid'),
    pourResult: byId('pourResult'), pourResultTitle: byId('pourResultTitle'), pourResultText: byId('pourResultText'),
    balanceNote: byId('balanceNote'), srStatus: byId('srStatus')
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
    sim: null, summary: null, started: false, paused: false, speed: 1,
    history: [], nextSampleT: 0, pourDone: false, pourSnap: null, pourText: '',
    visualTime: 0, rafId: 0, lastTs: 0, lastScene: 0, lastChart: 0, chartDirty: true,
    stickyKey: null, hoverKey: null, lastTooltipKey: null
  };

  var sceneRenderer = MR.createSceneRenderer(els.sceneCanvas);
  var chartRenderer = MC.createChartRenderer(els.chartCanvas);
  var textCache = Object.create(null);

  var MATERIAL_SUBS = { ceramic: 'плотная, 4 мм', glass: 'прозрачная, 3 мм', steel: 'металл, 2 мм', paper: 'пористая, 3 мм' };
  var SHORT_SOLID = { coffee: 'Кофе', tea: 'Чай', cocoa: 'Какао' };
  var DEFAULT_HINT = 'Параметры фиксируются на время опыта. Вернуть настройки — кнопка «Сброс».';
  var LOCKED_HINT = 'Параметры зафиксированы. Чтобы изменить их, нажмите «Сброс».';

  // ---------- Форматирование ----------
  function fmtNum(v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return v.toFixed(digits).replace('.', ',');
  }
  function fmtIntTemp(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return Math.round(v) + '°';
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

  function syncControlsToDom() {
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

    // Пояснение к наполнению.
    var note;
    if (p.solid) {
      note = p.solid.name + ' — ' + p.solid.massG + ' г · слой у дна ≈ ' + Math.round(stats.bedMl) + ' мл · можно влить до ' + stats.uiMaxMl + ' мл';
    } else if (p.initialLiquid) {
      note = 'В кружке уже ' + p.initialLiquid.volumeMl + ' мл напитка при ' + p.initialLiquid.tempC + ' °C · можно влить до ' + stats.uiMaxMl + ' мл горячей воды';
    } else {
      note = 'Кружка пустая · можно влить до ' + stats.uiMaxMl + ' мл';
    }
    setText('presetNote', note);

    var props = 'ρ ' + mat.rho + ' кг/м³ · c ' + mat.cp + ' Дж/(кг·К) · λ ' + String(mat.k).replace('.', ',') + ' Вт/(м·К) · ε ' + String(mat.emissivity).replace('.', ',');
    setText('materialNote', props);
  }

  // ---------- Обновление интерфейса ----------
  function phaseInfo(s) {
    if (!rt.started) return { text: 'Готово к заливке', phase: 'ready' };
    if (rt.paused) return { text: 'Пауза', phase: 'paused' };
    if (s.phase === 'pouring') {
      var pct = clamp(Math.round((s.pourProgress01 || 0) * 100), 0, 100);
      return { text: 'Заливка · ' + pct + '%', phase: 'pouring' };
    }
    if (s.phase === 'cooling') return { text: 'Остывание', phase: 'cooling' };
    return { text: 'Готово', phase: 'ready' };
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
      ? 'самый нижний слой, у дна'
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

    setText('bulkTemp', fmtIntTemp(s.bulkTempC));
    if (hasLiquid) setText('bulkSub', hasSolid ? 'жидкость и наполнитель' : 'жидкость в кружке');
    else if (hasSolid) setText('bulkSub', 'сухой наполнитель');
    else setText('bulkSub', 'кружка пустая · стенки и дно');

    setText('rateTemp', rt.started && s.phase !== 'ready' ? fmtRate(s.bulkRateCPerMin) : '—');
    setText('mugHeat', fmtSignedKj(s.mugHeatGainJ));
    setText('mugHeatSub', hasSolid ? 'стенки, дно и наполнитель' : 'стенки и дно кружки');

    var totalLoss = lossEnergyJ(s);
    setText('heatLost', fmtKjAbs(totalLoss));
    setText('heatLostSub', s.evaporatedG > 0.02
      ? 'испарилось ' + fmtGrams(s.evaporatedG) + ' г воды'
      : 'конвекция, излучение, испарение');

    var stateName, title, text;
    if (!rt.started) {
      stateName = 'idle';
      title = 'Итог заливки';
      text = 'Появится, когда вся вода окажется в кружке.';
    } else if (rt.pourDone && rt.pourSnap && s.phase === 'cooling') {
      stateName = 'done';
      title = 'Заливка завершена';
      text = rt.pourText;
    } else {
      stateName = 'pouring';
      title = 'Идёт заливка…';
      text = 'В кружке ' + Math.round(s.pouredMl) + ' из ' + Math.round(s.plannedMl) + ' мл воды. Струя перемешивает слои и нагревает стенки.';
    }
    if (els.pourResult.dataset.state !== stateName) els.pourResult.dataset.state = stateName;
    setText('pourResultTitle', title);
    setText('pourResultText', text);

    if (!rt.started) {
      setText('balanceNote', 'Проверка закона сохранения энергии: баланс рассчитывается по ходу опыта.');
    } else {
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
      setText('balanceNote', 'Закон сохранения энергии: расхождение ' + pctText + '% (' + errText + ' Дж) · запасено ' + fmtKjAbs(stored) + ' · пришло ' + fmtKjAbs(Math.abs(initial) + Math.abs(input)));
    }
  }

  function updateTransport(s) {
    setText('timer', fmtTimer(s.t));
    var info = phaseInfo(s);
    setText('phaseBadge', info.text);
    if (els.phaseBadge.dataset.phase !== info.phase) els.phaseBadge.dataset.phase = info.phase;
    setText('pauseLabel', rt.paused ? 'Продолжить' : 'Пауза');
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
    var path = els.pauseBtn.querySelector('path');
    if (!path) return;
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

  function updateSpeedButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('.segmented__btn'), function (btn) {
      var active = Number(btn.dataset.speed) === rt.speed;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function updateLockState(locked) {
    els.setupFields.disabled = locked;
    els.startBtn.disabled = locked;
    els.pauseBtn.disabled = !locked;
    els.resetBtn.disabled = !locked;
    Array.prototype.forEach.call(document.querySelectorAll('.segmented__btn'), function (btn) { btn.disabled = !locked; });
    els.setupHint.textContent = locked ? LOCKED_HINT : DEFAULT_HINT;
    els.setupHint.classList.toggle('is-locked', locked);
  }

  // ---------- Подготовка и отрисовка ----------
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
    if (els.tooltip.hidden) return;
    var key = rt.stickyKey || rt.hoverKey;
    if (!key) return;
    var reg = sceneRenderer.getRegion(key);
    if (!reg) return;
    setText('tooltipTitle', reg.label);
    setText('tooltipTemp', fmtIntTemp(reg.tempC));
    setText('tooltipDetail', reg.detail || '');
  }

  function renderChartNow() {
    chartRenderer.render({ samples: rt.history, ambientC: cfg.roomTempC });
    rt.chartDirty = false;
    rt.lastChart = performance.now();
  }

  function renderIdle() {
    renderSceneNow(0);
    renderChartNow();
    updateUI(rt.summary);
  }

  function redrawIfStill() {
    if (!rt.started || rt.paused) renderSceneNow(0);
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
      mugPhrase = who + (snap.hasSolid ? ' получили ' : ' получила ') + '+' + fmtKjAbs(snap.mugGainJ);
    } else {
      mugPhrase = who + (snap.hasSolid ? ' отдали ' : ' отдала ') + fmtKjAbs(-snap.mugGainJ);
    }
    var verb = (typeof snap.rate === 'number' && snap.rate > 0) ? 'нагревается' : 'остывает';
    rt.pourText = 'Средняя температура после заливки — ' + fmtIntTemp(snap.bulk) + '. ' +
      mugPhrase + ', в комнату ушло ' + fmtKjAbs(snap.lossJ) + '. Дальше ' +
      (snap.hasLiquid ? 'напиток' : 'кружка') + ' ' + verb + ' со скоростью ' + fmtRateAbs(snap.rate) + ' °C/мин.';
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
    syncControlsToDom();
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

  function startExperiment() {
    if (rt.started) return;
    hideTooltip(true);
    rt.sim = MP.createSimulation(currentConfig());
    rt.sim.startPour();
    rt.summary = rt.sim.getSummary();
    rt.started = true;
    rt.paused = false;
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
    pushSample(rt.summary, true);
    rt.nextSampleT = rt.summary.t + 0.4;
    sceneRenderer.reset();
    sceneRenderer.setHighlight(null);
    updateLockState(true);
    updateSpeedButtons();
    updatePauseVisual();
    renderSceneNow(0.016);
    renderChartNow();
    updateUI(rt.summary);
    els.srStatus.textContent = 'Заливка началась. Наблюдайте за нагревом кружки и остыванием напитка.';
    els.pauseBtn.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 1020px)').matches) {
      els.sceneCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    startLoop();
  }

  function togglePause() {
    if (!rt.started) return;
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

  function resetExperiment() {
    if (!rt.started) return;
    stopLoop();
    rt.started = false;
    rt.paused = false;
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
    rt.hoverKey = null;
    rt.stickyKey = null;
    rt.lastTooltipKey = null;
    els.tooltip.hidden = true;
    sceneRenderer.reset();
    updateLockState(false);
    updatePauseVisual();
    updateSpeedButtons();
    refreshPreview();
    renderIdle();
    els.srStatus.textContent = 'Сброс. Можно изменить параметры и начать заново.';
    els.startBtn.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 1020px)').matches) {
      els.setupCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function setSpeed(value) {
    if (!rt.started) return;
    if ([1, 10, 60].indexOf(value) === -1) return;
    rt.speed = value;
    rt.lastTs = 0;
    updateSpeedButtons();
  }

  // ---------- Главный цикл ----------
  function frame(ts) {
    rt.rafId = 0;
    if (!rt.started || rt.paused || document.hidden) return;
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
      els.srStatus.textContent = 'Заливка завершена. Напиток остывает.';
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
  function positionTooltip(clientX, clientY) {
    var rect = els.canvasWrap.getBoundingClientRect();
    var x = clientX - rect.left;
    var y = clientY - rect.top;
    var half = 108;
    if (rect.width < half * 2 + 8) x = rect.width / 2;
    else x = clamp(x, half, rect.width - half);
    var below = y < 108;
    els.tooltip.classList.toggle('is-below', below);
    els.tooltip.style.left = x + 'px';
    els.tooltip.style.top = (below ? y + 4 : y - 4) + 'px';
  }

  function showTooltipFor(reg, clientX, clientY) {
    els.tooltip.hidden = false;
    setText('tooltipTitle', reg.label);
    setText('tooltipTemp', fmtIntTemp(reg.tempC));
    setText('tooltipDetail', reg.detail || '');
    positionTooltip(clientX, clientY);
    rt.lastTooltipKey = reg.key;
  }

  function hideTooltip(silent) {
    var had = !els.tooltip.hidden || !!rt.hoverKey || !!rt.stickyKey;
    els.tooltip.hidden = true;
    rt.stickyKey = null;
    rt.hoverKey = null;
    rt.lastTooltipKey = null;
    sceneRenderer.setHighlight(null);
    if (!silent && had) redrawIfStill();
  }

  function bindCanvasEvents() {
    els.sceneCanvas.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      var reg = sceneRenderer.hitTest(e.clientX, e.clientY);
      if (reg) {
        var changed = rt.lastTooltipKey !== reg.key || els.tooltip.hidden;
        showTooltipFor(reg, e.clientX, e.clientY);
        if (changed) {
          rt.hoverKey = reg.key;
          sceneRenderer.setHighlight(reg.key);
          redrawIfStill();
        }
      } else if (rt.hoverKey || !els.tooltip.hidden) {
        hideTooltip();
      }
    });

    els.sceneCanvas.addEventListener('pointerdown', function (e) {
      var reg = sceneRenderer.hitTest(e.clientX, e.clientY);
      if (reg) {
        rt.stickyKey = reg.key;
        rt.hoverKey = reg.key;
        showTooltipFor(reg, e.clientX, e.clientY);
        sceneRenderer.setHighlight(reg.key);
        redrawIfStill();
      } else {
        hideTooltip();
      }
    });

    els.sceneCanvas.addEventListener('pointerleave', function (e) {
      if (e.pointerType === 'touch') return;
      hideTooltip();
    });

    els.sceneCanvas.addEventListener('pointercancel', function () {
      hideTooltip();
    });
  }

  function bindEvents() {
    [els.waterTemp, els.waterVolume, els.flow, els.wallThickness, els.roomTemp].forEach(function (input) {
      input.addEventListener('input', handleRangeInput);
    });
    els.startBtn.addEventListener('click', startExperiment);
    els.pauseBtn.addEventListener('click', togglePause);
    els.resetBtn.addEventListener('click', resetExperiment);
    Array.prototype.forEach.call(document.querySelectorAll('.segmented__btn'), function (btn) {
      btn.addEventListener('click', function () { setSpeed(Number(btn.dataset.speed)); });
    });
    bindCanvasEvents();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopLoop();
      } else if (rt.started && !rt.paused) {
        rt.lastTs = 0;
        startLoop();
      }
    });

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (rt.started && !rt.paused) return;
        renderSceneNow(0);
        renderChartNow();
      }, 140);
    });
  }

  // Точка входа.
  buildControls();
  bindEvents();
  syncControlsToDom();
  updateLockState(false);
  updatePauseVisual();
  updateSpeedButtons();
  refreshPreview();
  renderIdle();
})();
