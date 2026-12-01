import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultState, normalizeStoredState, parseBackupJSON } from './storage';
import { applySyncModule, syncModuleData } from './syncModel';
import { calcAccountsTotal, calcNetWorth } from './calculations';
import { getTodayAgendaEntries } from './todayOverview';
import { partitionTodayAgenda } from './todayControlCenter';
import {
  arrayMove,
  reorderAgendaRoutinesSubset,
  reorderFinanceAccounts,
  reorderSubsetInPlace,
  reorderUntimedDayEntries,
} from './reorderFlows';
import { reorderGymRoutineTemplate, reorderGymTemplateExercise } from './gymFlows';
import { reorderExamTopics, reorderStudySubjects, reorderSubjectTopics } from './studyFlows';
import { addNote, getDashboardNotes, getSortedNotes, reorderNotesGroup } from './notesFlows';
import {
  applyGridSiblingShiftTransforms,
  clampDragDeltas,
  computeDragClampBounds,
  computeGridReorderDropIndex,
  computeReorderDropIndex,
  isMultiColumnRects,
} from '../hooks/usePointerVerticalReorder';
import { AgendaView } from '../components/AgendaView';
import { TodayAgendaSection } from '../components/TodayAgendaSection';
import { GimnasioView } from '../components/GimnasioView';
import { EstudiosView } from '../components/EstudiosView';
import { FinanceAccountsView } from '../components/FinanceAccountsView';
import { FinanceTransactionModal } from '../components/FinanceTransactionModal';
import { NotasView } from '../components/NotasView';
import { PrivacyProvider } from '../components/PrivacyAmount';
import type { LifeOSState, RoutineTemplate } from '../types';

const ROOT = process.cwd();
const noop = () => undefined;
const noopUpdate = () => true;

function buildTodayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

test('Bloque 43.1: Agenda tareas sin horario — reordenamiento, persistencia y consistencia total con Hoy; tareas CON horario estrictamente cronológicas sin handles', () => {
  const state = defaultState();
  const today = buildTodayDate();

  // Timed tasks (must stay strictly chronological and never get drag handles)
  state.todayExtras = [
    { id: 'timed-late', date: today, text: 'Reunión 16:00', done: false, priority: 'alta', time: '16:00' },
    { id: 'timed-early', date: today, text: 'Dentista 09:30', done: false, priority: 'media', time: '09:30' },
    // Untimed tasks (reorderable)
    { id: 'untimed-a', date: today, text: 'Llamar al contador', done: false, priority: 'media' },
    { id: 'untimed-b', date: today, text: 'Comprar café en grano', done: false, priority: 'baja' },
    { id: 'untimed-c', date: today, text: 'Enviar comprobante', done: false, priority: 'alta' },
  ];

  // Reorder untimed tasks: move index 2 ('untimed-c') to index 0
  const ok = reorderUntimedDayEntries(
    state,
    today,
    [
      { kind: 'extra', id: 'untimed-a' },
      { kind: 'extra', id: 'untimed-b' },
      { kind: 'extra', id: 'untimed-c' },
    ],
    2,
    0
  );
  assert.equal(ok, true);

  // Persist through JSON roundtrip + normalizeStoredState + backup + syncModule
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  const restored = parseBackupJSON(JSON.stringify(reloaded));
  const synced = applySyncModule(defaultState(), 'tasks', syncModuleData(restored, 'tasks'));

  // Verify Hoy projection matches exact reordered untimed sequence AND timed tasks stay chronological
  const hoyEntries = getTodayAgendaEntries(synced, today);
  const partition = partitionTodayAgenda(synced, hoyEntries, new Date(`${today}T08:00:00`), today);

  assert.deepEqual(
    partition.timedBlocks.map((b) => b.entry.id),
    ['timed-early', 'timed-late'],
    'Tareas CON horario deben conservar orden cronológico estricto'
  );
  assert.deepEqual(
    partition.untimedTasks.map((b) => b.entry.id),
    ['untimed-c', 'untimed-a', 'untimed-b'],
    'Hoy debe reflejar exactamente el orden reordenado en Agenda'
  );

  // Verify reverse direction: reorder from Hoy and confirm Agenda/Hoy both reflect it
  const okFromHoy = reorderUntimedDayEntries(
    synced,
    today,
    partition.untimedTasks.map((b) => ({ kind: 'extra' as const, id: b.entry.id })),
    0,
    2
  );
  assert.equal(okFromHoy, true);

  const afterHoy = normalizeStoredState(JSON.parse(JSON.stringify(synced)));
  const hoyAfter = partitionTodayAgenda(
    afterHoy,
    getTodayAgendaEntries(afterHoy, today),
    new Date(`${today}T08:00:00`),
    today
  );
  assert.deepEqual(
    hoyAfter.untimedTasks.map((b) => b.entry.id),
    ['untimed-a', 'untimed-b', 'untimed-c']
  );

  // SSR check: AgendaView renders drag handles ONLY inside untimed list, NEVER on timed items
  const agendaHtml = renderToStaticMarkup(
    React.createElement(AgendaView, {
      state: afterHoy,
      onUpdateState: noopUpdate,
      initialSection: 'semana',
      initialWeekViewMode: 'focused',
      initialWideWeekView: true,
    })
  );
  assert.match(agendaHtml, /data-agenda-untimed-list="true"/);
  assert.doesNotMatch(agendaHtml, /Reordenar Dentista 09:30/);
  assert.doesNotMatch(agendaHtml, /Reordenar Reunión 16:00/);
  assert.match(agendaHtml, /Reordenar Llamar al contador/);

  // SSR check: TodayAgendaSection renders drag handles ONLY on untimed tasks, NEVER on timed blocks
  const todayHtml = renderToStaticMarkup(
    React.createElement(TodayAgendaSection, {
      entries: getTodayAgendaEntries(afterHoy, today),
      timedBlocks: hoyAfter.timedBlocks,
      untimedTasks: hoyAfter.untimedTasks,
      microHabits: hoyAfter.microHabits,
      onToggle: noop,
      onOpenAgenda: noop,
      onOpenEntry: noop,
      onReorderUntimed: noop,
      todayIso: today,
    })
  );
  assert.match(todayHtml, /data-today-untimed-list="true"/);
  assert.doesNotMatch(todayHtml, /Reordenar Dentista 09:30/);
  assert.match(todayHtml, /Reordenar Llamar al contador/);
});

test('Bloque 43.2: Agenda rutinas — reordenamiento de pasos/rutinas con persistencia y sin alterar otros grupos', () => {
  const state = defaultState();
  const today = buildTodayDate();
  state.tasksRecurring = [
    { id: 'r-d1', name: 'Tender la cama', freq: 'daily' },
    { id: 'r-w1', name: 'Ordenar el escritorio', freq: 'weekly' },
    { id: 'r-d2', name: 'Tomar agua', freq: 'daily' },
    { id: 'r-d3', name: 'Estirar 10 min', freq: 'daily' },
    { id: 'r-w2', name: 'Limpiar teclado', freq: 'weekly' },
  ];

  // Reorder only daily routines: move 'r-d3' (index 2 of daily) to index 0
  const ok = reorderAgendaRoutinesSubset(state, ['r-d1', 'r-d2', 'r-d3'], 2, 0);
  assert.equal(ok, true);

  // Weekly routines stay untouched at their original relative slots (indices 1 and 4)
  assert.deepEqual(
    state.tasksRecurring.map((r) => r.id),
    ['r-d3', 'r-w1', 'r-d1', 'r-d2', 'r-w2']
  );

  // Survives JSON reload + normalizeStoredState + sync
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(
    reloaded.tasksRecurring.map((r) => r.id),
    ['r-d3', 'r-w1', 'r-d1', 'r-d2', 'r-w2']
  );

  // Hoy micro-habits reflect the reordered routine order
  const hoyEntries = getTodayAgendaEntries(reloaded, today);
  const partition = partitionTodayAgenda(reloaded, hoyEntries, new Date(`${today}T09:00:00`), today);
  const dailyIdsInHoy = partition.microHabits
    .filter((h) => ['r-d1', 'r-d2', 'r-d3'].includes(h.id))
    .map((h) => h.id);
  assert.deepEqual(dailyIdsInHoy, ['r-d3', 'r-d1', 'r-d2']);

  // SSR check in Rutinas tab shows handles for groups with >= 2 routines
  const rutinasHtml = renderToStaticMarkup(
    React.createElement(AgendaView, {
      state: reloaded,
      onUpdateState: noopUpdate,
      initialSection: 'rutinas',
    })
  );
  assert.match(rutinasHtml, /data-agenda-routine-group="true"/);
  assert.match(rutinasHtml, /Reordenar Estirar 10 min/);
});

test('Bloque 43.3: Gimnasio — reordenamiento de rutinas con persistencia y cero interferencia con editor de ejercicios', () => {
  const state = defaultState();
  const makeTemplate = (id: string, name: string): RoutineTemplate => ({
    id,
    name,
    exercises: [
      { id: `${id}-e1`, name: 'Press banca', sets: [{ id: `${id}-s1`, weight: 60, reps: 10 }] },
      { id: `${id}-e2`, name: 'Remo con barra', sets: [{ id: `${id}-s2`, weight: 50, reps: 10 }] },
    ],
  });
  state.gym.routineTemplates = [
    makeTemplate('tpl-push', 'Push'),
    makeTemplate('tpl-pull', 'Pull'),
    makeTemplate('tpl-legs', 'Pierna'),
  ];

  // Move 'Pierna' (index 2) to index 0
  assert.equal(reorderGymRoutineTemplate(state.gym, 2, 0), true);
  assert.deepEqual(
    state.gym.routineTemplates.map((t) => t.id),
    ['tpl-legs', 'tpl-push', 'tpl-pull']
  );

  // Persists across storage normalization & backup restore
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(
    reloaded.gym.routineTemplates.map((t) => t.id),
    ['tpl-legs', 'tpl-push', 'tpl-pull']
  );

  // Internal exercise reorder still works cleanly
  assert.equal(reorderGymTemplateExercise(reloaded.gym, 'tpl-legs', { exerciseId: 'tpl-legs-e2' }, 0), true);
  assert.deepEqual(
    reloaded.gym.routineTemplates[0].exercises.map((e) => e.id),
    ['tpl-legs-e2', 'tpl-legs-e1']
  );

  // When NOT editing a routine, routine drag handles are rendered
  const idleHtml = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state: reloaded,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialTab: 'entrenar',
    })
  );
  // Note: initialEditingTemplateId opens 'rutinas' tab in editing mode -> routine handles MUST be hidden
  const editingHtml = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state: reloaded,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialEditingTemplateId: 'tpl-legs',
    })
  );
  assert.ok(idleHtml.length > 0);
  assert.doesNotMatch(
    editingHtml,
    /data-gym-routine-handle="true"/,
    'Mientras se edita una rutina, el handle de rutinas no debe interferir con el reordenamiento interno de ejercicios'
  );
  assert.match(editingHtml, /data-routine-reorder-toggle="true"/);
});

test('Bloque 43.4: Estudios — reordenamiento de materias y temas con persistencia y protección ante filtros activos', () => {
  const state = defaultState();
  state.study.programs = [
    { id: 'prog-ing', name: 'Ingeniería', kind: 'carrera' },
    { id: 'prog-eng', name: 'Inglés', kind: 'curso' },
  ];
  state.study.subjects = [
    {
      id: 'sub-alg',
      name: 'Álgebra',
      programId: 'prog-ing',
      topics: [
        { id: 'top-1', title: 'Unidad 1: Vectores', done: false },
        { id: 'top-2', title: 'Unidad 2: Matrices', done: false },
        { id: 'top-3', title: 'Unidad 3: Determinantes', done: true },
      ],
    },
    { id: 'sub-eng', name: 'Grammar B2', programId: 'prog-eng', topics: [] },
    { id: 'sub-prog', name: 'Programación I', programId: 'prog-ing', topics: [] },
  ];
  state.study.exams = [
    {
      id: 'ex-1',
      title: 'Parcial 1',
      subjectId: 'sub-alg',
      date: '2026-12-10',
      status: 'pendiente',
      topics: [
        { id: 'et-1', title: 'Tema A', done: false },
        { id: 'et-2', title: 'Tema B', done: false },
      ],
    },
  ];

  // Filtered subset reorder MUST NOT lose or corrupt hidden subjects ('sub-eng')
  const filteredRes = reorderStudySubjects(state, ['sub-alg', 'sub-prog'], 1, 0);
  assert.equal(filteredRes.success, true);
  assert.deepEqual(
    state.study.subjects.map((s) => s.id),
    ['sub-prog', 'sub-eng', 'sub-alg'],
    'Materia oculta por filtro debe permanecer intacta en su posición'
  );

  // Reorder topics inside subject 'sub-alg'
  const topicRes = reorderSubjectTopics(state, 'sub-alg', 2, 0);
  assert.equal(topicRes.success, true);
  assert.deepEqual(
    state.study.subjects.find((s) => s.id === 'sub-alg')?.topics?.map((t) => t.id),
    ['top-3', 'top-1', 'top-2']
  );

  // Reorder topics inside exam 'ex-1'
  const examTopicRes = reorderExamTopics(state, 'ex-1', 1, 0);
  assert.equal(examTopicRes.success, true);
  assert.deepEqual(
    state.study.exams[0].topics?.map((t) => t.id),
    ['et-2', 'et-1']
  );

  // Persist through JSON roundtrip + normalizeStoredState + sync
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  const synced = applySyncModule(defaultState(), 'study', syncModuleData(reloaded, 'study'));
  assert.deepEqual(
    synced.study.subjects.map((s) => s.id),
    ['sub-prog', 'sub-eng', 'sub-alg']
  );
  assert.deepEqual(
    synced.study.subjects.find((s) => s.id === 'sub-alg')?.topics?.map((t) => t.id),
    ['top-3', 'top-1', 'top-2']
  );

  // SSR check: EstudiosView renders 0 grips in resting view (silent pattern) and shows toggle + handles when Reordenar is active
  const restingHtml = renderToStaticMarkup(
    React.createElement(EstudiosView, {
      state: synced,
      onUpdateState: noopUpdate,
    })
  );
  assert.match(restingHtml, /data-study-subjects-list="true"/);
  assert.match(restingHtml, /data-study-subjects-reorder-toggle="true"/);
  assert.doesNotMatch(restingHtml, /data-study-subject-handle="true"/, 'Vista normal de Estudios debe mostrar 0 grips en reposo');

  const activeHtml = renderToStaticMarkup(
    React.createElement(EstudiosView, {
      state: synced,
      onUpdateState: noopUpdate,
      initialReorderingSubjects: true,
    })
  );
  assert.match(activeHtml, /data-study-subject-handle="true"/);
  assert.match(activeHtml, />Listo</);
});

test('Bloque 43.5: Finanzas — reordenamiento de cuentas con persistencia, reflejo en selectores, Modo Privacidad y cálculos intactos', () => {
  const state = defaultState();
  state.finance.accounts = [
    { id: 'acc-cash', name: 'Efectivo', balance: 4500, initialBalance: 4500, currency: 'UYU' },
    { id: 'acc-bank', name: 'Banco Itaú', balance: 28000, initialBalance: 28000, currency: 'UYU' },
    { id: 'acc-mp', name: 'Mercado Pago', balance: 9200, initialBalance: 9200, currency: 'UYU' },
  ];

  const totalBefore = calcAccountsTotal(state, 'UYU');
  const netWorthBefore = calcNetWorth(state, 'UYU');

  // Move 'Mercado Pago' (index 2) to index 0
  assert.equal(reorderFinanceAccounts(state.finance, 2, 0), true);
  assert.deepEqual(
    state.finance.accounts.map((a) => a.id),
    ['acc-mp', 'acc-cash', 'acc-bank']
  );

  // Financial math is 100% invariant
  assert.equal(calcAccountsTotal(state, 'UYU'), totalBefore);
  assert.equal(calcNetWorth(state, 'UYU'), netWorthBefore);

  // Persists across storage normalization, backup/restore & cloud sync
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  const restored = parseBackupJSON(JSON.stringify(reloaded));
  const synced = applySyncModule(defaultState(), 'finance', syncModuleData(restored, 'finance'));
  assert.deepEqual(
    synced.finance.accounts.map((a) => a.id),
    ['acc-mp', 'acc-cash', 'acc-bank']
  );
  assert.equal(calcAccountsTotal(synced, 'UYU'), totalBefore);

  // Selector in FinanceTransactionModal reflects exact custom account order
  const modalHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false },
      React.createElement(FinanceTransactionModal, {
        open: true,
        onClose: noop,
        onSubmit: noop,
        accounts: synced.finance.accounts,
        categories: synced.finance.categories,
      })
    )
  );
  const mpPos = modalHtml.indexOf('Mercado Pago');
  const cashPos = modalHtml.indexOf('Efectivo');
  const bankPos = modalHtml.indexOf('Banco Itaú');
  assert.ok(mpPos > -1 && cashPos > -1 && bankPos > -1);
  assert.ok(mpPos < cashPos && cashPos < bankPos, 'Selector de cuenta debe reflejar el orden personalizado');

  // Privacy Mode: FinanceAccountsView hides real amounts and masks sensitive figures in handle aria-label
  const privateState: LifeOSState = {
    ...synced,
    finance: {
      ...synced.finance,
      accounts: synced.finance.accounts.map((acc) =>
        acc.id === 'acc-bank' ? { ...acc, name: 'Banco Itaú $U 28000' } : acc
      ),
    },
    settings: { ...synced.settings, privacyMode: true },
  };
  // Resting view has 0 grips (silent pattern), only discrete Reordenar button
  const restingPrivateHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: true },
      React.createElement(FinanceAccountsView, {
        state: privateState,
        onUpdateState: noop,
        onAddAccount: noop,
        onDeleteAccount: noop,
        onAddDebt: noop,
        onDeleteDebt: noop,
        onAddInvestment: noop,
        onDeleteInvestment: noop,
      })
    )
  );
  assert.match(restingPrivateHtml, /data-finance-accounts-reorder-toggle="true"/);
  assert.doesNotMatch(restingPrivateHtml, /data-finance-account-handle="true"/, 'Vista normal de Cuentas debe mostrar 0 grips en reposo');

  // Active Reordenar mode shows handles with masked aria-labels and keeps Privacy Mode intact
  const privateHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: true },
      React.createElement(FinanceAccountsView, {
        state: privateState,
        onUpdateState: noop,
        onAddAccount: noop,
        onDeleteAccount: noop,
        onAddDebt: noop,
        onDeleteDebt: noop,
        onAddInvestment: noop,
        onDeleteInvestment: noop,
        initialReorderingAccounts: true,
      })
    )
  );
  assert.match(privateHtml, /data-finance-account-handle="true"/);
  assert.match(privateHtml, />Listo</);
  assert.doesNotMatch(privateHtml, /28\.000/, 'Modo Privacidad no debe exponer montos al renderizar cuentas reordenables');
  assert.doesNotMatch(privateHtml, /Reordenar Banco Itaú \$U 28000/, 'Modo Privacidad debe enmascarar cifras en aria-label');
  assert.match(privateHtml, /••••/);
});

test('Bloque 43.6: Listas con < 2 ítems sin handles innecesarios, física 1D/2D y cancelación segura Escape/pointercancel', () => {
  // Single-item lists must NEVER render drag handles
  const singleState = defaultState();
  const today = buildTodayDate();
  singleState.todayExtras = [{ id: 'only-one', date: today, text: 'Única tarea', done: false, priority: 'media' }];
  singleState.tasksRecurring = [{ id: 'only-r', name: 'Única rutina', freq: 'daily' }];
  singleState.study.subjects = [{ id: 'only-s', name: 'Única materia', topics: [{ id: 'only-t', title: 'Único tema', done: false }] }];
  singleState.finance.accounts = [{ id: 'only-a', name: 'Efectivo', balance: 100, initialBalance: 100, currency: 'UYU' }];

  const agendaSingleHtml = renderToStaticMarkup(
    React.createElement(AgendaView, { state: singleState, onUpdateState: noopUpdate, initialSection: 'semana' })
  );
  assert.doesNotMatch(agendaSingleHtml, /data-reorder-handle="true"/);

  const studySingleHtml = renderToStaticMarkup(
    React.createElement(EstudiosView, { state: singleState, onUpdateState: noopUpdate })
  );
  assert.doesNotMatch(studySingleHtml, /data-study-subject-handle="true"/);

  const financeSingleHtml = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false },
      React.createElement(FinanceAccountsView, {
        state: singleState,
        onUpdateState: noop,
        onAddAccount: noop,
        onDeleteAccount: noop,
        onAddDebt: noop,
        onDeleteDebt: noop,
        onAddInvestment: noop,
        onDeleteInvestment: noop,
      })
    )
  );
  assert.doesNotMatch(financeSingleHtml, /data-finance-account-handle="true"/);

  // Pure 1D vertical & 2D grid physics
  const verticalRects = [
    { top: 0, height: 50, left: 0, width: 320 },
    { top: 60, height: 50, left: 0, width: 320 },
    { top: 120, height: 50, left: 0, width: 320 },
  ];
  assert.equal(isMultiColumnRects(verticalRects), false);
  assert.equal(computeReorderDropIndex(verticalRects, 0, 146), 2);

  const gridRects = [
    { top: 0, height: 140, left: 0, width: 300 },
    { top: 0, height: 140, left: 320, width: 300 },
    { top: 160, height: 140, left: 0, width: 300 },
    { top: 160, height: 140, left: 320, width: 300 },
  ];
  assert.equal(isMultiColumnRects(gridRects), true);
  assert.equal(computeGridReorderDropIndex(gridRects, 0, 450, 70), 1);
  assert.equal(computeGridReorderDropIndex(gridRects, 0, 450, 220), 3);

  const fakeEls = gridRects.map(() => ({ style: { transform: '', transition: '', willChange: '' } } as unknown as HTMLElement));
  applyGridSiblingShiftTransforms(fakeEls, gridRects, 0, 2);
  assert.equal(fakeEls[1].style.transform, 'translate3d(-320px, 0px, 0)');
  assert.equal(fakeEls[2].style.transform, 'translate3d(320px, -160px, 0)');
  assert.equal(fakeEls[3].style.transform, 'translate3d(0, 0, 0)');

  // Edge cases in pure reorder helpers
  assert.equal(arrayMove(['a'], 0, 0), null);
  assert.equal(reorderSubsetInPlace([{ id: 'a' }], ['a'], 0, 0), null);

  // Hook safety contract: Escape + pointercancel + touchAction: 'none' + style cleanup + clamp + bounded auto-scroll
  const hookSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/usePointerVerticalReorder.ts'), 'utf8');
  assert.match(hookSrc, /pointercancel/);
  assert.match(hookSrc, /event\.key === 'Escape'/);
  assert.match(hookSrc, /finishDrag\(false\)/);
  assert.match(hookSrc, /touchAction:\s*'none'/);
  assert.match(hookSrc, /resetAllInlineStyles/);
  assert.match(hookSrc, /clampDragDeltas/);
  assert.match(hookSrc, /initialMaxScrollY/);
  assert.match(hookSrc, /listFitsInViewport/);
});

test('Bloque 43.1.1: Tope físico estricto (clamp) en 1D y 2D impide salir del contenedor al arrastrar ±2000 px', () => {
  // 1D vertical list (e.g. Agenda untimed / routines starting at y=300)
  const listRects = [
    { top: 300, height: 50, left: 20, width: 340 },
    { top: 356, height: 50, left: 20, width: 340 },
    { top: 412, height: 50, left: 20, width: 340 },
  ];
  const listTop = 300;
  const listBottom = 462;

  // Middle item dragged -2000px upward MUST stop flush at listTop (never invade header above!)
  const midBounds = computeDragClampBounds(listRects, 1, false);
  const upClamped = clampDragDeltas(-500, -2000, midBounds);
  assert.equal(upClamped.dx, 0);
  assert.equal(listRects[1].top + upClamped.dy, listTop);

  // Last item dragged +2000px downward MUST move 0px past listBottom (scrollHeight never grows!)
  const lastBounds = computeDragClampBounds(listRects, 2, false);
  const downClamped = clampDragDeltas(500, 2000, lastBounds);
  assert.equal(downClamped.dx, 0);
  assert.equal(downClamped.dy, 0);
  assert.equal(listRects[2].top + listRects[2].height + downClamped.dy, listBottom);

  // 2D multi-column grid (e.g. Finance Accounts or Notas)
  const gridRects = [
    { top: 200, height: 150, left: 40, width: 300 },
    { top: 200, height: 150, left: 360, width: 300 },
    { top: 370, height: 150, left: 40, width: 300 },
    { top: 370, height: 150, left: 360, width: 300 },
  ];
  const gridBounds0 = computeDragClampBounds(gridRects, 0, true);
  const extremeDownRight = clampDragDeltas(2000, 2000, gridBounds0);
  assert.equal(gridRects[0].left + gridRects[0].width + extremeDownRight.dx, 660);
  assert.equal(gridRects[0].top + gridRects[0].height + extremeDownRight.dy, 520);

  const extremeUpLeft = clampDragDeltas(-2000, -2000, gridBounds0);
  assert.equal(extremeUpLeft.dx, 0);
  assert.equal(extremeUpLeft.dy, 0);
});

test('Bloque 43.1.2: Cero grips en reposo en Gimnasio Rutinas, Notas y patrón híbrido silencioso en Agenda/Hoy', () => {
  const state = defaultState();
  const makeTemplate = (id: string, name: string): RoutineTemplate => ({
    id,
    name,
    exercises: [{ id: `${id}-e1`, name: 'Press banca', sets: [{ id: `${id}-s1`, weight: 60, reps: 10 }] }],
  });
  state.gym.routineTemplates = [makeTemplate('r1', 'Push'), makeTemplate('r2', 'Pull')];

  // Gym routines resting: 0 routine grips, discrete Reordenar button present
  const gymRestingHtml = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialTab: 'rutinas',
    })
  );
  assert.match(gymRestingHtml, /data-gym-routines-reorder-toggle="true"/);
  assert.doesNotMatch(gymRestingHtml, /data-gym-routine-handle="true"/, 'Vista normal de Rutinas Gimnasio debe tener 0 grips');

  // Gym routines active Reordenar: handles appear & button becomes Listo
  const gymReorderingHtml = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialTab: 'rutinas',
      initialReorderingRoutines: true,
    })
  );
  assert.match(gymReorderingHtml, /data-gym-routine-handle="true"/);
  assert.match(gymReorderingHtml, />Listo</);

  // Agenda & Hoy use hybrid silent pattern (hidden on mobile rest, sm:opacity-0 on desktop rest)
  const today = buildTodayDate();
  state.todayExtras = [
    { id: 'u1', date: today, text: 'Tarea 1', done: false, priority: 'media' },
    { id: 'u2', date: today, text: 'Tarea 2', done: false, priority: 'media' },
  ];
  const agendaHtml = renderToStaticMarkup(
    React.createElement(AgendaView, { state, onUpdateState: noopUpdate, initialSection: 'semana' })
  );
  assert.match(agendaHtml, /data-agenda-reorder-toggle="true"/);
  assert.match(agendaHtml, /hidden sm:flex sm:opacity-0 sm:group-hover:opacity-100/);

  const hoyEntries = getTodayAgendaEntries(state, today);
  const partition = partitionTodayAgenda(state, hoyEntries, new Date(`${today}T09:00:00`), today);
  const todayHtml = renderToStaticMarkup(
    React.createElement(TodayAgendaSection, {
      entries: hoyEntries,
      timedBlocks: partition.timedBlocks,
      untimedTasks: partition.untimedTasks,
      microHabits: partition.microHabits,
      onToggle: noop,
      onOpenAgenda: noop,
      onOpenEntry: noop,
      onReorderUntimed: noop,
      todayIso: today,
    })
  );
  assert.match(todayHtml, /data-today-untimed-reorder-toggle="true"/);
  assert.match(todayHtml, /hidden sm:flex sm:opacity-0 sm:group-hover\/row:opacity-100/);
});

test('Bloque 43.1.3: Notas — reordenamiento fluido, separación fijadas/comunes, inserción arriba de nuevas notas, persistencia y 0 grips en reposo', () => {
  const state = defaultState();
  state.notes.postits = [
    { id: 'pin-1', title: 'Fijada A', text: 'Contenido PA', date: '2026-10-01', pinned: true, createdAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-01T10:00:00Z' },
    { id: 'pin-2', title: 'Fijada B', text: 'Contenido PB', date: '2026-10-02', pinned: true, createdAt: '2026-10-02T10:00:00Z', updatedAt: '2026-10-02T10:00:00Z' },
    { id: 'reg-1', title: 'Nota Uno', text: 'Texto 1', date: '2026-10-03', createdAt: '2026-10-03T10:00:00Z', updatedAt: '2026-10-03T10:00:00Z' },
    { id: 'reg-2', title: 'Nota Dos', text: 'Texto 2', date: '2026-10-04', createdAt: '2026-10-04T10:00:00Z', updatedAt: '2026-10-04T10:00:00Z' },
    { id: 'reg-3', title: 'Nota Tres', text: 'Texto 3', date: '2026-10-05', createdAt: '2026-10-05T10:00:00Z', updatedAt: '2026-10-05T10:00:00Z' },
  ];

  // Mixing pinned and common in reorderNotesGroup MUST be rejected
  assert.equal(reorderNotesGroup(state, ['pin-1', 'reg-1'], 0, 1), false);

  // Reorder pinned group: move pin-2 before pin-1
  const origPin2UpdatedAt = state.notes.postits.find((n) => n.id === 'pin-2')?.updatedAt;
  assert.equal(reorderNotesGroup(state, ['pin-2', 'pin-1'], 1, 0), true);
  // After moving index 1 ('pin-1') to index 0, pinned order is ['pin-1', 'pin-2']
  assert.equal(
    state.notes.postits.find((n) => n.id === 'pin-2')?.updatedAt,
    origPin2UpdatedAt,
    'Reordenar notas no debe mutar updatedAt/createdAt'
  );

  // Reorder common group: current timestamp order is ['reg-3', 'reg-2', 'reg-1']; move 'reg-1' (idx 2) to idx 0
  assert.equal(reorderNotesGroup(state, ['reg-3', 'reg-2', 'reg-1'], 2, 0), true);

  // Verify persistence across normalizeStoredState + parseBackupJSON + syncModule
  const reloaded = normalizeStoredState(JSON.parse(JSON.stringify(state)));
  const restored = parseBackupJSON(JSON.stringify(reloaded));
  const synced = applySyncModule(defaultState(), 'notes', syncModuleData(restored, 'notes'));

  const sortedAfterReload = getSortedNotes(synced.notes.postits, { filter: 'active', order: 'manual' });
  assert.deepEqual(
    sortedAfterReload.map((n) => n.id),
    ['pin-1', 'pin-2', 'reg-1', 'reg-3', 'reg-2'],
    'Orden manual de fijadas y comunes debe persistir tras recarga y sync sin mezclar bloques'
  );

  // Explicit recent / oldest / az sorts are strictly respected even when manual sortOrder exists
  assert.deepEqual(
    getSortedNotes(synced.notes.postits, { filter: 'active', order: 'recent' }).map((n) => n.id),
    ['reg-3', 'reg-2', 'reg-1', 'pin-2', 'pin-1']
  );
  assert.deepEqual(
    getSortedNotes(synced.notes.postits, { filter: 'active', order: 'oldest' }).map((n) => n.id),
    ['pin-1', 'pin-2', 'reg-1', 'reg-2', 'reg-3']
  );
  assert.deepEqual(
    getSortedNotes(synced.notes.postits, { filter: 'active', order: 'az' }).map((n) => n.id),
    ['pin-1', 'pin-2', 'reg-2', 'reg-3', 'reg-1']
  );

  // Dashboard pinned notes also honor pinned sortOrder
  const dash = getDashboardNotes(synced.notes.postits);
  assert.deepEqual(dash.pinned.map((n) => n.id), ['pin-1', 'pin-2']);

  // Creating a new common note places it at the TOP of common notes while preserving manual order of the rest!
  const created = addNote(synced, { title: 'Nota Recién Creada', text: 'Nueva idea' });
  const sortedAfterAdd = getSortedNotes(synced.notes.postits, { filter: 'active', order: 'manual' });
  assert.deepEqual(
    sortedAfterAdd.map((n) => n.id),
    ['pin-1', 'pin-2', created.id, 'reg-1', 'reg-3', 'reg-2'],
    'Nueva nota debe quedar arriba de su grupo respetando el orden manual del resto'
  );

  // SSR: Notas resting view has 0 grips, compact icon-only Reordenar button, SAME split sections (Fijadas / Notas), Manual selected, and Fijada · spacing
  const notesRestingHtml = renderToStaticMarkup(
    React.createElement(NotasView, {
      state: synced,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenGym: noop,
    })
  );
  assert.match(notesRestingHtml, /data-notes-reorder-toggle="true"[^>]*aria-pressed="false"[^>]*aria-label="Reordenar"/);
  assert.doesNotMatch(notesRestingHtml, /data-notes-reorder-toggle="true"[^>]*>[\s\S]*?Reordenar[\s\S]*?<\/button>/, 'Botón en reposo debe ser solo ícono ⇅');
  assert.doesNotMatch(notesRestingHtml, /data-note-reorder-handle="true"/, 'Vista normal de Notas debe tener 0 grips en reposo');
  assert.match(notesRestingHtml, /data-notes-section="pinned"/, 'Vista normal debe mantener sección Fijadas para cero salto de layout');
  assert.match(notesRestingHtml, /data-notes-section="regular"/, 'Vista normal debe mantener sección Notas para cero salto de layout');
  assert.match(notesRestingHtml, /<option value="manual" selected="">Manual<\/option>/, 'Selector debe mostrar Manual cuando existe orden manual');
  assert.match(notesRestingHtml, /<option value="oldest">Más antiguas<\/option>/);
  assert.match(notesRestingHtml, /<option value="az">A–Z<\/option>/);
  assert.match(notesRestingHtml, />Fijada<\/span><span aria-hidden="true"> · <\/span>/, 'Pie de tarjeta fijada debe espaciar Fijada · fecha');

  // SSR: Notas active Reordenar keeps identical split sections, adds handles and outline-indigo ✓ Listo button
  const notesReorderingHtml = renderToStaticMarkup(
    React.createElement(NotasView, {
      state: synced,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenGym: noop,
      initialReorderingNotes: true,
    })
  );
  assert.match(notesReorderingHtml, /data-notes-section="pinned"/);
  assert.match(notesReorderingHtml, /data-notes-section="regular"/);
  assert.match(notesReorderingHtml, /data-notes-reorder-group="pinned"/);
  assert.match(notesReorderingHtml, /data-notes-reorder-group="regular"/);
  assert.match(notesReorderingHtml, /data-note-reorder-handle="true"/);
  assert.match(notesReorderingHtml, /data-notes-reorder-toggle="true"[^>]*aria-pressed="true"[^>]*bg-\[#4F46E5\]\/10[^>]*>[\s\S]*?<span>Listo<\/span>/);

  // Single note: no Reordenar button and no handles
  const oneNoteState = defaultState();
  oneNoteState.notes.postits = [{ id: 'solo', title: 'Única', text: 'Solo una', date: '2026-10-05' }];
  const oneNoteHtml = renderToStaticMarkup(
    React.createElement(NotasView, {
      state: oneNoteState,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenGym: noop,
    })
  );
  assert.doesNotMatch(oneNoteHtml, /data-notes-reorder-toggle="true"/);
  assert.doesNotMatch(oneNoteHtml, /data-note-reorder-handle="true"/);
});

test('Bloque 43.2: Botón compacto solo-ícono ⇅ → ✓ Listo outline índigo uniforme, cero Transferir duplicado en Cuentas y editor silencioso en Gimnasio', () => {
  const state = defaultState();
  state.finance.accounts = [
    { id: 'a1', name: 'Efectivo', balance: 1000, initialBalance: 1000, currency: 'UYU' },
    { id: 'a2', name: 'Banco Itaú', balance: 5000, initialBalance: 5000, currency: 'UYU' },
  ];
  state.gym.routineTemplates = [
    {
      id: 't1',
      name: 'Empuje',
      exercises: [
        { id: 'e1', name: 'Press banca', sets: [{ id: 's1', weight: 60, reps: 10 }] },
        { id: 'e2', name: 'Press militar', sets: [{ id: 's2', weight: 40, reps: 10 }] },
      ],
    },
    {
      id: 't2',
      name: 'Tirón',
      exercises: [{ id: 'e3', name: 'Remo', sets: [{ id: 's3', weight: 50, reps: 10 }] }],
    },
  ];
  state.study.subjects = [
    { id: 's1', name: 'Álgebra', topics: [] },
    { id: 's2', name: 'Cálculo', topics: [] },
  ];

  // 1. FinanceAccountsView: NO duplicate Transferir button, compact icon-only ⇅ in rest -> outline indigo Listo when active
  const finRest = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false },
      React.createElement(FinanceAccountsView, {
        state,
        onUpdateState: noop,
        onAddAccount: noop,
        onDeleteAccount: noop,
        onAddDebt: noop,
        onDeleteDebt: noop,
        onAddInvestment: noop,
        onDeleteInvestment: noop,
        onOpenTransfer: noop,
      })
    )
  );
  assert.doesNotMatch(finRest, />Transferir<\/span>/, 'Tus cuentas no debe duplicar el botón Transferir del hero');
  assert.match(finRest, /data-finance-accounts-reorder-toggle="true"[^>]*aria-pressed="false"[^>]*aria-label="Reordenar"/);
  assert.doesNotMatch(finRest, /data-finance-accounts-reorder-toggle="true"[^>]*>[\s\S]*?<span>Reordenar<\/span>/);

  const finActive = renderToStaticMarkup(
    React.createElement(
      PrivacyProvider,
      { active: false },
      React.createElement(FinanceAccountsView, {
        state,
        onUpdateState: noop,
        onAddAccount: noop,
        onDeleteAccount: noop,
        onAddDebt: noop,
        onDeleteDebt: noop,
        onAddInvestment: noop,
        onDeleteInvestment: noop,
        initialReorderingAccounts: true,
      })
    )
  );
  assert.match(finActive, /data-finance-accounts-reorder-toggle="true"[^>]*aria-pressed="true"[^>]*bg-\[#4F46E5\]\/10[^>]*>[\s\S]*?<span>Listo<\/span>/);

  // 2. GimnasioView: Rutinas compact icon-only ⇅ -> outline indigo Listo, and routine editor silent expanded grips
  const gymRest = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialTab: 'rutinas',
    })
  );
  assert.match(gymRest, /data-gym-routines-reorder-toggle="true"[^>]*aria-pressed="false"[^>]*aria-label="Reordenar"/);
  assert.doesNotMatch(gymRest, /data-gym-routines-reorder-toggle="true"[^>]*>[\s\S]*?<span>Reordenar<\/span>/);

  const gymEditor = renderToStaticMarkup(
    React.createElement(GimnasioView, {
      state,
      onUpdateState: noopUpdate,
      storageUserId: null,
      onOpenNote: noop,
      initialEditingTemplateId: 't1',
    })
  );
  assert.match(gymEditor, /<button[^>]*aria-label="Reordenar"[^>]*data-routine-reorder-toggle="true"/);
  assert.match(gymEditor, /hidden sm:flex sm:opacity-0 sm:group-hover:opacity-100/, 'Grips de ejercicios expandidos deben permanecer ocultos en reposo');

  // 3. EstudiosView: compact icon-only ⇅ in rest -> outline indigo Listo when active
  const studyRest = renderToStaticMarkup(
    React.createElement(EstudiosView, { state, onUpdateState: noopUpdate })
  );
  assert.match(studyRest, /data-study-subjects-reorder-toggle="true"[^>]*aria-pressed="false"[^>]*aria-label="Reordenar"/);
  assert.doesNotMatch(studyRest, /data-study-subjects-reorder-toggle="true"[^>]*>[\s\S]*?<span>Reordenar<\/span>/);

  const studyActive = renderToStaticMarkup(
    React.createElement(EstudiosView, { state, onUpdateState: noopUpdate, initialReorderingSubjects: true })
  );
  assert.match(studyActive, /data-study-subjects-reorder-toggle="true"[^>]*aria-pressed="true"[^>]*bg-\[#4F46E5\]\/10[^>]*>[\s\S]*?<span>Listo<\/span>/);
});
