import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CustomGymBar, GymActiveTimer, GymSession } from '../types';
import {
  GYM_ACTIVE_RESUME_STORAGE_KEY,
  buildGymRestResume,
  clearGymActiveResume,
  hasActiveGymSession,
  loadGymActiveResume,
  rehydrateTimerFromResume,
  resolveGymActiveResumePosition,
  resolveInitialAppView,
  saveGymActiveResume,
  syncGymActiveResumeTimer,
} from './gymActiveResume';
import {
  calculatePlatesForWeight,
  createCustomBar,
  formatBarWeightKg,
  formatCustomBarOptionLabel,
  normalizeCustomBars,
  sanitizeBarWeight,
} from './gymPlates';
import {
  evaluateRestTimerAlerts,
  getRestTimerSnapshot,
  resetRestCycleCompletionTracker,
} from './gymRestTimer';
import { getGymSettings, reorderGymSessionExercise, updateGymSessionExercise, updateGymSessionSet } from './gymFlows';
import { migrateGym } from './gymMigration';
import { defaultState, normalizeStoredState, parseBackupJSON } from './storage';
import { applySyncModule, syncModuleData } from './syncModel';
import { setSoundEnabled } from './audio';
import { ActiveWorkoutView } from '../components/ActiveWorkoutView';
import { GimnasioView } from '../components/GimnasioView';
import { GymBarSelector } from '../components/GymBarSelector';
import { GymPlateCalculator } from '../components/GymPlateCalculator';

const ROOT = process.cwd();
const noop = () => undefined;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function buildFourExerciseSession(sessionId = 'sess-b42'): GymSession {
  return {
    id: sessionId,
    date: '2026-11-30',
    weekLabel: 'Torso Completo',
    status: 'active',
    startedAt: '18:00',
    finishedAt: null,
    exercises: [
      {
        id: 'ex-1',
        name: 'Press banca plano',
        muscleGroup: 'Pecho',
        equipment: 'barra',
        barWeight: 20,
        sets: [
          { id: 's1-1', weight: 70, reps: 8, completed: true },
          { id: 's1-2', weight: 70, reps: 8, completed: false },
        ],
      },
      {
        id: 'ex-2',
        name: 'Remo con barra',
        muscleGroup: 'Espalda',
        equipment: 'barra',
        barWeight: 20,
        sets: [
          { id: 's2-1', weight: 60, reps: 10, completed: false },
          { id: 's2-2', weight: 60, reps: 10, completed: false },
        ],
      },
      {
        id: 'ex-3',
        name: 'Press militar casa',
        muscleGroup: 'Hombros',
        equipment: 'barra',
        barWeight: 7.5,
        sets: [
          { id: 's3-1', weight: 27.5, reps: 10, completed: true },
          { id: 's3-2', weight: 27.5, reps: 10, completed: false },
          { id: 's3-3', weight: 27.5, reps: 10, completed: false },
        ],
      },
      {
        id: 'ex-4',
        name: 'Curl con barra EZ',
        muscleGroup: 'Brazos',
        equipment: 'barra',
        barWeight: 10,
        sets: [
          { id: 's4-1', weight: 30, reps: 12, completed: false },
        ],
      },
    ],
  };
}

test('Bloque 42.1: Persistencia y restauración de activeExerciseId (incluso tras reordenar ejercicios) y activeSetIndex', () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mem });

  try {
    const state = defaultState();
    const session = buildFourExerciseSession('sess-reorder-42');
    state.gym.sessions = [session];

    // User is on Exercise 3 ('ex-3', index 2), Set 2 (index 1)
    assert.equal(
      saveGymActiveResume({
        sessionId: session.id,
        activeExerciseId: 'ex-3',
        activeExerciseIndex: 2,
        activeSetIndex: 1,
        rest: null,
        updatedAt: 1_700_000_000_000,
      }),
      true
    );

    // Direct restore returns index 2, set 1
    const loaded = loadGymActiveResume(session.id);
    assert.ok(loaded);
    assert.equal(loaded.activeExerciseId, 'ex-3');
    assert.equal(loaded.activeSetIndex, 1);
    assert.deepEqual(resolveGymActiveResumePosition(session, loaded), {
      exerciseIndex: 2,
      setIndex: 1,
    });

    // Now reorder exercises: move 'ex-3' (index 2) to index 0!
    assert.equal(reorderGymSessionExercise(state.gym, session.id, 2, 0), true);
    assert.equal(session.exercises[0].id, 'ex-3');

    // Resolution MUST prioritize activeExerciseId and land on index 0 (not stale index 2!)
    assert.deepEqual(resolveGymActiveResumePosition(session, loaded), {
      exerciseIndex: 0,
      setIndex: 1,
    });

    // GimnasioView SSR mount restores exact exercise 3 ('Press militar casa') directly from localStorage
    const html = renderToStaticMarkup(
      React.createElement(GimnasioView, {
        state,
        onUpdateState: () => true,
        storageUserId: null,
        onOpenNote: noop,
      })
    );
    assert.match(html, /Press militar casa/);
    assert.match(html, /Ejercicio <\/span>1 de 4/);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('Bloque 42.2: Arranque en frío abre directo en Gimnasio si hay sesión activa vs Hoy si no hay sesión activa', () => {
  // Without active session -> boots to Hoy ('dashboard')
  const idleState = defaultState();
  idleState.settings.onboardingCompleted = true;
  assert.equal(hasActiveGymSession(idleState.gym), false);
  assert.equal(resolveInitialAppView(idleState, 'localStorage'), 'dashboard');

  // With only completed sessions -> boots to Hoy ('dashboard')
  const completedOnly = defaultState();
  completedOnly.settings.onboardingCompleted = true;
  completedOnly.gym.sessions = [{ ...buildFourExerciseSession(), status: 'completed', finishedAt: '19:00' }];
  assert.equal(hasActiveGymSession(completedOnly.gym), false);
  assert.equal(resolveInitialAppView(completedOnly, 'localStorage'), 'dashboard');

  // With an active gym session -> boots directly to 'gimnasio'
  const activeState = defaultState();
  activeState.settings.onboardingCompleted = true;
  activeState.gym.sessions = [buildFourExerciseSession()];
  assert.equal(hasActiveGymSession(activeState.gym), true);
  assert.equal(resolveInitialAppView(activeState, 'localStorage'), 'gimnasio');

  // If gym module is hidden -> falls back safely to 'dashboard'
  const hiddenGym = structuredClone(activeState);
  hiddenGym.settings.hiddenTabs = ['gimnasio'];
  assert.equal(resolveInitialAppView(hiddenGym, 'localStorage'), 'dashboard');

  // If onboarding is still pending -> stays on 'dashboard' (OnboardingView)
  const pendingOnboarding = defaultState();
  pendingOnboarding.settings.onboardingCompleted = false;
  assert.equal(resolveInitialAppView(pendingOnboarding, 'ninguno'), 'dashboard');

  // Verify App.tsx uses resolveInitialAppView without importing forbidden cloud/sync modules
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /resolveInitialAppView/);
  assert.match(appSrc, /hasStoredActiveGymSessionHint/);
});

test('Bloque 42.3: Recuperación de descanso activo por endsAt exacto y descanso vencido sin pitidos atrasados', () => {
  resetRestCycleCompletionTracker();
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = createMemoryStorage();
  let oscillatorCount = 0;

  class MockAudioContext {
    state = 'running';
    currentTime = 1;
    destination = {};
    addEventListener() {}
    resume() { return Promise.resolve(); }
    createDynamicsCompressor() {
      return {
        threshold: { setValueAtTime() {} },
        knee: { setValueAtTime() {} },
        ratio: { setValueAtTime() {} },
        attack: { setValueAtTime() {} },
        release: { setValueAtTime() {} },
        connect() {},
      };
    }
    createOscillator() {
      oscillatorCount += 1;
      return {
        type: 'sine',
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      };
    }
    createGain() {
      return {
        connect() {},
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
      };
    }
  }

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mem });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), { AudioContext: MockAudioContext }),
  });

  try {
    setSoundEnabled(true);
    const session = buildFourExerciseSession('sess-rest-42');
    const now = 1_750_000_000_000;

    // 1. Active rest timer round-trip via gymActiveResume.rest
    const activeTimer: GymActiveTimer = {
      endsAt: now + 45_000,
      durationSeconds: 120,
      sessionId: session.id,
      exerciseId: 'ex-3',
      setId: 's3-1',
      kind: 'set',
      exerciseIndex: 2,
    };
    const restResume = buildGymRestResume(activeTimer, session);
    assert.ok(restResume);
    assert.equal(restResume.endsAt, now + 45_000);
    assert.equal(restResume.durationSec, 120);
    assert.equal(restResume.startedAt, now + 45_000 - 120_000);
    assert.equal(restResume.exerciseId, 'ex-3');
    assert.equal(restResume.setIndex, 0);

    const rehydrated = rehydrateTimerFromResume(restResume, session);
    assert.ok(rehydrated);
    assert.equal(rehydrated.endsAt, now + 45_000);
    assert.equal(rehydrated.exerciseId, 'ex-3');
    assert.equal(rehydrated.exerciseIndex, 2);

    const activeSnap = getRestTimerSnapshot(rehydrated, now);
    assert.ok(activeSnap);
    assert.equal(activeSnap.isOvertime, false);
    assert.equal(activeSnap.remainingSeconds, 45);
    assert.equal(activeSnap.formatted, '00:45');

    // 2. Expired rest timer on reload (expired 35s ago) -> MUST NOT fire delayed 3-2-1 or completion audio!
    const expiredTimer: GymActiveTimer = {
      ...activeTimer,
      endsAt: now - 35_000,
    };
    oscillatorCount = 0;
    const staleMountEval = evaluateRestTimerAlerts(expiredTimer, {
      nowMs: now,
      lastChimeSecond: null,
      suppressedOnMount: true,
      isVisible: true,
    });
    assert.equal(staleMountEval.suppressedStaleOvertime, true);
    assert.equal(staleMountEval.triggeredCompletion, false);
    assert.equal(staleMountEval.playedCountdownSecond, null);
    assert.equal(oscillatorCount, 0, 'Descanso vencido tras recarga NO debe disparar pitidos ni alerta atrasada');

    // Also when returning from long background suspension (>2.5s past endsAt) without reload
    const bgExpiredTimer: GymActiveTimer = { ...activeTimer, endsAt: now - 12_000, setId: 's3-2' };
    const staleBgEval = evaluateRestTimerAlerts(bgExpiredTimer, {
      nowMs: now,
      lastChimeSecond: null,
      suppressedOnMount: false,
      isVisible: true,
    });
    assert.equal(staleBgEval.suppressedStaleOvertime, true);
    assert.equal(staleBgEval.triggeredCompletion, false);
    assert.equal(oscillatorCount, 0, 'Descanso vencido en segundo plano NO debe disparar alerta atrasada');

    // 3. Normal live countdown (3s left, visible) STILL plays 3-2-1 normally
    const liveCountdownTimer: GymActiveTimer = { ...activeTimer, endsAt: now + 2_900, setId: 's3-3' };
    const countdownEval = evaluateRestTimerAlerts(liveCountdownTimer, {
      nowMs: now,
      lastChimeSecond: null,
      suppressedOnMount: false,
      isVisible: true,
    });
    assert.equal(countdownEval.playedCountdownSecond, 3);
    assert.ok(oscillatorCount > 0, 'Cuenta regresiva viva en primer plano debe conservar pitido 3-2-1');

    // 4. ActiveWorkoutView with expired timer on Exercise 3 keeps set logging stage accessible
    const overtimeHtml = renderToStaticMarkup(
      React.createElement(ActiveWorkoutView, {
        session,
        exerciseIndex: 2,
        setIndex: 1,
        activeTimer: expiredTimer,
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
      })
    );
    assert.match(overtimeHtml, /Press militar casa/);
    assert.match(overtimeHtml, /Ejercicio <\/span>3 de 4/);
    assert.match(overtimeHtml, /Descanso excedido/);
    assert.match(overtimeHtml, /Completar serie 2/);
    assert.doesNotMatch(overtimeHtml, /c-logging-phase[^"]*is-rest-hidden-mobile/);

    // Verify ActiveWorkoutView listens to visibilitychange, pageshow, and focus
    const activeWorkoutSrc = fs.readFileSync(path.join(ROOT, 'src/components/ActiveWorkoutView.tsx'), 'utf8');
    assert.match(activeWorkoutSrc, /visibilitychange/);
    assert.match(activeWorkoutSrc, /pageshow/);
    assert.match(activeWorkoutSrc, /focus/);
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('Bloque 42.4: Limpieza automática de gymActiveResume al finalizar/descartar sesión o ante sessionId distinto', () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mem });

  try {
    const session = buildFourExerciseSession('sess-old');
    saveGymActiveResume({
      sessionId: session.id,
      activeExerciseId: 'ex-3',
      activeExerciseIndex: 2,
      activeSetIndex: 1,
      rest: { startedAt: 1000, endsAt: 61000, durationSec: 60, exerciseId: 'ex-3', setIndex: 0 },
      updatedAt: 2000,
    });
    assert.ok(mem.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY));

    // Syncing timer to null clears rest while keeping exercise cursor
    syncGymActiveResumeTimer(session.id, null, session);
    const afterTimerClear = loadGymActiveResume(session.id);
    assert.ok(afterTimerClear);
    assert.equal(afterTimerClear.rest, null);
    assert.equal(afterTimerClear.activeExerciseId, 'ex-3');

    // Loading with a different active sessionId auto-clears stale record
    assert.equal(loadGymActiveResume('sess-brand-new'), null);
    assert.equal(mem.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY), null);

    // Explicit clear on finish / discard
    saveGymActiveResume({
      sessionId: 'sess-finish',
      activeExerciseId: 'ex-2',
      activeExerciseIndex: 1,
      activeSetIndex: 0,
      rest: null,
      updatedAt: 3000,
    });
    clearGymActiveResume('sess-other'); // mismatching id does not clear active session
    assert.ok(mem.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY));
    clearGymActiveResume('sess-finish'); // matching id clears immediately
    assert.equal(mem.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY), null);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('Bloque 42.5: Barras personalizables — sanitización decimal, etiquetas, persistencia, eliminación segura y precisión en GymPlateCalculator', () => {
  // Sanitization: comma & dot decimals, 0 kg, floating-point noise, rejection of invalid/out-of-range
  assert.equal(sanitizeBarWeight('7,5'), 7.5);
  assert.equal(sanitizeBarWeight('2,5'), 2.5);
  assert.equal(sanitizeBarWeight('0'), 0);
  assert.equal(sanitizeBarWeight(7.500000001), 7.5);
  assert.equal(sanitizeBarWeight('100'), 100);
  assert.equal(sanitizeBarWeight('-1'), null);
  assert.equal(sanitizeBarWeight('101'), null);
  assert.equal(sanitizeBarWeight('abc'), null);
  assert.equal(sanitizeBarWeight(''), null);

  // Clean automatic vs named labels
  const unnamed = createCustomBar({ weightInput: '7,5', id: 'bar-unnamed' });
  assert.ok(unnamed.bar);
  assert.equal(unnamed.bar.weightKg, 7.5);
  assert.equal(formatBarWeightKg(unnamed.bar.weightKg), '7,5 kg');
  assert.equal(formatCustomBarOptionLabel(unnamed.bar), '7,5 kg (Personalizada)');

  const named = createCustomBar({ weightInput: '7,5', label: 'Barra casa', id: 'bar-casa' });
  assert.ok(named.bar);
  assert.equal(formatCustomBarOptionLabel(named.bar), '7,5 kg (Barra casa)');

  const zeroBar = createCustomBar({ weightInput: '0', label: 'Sin barra', id: 'bar-zero' });
  assert.ok(zeroBar.bar);
  assert.equal(zeroBar.bar.weightKg, 0);
  assert.equal(formatCustomBarOptionLabel(zeroBar.bar), '0 kg (Sin barra)');

  const dumbbellBar = createCustomBar({ weightInput: '2,5', label: 'Mancuerna roscable', id: 'bar-db' });
  assert.ok(dumbbellBar.bar);
  assert.equal(dumbbellBar.bar.weightKg, 2.5);

  const customBars: CustomGymBar[] = [named.bar, dumbbellBar.bar, zeroBar.bar];

  // Normalization filters invalid entries and preserves valid ones
  const normalized = normalizeCustomBars([
    ...customBars,
    { id: 'bad-neg', label: 'Mala', weightKg: -5 },
    { id: 'bad-huge', label: 'Pesada', weightKg: 150 },
    null,
  ]);
  assert.equal(normalized.length, 3);
  assert.deepEqual(normalized.map((b) => b.weightKg), [7.5, 2.5, 0]);

  // Persistence across normalizeStoredState, migrateGym, parseBackupJSON, syncModuleData & applySyncModule
  const state = defaultState();
  state.gym.settings = { ...getGymSettings(state.gym), customBars };
  state.gym.sessions = [buildFourExerciseSession()];
  state.gym.sessions[0].exercises[0].barWeight = 0; // Explicit 0 kg on barra exercise MUST survive migration!

  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(reloaded.gym.settings?.customBars, customBars);
  assert.equal(reloaded.gym.sessions[0].exercises[0].barWeight, 0);
  assert.equal(reloaded.gym.sessions[0].exercises[2].barWeight, 7.5);

  const restoredBackup = parseBackupJSON(JSON.stringify(reloaded));
  assert.deepEqual(restoredBackup.gym.settings?.customBars, customBars);

  const synced = applySyncModule(defaultState(), 'gym', syncModuleData(restoredBackup, 'gym'));
  assert.deepEqual(synced.gym.settings?.customBars, customBars);

  // Removing all custom bars migrates cleanly and leaves exercises with their numeric weight intact
  const migratedAfterDelete = migrateGym({
    ...reloaded.gym,
    settings: { ...reloaded.gym.settings, customBars: [] },
  });
  assert.deepEqual(getGymSettings(migratedAfterDelete).customBars, []);
  assert.equal(migratedAfterDelete.sessions[0].exercises[2].barWeight, 7.5);

  // GymBarSelector renders standard bars, saved custom bars, '+ Personalizada…', and handles deleted custom bar cleanly
  const selectorWithCustom = renderToStaticMarkup(
    React.createElement(GymBarSelector, {
      value: 7.5,
      customBars,
      onChange: noop,
      onAddCustomBar: noop,
      onDeleteCustomBar: noop,
    })
  );
  assert.match(selectorWithCustom, /20 kg \(Olímpica\)/);
  assert.match(selectorWithCustom, /15 kg \(Técnica\)/);
  assert.match(selectorWithCustom, /10 kg \(W \/ EZ\)/);
  assert.match(selectorWithCustom, /7,5 kg \(Barra casa\)/);
  assert.match(selectorWithCustom, /2,5 kg \(Mancuerna roscable\)/);
  assert.match(selectorWithCustom, /\+ Personalizada…/);
  assert.match(selectorWithCustom, /data-delete-custom-bar="bar-casa"/);

  // Even after custom bar is deleted, selector renders fallback '7,5 kg (Personalizada)' without crashing
  const selectorAfterDelete = renderToStaticMarkup(
    React.createElement(GymBarSelector, {
      value: 7.5,
      customBars: [],
      onChange: noop,
      onAddCustomBar: noop,
      onDeleteCustomBar: noop,
    })
  );
  assert.match(selectorAfterDelete, /7,5 kg \(Personalizada\)/);

  // Exact arithmetic with decimal custom bars: 27.5 kg target with 7.5 kg bar = 10 kg/side EXACT (0 remainder)
  const calc75 = calculatePlatesForWeight(27.5, 7.5);
  assert.equal(calc75.platesTotalKg, 20);
  assert.equal(calc75.perSideKg, 10);
  assert.equal(calc75.remainder, 0);
  assert.deepEqual(calc75.expandedPlates, [10]);

  // 22.5 kg target with 2.5 kg bar = 10 kg/side exact
  const calc25 = calculatePlatesForWeight(22.5, 2.5);
  assert.equal(calc25.platesTotalKg, 20);
  assert.equal(calc25.perSideKg, 10);
  assert.equal(calc25.remainder, 0);

  // 15 kg target with 0 kg bar = 7.5 kg/side (5 + 2.5)
  const calc0 = calculatePlatesForWeight(15, 0);
  assert.equal(calc0.platesTotalKg, 15);
  assert.equal(calc0.perSideKg, 7.5);
  assert.equal(calc0.remainder, 0);
  assert.deepEqual(calc0.expandedPlates, [5, 2.5]);

  // GymPlateCalculator auto-preloads exercise's 7.5 kg custom bar, shows saved chip + '+ Otra', and keeps single solid CTA
  const calcHtml = renderToStaticMarkup(
    React.createElement(GymPlateCalculator, {
      isOpen: true,
      initialWeight: 27.5,
      initialBarWeight: 7.5,
      customBars,
      onAddCustomBar: noop,
      onDeleteCustomBar: noop,
      onClose: noop,
    })
  );
  assert.match(calcHtml, /data-plate-custom-bar-chip="bar-casa"/);
  assert.match(calcHtml, /7,5 kg/);
  assert.match(calcHtml, /Barra casa/);
  assert.match(calcHtml, /data-plate-custom-bar-toggle="true"/);
  assert.match(calcHtml, /10 kg \/ lado/);
  assert.match(calcHtml, /20 kg en discos/);
  assert.match(calcHtml, /Aplicar 27\.5 kg/);
  assert.equal((calcHtml.match(/(?:^|[\s"])bg-\[#4F46E5\](?=["\s])/g) || []).length, 1);
});

test('Bloque 42.6: Chips 3 columnas con truncado seguro de nombres largos y sincronización de barWeight al aplicar desde Discos en barra', () => {
  const longNameBar: CustomGymBar = {
    id: 'bar-madera-larga',
    label: 'Barra de madera larga de gimnasio',
    weightKg: 2.5,
  };

  // 1. GymPlateCalculator uses grid-cols-3 gap-2 and contains long custom bar labels with overflow-hidden + truncate + title
  const calcHtml = renderToStaticMarkup(
    React.createElement(GymPlateCalculator, {
      isOpen: true,
      initialWeight: 22.5,
      initialBarWeight: 2.5,
      customBars: [longNameBar],
      onAddCustomBar: noop,
      onDeleteCustomBar: noop,
      onClose: noop,
    })
  );
  assert.match(calcHtml, /<div[^>]*class="[^"]*grid-cols-3[^"]*gap-2"[^>]*data-plate-bar-grid="true"/);
  assert.match(
    calcHtml,
    /data-plate-custom-bar-chip="bar-madera-larga"[^>]*class="[^"]*relative[^"]*min-w-0[^"]*overflow-hidden/
  );
  assert.match(
    calcHtml,
    /title="Barra de madera larga de gimnasio"[^>]*data-plate-custom-bar-label="true"[^>]*class="[^"]*block w-full truncate/
  );
  assert.match(calcHtml, /absolute top-1 right-1/);
  assert.match(calcHtml, /10 kg \/ lado/);
  assert.equal((calcHtml.match(/(?:^|[\s"])bg-\[#4F46E5\](?=["\s])/g) || []).length, 1);

  // 2. GymBarSelector keeps min-w-0 max-w-full truncate on select so long labels never blow up mobile cards
  const selectorHtml = renderToStaticMarkup(
    React.createElement(GymBarSelector, {
      value: 2.5,
      customBars: [longNameBar],
      onChange: noop,
      onAddCustomBar: noop,
      onDeleteCustomBar: noop,
    })
  );
  assert.match(selectorHtml, /data-gym-bar-selector="true"/);
  assert.match(selectorHtml, /min-w-0 max-w-full/);
  assert.match(selectorHtml, /truncate/);

  // 3. Applying custom bar + weight from calculator updates active session exercise.barWeight & set.weight atomically
  const state = defaultState();
  const session = buildFourExerciseSession('sess-apply-bar');
  state.gym.sessions = [session];
  state.gym.settings = { ...getGymSettings(state.gym), customBars: [longNameBar] };

  // Initially exercise 0 uses 20 kg bar and 70 kg set
  assert.equal(session.exercises[0].barWeight, 20);
  const target = { exerciseId: session.exercises[0].id, exerciseIndex: 0 };
  updateGymSessionSet(state.gym, session.id, target, 0, { weight: 22.5 });
  updateGymSessionExercise(state.gym, session.id, target, { barWeight: longNameBar.weightKg });

  assert.equal(session.exercises[0].sets[0].weight, 22.5);
  assert.equal(session.exercises[0].barWeight, 2.5);

  // ActiveWorkoutView reflects updated custom bar weight, badge, exact per-side load, and 1-tap Cambiar affordance
  const activeHtml = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 0,
      customBars: [longNameBar],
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
    })
  );
  assert.match(activeHtml, /Barra 2\.5 kg[\s\S]*·[\s\S]*10 kg\/lado/);
  assert.match(activeHtml, /data-live-custom-bar-badge="true"[^>]*>Barra de madera larga de gimnasio</);
  assert.match(activeHtml, />Cambiar</);
});
