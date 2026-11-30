import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActiveWorkoutView } from '../components/ActiveWorkoutView';
import type { GymSession, ExerciseEquipment } from '../types';
import { resolveNextRestTimer, finishGymSession, updateGymSessionSet } from './gymFlows';
import { defaultState } from './storage';

function createMockSession(overrides?: Partial<GymSession>): GymSession {
  return {
    id: 'test-session-1',
    date: '2026-10-20',
    weekLabel: 'Fuerza A',
    status: 'active',
    startedAt: '18:00',
    exercises: [
      {
        id: 'ex-bench',
        name: 'Press de banca plano',
        muscleGroup: 'Pecho',
        equipment: 'barra',
        barWeight: 20,
        sets: [
          { id: 'set-1', weight: 80, reps: 8, completed: false },
          { id: 'set-2', weight: 82.5, reps: 8, completed: false },
          { id: 'set-3', weight: 85, reps: 6, completed: false },
        ],
      },
      {
        id: 'ex-incline',
        name: 'Press inclinado con mancuernas',
        muscleGroup: 'Pecho',
        equipment: 'mancuerna',
        barWeight: 0,
        sets: [
          { id: 'set-inc-1', weight: 28, reps: 10, completed: false },
          { id: 'set-inc-2', weight: 28, reps: 10, completed: false },
        ],
      },
    ],
    ...overrides,
  };
}

const noop = () => undefined;

test('Cockpit 1: Completar una serie y comenzar el descanso muestra cronómetro y anticipación del próximo esfuerzo', () => {
  const session = createMockSession();
  // Set 1 completed
  session.exercises[0].sets[0].completed = true;

  const activeTimer = {
    endsAt: Date.now() + 90000,
    durationSeconds: 90,
    kind: 'set' as const,
    exerciseIndex: 0,
    setId: 'set-1',
  };

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 1, // Ready for set 2
      activeTimer,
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

  assert.match(html, /c-stage-card c-rest-phase/);
  assert.match(html, /Descanso entre series/);
  assert.match(html, /01:30/); // 90s formatted
  assert.match(html, /Próximo esfuerzo/);
  assert.match(html, /82\.5 kg × 8 reps/); // Target for set 2
  assert.match(html, /Saltar descanso/);
  assert.match(html, /Revisar o corregir Serie 1 \(80 kg × 8\)/);
});

test('Cockpit 2: Navegar entre ejercicios durante un descanso mantiene el cronómetro atado al ejercicio real en reposo', () => {
  const session = createMockSession();
  session.exercises[0].sets[0].completed = true;

  // Active timer belongs to exercise 0 (Press de banca)
  const activeTimer = {
    endsAt: Date.now() + 60000,
    durationSeconds: 60,
    kind: 'set' as const,
    exerciseIndex: 0,
    setId: 'set-1',
  };

  // User is viewing exercise 1 (Press inclinado con mancuernas)
  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 1, // Viewing exercise 1
      setIndex: 0,
      activeTimer,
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

  // In exercise 1, shows exercise 1 logging controls with notice of exercise 0 resting
  assert.match(html, /Press inclinado con mancuernas/);
  assert.match(html, /Descanso de Press de banca plano/);
  assert.match(html, /Ver descanso/);
  assert.match(html, /c-stage-card c-logging-phase/); // Shows logging for exercise 1
});

test('Cockpit 3: Llegada del temporizador a cero no auto-completa ni modifica series pendientes', () => {
  const session = createMockSession();
  session.exercises[0].sets[0].completed = true;

  // Timer ended (endsAt in the past)
  const activeTimer = {
    endsAt: Date.now() - 5000,
    durationSeconds: 60,
    kind: 'set' as const,
    exerciseIndex: 0,
    setId: 'set-1',
  };

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 1, // Points to set 2 (pending)
      activeTimer,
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

  // Time expiry transitions to positive overtime (+MM:SS) without auto-completing
  // pending sets, keeping set completion directly accessible on desktop and mobile.
  assert.match(html, /c-stage-card c-rest-phase/);
  assert.match(html, /Descanso excedido/);
  assert.match(html.replace(/<[^>]+>/g, ''), /\+00:0[456]/);
  assert.match(html, /Descartar aviso/);
  assert.match(html, /Completar serie 2/);
  assert.doesNotMatch(html, /c-logging-phase[^"]*is-rest-hidden-mobile/);
  assert.equal(session.exercises[0].sets[1].completed, false);
  assert.doesNotMatch(html, /Serie 2 completada · Tocar para desmarcar/);
});

test('Cockpit 4: Continuación hacia la siguiente serie presenta valores listos para registrar', () => {
  const session = createMockSession();
  session.exercises[0].sets[0].completed = true;

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 1, // Set 2
      activeTimer: null,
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

  assert.match(html, /value="82\.5"/);
  assert.match(html, /value="8"/);
  assert.match(html.replace(/<[^>]+>/g, ''), /Completar serie 2 · 82\.5 kg × 8/);
});

test('Cockpit 5: Corrección y desmarcado sin duplicaciones en la semántica del store', () => {
  const state = defaultState();
  const session = createMockSession();
  state.gym.sessions = [session];

  // 1. Mark completed by ID
  const r1 = updateGymSessionSet(state.gym, session.id, 'ex-bench', 0, { completed: true });
  assert.equal(r1.updated, true);
  assert.equal(session.exercises[0].sets[0].completed, true);
  assert.equal(session.exercises[0].sets.length, 3); // No duplicates

  // 2. Edit weight
  const r2 = updateGymSessionSet(state.gym, session.id, 'ex-bench', 0, { weight: 85 });
  assert.equal(r2.updated, true);
  assert.equal(session.exercises[0].sets[0].weight, 85);
  assert.equal(session.exercises[0].sets.length, 3);

  // 3. Toggle back to false
  const r3 = updateGymSessionSet(state.gym, session.id, 'ex-bench', 0, { completed: false });
  assert.equal(r3.updated, true);
  assert.equal(session.exercises[0].sets[0].completed, false);
  assert.equal(session.exercises[0].sets.length, 3);
});

test('Cockpit 6: Última serie del último ejercicio y cierre real a través de finishGymSession', () => {
  const session = createMockSession();
  // Mark all sets completed
  for (const ex of session.exercises) {
    for (const s of ex.sets) {
      s.completed = true;
    }
  }

  const state = defaultState();
  state.gym.sessions = [session];

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 1,
      setIndex: 1,
      activeTimer: null,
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

  assert.match(html, /Finalizar sesión/);

  // Test real finish GymSession logic
  const result = finishGymSession(state.gym, session.id, { finishedAt: '19:00' });
  assert.equal(result.status, 'completed');
  assert.equal(session.status, 'completed');
  assert.equal(session.finishedAt, '19:00');
});

test('Cockpit 7: Ausencia de referencia no atribuye una primera sesión', () => {
  const session = createMockSession();

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 0,
      previousSet: null,
      previousSessionBest: null,
      previousGhostSets: null,
      activeTimer: null,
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

  assert.match(html, /Sin referencia para esta serie/);
  assert.doesNotMatch(html, /undefined/);
  assert.doesNotMatch(html, /NaN/);
});

test('Cockpit 8: Aproximaciones frente a series efectivas reflejan distinción visual', () => {
  const session = createMockSession();
  session.exercises[0].sets[0].type = 'warmup';

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 0,
      activeTimer: null,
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

  assert.match(html, /Aproximación/);
  assert.match(html, /Aprox\./); // Readable label for warmup
});

test('Cockpit 9: Diferentes tipos de equipamiento presentan tira viva de discos solo en barra y ocultan la tira en otros equipos', () => {
  const equipments: Array<{ eq: ExerciseEquipment; weight: number; barWeight: number; expectPlateStrip: boolean }> = [
    { eq: 'barra', weight: 80, barWeight: 20, expectPlateStrip: true },
    { eq: 'mancuerna', weight: 24, barWeight: 0, expectPlateStrip: false },
    { eq: 'polea', weight: 45, barWeight: 0, expectPlateStrip: false },
    { eq: 'maquina', weight: 70, barWeight: 0, expectPlateStrip: false },
    { eq: 'corporal', weight: 10, barWeight: 0, expectPlateStrip: false },
  ];

  for (const item of equipments) {
    const session: GymSession = {
      id: 'eq-session',
      date: '2026-10-20',
      status: 'active',
      exercises: [
        {
          id: 'eq-ex',
          name: 'Ejercicio prueba',
          equipment: item.eq,
          barWeight: item.barWeight,
          sets: [{ id: 's1', weight: item.weight, reps: 10, completed: false }],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(ActiveWorkoutView, {
        session,
        exerciseIndex: 0,
        setIndex: 0,
        activeTimer: null,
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

    if (item.expectPlateStrip) {
      assert.match(html, /data-live-plate-strip="true"/);
      assert.match(html, /Barra 20 kg[\s\S]*·[\s\S]*30 kg\/lado/);
      assert.match(html, />25<.*>5</);
    } else {
      assert.doesNotMatch(html, /data-live-plate-strip="true"/);
    }
  }
});

test('Cockpit 10: Reanudación y persistencia del temporizador basada en timestamps', () => {
  const state = defaultState();
  const session = createMockSession();
  state.gym.sessions = [session];

  const now = 1000000;
  const timer = resolveNextRestTimer(state.gym, session.id, 'ex-bench', 0, now);
  assert.ok(timer);
  assert.equal(timer.endsAt, now + timer.durationSeconds * 1000);

  // Deriving remaining at various times
  const check1 = Math.max(0, Math.ceil((timer.endsAt - (now + 30000)) / 1000));
  assert.equal(check1, timer.durationSeconds - 30);

  const check2 = Math.max(0, Math.ceil((timer.endsAt - (now + timer.durationSeconds * 1000 - 1000)) / 1000));
  assert.equal(check2, 1);

  const check3 = Math.max(0, Math.ceil((timer.endsAt - (now + timer.durationSeconds * 1000 + 5000)) / 1000));
  assert.equal(check3, 0);
});

test('Cockpit 11: Navegación por teclado, conservación del foco y semántica de controles', () => {
  const session = createMockSession();

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 0,
      setIndex: 0,
      activeTimer: null,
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

  // Check inputs have proper keyboard attributes
  assert.match(html, /<input[^>]*aria-label="Peso en kilogramos"[^>]*type="number"[^>]*inputMode="decimal"/i);
  assert.match(html, /<input[^>]*aria-label="Repeticiones"[^>]*type="number"[^>]*inputMode="numeric"/i);

  // Check touch target classes on all interactive elements
  const controls = html.match(/<(?:button|input|select|summary)\b[^>]*>/g) || [];
  assert.ok(controls.length > 5);
  for (const control of controls) {
    assert.match(control, /class="[^"]*(?:h-11|min-h-11|min-h-\[44px\]|h-12|min-h-12|min-h-\[50px\]|min-h-14)[^"]*"/);
  }
});

test('Cockpit 12: Saltear ejercicio 3 y completar el 4 muestra anticipación hacia el 3 pendiente y distingue completados vs pendientes en la lista', () => {
  const session: GymSession = {
    id: 'free-order-cockpit',
    date: '2026-11-19',
    weekLabel: 'Torso-Pierna',
    status: 'active',
    startedAt: '18:00',
    exercises: [
      { id: 'e1', name: 'Press banca', muscleGroup: 'Pecho', sets: [{ id: 's1', weight: 80, reps: 8, completed: true }] },
      { id: 'e2', name: 'Remo con barra', muscleGroup: 'Espalda', sets: [{ id: 's2', weight: 70, reps: 10, completed: true }] },
      { id: 'e3', name: 'Prensa de piernas', muscleGroup: 'Piernas', sets: [{ id: 's3', weight: 160, reps: 12, completed: false }] },
      { id: 'e4', name: 'Curl bíceps', muscleGroup: 'Brazos', sets: [{ id: 's4', weight: 15, reps: 12, completed: true }] },
    ],
  };

  const activeTimer = {
    endsAt: Date.now() + 120000,
    durationSeconds: 120,
    kind: 'exercise' as const,
    exerciseIndex: 3,
    targetExerciseIndex: 2,
    setId: 's4',
  };

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 3,
      setIndex: 0,
      activeTimer,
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

  // Rest card points circularly to exercise 3 (Prensa de piernas) and never offers auto-finish CTA
  assert.match(html, /Siguiente ejercicio: Prensa de piernas/);
  assert.match(html, /Pasar al siguiente ejercicio →/);
  assert.doesNotMatch(html, /Finalizar sesión →/);
  assert.doesNotMatch(html, /data-workout-all-completed/);

  // Summary highlights pending exercise and exercise list distinguishes completed vs pending without redundant Pendiente badge
  assert.match(html, /Después: Prensa de piernas/);
  assert.match(html, /Lista de ejercicios \(3\/4 completados\)/);
  assert.match(html, /data-exercise-status="completed"/);
  assert.match(html, /data-exercise-status="pending"/);
  assert.match(html, />Listo</);
  assert.doesNotMatch(html, />Pendiente</);
});

test('Cockpit 13: Al completar el 100% de las series la sesión sigue abierta con controles para agregar series/ejercicios y botón destacado de Finalizar entrenamiento', () => {
  const session = createMockSession();
  for (const ex of session.exercises) {
    for (const s of ex.sets) {
      s.completed = true;
    }
  }

  const html = renderToStaticMarkup(
    React.createElement(ActiveWorkoutView, {
      session,
      exerciseIndex: 1,
      setIndex: 1,
      activeTimer: null,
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

  assert.match(html, /data-workout-all-completed/);
  assert.match(html, /Todas las series completadas \(5\/5\)/);
  assert.match(html, /Finalizar entrenamiento/);
  // Un único botón verde de cierre (sin botón verde competidor "Finalizar" en el resumen)
  assert.doesNotMatch(html, /bg-emerald-600[^>]*>Finalizar<\/button>/);
  // Controls to add extra sets and exercises remain available
  assert.match(html, /aria-label="Agregar serie"/);
  assert.match(html, /Agregar ejercicio a la sesión/);
});
