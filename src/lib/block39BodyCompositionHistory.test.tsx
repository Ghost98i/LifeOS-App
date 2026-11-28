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
  parseBodyMeasurementInput,
  resolveBodyCompositionSnapshot,
  resolveNeighborMeasurementDate,
} from './bodyComposition';
import { calcIMC, imcCategory } from './calculations';
import { BodyCompositionCard } from '../components/BodyCompositionCard';
import {
  BodyWeightChartTooltip,
  formatWeightTooltipSummary,
} from '../components/BodyWeightHistoryChart';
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
  assert.ok(firstHtml.includes(`Viendo: ${formattedFirstDate}`));
  assert.ok(firstHtml.includes('vs. hoy: -7.0 kg'));
  assert.ok(firstHtml.includes('Volver al actual'));
  assert.ok(firstHtml.includes(`Estimaciones orientativas (no mediciones clínicas) · ${formattedFirstDate}`));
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
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.rfmPercent.toFixed(1)}%`));
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.fatMassKg.toFixed(1)} kg`));
  assert.doesNotMatch(html, new RegExp(`${latestEstimate.leanMassKg.toFixed(1)} kg`));
  assert.doesNotMatch(html, new RegExp(`>${latestEstimate.ffmi.toFixed(1)}<`));
});

test('Bloque 39.4: Tooltip enriquecido muestra fecha, peso y cintura (solo cuando existe) + higiene Celestian UI', () => {
  const withWaistText = formatWeightTooltipSummary({
    rawDate: '2026-07-31',
    dateLabel: '31 jul',
    kg: 116.9,
    waist: 103,
  });
  assert.equal(withWaistText, '31 jul · 116.9 kg · 103 cm');

  const withoutWaistText = formatWeightTooltipSummary({
    rawDate: '2026-09-15',
    dateLabel: '15 sept',
    kg: 112.4,
    waist: null,
  });
  assert.equal(withoutWaistText, '15 sept · 112.4 kg');

  const tooltipHtml = renderToStaticMarkup(
    React.createElement(BodyWeightChartTooltip, {
      active: true,
      selectedDate: null,
      latestDate: '2026-11-20',
      payload: [{ value: 116.9, payload: { rawDate: '2026-07-31', dateLabel: '31 jul', kg: 116.9, waist: 103 } }],
    })
  );
  assert.ok(tooltipHtml.includes('31 jul · 116.9 kg · 103 cm'));
  assert.ok(tooltipHtml.includes('Tocá el punto para ver composición'));

  // Celestian UI hygiene on both touched UI files: zero var(--blue), blue-*, sky-*, raw ASCII arrows
  for (const relPath of ['src/components/BodyCompositionCard.tsx', 'src/components/BodyWeightHistoryChart.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /var\(--blue/, `${relPath} no debe usar var(--blue)`);
    assert.doesNotMatch(src, /\b(?:bg|text|border|ring|from|to|via)-(?:blue|sky)-\d+/, `${relPath} no debe usar clases blue-* ni sky-*`);
    assert.doesNotMatch(src, /[▲▼▶▾↗‹›]/, `${relPath} no debe usar flechas ASCII crudas`);
    assert.match(src, /triggerHaptic\('light'\)/, `${relPath} debe disparar háptica ligera al cambiar medición`);
  }

  // Verify generous SVG hit target & >= 44px mobile touch controls
  const chartSrc = fs.readFileSync(path.join(ROOT, 'src/components/BodyWeightHistoryChart.tsx'), 'utf8');
  assert.match(chartSrc, /r=\{22\}\s+fill="transparent"/, 'El gráfico SVG debe incluir área táctil transparente amplia');

  const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/BodyCompositionCard.tsx'), 'utf8');
  assert.match(cardSrc, /h-11\s+w-11/, 'Controles secuenciales deben tener >= 44px en móvil');
});
