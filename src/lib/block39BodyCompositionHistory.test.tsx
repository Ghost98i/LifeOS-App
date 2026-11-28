import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultState, fmtDate } from './storage';
import {
  applyBodyMeasurementSnapshot,
  bodyCompositionEstimate,
  buildBodyMeasurementHistory,
  calculateFFMI,
  estimateRelativeFatMass,
  formatVsTodayDelta,
  parseBodyMeasurementInput,
  resolveBodyCompositionSnapshot,
  resolveNeighborMeasurementDate,
} from './bodyComposition';
import { calcIMC, imcCategory } from './calculations';
import { BodyCompositionCard } from '../components/BodyCompositionCard';
import {
  BodyWeightChartTooltip,
  CELESTIAN_CHART_STROKE,
  WEIGHT_CHART_STROKE,
  formatWeightTooltipSummary,
} from '../components/BodyWeightHistoryChart';
import {
  ExerciseHistoryModal,
  ExerciseTrendTooltip,
  buildExerciseTrendChartData,
} from '../components/ExerciseHistoryModal';
import { PersonalRecordsCard } from '../components/PersonalRecordsCard';
import { PrivacyProvider } from '../components/PrivacyAmount';

const ROOT = process.cwd();
const noop = () => undefined;

function buildSampleHistoryState() {
  const state = defaultState();
  state.profile.height = 180;
  state.profile.bodyCompositionSex = 'male';
  state.gym.weight = [
    { date: '2026-07-31', kg: 116.9 },
    { date: '2026-08-14', kg: 115.4 },
    { date: '2026-08-28', kg: 114.1 },
    { date: '2026-09-15', kg: 112.4 }, // Intentionally WITHOUT waist
    { date: '2026-10-01', kg: 111.8 },
    { date: '2026-10-18', kg: 111.0 },
    { date: '2026-11-04', kg: 110.5 },
    { date: '2026-11-20', kg: 109.9 },
  ];
  state.gym.measurements = [
    { date: '2026-07-31', waist: 103 },
    { date: '2026-08-14', waist: 101.5 },
    { date: '2026-08-28', waist: 100.2 },
    // No waist recorded on 2026-09-15
    { date: '2026-10-01', waist: 99 },
    { date: '2026-10-18', waist: 98 },
    { date: '2026-11-04', waist: 97 },
    { date: '2026-11-20', waist: 96 },
  ];
  return state;
}

test('Bloque 39.1: Persistencia de cintura por cada entrada histórica en gym.measurements y validación sin falsos positivos', () => {
  const state = defaultState();

  // 1. Create first date with weight and waist (comma decimal support)
  const firstParsed = parseBodyMeasurementInput({
    date: '2026-07-31',
    weightInput: '116,9',
    waistInput: '103,0',
  });
  assert.equal(firstParsed.valid, true);
  assert.equal(applyBodyMeasurementSnapshot(state, firstParsed), true);

  // 2. Create second date with different weight and waist -> preserves first date's waist
  const secondParsed = parseBodyMeasurementInput({
    date: '2026-08-15',
    weightInput: '114.2',
    waistInput: '101.5',
  });
  assert.equal(secondParsed.valid, true);
  assert.equal(applyBodyMeasurementSnapshot(state, secondParsed), true);

  // 3. Create third date with ONLY weight -> does not fabricate waist for that date
  const weightOnlyParsed = parseBodyMeasurementInput({
    date: '2026-09-01',
    weightInput: '112.0',
    waistInput: '',
  });
  assert.equal(weightOnlyParsed.valid, true);
  assert.equal(applyBodyMeasurementSnapshot(state, weightOnlyParsed), true);

  // 4. Edit existing date's weight without waist input -> preserves existing waist for 2026-07-31
  const editWeightOnly = parseBodyMeasurementInput({
    date: '2026-07-31',
    weightInput: '116.5',
    waistInput: '',
  });
  assert.equal(editWeightOnly.valid, true);
  assert.equal(applyBodyMeasurementSnapshot(state, editWeightOnly), true);

  // 5. Reject invalid weight with empty waist (fixes legacy fallback bug where latestWaist made empty form look valid)
  const invalidSubmit = parseBodyMeasurementInput({
    date: '2026-09-10',
    weightInput: '10',
    waistInput: '',
  });
  assert.equal(invalidSubmit.valid, false);
  assert.equal(applyBodyMeasurementSnapshot(state, invalidSubmit), false);

  const emptySubmit = parseBodyMeasurementInput({
    date: '2026-09-10',
    weightInput: '',
    waistInput: '',
  });
  assert.equal(emptySubmit.valid, false);

  // Verify full historical persistence per date
  const history = buildBodyMeasurementHistory(state);
  assert.deepEqual(history, [
    { date: '2026-07-31', kg: 116.5, waist: 103 },
    { date: '2026-08-15', kg: 114.2, waist: 101.5 },
    { date: '2026-09-01', kg: 112.0, waist: null },
  ]);
});

test('Bloque 39.2: Selección histórica recalcula encabezado (peso, cintura, IMC) y 4 tarjetas KPI exactas para la fecha elegida + navegación secuencial y Volver al actual', () => {
  const state = buildSampleHistoryState();
  const latestEstimate = bodyCompositionEstimate(state);
  assert.ok(latestEstimate);

  // Default mode (null): shows latest measurement (2026-11-20)
  const latestHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false, children: React.createElement(BodyCompositionCard, { state, onUpdateState: noop, selectedDate: null }) }
    )
  );
  assert.match(latestHtml, /data-body-composition-mode="current"/);
  assert.match(latestHtml, /109\.9 kg/);
  assert.match(latestHtml, /96 cm cintura/);
  assert.match(latestHtml, new RegExp(`IMC\\s*<span[^>]*>${calcIMC(state)!.toFixed(1)}<\\/span>`));
  assert.match(latestHtml, new RegExp(`${latestEstimate.rfmPercent.toFixed(1)}%`));
  assert.match(latestHtml, new RegExp(`${latestEstimate.fatMassKg.toFixed(1)} kg`));
  assert.match(latestHtml, new RegExp(`${latestEstimate.leanMassKg.toFixed(1)} kg`));
  assert.match(latestHtml, new RegExp(`>${latestEstimate.ffmi.toFixed(1)}<`));
  assert.doesNotMatch(latestHtml, /Volver al actual/);
  assert.match(latestHtml, /data-body-composition-prev="true" aria-label="Medición anterior"/);
  assert.match(latestHtml, /data-body-composition-next="true" disabled="" aria-label="Medición siguiente"/);

  // Historical mode (first measurement: 2026-07-31, 116.9 kg, 103 cm)
  const firstRfm = estimateRelativeFatMass(180, 103, 'male')!;
  const firstFat = 116.9 * firstRfm / 100;
  const firstLean = 116.9 - firstFat;
  const firstFfmi = calculateFFMI(116.9, 180, firstRfm)!;
  const firstImc = +(116.9 / (1.8 * 1.8)).toFixed(1);
  const firstImcCat = imcCategory(firstImc);

  const histSnapshot = resolveBodyCompositionSnapshot(state, '2026-07-31');
  assert.equal(histSnapshot.isHistorical, true);
  assert.equal(histSnapshot.selectedDate, '2026-07-31');
  assert.equal(histSnapshot.activeWeight?.kg, 116.9);
  assert.equal(histSnapshot.activeWaist?.waist, 103);
  assert.equal(histSnapshot.weightDelta, null); // First entry has no prior measurement
  assert.equal(histSnapshot.waistDelta, null);
  assert.equal(histSnapshot.weightDiffToLatest, -7.0);
  assert.equal(histSnapshot.waistDiffToLatest, -7);
  assert.equal(formatVsTodayDelta(histSnapshot.weightDiffToLatest, histSnapshot.waistDiffToLatest), 'vs. hoy: -7.0 kg · -7 cm');
  assert.equal(histSnapshot.imc, firstImc);
  assert.equal(histSnapshot.canStepPrev, false);
  assert.equal(histSnapshot.canStepNext, true);
  assert.ok(histSnapshot.estimate);
  assert.ok(Math.abs(histSnapshot.estimate.rfmPercent - firstRfm) < 0.0001);
  assert.ok(Math.abs(histSnapshot.estimate.fatMassKg - firstFat) < 0.0001);
  assert.ok(Math.abs(histSnapshot.estimate.leanMassKg - firstLean) < 0.0001);
  assert.ok(Math.abs(histSnapshot.estimate.ffmi - firstFfmi) < 0.0001);

  const firstHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false, children: React.createElement(BodyCompositionCard, { state, onUpdateState: noop, selectedDate: '2026-07-31' }) }
    )
  );
  const formattedFirstDate = fmtDate('2026-07-31');
  assert.match(firstHtml, /data-body-composition-mode="historical"/);
  assert.match(firstHtml, /116\.9 kg/);
  assert.match(firstHtml, /103 cm cintura/);
  assert.match(firstHtml, new RegExp(`IMC\\s*<span[^>]*>${firstImc.toFixed(1)}<\\/span>\\s*\\(${firstImcCat.label}\\)`));
  assert.match(firstHtml, new RegExp(`${firstRfm.toFixed(1)}%`));
  assert.match(firstHtml, new RegExp(`${firstFat.toFixed(1)} kg`));
  assert.match(firstHtml, new RegExp(`${firstLean.toFixed(1)} kg`));
  assert.match(firstHtml, new RegExp(`>${firstFfmi.toFixed(1)}<`));
  assert.ok(firstHtml.includes('Evolución de peso'), 'El título Evolución de peso no debe desaparecer al seleccionar una fecha');
  assert.ok(firstHtml.includes(`Viendo: ${formattedFirstDate}`));
  assert.ok(firstHtml.includes('vs. hoy: -7.0 kg · -7 cm'));
  assert.ok(firstHtml.includes('Volver al actual'));
  assert.doesNotMatch(firstHtml, /Estimaciones orientativas \(no mediciones clínicas\)/, 'La aclaración de estimaciones orientativas solo debe vivir en el popover (i)');
  assert.match(firstHtml, /data-body-composition-prev="true" disabled="" aria-label="Medición anterior"/);
  assert.match(firstHtml, /data-body-composition-next="true" aria-label="Medición siguiente"/);

  // Sequential navigation prev/next across full timeline and return to current (null)
  const timeline = buildBodyMeasurementHistory(state);
  assert.equal(resolveNeighborMeasurementDate(timeline, null, 'next'), undefined);
  assert.equal(resolveNeighborMeasurementDate(timeline, null, 'prev'), '2026-11-04');
  assert.equal(resolveNeighborMeasurementDate(timeline, '2026-11-04', 'next'), null);
  assert.equal(resolveNeighborMeasurementDate(timeline, '2026-07-31', 'prev'), undefined);
  assert.equal(resolveNeighborMeasurementDate(timeline, '2026-07-31', 'next'), '2026-08-14');

  // Selecting an intermediate date computes exact delta against its prior measurement
  const midSnapshot = resolveBodyCompositionSnapshot(state, '2026-08-14');
  assert.equal(midSnapshot.weightDelta, -1.5); // 115.4 - 116.9
  assert.equal(midSnapshot.waistDelta, -1.5); // 101.5 - 103

  // Selecting the latest date explicitly normalizes back to current mode
  const latestSelectedSnapshot = resolveBodyCompositionSnapshot(state, '2026-11-20');
  assert.equal(latestSelectedSnapshot.isHistorical, false);
  assert.equal(latestSelectedSnapshot.selectedDate, null);

  // Out-of-range / deleted date falls back cleanly to current mode
  const unknownDateSnapshot = resolveBodyCompositionSnapshot(state, '2025-01-01');
  assert.equal(unknownDateSnapshot.isHistorical, false);
  assert.equal(unknownDateSnapshot.selectedDate, null);
});

test('Bloque 39.3: Fecha histórica sin cintura muestra Peso e IMC exactos, cero NaN y cero fuga de valores actuales en las 4 tarjetas KPI', () => {
  const state = buildSampleHistoryState();
  const latestEstimate = bodyCompositionEstimate(state)!;
  const noWaistDate = '2026-09-15';
  const expectedImc = +(112.4 / (1.8 * 1.8)).toFixed(1);

  const snapshot = resolveBodyCompositionSnapshot(state, noWaistDate);
  assert.equal(snapshot.isHistorical, true);
  assert.equal(snapshot.activeWeight?.kg, 112.4);
  assert.equal(snapshot.activeWaist, null);
  assert.equal(snapshot.waistDelta, null);
  assert.equal(snapshot.imc, expectedImc);
  assert.equal(snapshot.estimate, null);
  assert.equal(snapshot.missingWaistForSelectedDate, true);

  const html = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false, children: React.createElement(BodyCompositionCard, { state, onUpdateState: noop, selectedDate: noWaistDate }) }
    )
  );

  // Exact Weight + IMC + clean missing waist label in header
  assert.match(html, /112\.4 kg/);
  assert.match(html, /Sin cintura/);
  assert.match(html, new RegExp(`IMC\\s*<span[^>]*>${expectedImc.toFixed(1)}<\\/span>`));

  // Defensive fallback on all 4 KPI cards
  assert.match(html, /data-missing-waist-fallback="true"/);
  const sinCinturaMatches = html.match(/Sin cintura registrada/g) || [];
  assert.equal(sinCinturaMatches.length, 4, 'Las 4 tarjetas KPI deben mostrar "Sin cintura registrada"');

  // Zero NaN, zero undefined, and zero leakage of today's waist or KPI metrics
  assert.doesNotMatch(html, /\bNaN\b/);
  assert.doesNotMatch(html, /\bundefined\b/);
  assert.doesNotMatch(html, /96 cm cintura/);
  assert.ok(html.includes('vs. hoy: -2.5 kg'));
  assert.doesNotMatch(html, /vs\. hoy: -2\.5 kg ·/);
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.rfmPercent.toFixed(1)}%`));
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.fatMassKg.toFixed(1)} kg`));
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.leanMassKg.toFixed(1)} kg`));
  assert.doesNotMatch(html, new RegExp(`>${latestEstimate.ffmi.toFixed(1)}<`));
});

test('Bloque 39.4: Tooltip minimalista 100% datos (sin textos de tutorial), paridad de color #4F46E5, foco limpio y eje X sin colisiones', () => {
  const withWaistText = formatWeightTooltipSummary({
    rawDate: '2026-07-31',
    dateLabel: '31-jul.',
    kg: 116.9,
    waist: 103,
  });
  assert.equal(withWaistText, '31-jul. · 116.9 kg · 103 cm');

  const withoutWaistText = formatWeightTooltipSummary({
    rawDate: '2026-09-15',
    dateLabel: '15-set.',
    kg: 112.4,
    waist: null,
  });
  assert.equal(withoutWaistText, '15-set. · 112.4 kg');

  // Tooltip with waist: compact 2-line format (date on line 1, kg + secondary cm on line 2), ZERO tutorial phrases
  const tooltipWithWaistHtml = renderToStaticMarkup(
    React.createElement(BodyWeightChartTooltip, {
      active: true,
      payload: [{ value: 114.6, payload: { rawDate: '2026-08-21', dateLabel: '21-ago.', kg: 114.6, waist: 112 } }],
    })
  );
  assert.ok(tooltipWithWaistHtml.includes('21-ago.'));
  assert.ok(tooltipWithWaistHtml.includes('114.6 kg'));
  assert.ok(tooltipWithWaistHtml.includes('· 112 cm'));
  assert.doesNotMatch(tooltipWithWaistHtml, /Tocá|Seleccionada|composición|volver al actual/i);

  // Tooltip without waist: omits cm cleanly and has ZERO tutorial phrases
  const tooltipNoWaistHtml = renderToStaticMarkup(
    React.createElement(BodyWeightChartTooltip, {
      active: true,
      payload: [{ value: 112.4, payload: { rawDate: '2026-09-15', dateLabel: '15-set.', kg: 112.4, waist: null } }],
    })
  );
  assert.ok(tooltipNoWaistHtml.includes('15-set.'));
  assert.ok(tooltipNoWaistHtml.includes('112.4 kg'));
  assert.doesNotMatch(tooltipNoWaistHtml, /\bcm\b/);
  assert.doesNotMatch(tooltipNoWaistHtml, /Tocá|Seleccionada|composición|volver al actual/i);

  // Color parity with Carga máxima por sesión (.gym-page --accent = #4F46E5)
  assert.equal(WEIGHT_CHART_STROKE, '#4F46E5');

  // Celestian UI hygiene on both touched UI files: zero var(--blue), blue-*, sky-*, raw ASCII arrows
  for (const relPath of ['src/components/BodyCompositionCard.tsx', 'src/components/BodyWeightHistoryChart.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /var\(--blue/, `${relPath} no debe usar var(--blue)`);
    assert.doesNotMatch(src, /\b(?:bg|text|border|ring|from|to|via)-(?:blue|sky)-\d+/, `${relPath} no debe usar clases blue-* ni sky-*`);
    assert.doesNotMatch(src, /[▲▼▶▾↗‹›]/, `${relPath} no debe usar flechas ASCII crudas`);
    assert.match(src, /triggerHaptic\('light'\)/, `${relPath} debe disparar háptica ligera al cambiar medición`);
  }

  // Verify generous SVG hit target, clean XAxis spacing, no washed-out #818CF8 line, and sober Volver al actual button
  const chartSrc = fs.readFileSync(path.join(ROOT, 'src/components/BodyWeightHistoryChart.tsx'), 'utf8');
  assert.match(chartSrc, /r=\{22\}\s+fill="transparent"/, 'El gráfico SVG debe incluir área táctil transparente amplia');
  assert.match(chartSrc, /interval="preserveStartEnd"/, 'XAxis debe preservar la primera y última fecha');
  assert.match(chartSrc, /minTickGap=\{28\}/, 'XAxis debe mantener aire mínimo entre etiquetas');
  assert.doesNotMatch(chartSrc, /#818CF8/, 'BodyWeightHistoryChart no debe usar el lila lavado #818CF8');
  assert.match(chartSrc, /body-weight-chart-surface/, 'El contenedor del gráfico debe aplicar la clase de limpieza de foco');

  const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/BodyCompositionCard.tsx'), 'utf8');
  assert.match(cardSrc, /h-11\s+w-11/, 'Controles secuenciales deben tener >= 44px en móvil');
  assert.doesNotMatch(cardSrc, /data-body-composition-reset[\s\S]{0,180}bg-\[#4F46E5\]/, 'Volver al actual debe ser un botón secundario sobrio sin relleno sólido brillante');

  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  assert.match(cssSrc, /\.celestian-chart-surface/, 'index.css debe neutralizar el recuadro blanco de foco en los 3 gráficos via .celestian-chart-surface');
});

test('Bloque 39.5: Unificación total de Progreso (Evolución por ejercicio, Récords personales y Ficha de ejercicio)', () => {
  assert.equal(CELESTIAN_CHART_STROKE, '#4F46E5');
  assert.equal(WEIGHT_CHART_STROKE, CELESTIAN_CHART_STROKE);

  // Deduplication and DD-mes. date formatting for ExerciseHistoryModal trend chart
  const trendData = buildExerciseTrendChartData([
    { sessionId: 's1', date: '2026-10-08', shortDate: '08/10', maxWeight: 55, e1rm: 73.3, volume: 1650 },
    { sessionId: 's2a', date: '2026-11-20', shortDate: '20/11', maxWeight: 57.5, e1rm: 76.7, volume: 1725 },
    { sessionId: 's2b', date: '2026-11-20', shortDate: '20/11', maxWeight: 60, e1rm: 80, volume: 1800 },
  ]);
  assert.equal(trendData.length, 2, 'Sesiones en la misma fecha deben deduplicarse en el eje X');
  assert.equal(trendData[0].dateLabel, fmtDate('2026-10-08'));
  assert.equal(trendData[1].dateLabel, fmtDate('2026-11-20'));
  assert.equal(trendData[1].e1rm, 80);
  assert.equal(trendData[1].maxWeight, 60);

  // Same-day only fallback disambiguates cleanly with #1 / #2
  const sameDayOnly = buildExerciseTrendChartData([
    { sessionId: 's1', date: '2026-11-20', shortDate: '20/11', maxWeight: 55, e1rm: 73.3, volume: 1100 },
    { sessionId: 's2', date: '2026-11-20', shortDate: '20/11', maxWeight: 60, e1rm: 80, volume: 1200 },
  ]);
  assert.equal(sameDayOnly.length, 2);
  assert.match(sameDayOnly[0].dateLabel, /#1$/);
  assert.match(sameDayOnly[1].dateLabel, /#2$/);

  // ExerciseTrendTooltip matches minimalist 2-line format
  const trendTooltipHtml = renderToStaticMarkup(
    React.createElement(ExerciseTrendTooltip, {
      active: true,
      payload: [{ payload: trendData[1] }],
    })
  );
  assert.ok(trendTooltipHtml.includes(fmtDate('2026-11-20')));
  assert.ok(trendTooltipHtml.includes('~80 kg'));
  assert.ok(trendTooltipHtml.includes('· Máx. 60 kg'));

  // ExerciseHistoryModal clean markup: no Cerrar Ficha button, no @ before weight, no emerald volume
  const modalHtml = renderToStaticMarkup(
    React.createElement(ExerciseHistoryModal, {
      exerciseName: 'Press banca inclinado',
      sessions: [
        {
          id: 's1',
          date: '2026-10-08',
          status: 'completed',
          exercises: [
            {
              id: 'ex1',
              name: 'Press banca inclinado',
              muscleGroup: 'Pecho',
              equipment: 'barra',
              sets: [
                { id: 'st1', weight: 60, reps: 10, completed: true },
                { id: 'st2', weight: 60, reps: 10, completed: true },
                { id: 'st3', weight: 60, reps: 10, completed: true },
              ],
            },
          ],
        },
        {
          id: 's2',
          date: '2026-11-20',
          status: 'completed',
          exercises: [
            {
              id: 'ex1',
              name: 'Press banca inclinado',
              muscleGroup: 'Pecho',
              equipment: 'barra',
              sets: [
                { id: 'st4', weight: 62.5, reps: 8, completed: true },
              ],
            },
          ],
        },
      ],
      onClose: noop,
    })
  );
  assert.doesNotMatch(modalHtml, /Cerrar Ficha/);
  assert.doesNotMatch(modalHtml, /@ 60 kg/);
  assert.match(modalHtml, /con 60 kg/);
  assert.doesNotMatch(modalHtml, /text-emerald-/, 'El volumen en Últimas sesiones no debe usar verde esmeralda');

  // PersonalRecordsCard: zero var(--blue), zero raw Unicode arrows
  const prState = defaultState();
  prState.gym.sessions = [
    {
      id: 's1',
      date: '2026-11-20',
      status: 'completed',
      exercises: [
        { id: 'e1', name: 'Press banca', muscleGroup: 'Pecho', equipment: 'barra', sets: [{ id: 'st1', weight: 80, reps: 6, completed: true }] },
      ],
    },
  ];
  const prHtml = renderToStaticMarkup(React.createElement(PersonalRecordsCard, { state: prState, onSelectExercise: noop }));
  assert.doesNotMatch(prHtml, /[→↑↗]/, 'PersonalRecordsCard no debe renderizar flechas Unicode crudas');

  for (const relPath of ['src/components/PersonalRecordsCard.tsx', 'src/components/ExerciseHistoryModal.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /var\(--blue/, `${relPath} no debe usar var(--blue)`);
    assert.doesNotMatch(src, /\b(?:bg|text|border|ring|from|to|via)-(?:blue|sky)-\d+/, `${relPath} no debe usar clases blue-* ni sky-*`);
    assert.doesNotMatch(src, /[▲▼▶▾↗→↑‹›]/, `${relPath} no debe usar flechas Unicode crudas`);
  }

  // GimnasioView Progreso section checks: shared chart surface, arrowUpRight icon, no redundant filler subtitles
  const gymSrc = fs.readFileSync(path.join(ROOT, 'src/components/GimnasioView.tsx'), 'utf8');
  assert.match(gymSrc, /data-exercise-load-chart[\s\S]{0,260}celestian-chart-surface/);
  assert.match(gymSrc, /Ver ficha completa[\s\S]{0,160}arrowUpRight/);
  assert.doesNotMatch(gymSrc, /Frecuencia reciente/);
  assert.doesNotMatch(gymSrc, />\s*Última sesión\s*</);
});
