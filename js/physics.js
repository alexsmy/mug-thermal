/*
 * js/physics.js — физическое ядро симулятора «Термика кружки» (10_mug_thermal).
 *
 * Многозонная сосредоточенная тепловая модель кружки 400 мл:
 *   • стенка — 8 вертикальных зон (снизу вверх), дно — 2 зоны (центр, периферия);
 *   • жидкость — 8 горизонтальных слоёв (снизу вверх), наполняемых от дна;
 *   • наполнитель (кофе, чай, какао) — отдельный тепловой узел у дна;
 *   • явная схема Эйлера с адаптивным шагом по условию устойчивости G·dt/C;
 *   • точный (до округления double) энергобаланс: все потери считаются как C·ΔT.
 *
 * Модуль не зависит от DOM. UMD: в браузере window.MugPhysics, в Node — module.exports.
 * Все температуры — в °C (энергия отсчитывается от 0 °C: E = C·T), массы — в кг, время — в с.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.MugPhysics = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  /* =====================================================================
   * 1. ГЕОМЕТРИЯ
   * ===================================================================== */
  var N_ZONES = 8;                 // вертикальных зон стенки и слоёв жидкости
  var BOTTOM_ZONES = 2;            // зон дна: [0] центр, [1] периферия
  var NOMINAL_ML = 400;            // номинальный объём кружки, мл
  var INNER_RADIUS_M = 0.036;      // внутренний радиус R, м
  var INNER_HEIGHT_M = 0.100;      // внутренняя высота H_IN, м
  var AREA_M2 = Math.PI * INNER_RADIUS_M * INNER_RADIUS_M;        // площадь сечения ≈ 0.0040715 м²
  var FILL_HEIGHT_M = (NOMINAL_ML * 1e-6) / AREA_M2;              // линия 400 мл ≈ 0.098245 м над внутренним дном
  var DZ_M = INNER_HEIGHT_M / N_ZONES;                            // высота зоны стенки 0.0125 м
  var BOTTOM_THICKNESS_FACTOR = 1.25;                             // толщина дна = 1.25 × толщины стенки

  /* =====================================================================
   * 2. ТЕПЛОФИЗИЧЕСКИЕ КОНСТАНТЫ (вода, воздух, пар)
   * ===================================================================== */
  var RHO_W = 1000;                // плотность воды, кг/м³ (1 мл = 1 г)
  var CP_W = 4180;                 // удельная теплоёмкость воды, Дж/(кг·К)
  var K_W = 0.6;                   // теплопроводность воды, Вт/(м·К)
  var H_FG = 2.26e6;               // удельная теплота парообразования при ~100 °C, Дж/кг
  var SIGMA = 5.670374419e-8;      // постоянная Стефана — Больцмана, Вт/(м²·К⁴)
  var EMISSIVITY_WATER = 0.96;     // степень черноты поверхности воды
  var REL_HUMIDITY = 0.5;          // относительная влажность воздуха в комнате, 50 %
  var MOLAR_MASS_WATER = 0.01801528; // кг/моль
  var R_GAS = 8.314462618;         // универсальная газовая постоянная, Дж/(моль·К)
  var RAD_MIN_K = 200;             // нижняя граница температур в линеаризации излучения, К

  // Коэффициенты теплоотдачи (естественная конвекция, сосредоточенные зоны), Вт/(м²·К)
  var H_CONV_OUT = 8;              // наружные стенки и наружное дно → воздух комнаты
  var H_CONV_IN_AIR = 5;           // внутренние поверхности выше жидкости / сухое дно → воздух комнаты
  var H_CONV_SURF = 10;            // свободная поверхность жидкости → воздух комнаты
  var H_MASS_SURF = 0.003;         // коэффициент массоотдачи при испарении с поверхности, м/с
  var H_WET_WALL = 350;            // стенка ↔ жидкость по смоченной части зоны, Вт/(м²·К)
  var H_WET_BOTTOM = 800;          // дно ↔ нижний слой жидкости (кипение/конвекция у дна), Вт/(м²·К)
  var H_LIQ_CONV = 700;            // «опрокидывающая» конвекция между слоями, когда нижний теплее верхнего

  // Связи наполнителя, Вт/К
  var G_SOLID_LIQ = 30;            // наполнитель ↔ нижний слой жидкости (мокрый: быстрое равновесие)
  var G_SOLID_DRY_TOTAL = 0.3;     // сухой наполнитель ↔ дно (слабая контактная связь, поровну на 2 зоны дна)

  // Перемешивание струёй во время заливки: G_доб = POUR_MIX_EFF · mdot · cp_воды,
  // но не быстрее, чем доля POUR_MIX_MAX_SHARE теплоёмкости лёгкого слоя за POUR_MIX_MIN_TIME.
  var POUR_MIX_EFF = 1.2;          // доля расхода, участвующая в обмене между соседними слоями
  var POUR_MIX_MIN_TIME = 0.5;     // с — минимальная характерная постоянная времени перемешивания
  var POUR_MIX_MAX_SHARE = 0.8;

  // Численная схема
  var SAFETY = 0.45;               // запас устойчивости: dt ≤ SAFETY / max(ΣG/C)
  var DT_MAX = 1.0;                // максимальный подшаг, с (точность явной схемы)
  var MASS_EPS_KG = 1e-9;          // слой с массой меньше считается «пустым» для связей и наполнения
  var TEMP_EPS_KG = 1e-7;          // порог массы (0.1 мг) для температурной статистики в summary
  var ABSORB_EPS_KG = 1e-12;       // остаток жидкости меньше — считаем испарившимся (с точным учётом энергии)

  /* =====================================================================
   * 3. МАТЕРИАЛЫ И ПРЕСЕТЫ
   * ===================================================================== */
  var MATERIALS = {
    ceramic: {
      id: 'ceramic', label: 'Керамика', shortLabel: 'Керамика',
      rho: 2300, cp: 880, k: 1.5, emissivity: 0.9, defaultThicknessMm: 4,
      note: 'Плотная керамика: заметная теплоёмкость, умеренная теплопроводность, высокая чернота.'
    },
    glass: {
      id: 'glass', label: 'Стекло', shortLabel: 'Стекло',
      rho: 2230, cp: 830, k: 1.2, emissivity: 0.9, defaultThicknessMm: 3,
      note: 'Тонкое стекло: теплее керамики на ощупь, но быстро остывает.'
    },
    steel: {
      id: 'steel', label: 'Сталь', shortLabel: 'Сталь',
      rho: 7900, cp: 500, k: 15, emissivity: 0.25, defaultThicknessMm: 2,
      note: 'Сталь: высокая теплопроводность и плотность, низкая чернота; тонкая стенка быстро проводит тепло.'
    },
    paper: {
      id: 'paper', label: 'Бумага', shortLabel: 'Бумага',
      rho: 600, cp: 1400, k: 0.08, emissivity: 0.9, defaultThicknessMm: 3,
      note: 'Бумажный стаканчик: лёгкая стенка с малой теплопроводностью и теплоёмкостью.'
    }
  };

  var PRESETS = {
    empty: {
      id: 'empty', label: 'Пустая кружка', shortLabel: 'Пустая',
      solid: null, initialLiquid: null,
      defaultWaterTempC: 93, defaultWaterVolumeMl: 350, defaultFlowMlS: 15,
      note: 'В кружке ничего нет: вода заливается на сухое дно.'
    },
    coffee: {
      id: 'coffee', label: 'Молотый кофе', shortLabel: 'Кофе',
      solid: { name: 'Молотый кофе', massG: 18, cpJkgK: 1700, bulkDensityGPerMl: 0.40 },
      initialLiquid: null,
      defaultWaterTempC: 93, defaultWaterVolumeMl: 350, defaultFlowMlS: 15,
      note: '18 г молотого кофе занимают у дна насыпной объём ≈ 45 мл.'
    },
    tea: {
      id: 'tea', label: 'Чай (заварка)', shortLabel: 'Чай',
      solid: { name: 'Чайная заварка', massG: 5, cpJkgK: 1600, bulkDensityGPerMl: 0.22 },
      initialLiquid: null,
      defaultWaterTempC: 90, defaultWaterVolumeMl: 350, defaultFlowMlS: 15,
      note: '5 г чайной заварки занимают у дна ≈ 23 мл.'
    },
    cocoa: {
      id: 'cocoa', label: 'Какао-порошок', shortLabel: 'Какао',
      solid: { name: 'Какао', massG: 15, cpJkgK: 1600, bulkDensityGPerMl: 0.50 },
      initialLiquid: null,
      defaultWaterTempC: 92, defaultWaterVolumeMl: 350, defaultFlowMlS: 15,
      note: '15 г какао-порошка занимают у дна 30 мл.'
    },
    cold: {
      id: 'cold', label: 'Холодный напиток', shortLabel: 'Холодный напиток',
      solid: null, initialLiquid: { name: 'Холодный напиток', volumeMl: 200, tempC: 5 },
      defaultWaterTempC: 90, defaultWaterVolumeMl: 150, defaultFlowMlS: 15,
      note: 'В кружке уже 200 мл холодного напитка (5 °C); горячей воды можно долить не больше 200 мл.'
    }
  };

  var DEFAULT_CONFIG = {
    presetId: 'coffee',
    materialId: 'ceramic',
    roomTempC: 21,
    wallThicknessMm: 4,
    waterTempC: 93,
    waterVolumeMl: 350,
    flowMlS: 15
  };

  // Пределы нормализации конфигурации
  var LIMITS = {
    roomTempC: [10, 35],
    wallThicknessMm: [2, 8],
    waterTempC: [40, 100],
    flowMlS: [2, 60],
    waterVolumeMlMin: 10
  };

  /* =====================================================================
   * 4. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
   * ===================================================================== */
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function toNumber(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    if (typeof v === 'string' && v.trim() !== '') return Number(v);
    return NaN;
  }

  // Давление насыщенного пара воды над жидкостью, Па (формула Магнуса, 0…120 °C).
  function satVaporPressurePa(tC) {
    var t = clamp(tC, -40, 120);
    return 610.78 * Math.exp(17.27 * t / (t + 237.3));
  }

  // Плотность водяного пара, кг/м³. relHumidity = 1 — насыщенный пар, иначе доля от насыщения.
  function vaporDensityKgM3(tC, relHumidity) {
    var rh = relHumidity == null ? 1 : relHumidity;
    var p = satVaporPressurePa(tC) * rh;
    return p * MOLAR_MASS_WATER / (R_GAS * (tC + 273.15));
  }

  // d(ρ_нас)/dT, кг/(м³·К) — для оценки устойчивости явного шага испарения.
  function dVaporDensityDT(tC) {
    var rho = vaporDensityKgM3(tC, 1);
    var tK = tC + 273.15;
    var dlnp = 17.27 * 237.3 / ((tC + 237.3) * (tC + 237.3));
    return rho * (dlnp - 1 / tK);
  }

  // Точная линеаризация излучения: εσ(Ts⁴ − Ta⁴) = [εσ(Ts² + Ta²)(Ts + Ta)]·(Ts − Ta), Ts, Ta в Кельвинах.
  function radiationConductanceWPerK(eps, tSurfC, tAmbC) {
    var ts = Math.max(tSurfC + 273.15, RAD_MIN_K);
    var ta = Math.max(tAmbC + 273.15, RAD_MIN_K);
    return eps * SIGMA * (ts * ts + ta * ta) * (ts + ta);
  }

  // Нормализация пользовательского конфига: неизвестные id → значения по умолчанию,
  // отсутствующие/нечисловые параметры → значения по умолчанию пресета/материала,
  // числа зажимаются в физически допустимые пределы.
  function normalizeConfig(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var presetId = Object.prototype.hasOwnProperty.call(PRESETS, src.presetId) ? src.presetId : DEFAULT_CONFIG.presetId;
    var materialId = Object.prototype.hasOwnProperty.call(MATERIALS, src.materialId) ? src.materialId : DEFAULT_CONFIG.materialId;
    var preset = PRESETS[presetId];
    var material = MATERIALS[materialId];

    var bedVolumeMl = preset.solid ? preset.solid.massG / preset.solid.bulkDensityGPerMl : 0;
    var liquidCapacityMl = NOMINAL_ML - bedVolumeMl;
    var initialLiquidMl = preset.initialLiquid ? preset.initialLiquid.volumeMl : 0;
    var availableWaterMl = Math.max(0, liquidCapacityMl - initialLiquidMl);

    var room = toNumber(src.roomTempC);
    if (!isFinite(room)) room = DEFAULT_CONFIG.roomTempC;
    room = clamp(room, LIMITS.roomTempC[0], LIMITS.roomTempC[1]);

    var wall = toNumber(src.wallThicknessMm);
    if (!isFinite(wall)) wall = material.defaultThicknessMm;
    wall = clamp(wall, LIMITS.wallThicknessMm[0], LIMITS.wallThicknessMm[1]);

    var waterT = toNumber(src.waterTempC);
    if (!isFinite(waterT)) waterT = preset.defaultWaterTempC;
    waterT = clamp(waterT, LIMITS.waterTempC[0], LIMITS.waterTempC[1]);

    var flow = toNumber(src.flowMlS);
    if (!isFinite(flow)) flow = preset.defaultFlowMlS;
    flow = clamp(flow, LIMITS.flowMlS[0], LIMITS.flowMlS[1]);

    var vol = toNumber(src.waterVolumeMl);
    if (!isFinite(vol)) vol = preset.defaultWaterVolumeMl;
    vol = clamp(vol, Math.min(LIMITS.waterVolumeMlMin, availableWaterMl), availableWaterMl);

    return {
      presetId: presetId,
      materialId: materialId,
      roomTempC: room,
      wallThicknessMm: wall,
      waterTempC: waterT,
      waterVolumeMl: vol,
      flowMlS: flow
    };
  }

  /* =====================================================================
   * 5. СОЗДАНИЕ СИМУЛЯЦИИ
   * ===================================================================== */
  function createSimulation(rawConfig) {
    var config = normalizeConfig(rawConfig);
    var preset = PRESETS[config.presetId];
    var material = MATERIALS[config.materialId];
    var roomC = config.roomTempC;
    var waterC = config.waterTempC;

    // ---------- 5.1. Геометрия и статические теплоёмкости/проводимости ----------
    var t = config.wallThicknessMm * 1e-3;              // толщина стенки, м
    var Ro = INNER_RADIUS_M + t;                        // наружный радиус
    var tb = t * BOTTOM_THICKNESS_FACTOR;               // толщина дна
    var outerHeightM = tb + INNER_HEIGHT_M;             // наружная высота
    var A = AREA_M2;
    var Aring = Math.PI * (Ro * Ro - INNER_RADIUS_M * INNER_RADIUS_M); // горизонтальное сечение стенки
    var rhoCp = material.rho * material.cp;             // объёмная теплоёмкость, Дж/(м³·К)
    var kM = material.k;
    var epsM = material.emissivity;
    var Cw = rhoCp * Aring * DZ_M;                      // теплоёмкость одной зоны стенки
    var Cb = rhoCp * (A / 2) * tb;                      // теплоёмкость одной зоны дна (половина площади)
    var G_WALL_V = kM * Aring / DZ_M;                   // стенка: соседние зоны по вертикали
    var RC = INNER_RADIUS_M / Math.SQRT2;               // граница зон дна
    var R1 = (2 / 3) * RC;                              // центроид центральной зоны
    var R2 = (RC + INNER_RADIUS_M) / 2;                 // центроид периферийной зоны
    var G_BOT_RAD = kM * 2 * Math.PI * tb / Math.log(R2 / R1); // дно: центр ↔ периферия
    var G_BOT_WALL = kM * Aring / (0.5 * tb + 0.5 * DZ_M);     // дно (периферия) ↔ нижняя зона стенки
    var A_OUT_WALL_ZONE = 2 * Math.PI * Ro * DZ_M;      // наружная боковая площадь зоны
    var A_BOT_ZONE_IN = A / 2;                          // внутреннее дно: центр и периферия поровну
    var A_BOT_CENTER_OUT = A / 2;                       // наружное дно под центральной зоной
    var A_BOT_OUTER_OUT = Math.PI * Ro * Ro - A / 2;    // наружное дно периферии вместе с пояском стенки
    var TWO_PI_R = 2 * Math.PI * INNER_RADIUS_M;

    // ---------- 5.2. Наполнитель и жидкость ----------
    var solidDef = preset.solid;
    var solidMl = solidDef ? solidDef.massG / solidDef.bulkDensityGPerMl : 0; // насыпной объём
    var Cs = solidDef ? solidDef.massG * 1e-3 * solidDef.cpJkgK : 0;          // теплоёмкость наполнителя
    var G_SOLID_DRY = G_SOLID_DRY_TOTAL * 0.5;          // сухой наполнитель ↔ каждая зона дна
    var bedH = solidMl * 1e-6 / A;                      // толщина слоя наполнителя, м
    var liquidCapacityMl = NOMINAL_ML - solidMl;        // сколько всего жидкости помещается
    var initLiquidMl = preset.initialLiquid ? Math.min(preset.initialLiquid.volumeMl, liquidCapacityMl) : 0;
    var availableWaterMl = Math.max(0, liquidCapacityMl - initLiquidMl);
    var capMl = liquidCapacityMl / N_ZONES;             // объём одного полного слоя жидкости
    var capKg = capMl * 1e-3;                           // 1 мл воды = 1 г
    var hL = (FILL_HEIGHT_M - bedH) / N_ZONES;          // высота полного слоя жидкости, м
    var plannedMl = config.waterVolumeMl;               // запланировано залить горячей воды
    var flowKgS = config.flowMlS * 1e-3;                // расход струи, кг/с (мл/с → г/с → кг/с)
    var rhoVapAmb = vaporDensityKgM3(roomC, REL_HUMIDITY);
    var G_LIQ_BASE = K_W * A / hL;                      // теплопроводность между соседними слоями
    var G_LIQ_CONV = H_LIQ_CONV * A;                    // конвективный обмен при неустойчивой стратификации
    var G_POUR_MAX = POUR_MIX_MAX_SHARE / POUR_MIX_MIN_TIME; // предел проводимости перемешивания на 1 Дж/К
    var G_BOT_LIQ_ZONE = H_WET_BOTTOM * A_BOT_ZONE_IN;  // дно ↔ нижний слой (на каждую зону дна)

    // ---------- 5.3. Состояние ----------
    var St = {
      t: 0,
      phase: 'ready',            // 'ready' | 'pouring' | 'cooling'
      pouredMl: 0,
      evaporatedKg: 0,
      lostAmbientJ: 0,
      lostEvapJ: 0,
      inputJ: 0,
      initialEnergyJ: 0,
      initialMugSolidEnergyJ: 0,
      lastAmbientW: 0,
      lastEvapW: 0,
      lastEvapRateGPerHour: 0,
      lastBulkRateCPerMin: 0,
      lastDt: 0
    };
    var m = new Float64Array(N_ZONES);    // массы слоёв жидкости, кг
    var Tl = new Float64Array(N_ZONES);   // температуры слоёв жидкости, °C
    var Tw = new Float64Array(N_ZONES);   // температуры зон стенки, °C
    var Tb = new Float64Array(BOTTOM_ZONES); // температуры зон дна, °C
    var TlOld = new Float64Array(N_ZONES);   // копия температур жидкости на начало шага (для переключателя конвекции)
    var Ts = roomC;                       // температура наполнителя (если есть), °C
    var i;
    for (i = 0; i < N_ZONES; i++) { Tl[i] = roomC; Tw[i] = roomC; }
    for (i = 0; i < BOTTOM_ZONES; i++) Tb[i] = roomC;

    // Начальная холодная жидкость: заполняет слои снизу вверх.
    if (initLiquidMl > 0) {
      var remInit = initLiquidMl;
      for (i = 0; i < N_ZONES && remInit > 1e-12; i++) {
        var putInit = Math.min(remInit, capMl);
        m[i] = putInit * 1e-3;
        Tl[i] = preset.initialLiquid.tempC;
        remInit -= putInit;
      }
    }

    // ---------- 5.4. Энергии и агрегаты ----------
    function totalMassKg() {
      var s = 0;
      for (var k = 0; k < N_ZONES; k++) s += m[k];
      return s;
    }
    function liquidEnergyJ() {
      var e = 0;
      for (var k = 0; k < N_ZONES; k++) e += m[k] * CP_W * Tl[k];
      return e;
    }
    function mugEnergyJ() {
      var e = 0;
      for (var k = 0; k < N_ZONES; k++) e += Cw * Tw[k];
      for (var b = 0; b < BOTTOM_ZONES; b++) e += Cb * Tb[b];
      return e;
    }
    function solidEnergyJ() { return Cs > 0 ? Cs * Ts : 0; }
    function storedEnergyJ() { return liquidEnergyJ() + mugEnergyJ() + solidEnergyJ(); }
    // Средневзвешенная по теплоёмкости температура жидкости и наполнителя (без кружки).
    function bulkTempC() {
      var e = 0, c = 0, k;
      for (k = 0; k < N_ZONES; k++) {
        if (m[k] > 0) { e += m[k] * CP_W * Tl[k]; c += m[k] * CP_W; }
      }
      if (Cs > 0) { e += Cs * Ts; c += Cs; }
      return c > 0 ? e / c : roomC;
    }
    function topIndex() {
      for (var k = N_ZONES - 1; k >= 0; k--) if (m[k] > MASS_EPS_KG) return k;
      return -1;
    }

    St.initialEnergyJ = mugEnergyJ() + solidEnergyJ() + liquidEnergyJ();
    St.initialMugSolidEnergyJ = (N_ZONES * Cw + BOTTOM_ZONES * Cb + Cs) * roomC;

    /* =====================================================================
     * 6. СВЯЗИ СТЕНКА–ЖИДКОСТЬ (по перекрытию слоёв и зон)
     * ===================================================================== */
    var wetCount = 0;
    var wetJ = new Int32Array(N_ZONES * N_ZONES);
    var wetK = new Int32Array(N_ZONES * N_ZONES);
    var wetG = new Float64Array(N_ZONES * N_ZONES);
    var wetLen = new Float64Array(N_ZONES);     // смоченная длина в зоне стенки, м
    var layerWetG = new Float64Array(N_ZONES);  // суммарная проводимость стенка–слой, Вт/К

    function buildWetLinks() {
      wetCount = 0;
      for (var q = 0; q < N_ZONES; q++) { wetLen[q] = 0; layerWetG[q] = 0; }
      for (var k = 0; k < N_ZONES; k++) {
        if (m[k] <= MASS_EPS_KG) continue;
        var f = m[k] / capKg;
        if (f > 1) f = 1;
        var z0 = bedH + k * hL;          // слой k стоит на слоях 0…k−1 (они полны)
        var z1 = z0 + hL * f;            // частично заполненный верхний слой короче
        for (var j = 0; j < N_ZONES; j++) {
          var lo = z0 > j * DZ_M ? z0 : j * DZ_M;
          var hi = z1 < (j + 1) * DZ_M ? z1 : (j + 1) * DZ_M;
          var len = hi - lo;
          if (len > 1e-12) {
            var g = H_WET_WALL * TWO_PI_R * len;
            wetJ[wetCount] = j;
            wetK[wetCount] = k;
            wetG[wetCount] = g;
            wetCount++;
            wetLen[j] += len;
            layerWetG[k] += g;
          }
        }
      }
    }

    /* =====================================================================
     * 7. ОЦЕНКА УСТОЙЧИВОГО ШАГА
     * Явная схема устойчива, если для каждого узла dt · ΣG / C < 1 (для пары — < 2).
     * Берём dt ≤ SAFETY / max(ΣG/C) с запасом SAFETY = 0.45.
     * ===================================================================== */
    function evapDerivativeWPerK(Ttop) {
      var d = dVaporDensityDT(Ttop);
      return d > 0 ? H_FG * H_MASS_SURF * A * d : 0;
    }

    function computeStabilityDt() {
      var maxRate = 0, rate, k, j, b;
      var top = topIndex();
      var hasLiq = top >= 0;
      var pourActive = St.phase === 'pouring' && St.pouredMl < plannedMl;
      var Gpour = pourActive ? POUR_MIX_EFF * flowKgS * CP_W : 0;

      // Стенка: вертикальная теплопроводность + связь с дном + жидкость + воздух снаружи и изнутри.
      for (j = 0; j < N_ZONES; j++) {
        var gw = (j > 0 ? G_WALL_V : 0) + (j < N_ZONES - 1 ? G_WALL_V : 0) + (j === 0 ? G_BOT_WALL : 0);
        gw += layerWetG[j];
        gw += A_OUT_WALL_ZONE * (H_CONV_OUT + radiationConductanceWPerK(epsM, Tw[j], roomC));
        var exposed = DZ_M - wetLen[j];
        if (exposed > 0) gw += TWO_PI_R * exposed * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Tw[j], roomC));
        rate = gw / Cw;
        if (rate > maxRate) maxRate = rate;
      }
      // Дно: центр ↔ периферия, периферия ↔ нижняя зона стенки, жидкость/воздух изнутри, воздух снаружи.
      for (b = 0; b < BOTTOM_ZONES; b++) {
        var gb = G_BOT_RAD + (b === 1 ? G_BOT_WALL : 0);
        if (hasLiq) gb += G_BOT_LIQ_ZONE;
        else gb += A_BOT_ZONE_IN * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Tb[b], roomC));
        gb += (b === 0 ? A_BOT_CENTER_OUT : A_BOT_OUTER_OUT) * (H_CONV_OUT + radiationConductanceWPerK(epsM, Tb[b], roomC));
        if (Cs > 0 && !hasLiq) gb += G_SOLID_DRY;
        rate = gb / Cb;
        if (rate > maxRate) maxRate = rate;
      }
      // Наполнитель.
      if (Cs > 0) {
        var gs = hasLiq ? G_SOLID_LIQ
          : 2 * G_SOLID_DRY + A * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Ts, roomC));
        rate = gs / Cs;
        if (rate > maxRate) maxRate = rate;
      }
      // Слои жидкости.
      for (k = 0; k < N_ZONES; k++) {
        if (m[k] <= MASS_EPS_KG) continue;
        var Ck = m[k] * CP_W;
        var gl = layerWetG[k];
        if (k === 0) {
          gl += 2 * G_BOT_LIQ_ZONE;
          if (Cs > 0) gl += G_SOLID_LIQ;
        }
        if (k > 0 && m[k - 1] > MASS_EPS_KG) {
          gl += G_LIQ_BASE + (Tl[k - 1] > Tl[k] ? G_LIQ_CONV : 0);
          if (pourActive) {
            var cminA = Ck < m[k - 1] * CP_W ? Ck : m[k - 1] * CP_W;
            gl += Math.min(Gpour, G_POUR_MAX * cminA);
          }
        }
        if (k < N_ZONES - 1 && m[k + 1] > MASS_EPS_KG) {
          gl += G_LIQ_BASE + (Tl[k] > Tl[k + 1] ? G_LIQ_CONV : 0);
          if (pourActive) {
            var cminB = Ck < m[k + 1] * CP_W ? Ck : m[k + 1] * CP_W;
            gl += Math.min(Gpour, G_POUR_MAX * cminB);
          }
        }
        if (k === top) {
          gl += A * (H_CONV_SURF + radiationConductanceWPerK(EMISSIVITY_WATER, Tl[k], roomC));
          gl += evapDerivativeWPerK(Tl[k]);
        }
        rate = gl / Ck;
        if (rate > maxRate) maxRate = rate;
      }
      if (!(maxRate > 0)) return DT_MAX;
      return SAFETY / maxRate;
    }

    /* =====================================================================
     * 8. ШАГИ: ТЕПЛООБМЕН, ИСПАРЕНИЕ, ЗАЛИВКА
     * ===================================================================== */

    // Теплообмен узла (массив arr, индекс idx, теплоёмкость C) с комнатой:
    // dT = −H·(T − Tкомн)·dt / C; потеря энергии учитывается как C·(T_old − T_new).
    function toAmbient(arr, idx, C, H, dt) {
      var dT = -H * (arr[idx] - roomC) * dt / C;
      arr[idx] += dT;
      St.lostAmbientJ -= C * dT;
    }

    // Явный шаг теплопроводности/конвекции/излучения на dt (без заливки и испарения).
    function applyExchanges(dt, top, pourActive) {
      var j, k, b, q, g, Ck, Ck2;
      var hasLiq = top >= 0;

      // Стенка: теплопроводность между соседними зонами по вертикали.
      for (j = 0; j < N_ZONES - 1; j++) {
        q = G_WALL_V * (Tw[j] - Tw[j + 1]) * dt;
        Tw[j] -= q / Cw;
        Tw[j + 1] += q / Cw;
      }
      // Дно: центр ↔ периферия; периферия дна ↔ нижняя зона стенки.
      q = G_BOT_RAD * (Tb[0] - Tb[1]) * dt;
      Tb[0] -= q / Cb;
      Tb[1] += q / Cb;
      q = G_BOT_WALL * (Tb[1] - Tw[0]) * dt;
      Tb[1] -= q / Cb;
      Tw[0] += q / Cw;

      // Наполнитель: с жидкостью — сильная связь с нижним слоем, без неё — слабая связь с дном.
      if (Cs > 0) {
        if (hasLiq) {
          if (m[0] > MASS_EPS_KG) {
            Ck = m[0] * CP_W;
            q = G_SOLID_LIQ * (Ts - Tl[0]) * dt;
            Ts -= q / Cs;
            Tl[0] += q / Ck;
          }
        } else {
          for (b = 0; b < BOTTOM_ZONES; b++) {
            q = G_SOLID_DRY * (Ts - Tb[b]) * dt;
            Ts -= q / Cs;
            Tb[b] += q / Cb;
          }
        }
      }

      // Дно ↔ нижний слой жидкости; при пустой кружке внутреннее дно отдаёт тепло воздуху комнаты.
      if (hasLiq) {
        if (m[0] > MASS_EPS_KG) {
          Ck = m[0] * CP_W;
          for (b = 0; b < BOTTOM_ZONES; b++) {
            q = G_BOT_LIQ_ZONE * (Tb[b] - Tl[0]) * dt;
            Tb[b] -= q / Cb;
            Tl[0] += q / Ck;
          }
        }
      } else {
        for (b = 0; b < BOTTOM_ZONES; b++) {
          var hIn = A_BOT_ZONE_IN * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Tb[b], roomC));
          toAmbient(Tb, b, Cb, hIn, dt);
        }
      }

      // Жидкость: соседние слои. Теплопроводность всегда; если нижний слой теплее верхнего —
      // добавляется конвективный обмен (неустойчивая стратификация); во время заливки —
      // перемешивание струёй, пропорциональное расходу (с ограничением для лёгких слоёв).
      var Gpour = pourActive ? POUR_MIX_EFF * flowKgS * CP_W : 0;
      // Переключатель конвекции берём по температурам на начало шага — так же, как в computeStabilityDt.
      for (k = 0; k < N_ZONES; k++) TlOld[k] = Tl[k];
      for (k = 0; k < N_ZONES - 1; k++) {
        if (m[k] <= MASS_EPS_KG || m[k + 1] <= MASS_EPS_KG) continue;
        Ck = m[k] * CP_W;
        Ck2 = m[k + 1] * CP_W;
        g = G_LIQ_BASE;
        if (TlOld[k] > TlOld[k + 1]) g += G_LIQ_CONV;
        if (pourActive) {
          var cmin = Ck < Ck2 ? Ck : Ck2;
          g += Math.min(Gpour, G_POUR_MAX * cmin);
        }
        q = g * (Tl[k] - Tl[k + 1]) * dt;
        Tl[k] -= q / Ck;
        Tl[k + 1] += q / Ck2;
      }

      // Стенка ↔ жидкость по смоченным участкам зон (связи построены в buildWetLinks).
      for (var w = 0; w < wetCount; w++) {
        j = wetJ[w];
        k = wetK[w];
        Ck = m[k] * CP_W;
        q = wetG[w] * (Tw[j] - Tl[k]) * dt;
        Tw[j] -= q / Cw;
        Tl[k] += q / Ck;
      }

      // Наружные поверхности стенки и дна → комната (конвекция + линеаризованное излучение).
      for (j = 0; j < N_ZONES; j++) {
        var hOut = A_OUT_WALL_ZONE * (H_CONV_OUT + radiationConductanceWPerK(epsM, Tw[j], roomC));
        toAmbient(Tw, j, Cw, hOut, dt);
        // Внутренняя стенка выше уровня жидкости → воздух комнаты.
        var exposed = DZ_M - wetLen[j];
        if (exposed > 1e-12) {
          var hExp = TWO_PI_R * exposed * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Tw[j], roomC));
          toAmbient(Tw, j, Cw, hExp, dt);
        }
      }
      for (b = 0; b < BOTTOM_ZONES; b++) {
        var hBot = (b === 0 ? A_BOT_CENTER_OUT : A_BOT_OUTER_OUT) *
          (H_CONV_OUT + radiationConductanceWPerK(epsM, Tb[b], roomC));
        toAmbient(Tb, b, Cb, hBot, dt);
      }

      // Сухой наполнитель: открытая поверхность слоя → воздух комнаты.
      if (Cs > 0 && !hasLiq) {
        var hS = A * (H_CONV_IN_AIR + radiationConductanceWPerK(epsM, Ts, roomC));
        var dTs = -hS * (Ts - roomC) * dt / Cs;
        Ts += dTs;
        St.lostAmbientJ -= Cs * dTs;
      }

      // Поверхность жидкости: конвекция + излучение → комната (испарение — отдельно).
      if (hasLiq) {
        k = top;
        Ck = m[k] * CP_W;
        var hSurf = A * (H_CONV_SURF + radiationConductanceWPerK(EMISSIVITY_WATER, Tl[k], roomC));
        var dTsurf = -hSurf * (Tl[k] - roomC) * dt / Ck;
        Tl[k] += dTsurf;
        St.lostAmbientJ -= Ck * dTsurf;
      }
    }

    // Испарение с поверхности верхнего слоя: поток пара = h_m·A·(ρ_нас(T) − ρ_воздуха).
    // Скрытая теплота отбирается у испаряющейся массы; унос энтальпии пара учитывается
    // в lostEvapJ как dm·(h_fg + cp_воды·T_испарения).
    function applyEvaporation(dt, top) {
      if (top < 0) return;
      var rhoS = vaporDensityKgM3(Tl[top], 1);
      var diff = rhoS - rhoVapAmb;
      if (!(diff > 0)) return;
      var dm = H_MASS_SURF * A * diff * dt;
      var total = totalMassKg();
      if (dm > total) dm = total;
      if (!(dm > 0)) return;
      var left = dm;
      for (var k = top; k >= 0 && left > 0; k--) {
        if (m[k] <= 0) continue;
        var take = left < m[k] ? left : m[k];
        var Ck = m[k] * CP_W;
        var Told = Tl[k];
        var mNew = m[k] - take;
        var Tnew = Told - H_FG * take / Ck;
        // Убыль энергии слоя = Ck·Told − mNew·cp·Tnew = take·(h_fg + cp·Told) − h_fg·take²/m.
        // Именно на эту величину выросла lostEvapJ — баланс сохраняется точно.
        St.lostEvapJ += Ck * Told - mNew * CP_W * Tnew;
        St.evaporatedKg += take;
        left -= take;
        if (mNew <= 0) { m[k] = 0; Tl[k] = roomC; }
        else { m[k] = mNew; Tl[k] = Tnew; }
      }
    }

    // Слишком лёгкие слои (< MASS_EPS_KG) сливаем с соседом (энергия сохраняется точно),
    // а последний микроскопический остаток считаем испарившимся.
    function normalizeLayers() {
      for (var k = 0; k < N_ZONES; k++) {
        if (m[k] <= 0 || m[k] >= MASS_EPS_KG) continue;
        var target = -1;
        if (k > 0 && m[k - 1] > 0) target = k - 1;
        else if (k < N_ZONES - 1 && m[k + 1] > 0) target = k + 1;
        if (target >= 0) {
          var Ct = m[target] * CP_W;
          var Ck = m[k] * CP_W;
          Tl[target] = (Ct * Tl[target] + Ck * Tl[k]) / (Ct + Ck);
          m[target] += m[k];
        } else if (m[k] < ABSORB_EPS_KG) {
          St.evaporatedKg += m[k];
          St.lostEvapJ += m[k] * (H_FG + CP_W * Tl[k]);
        } else {
          continue; // единственный слой массой 1e-12…1e-9 кг: доиспарится, когда подрастёт порог
        }
        m[k] = 0;
        Tl[k] = roomC;
      }
    }

    // Индекс слоя, в который льётся вода: самый верхний непустой слой, а если он полон — следующий.
    function activeLayerIndex() {
      var j = 0;
      for (var k = N_ZONES - 1; k >= 0; k--) {
        if (m[k] > MASS_EPS_KG) { j = k; break; }
      }
      if (m[j] > MASS_EPS_KG && capKg - m[j] <= 1e-12 && j < N_ZONES - 1) j++;
      return j;
    }

    // Порция воды при заливке: смешивается с активным слоем (точное сохранение энергии),
    // излишек перетекает вверх в следующий слой с температурой переполнившего слоя.
    function addInflow(dt) {
      var remainingMl = plannedMl - St.pouredMl;
      if (remainingMl <= 0) return 0;
      var dmMl = config.flowMlS * dt;
      var freeMl = liquidCapacityMl - totalMassKg() * 1000;
      if (freeMl < 0) freeMl = 0;
      if (dmMl > remainingMl) dmMl = remainingMl;
      if (dmMl > freeMl) dmMl = freeMl;
      if (!(dmMl > 0)) return 0;
      var dm = dmMl * 1e-3;
      var j = activeLayerIndex();
      var left = dm;
      while (left > 1e-15 && j < N_ZONES) {
        var room = capKg - m[j];
        if (room <= 1e-15) { j++; continue; }
        var put = left < room ? left : room;
        var Cnew = (m[j] + put) * CP_W;
        Tl[j] = (m[j] * CP_W * Tl[j] + put * CP_W * waterC) / Cnew;
        m[j] += put;
        left -= put;
        j++;
      }
      var addedKg = dm - left;
      St.inputJ += addedKg * CP_W * waterC;
      return addedKg * 1000;
    }

    function finishPour() {
      St.pouredMl = plannedMl;
      St.phase = 'cooling';
    }

    // Один явный подшаг: теплообмен → испарение → выравнивание слоёв → (при заливке) приход воды.
    // Связи стенка–жидкость (wetLen, wetG) уже построены для состояния на начало шага.
    function doSubstep(dt) {
      var pourActive = St.phase === 'pouring';
      var top = topIndex();
      var amb0 = St.lostAmbientJ;
      var evap0 = St.lostEvapJ;
      var evKg0 = St.evaporatedKg;
      var bulkBefore = bulkTempC();

      applyExchanges(dt, top, pourActive);
      applyEvaporation(dt, top);
      normalizeLayers();
      if (pourActive) {
        var addedMl = addInflow(dt);
        St.pouredMl += addedMl;
        if (plannedMl - St.pouredMl <= 1e-9) finishPour();
      }
      St.t += dt;
      St.lastDt = dt;
      St.lastAmbientW = (St.lostAmbientJ - amb0) / dt;
      St.lastEvapW = (St.lostEvapJ - evap0) / dt;
      St.lastEvapRateGPerHour = (St.evaporatedKg - evKg0) / dt * 3.6e6;
      St.lastBulkRateCPerMin = (bulkTempC() - bulkBefore) / dt * 60;
    }

    /* =====================================================================
     * 9. ПУБЛИЧНОЕ УПРАВЛЕНИЕ
     * ===================================================================== */
    function startPour() {
      if (St.phase !== 'ready') return;          // повторный вызов безопасен
      St.phase = plannedMl > 0 ? 'pouring' : 'cooling';
    }

    // Продвинуть симуляцию на simSeconds (дробное, большое — например 2.0 с при ×60).
    // Внутри режется на устойчивые подшаги; в ready() время не идёт (t = 0).
    function advance(simSeconds) {
      if (typeof simSeconds !== 'number' || !isFinite(simSeconds) || simSeconds <= 0) return 0;
      if (St.phase === 'ready') return 0;
      var remaining = simSeconds;
      var guard = 0;
      while (remaining > 1e-12) {
        buildWetLinks();
        var dt = computeStabilityDt();
        if (dt > DT_MAX) dt = DT_MAX;
        if (St.phase === 'pouring') {
          var remMl = plannedMl - St.pouredMl;
          if (remMl > 0) {
            var tPour = remMl / config.flowMlS;   // успеваем ли закончить заливку за этот шаг
            if (tPour < dt) dt = tPour;
          }
        }
        if (dt > remaining) dt = remaining;
        if (!(dt > 0) || !isFinite(dt)) dt = remaining;
        doSubstep(dt);
        remaining -= dt;
        guard++;
        if (guard > 5000000) break;               // страховка от зацикливания (штатно не достигается)
      }
      return simSeconds - (remaining > 0 ? remaining : 0);
    }

    /* =====================================================================
     * 10. SUMMARY ДЛЯ UI И РЕНДЕРА
     * ===================================================================== */
    function getSummary() {
      var k, j;
      var totalMl = totalMassKg() * 1000;
      var anyTop = topIndex();
      var hasLiq = anyTop >= 0;

      // Слои с заметной массой (порог 0.1 мг); если жидкость есть, но вся ниже порога — берём верхний слой.
      var filled = [];
      for (k = 0; k < N_ZONES; k++) if (m[k] > TEMP_EPS_KG) filled.push(k);
      if (!filled.length && hasLiq) filled.push(anyTop);

      var layerFill = new Array(N_ZONES);
      var liqTemps = new Array(N_ZONES);
      for (k = 0; k < N_ZONES; k++) {
        layerFill[k] = clamp(m[k] / capKg, 0, 1);
        liqTemps[k] = Tl[k];
      }

      var topIdx = -1, topLiq = null, bottomLiq = null, meanLiq = null, minLiq = null, maxLiq = null;
      if (filled.length) {
        topIdx = filled[filled.length - 1];
        bottomLiq = Tl[filled[0]];
        topLiq = Tl[topIdx];
        var mSum = 0, eSum = 0;
        for (var fi = 0; fi < filled.length; fi++) {
          var kk = filled[fi];
          mSum += m[kk];
          eSum += m[kk] * Tl[kk];
          if (minLiq === null || Tl[kk] < minLiq) minLiq = Tl[kk];
          if (maxLiq === null || Tl[kk] > maxLiq) maxLiq = Tl[kk];
        }
        meanLiq = eSum / mSum;
      }

      // Геометрия содержимого: слой наполнителя + столб жидкости (не выше линии 400 мл).
      var liqColumnM = Math.min(totalMl, liquidCapacityMl) * 1e-6 / A;
      var fillH = bedH + liqColumnM;
      if (fillH > FILL_HEIGHT_M) fillH = FILL_HEIGHT_M;
      if (fillH < bedH) fillH = bedH;

      var wetFrac = new Array(N_ZONES);
      for (j = 0; j < N_ZONES; j++) {
        var lo = bedH > j * DZ_M ? bedH : j * DZ_M;
        var hi = fillH < (j + 1) * DZ_M ? fillH : (j + 1) * DZ_M;
        wetFrac[j] = hi > lo ? (hi - lo) / DZ_M : 0;
      }

      var wallTemps = new Array(N_ZONES);
      var sumW = 0, minW = Infinity, maxW = -Infinity;
      for (j = 0; j < N_ZONES; j++) {
        wallTemps[j] = Tw[j];
        sumW += Tw[j];
        if (Tw[j] < minW) minW = Tw[j];
        if (Tw[j] > maxW) maxW = Tw[j];
      }
      var wallAvg = sumW / N_ZONES;
      var bottomTemps = [Tb[0], Tb[1]];
      var bottomAvg = (Tb[0] + Tb[1]) / 2;
      var bottomMin = Tb[0] < Tb[1] ? Tb[0] : Tb[1];
      var bottomMax = Tb[0] > Tb[1] ? Tb[0] : Tb[1];

      var liqE = liquidEnergyJ();
      var solE = solidEnergyJ();
      var mugE = mugEnergyJ();
      var storedE = liqE + solE + mugE;
      var initialE = St.initialEnergyJ;
      var inputE = St.inputJ;
      var balanceErr = storedE + St.lostAmbientJ + St.lostEvapJ - initialE - inputE;
      var mugHeatGain = (mugE + solE) - St.initialMugSolidEnergyJ;

      var remainingMl = plannedMl - St.pouredMl;
      if (remainingMl < 0) remainingMl = 0;
      var pourProgress = plannedMl > 0 ? clamp(St.pouredMl / plannedMl, 0, 1)
        : (St.phase === 'cooling' ? 1 : 0);

      var geometry = {
        nominalMl: NOMINAL_ML,
        innerRadiusM: INNER_RADIUS_M,
        wallThicknessM: t,
        outerRadiusM: Ro,
        bottomThicknessM: tb,
        innerHeightM: INNER_HEIGHT_M,
        fillHeightM: fillH,
        bedHeightM: bedH,
        liquidLayerHeightM: hL,
        outerHeightM: outerHeightM
      };

      return {
        t: St.t,
        phase: St.phase,
        pouring: St.phase === 'pouring',
        pouredMl: St.pouredMl,
        plannedMl: plannedMl,
        remainingMl: remainingMl,
        pourProgress01: pourProgress,
        totalLiquidMl: totalMl,
        initialLiquidMl: initLiquidMl,      // стартовая жидкость пресета (для холодного напитка — 200 мл)
        fillLevel01: clamp((solidMl + totalMl) / NOMINAL_ML, 0, 1),
        fillHeightM: fillH,                 // дубль для рендера (render.js читает summary.fillHeightM)
        topLayerIndex: topIdx,
        liquidTemps: liqTemps,
        wallTemps: wallTemps,
        bottomTemps: bottomTemps,
        layerFill01: layerFill,
        wetWallFraction: wetFrac,
        topLiquidTempC: topLiq,
        bottomLiquidTempC: bottomLiq,
        meanLiquidTempC: meanLiq,
        minLiquidTempC: minLiq,
        maxLiquidTempC: maxLiq,
        liquidMassKgTotal: totalMl * 1e-3,
        bulkTempC: bulkTempC(),
        wallAvgC: wallAvg,
        wallMinC: minW,
        wallMaxC: maxW,
        bottomAvgC: bottomAvg,
        bottomMinC: bottomMin,
        bottomMaxC: bottomMax,
        solidTempC: solidDef ? Ts : null,
        solidMassG: solidDef ? solidDef.massG : 0,
        solidName: solidDef ? solidDef.name : null,
        solidWet: solidDef ? hasLiq : false,
        mugHeatGainJ: mugHeatGain,
        liquidEnergyJ: liqE,
        solidEnergyJ: solE,
        mugEnergyJ: mugE,
        storedEnergyJ: storedE,
        energy: {
          initialJ: initialE,
          inputJ: inputE,
          storedJ: storedE,
          ambientLossJ: St.lostAmbientJ,
          evapLossJ: St.lostEvapJ,
          balanceErrorJ: balanceErr
        },
        ambientLossW: St.lastAmbientW,
        evapLossW: St.lastEvapW,
        evapRateGPerHour: St.lastEvapRateGPerHour,
        evaporatedG: St.evaporatedKg * 1000,
        netLossW: St.lastAmbientW + St.lastEvapW,
        bulkRateCPerMin: St.phase === 'ready' ? 0 : St.lastBulkRateCPerMin,
        geometry: geometry
      };
    }

    /* =====================================================================
     * 11. ПУБЛИЧНЫЙ ОБЪЕКТ СИМУЛЯЦИИ
     * ===================================================================== */
    var sim = {
      config: config,
      preset: preset,
      material: material,
      // числовые массивы состояния (живые ссылки)
      liquidMassKg: m,                  // Float64Array(8), кг, снизу вверх
      liquidTempC: Tl,                  // Float64Array(8), °C
      wallTempC: Tw,                    // Float64Array(8), °C, снизу вверх
      bottomTempC: Tb,                  // Float64Array(2), °C: [центр, периферия]
      bedVolumeMl: solidMl,
      liquidCapacityMl: liquidCapacityMl,
      availableWaterMl: availableWaterMl,
      totalLiquidCapacityMl: liquidCapacityMl,
      startPour: startPour,
      advance: advance,
      getSummary: getSummary
    };

    // Скалярные поля состояния — через геттеры, чтобы всегда быть синхронными с внутренним St.
    function defineRO(name, getter) {
      Object.defineProperty(sim, name, { get: getter, enumerable: true });
    }
    defineRO('t', function () { return St.t; });
    defineRO('phase', function () { return St.phase; });
    defineRO('pouredMl', function () { return St.pouredMl; });
    defineRO('remainingMl', function () { var r = plannedMl - St.pouredMl; return r > 0 ? r : 0; });
    defineRO('solidTempC', function () { return Ts; });
    defineRO('evaporatedKg', function () { return St.evaporatedKg; });
    defineRO('lostAmbientJ', function () { return St.lostAmbientJ; });
    defineRO('lostEvapJ', function () { return St.lostEvapJ; });
    defineRO('inputJ', function () { return St.inputJ; });
    defineRO('initialEnergyJ', function () { return St.initialEnergyJ; });

    return sim;
  }

  var MP = {
    N_ZONES: N_ZONES,
    BOTTOM_ZONES: BOTTOM_ZONES,
    NOMINAL_ML: NOMINAL_ML,
    MATERIALS: MATERIALS,
    PRESETS: PRESETS,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    createSimulation: createSimulation,
    normalizeConfig: normalizeConfig,
    // Справочно (для тестов и документации):
    CONSTANTS: {
      innerRadiusM: INNER_RADIUS_M,
      innerHeightM: INNER_HEIGHT_M,
      fillHeightM: FILL_HEIGHT_M,
      areaM2: AREA_M2,
      bottomThicknessFactor: BOTTOM_THICKNESS_FACTOR,
      rhoWater: RHO_W,
      cpWater: CP_W,
      kWater: K_W,
      latentHeatJPerKg: H_FG,
      relativeHumidity: REL_HUMIDITY,
      hConvOut: H_CONV_OUT,
      hConvInAir: H_CONV_IN_AIR,
      hConvSurf: H_CONV_SURF,
      hMassSurf: H_MASS_SURF,
      hWetWall: H_WET_WALL,
      hWetBottom: H_WET_BOTTOM,
      hLiqConv: H_LIQ_CONV,
      gSolidLiquid: G_SOLID_LIQ,
      gSolidDryTotal: G_SOLID_DRY_TOTAL,
      pourMixEff: POUR_MIX_EFF,
      pourMixMinTimeS: POUR_MIX_MIN_TIME,
      safety: SAFETY,
      dtMaxS: DT_MAX
    }
  };

  return MP;
});
