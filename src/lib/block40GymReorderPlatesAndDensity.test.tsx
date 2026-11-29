import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultState, normalizeStoredState, parseBackupJSON } from './storage';
import { migrateGym } from './gymMigration';
import { mergeGymState } from './gymSync';
import { applySyncModule, syncModuleData } from './syncModel';
import {
  DEFAULT_AVAILABLE_PLATES,
  calculatePlatesForWeight,
  normalizeAvailablePlates,
  toggleAvailablePlate,
} from './gymPlates';
import {
  addExerciseToGymSession,
  doesSessionOrderDifferFromTemplate,
  findMatchingRoutineTemplateForSession,
  getGymSettings,
  reorderGymSessionExercise,
  reorderGymTemplateExercise,
  syncSessionOrderToTemplate,
} from './gymFlows';
import { computeReorderDropIndex } from '../hooks/usePointerVerticalReorder';
import { ActiveWorkoutView, type ActiveWorkoutViewProps } from '../components/ActiveWorkoutView';
import { GimnasioView } from '../components/GimnasioView';
import { GymPlateCalculator } from '../components/GymPlateCalculator';
import type { GymSession, RoutineTemplate } from '../types';

const ROOT = process.cwd();
const noop = () => undefined;

function buildSampleTemplate(): RoutineTemplate {
  return {
    id: 'tpl-torso',
    name: 'Torso A',
    days: ['martes', 'viernes'],
    exercises: [
      {
        id: 'ex-bench',
        name: 'Press banca plano',
        muscleGroup: 'Pecho',
        equipment: 'barra',
        barWeight: 20,
        restSeconds: 180,
        restSecondsMode: 'custom',
        timerEnabled: true,
        sets: Array.from({ length: 4 }, (_, i) => ({
          id: `bench-s${i + 1}`,
          weight: 70,
          reps: 10,
          completed: false,
        })),
      },
      {
        id: 'ex-row',
        name: 'Remo con barra',
        muscleGroup: 'Espalda',
        equipment: 'barra',
        barWeight: 20,
        restSecondsMode: 'inherit',
        timerEnabled: true,
        sets: [
          { id: 'row-s1', weight: 60, reps: 10, completed: false },
          { id: 'row-s2', weight: 60, reps: 10, completed: false },
        ],
      },
      {
        id: 'ex-curl',
        name: 'Curl con mancuernas',
        muscleGroup: 'Brazos',
        equipment: 'mancuerna',
        barWeight: 0,
        restSecondsMode: 'inherit',
        timerEnabled: true,
        sets: [
          { id: 'curl-s1', weight: 14, reps: 12, completed: false },
          { id: 'curl-s2', weight: 14, reps: 12, completed: false },
        ],
      },
    ],
  };
}

function buildActiveSessionFromTemplate(template: RoutineTemplate): GymSession {
  return {
    id: 'sess-active-40',
    date: '2026-11-29',
    weekLabel: template.name,
    status: 'active',
    startedAt: '18:00',
    finishedAt: null,
    exercises: structuredClone(template.exercises),
  };
}

function renderActiveWorkout(extra: Partial<ActiveWorkoutViewProps> = {}): string {
  const tpl = buildSampleTemplate();
  const session = buildActiveSessionFromTemplate(tpl);
  const props: ActiveWorkoutViewProps = {
    session,
    exerciseIndex: 0,
    setIndex: 0,
    previousSet: { weight: 50, reps: 10 },
    previousSessionBest: '80 kg × 6',
    availablePlates: [15, 10, 5, 2.5, 1.25],
    configuredRestSeconds: 120,
    exerciseSuggestions: [],
    onSelectExercise: noop,
    onSelectSet: noop,
    onAdjustWeight: noop,
    onAdjustReps: noop,
    onUpdateCurrentSet: noop,
    onToggleCurrentSet: noop,
    onAddSet: noop,
    onDeleteSet: noop,
    onAddExercise: noop,
    onDeleteExercise: noop,
    onReorderExercise: noop,
    onUpdateEquipment: noop,
    onUpdateBarWeight: noop,
    onPropagateExercise: noop,
    onOpenCalculator: noop,
    onOpenHistory: noop,
    onOpenHistoryTab: noop,
    onOpenProgressTab: noop,
    onFinish: noop,
    onDeleteSession: noop,
    onSaveAsTemplate: noop,
    onEditSessionDate: noop,
    onEditSessionWeek: noop,
    ...extra,
  };
  return renderToStaticMarkup(React.createElement(ActiveWorkoutView, props));
}

test('Bloque 40.1: Cálculo de discos con inventario personalizado, guarda del último disco y resto inexacto', () => {
  // Without 25 and 20 kg plates -> 70 kg on 20 kg bar = 25 kg/side = 15 + 10
  const customPlates = [15, 10, 5, 2.5, 1.25];
  const calc = calculatePlatesForWeight(70, 20, customPlates);
  assert.equal(calc.perSideKg, 25);
  assert.equal(calc.platesTotalKg, 50);
  assert.equal(calc.remainder, 0);
  assert.deepEqual(calc.expandedPlates, [15, 10]);
  assert.deepEqual(
    calc.plates.map((p) => ({ kg: p.kg, count: p.count })),
    [
      { kg: 15, count: 1 },
      { kg: 10, count: 1 },
    ]
  );

  // Guard preventing disabling the last remaining plate
  assert.deepEqual(toggleAvailablePlate([10], 10), [10]);
  assert.deepEqual(toggleAvailablePlate([25, 20], 25), [20]);
  assert.deepEqual(toggleAvailablePlate([15, 10], 5), [15, 10, 5]);

  // Inexact remainder without NaN or lying
  const inexact = calculatePlatesForWeight(63, 20, [15, 10, 5]);
  assert.equal(inexact.perSideKg, 21.5);
  assert.deepEqual(inexact.expandedPlates, [15, 5]);
  assert.equal(inexact.loadedPerSideKg, 20);
  assert.equal(inexact.remainder, 1.5);
  assert.equal(Number.isNaN(inexact.remainder), false);

  // Weight below bar weight
  const underBar = calculatePlatesForWeight(15, 20, customPlates);
  assert.equal(underBar.barTooHeavy, true);
  assert.equal(underBar.perSideKg, 0);
  assert.deepEqual(underBar.plates, []);
  assert.equal(underBar.remainder, 0);
});

test('Bloque 40.2: Persistencia de availablePlates, migración retroactiva y merge sin tocar syncModel/syncMerge', () => {
  const fresh = defaultState();
  assert.deepEqual(fresh.gym.settings?.availablePlates, [...DEFAULT_AVAILABLE_PLATES]);

  // Legacy state without availablePlates field preserves clean settings shape and resolves full default via getGymSettings
  const legacyRaw = JSON.parse(JSON.stringify(fresh));
  delete legacyRaw.gym.settings.availablePlates;
  const normalizedLegacy = normalizeStoredState(legacyRaw);
  assert.deepEqual(getGymSettings(normalizedLegacy.gym).availablePlates, [...DEFAULT_AVAILABLE_PLATES]);

  // Empty/corrupt array falls back cleanly
  const migratedCorrupt = migrateGym({ settings: { availablePlates: [] } });
  assert.deepEqual(migratedCorrupt.settings?.availablePlates, [...DEFAULT_AVAILABLE_PLATES]);
  assert.deepEqual(normalizeAvailablePlates(['invalid', -5, 0]), [...DEFAULT_AVAILABLE_PLATES]);

  // Custom plate inventory persists across storage normalization, backup/restore, sync payload & 3-way merge
  const custom = [15, 10, 5, 2.5, 1.25];
  const withCustom = defaultState();
  withCustom.gym.settings = { ...getGymSettings(withCustom.gym), availablePlates: custom };

  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(withCustom)));
  assert.deepEqual(reloaded.gym.settings?.availablePlates, custom);

  const restored = parseBackupJSON(JSON.stringify(reloaded));
  assert.deepEqual(restored.gym.settings?.availablePlates, custom);

  const synced = applySyncModule(defaultState(), 'gym', syncModuleData(restored, 'gym'));
  assert.deepEqual(synced.gym.settings?.availablePlates, custom);

  const baseline = defaultState().gym;
  const local = defaultState().gym;
  const remote = structuredClone(baseline);
  remote.settings = { ...getGymSettings(remote), availablePlates: custom };
  const merged = mergeGymState(local, remote, baseline);
  assert.deepEqual(merged.settings?.availablePlates, custom);
});

test('Bloque 40.3: Reordenamiento en Editor de rutinas, modo compacto, teclado en manija y poda de espacio', () => {
  // Pure drop index calculation
  const rects = [
    { top: 0, height: 50 },
    { top: 50, height: 50 },
    { top: 100, height: 50 },
  ];
  assert.equal(computeReorderDropIndex(rects, 0, 85), 1);
  assert.equal(computeReorderDropIndex(rects, 0, 140), 2);
  assert.equal(computeReorderDropIndex(rects, 2, 10), 0);

  // Reordering template exercises
  const state = defaultState();
  state.gym.routineTemplates = [buildSampleTemplate()];
  assert.equal(reorderGymTemplateExercise(state.gym, 'tpl-torso', 'ex-bench', 2), true);
  assert.deepEqual(
    state.gym.routineTemplates[0].exercises.map((e) => e.id),
    ['ex-row', 'ex-curl', 'ex-bench']
  );

  // Editor rendering: APARIENCIA collapsed by default, no redundant Ejercicios y objetivos bar,
  // GripVertical handles present (touch-action:none), no old Subir/Bajar arrows, inline rest row, compact footer
  const html = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state,
      onUpdateState: () => true,
      storageUserId: null,
      onOpenNote: noop,
      initialEditingTemplateId: 'tpl-torso',
    })
  );

  assert.match(html, /data-gym-routine-editor/);
  assert.match(html, /data-routine-appearance-toggle="true"/);
  assert.doesNotMatch(html, /data-routine-appearance-panel="true"/);
  assert.doesNotMatch(html, /Ejercicios y objetivos/);
  assert.match(html, /data-routine-reorder-toggle="true"/);
  assert.match(html, />Reordenar</);
  assert.match(html, /data-reorder-handle="true"/);
  assert.match(html, /touch-action:none/);
  assert.doesNotMatch(html, /aria-label="Subir /);
  assert.doesNotMatch(html, /aria-label="Bajar /);
  assert.match(html, /data-inline-rest-row="true"/);
  assert.match(html, /data-exercise-footer-controls="true"/);

  // Verify keyboard ArrowUp/ArrowDown handler exists in pointer reorder hook
  const hookSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/usePointerVerticalReorder.ts'), 'utf8');
  assert.match(hookSrc, /event\.key === 'ArrowUp'/);
  assert.match(hookSrc, /event\.key === 'ArrowDown'/);
  assert.match(hookSrc, /triggerHaptic\('light'\)/);
});

test('Bloque 40.4: Sesión activa — reordenar sin perder series, no pisar plantilla, guardar orden e inserción inteligente', () => {
  const state = defaultState();
  const tpl = buildSampleTemplate();
  const session = buildActiveSessionFromTemplate(tpl);
  // Complete first set of Press banca plano before reordering
  session.exercises[0].sets[0].completed = true;
  session.exercises[0].sets[0].completedAt = '2026-11-29T18:05:00.000Z';
  session.exercises[0].sets[0].weight = 75;
  state.gym.routineTemplates = [tpl];
  state.gym.sessions = [session];
  state.gym.activeTimer = {
    endsAt: Date.now() + 90_000,
    durationSeconds: 120,
    sessionId: session.id,
    exerciseId: 'ex-bench',
    setId: 'bench-s1',
    kind: 'set',
    exerciseIndex: 0,
  };

  assert.equal(doesSessionOrderDifferFromTemplate(session, tpl), false);

  // Move exercise 0 (Press banca) to index 2
  assert.equal(reorderGymSessionExercise(state.gym, session.id, 0, 2), true);
  assert.deepEqual(
    session.exercises.map((e) => e.id),
    ['ex-row', 'ex-curl', 'ex-bench']
  );
  // Completed set and active timer index preserved accurately
  assert.equal(session.exercises[2].sets[0].completed, true);
  assert.equal(session.exercises[2].sets[0].weight, 75);
  assert.equal(state.gym.activeTimer?.exerciseIndex, 2);

  // Template was NOT accidentally overwritten
  assert.deepEqual(
    state.gym.routineTemplates[0].exercises.map((e) => e.id),
    ['ex-bench', 'ex-row', 'ex-curl']
  );
  assert.equal(findMatchingRoutineTemplateForSession(state.gym, session)?.id, 'tpl-torso');
  assert.equal(doesSessionOrderDifferFromTemplate(session, tpl), true);

  // ActiveWorkoutView reflects new position (Ejercicio 3 de 3, Después: Remo con barra) and offers Guardar orden en rutina
  const htmlAfterReorder = renderActiveWorkout({
    session,
    exerciseIndex: 2,
    setIndex: 1,
    hasOrderDiffFromTemplate: true,
    onSaveOrderToTemplate: noop,
  });
  assert.match(htmlAfterReorder, /Ejercicio <\/span>3 de 3/);
  assert.match(htmlAfterReorder, /Después: Remo con barra/);
  assert.match(htmlAfterReorder, /data-save-order-to-routine="true"/);
  assert.match(htmlAfterReorder, /Guardar orden en rutina/);

  // Explicitly saving order syncs the routine template
  assert.equal(syncSessionOrderToTemplate(state.gym, session.id, tpl.id), true);
  assert.deepEqual(
    state.gym.routineTemplates[0].exercises.map((e) => e.id),
    ['ex-row', 'ex-curl', 'ex-bench']
  );
  assert.equal(doesSessionOrderDifferFromTemplate(session, state.gym.routineTemplates[0]), false);

  // Smart insertion: insert new exercise right after current index (index 0 -> insertAtIndex 1)
  assert.equal(
    addExerciseToGymSession(state.gym, session.id, {
      name: 'Aperturas con mancuernas',
      muscleGroup: 'Pecho',
      equipment: 'mancuerna',
      initialWeight: 16,
      initialReps: 12,
      insertAtIndex: 1,
    }),
    true
  );
  assert.equal(session.exercises[1].name, 'Aperturas con mancuernas');
  assert.equal(session.exercises.length, 4);
  // Active timer that was on index 2 shifted to index 3
  assert.equal(state.gym.activeTimer?.exerciseIndex, 3);

  // UI exposes smart insertion options when not on the last exercise
  const htmlInsertOptions = renderActiveWorkout({ session, exerciseIndex: 0, setIndex: 0 });
  assert.match(htmlInsertOptions, /Después del actual/);
  assert.match(htmlInsertOptions, /Al final/);
});

test('Bloque 40.5: Poda de copy, tira viva de discos debajo de Peso (kg) y rediseño de Calculadora de discos', () => {
  // Active session with barbell exercise (70 kg, bar 20 kg, availablePlates without 25/20 -> 15 + 10)
  const barbellHtml = renderActiveWorkout();
  assert.match(barbellHtml, /Volumen: 0 kg/);
  assert.doesNotMatch(barbellHtml, /Volumen efectivo/);
  assert.match(barbellHtml, /Peso \(kg\)/);
  assert.match(barbellHtml, />Reps</);
  assert.doesNotMatch(barbellHtml, /Por registrar/);
  assert.match(barbellHtml, /Descanso · 2:00/);
  assert.doesNotMatch(barbellHtml, /Descanso listo · sin temporizador activo/);
  assert.match(barbellHtml, /Ant:.*50 kg × 10/);
  assert.match(barbellHtml, /Mejor:.*80 kg × 6/);
  assert.match(barbellHtml, /\+20 kg/);
  assert.match(barbellHtml, />Copiar</);

  // Live plate strip present and reflects custom plate inventory (15 + 10)
  assert.match(barbellHtml, /data-live-plate-strip="true"/);
  assert.match(barbellHtml, /Barra 20 kg · 25 kg\/lado/);
  assert.match(barbellHtml, /data-live-plate-chips="true"[^>]*>.*>15<.*>10</);
  // Duplicate top-right Discos tool button removed (only Historial remains in c-header-tools)
  assert.doesNotMatch(barbellHtml, /title="Calculadora gráfica de discos de barra"/);
  // Series summary does not duplicate 'series realizadas' inside Resumen de la sesión
  assert.equal((barbellHtml.match(/series realizadas/g) || []).length, 1);

  // Non-barbell exercise (mancuerna) must NOT render the live plate strip
  const tpl = buildSampleTemplate();
  const session = buildActiveSessionFromTemplate(tpl);
  const dumbbellHtml = renderActiveWorkout({ session, exerciseIndex: 2, setIndex: 0 });
  assert.doesNotMatch(dumbbellHtml, /data-live-plate-strip="true"/);

  // Redesigned GymPlateCalculator modal
  const calcHtml = renderToStaticMarkup(
    React.createElement(GymPlateCalculator, {
      isOpen: true,
      initialWeight: 70,
      initialBarWeight: 20,
      availablePlates: [15, 10, 5, 2.5, 1.25],
      onClose: noop,
    })
  );
  assert.match(calcHtml, /Discos en barra/);
  assert.doesNotMatch(calcHtml, /Desglose visual de discos y barra/);
  assert.match(calcHtml, />Por peso</);
  assert.match(calcHtml, />Manual</);
  assert.doesNotMatch(calcHtml, /Objetivo → Discos/);
  assert.doesNotMatch(calcHtml, /<select\b/);
  assert.match(calcHtml, /Olímpica/);
  assert.match(calcHtml, /Técnica/);
  assert.match(calcHtml, />EZ</);
  assert.match(calcHtml, /Libre/);
  assert.match(calcHtml, /Discos de tu gym/);
  assert.match(calcHtml, /25 kg \/ lado/);
  assert.match(calcHtml, /50 kg en discos/);
  assert.match(calcHtml, /data-barbell-diagram="true" class="[^"]*overflow-hidden/);
  assert.doesNotMatch(calcHtml, /data-barbell-diagram="true" class="[^"]*overflow-x-auto/);
  assert.match(calcHtml, /15 kg/);
  assert.match(calcHtml, /10 kg/);
});
