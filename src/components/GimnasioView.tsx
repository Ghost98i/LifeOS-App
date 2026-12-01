import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Check, GripVertical } from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { CustomGymBar, DayKey, Exercise, ExerciseEquipment, GymActiveTimer, GymSession, GymSet, LifeOSState, MuscleGroup, RoutineAppearance } from '../types';
import { GymRestTimerBar } from './GymRestTimerBar';
import { GymActivityCalendar } from './GymActivityCalendar';
import { GymWorkoutLauncher } from './GymWorkoutLauncher';
import { GymStarterPanel } from './GymStarterPanel';
import {
  buildGymStarterTemplates,
  GYM_STARTER_PACKS,
  type GymStarterPackId,
} from '../lib/gymStarterTemplates';
import { useGymLauncher } from '../hooks/useGymLauncher';
import { usePointerVerticalReorder } from '../hooks/usePointerVerticalReorder';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock';
import { GymNoteSurface } from './GymNoteSurface';
import { GYM_NOTE_PLACEMENTS_ENABLED } from '../lib/notePlacements';
import { ActiveWorkoutView } from './ActiveWorkoutView';
import { GymBarSelector } from './GymBarSelector';
import { GymPlateCalculator } from './GymPlateCalculator';
import { PersonalRecordsCard } from './PersonalRecordsCard';
import { BodyCompositionCard } from './BodyCompositionCard';
import { BodyWeightHistoryChart, CELESTIAN_CHART_STROKE } from './BodyWeightHistoryChart';
import { WorkoutSummaryModal } from './WorkoutSummaryModal';
import { ExerciseHistoryModal } from './ExerciseHistoryModal';
import { PageHeader } from './PageHeader';
import { AppIcon } from './AppIcon';
import { CompletionCheck } from './ui/CompletionCheck';
import { GymExerciseArtwork } from './visual/GymExerciseArtwork';
import { GymIcon } from './visual/GymIcon';
import { usePrivacyMode } from './PrivacyAmount';
import { cryptoSession } from '../lib/cryptoCore';
import { fetchGymHistoryChunk, GYM_CHUNK_SIZE } from '../lib/cloudSync';
import {
  todayISO,
  DAYS,
  DAY_LABELS,
  fmtDate,
  uid,
} from '../lib/storage';
import {
  getExerciseGhostValues,
  getExerciseHistory,
  getSessionExercisePRs,
  getUnifiedGymProgressMetrics,
  calculateSessionDuration,
  NewPRRecord,
  nowTimeHHmm,
} from '../lib/gymMetrics';
import type { ExerciseMetricTarget } from '../lib/gymMetrics';
import { calcGymStreakDetails } from '../lib/calculations';
import { buildBodyMeasurementHistory } from '../lib/bodyComposition';
import { buildGymHistory } from '../lib/gymHistory';
import { buildGymSessionPresentation, formatGymSessionDateTime, getGymCalendarOverview, getPreviousSessionBestLabel } from '../lib/gymIdlePresentation';
import {
  EXERCISE_EQUIPMENT_OPTIONS,
  inferExerciseEquipment,
  inferMuscleGroup,
} from '../lib/gymMigration';
import {
  addExerciseToGymSession,
  addSetToGymSession,
  areAllSessionSetsCompleted,
  configureGymTemplateExercise,
  deleteGymSession,
  deleteGymSessionExercise,
  deleteGymSessionSet,
  deleteGymTemplateExercise,
  deleteGymTemplate,
  discardGymSession,
  doesSessionOrderDifferFromTemplate,
  findMatchingRoutineTemplateForSession,
  findNextPendingExerciseIndex,
  finishGymSession,
  getActiveGymSession,
  getEffectiveExerciseRestSeconds,
  getPerformedGymVolume,
  duplicateGymTemplate,
  getGymSettings,
  isPerformedGymSession,
  previewExerciseHistoryPropagation,
  previewNormalizeGymHistory,
  reorderGymRoutineTemplate,
  reorderGymSessionExercise,
  reorderGymTemplateExercise,
  applyGymRestTimerAdjustment,
  resolveNextRestTimer,
  resolveNextWorkoutPositionAfterSetCompletion,
  startGymSession,
  syncSessionOrderToTemplate,
  toggleGymRestTimerPause,
  updateGymTemplate,
  updateGymTemplateExercise,
  updateGymSessionExercise,
  updateGymSession,
  updateGymSessionSet,
} from '../lib/gymFlows';
import {
  createCustomBar,
  formatCustomBarOptionLabel,
  normalizeAvailablePlates,
  normalizeCustomBars,
} from '../lib/gymPlates';
import {
  buildGymRestResume,
  clearGymActiveResume,
  loadGymActiveResume,
  rehydrateTimerFromResume,
  resolveGymActiveResumePosition,
  saveGymActiveResume,
  type GymActiveResumeState,
} from '../lib/gymActiveResume';
import { GymRestSettingsModal } from './GymRestSettingsModal';
import { playSound } from '../lib/audio';
import { triggerHaptic } from '../lib/haptics';
import { showToast } from '../lib/toast';
import { requestConfirm, requestPrompt } from '../lib/confirmDialog';
import {
  getRoutineIdentity,
  ROUTINE_ICON_OPTIONS,
  ROUTINE_ICON_LABELS,
} from '../lib/gymAppearance';
import {
  GYM_EXERCISE_ICON_OPTIONS,
  type GymIconName,
} from '../lib/gymIconRegistry';
import { motionItemKey, shouldPlayCompletionMotion } from '../lib/motion';

interface GimnasioViewProps {
  state: LifeOSState;
  onUpdateState: (updater: (draft: LifeOSState) => void) => boolean;
  storageUserId: string | null;
  onOpenNote: (id: string) => void;
  initialTab?: 'entrenar' | 'rutinas' | 'historial' | 'progresion';
  initialEditingTemplateId?: string | null;
  initialReorderingRoutines?: boolean;
}

const COMMON_EXERCISE_SUGGESTIONS = [
  'Press banca plano',
  'Press banca inclinado',
  'Aperturas con mancuernas',
  'Fondos en paralelas',
  'Sentadilla trasera',
  'Prensa de piernas',
  'Peso muerto rumano',
  'Extensiones de cuádriceps',
  'Curl femoral acostado',
  'Elevación de talones',
  'Dominadas pronas',
  'Jalón al pecho',
  'Remo con barra',
  'Remo unilateral con mancuerna',
  'Press militar con barra',
  'Elevaciones laterales',
  'Face pull en polea',
  'Curl de bíceps con barra',
  'Curl martillo',
  'Extensión de tríceps en polea',
  'Press francés',
  'Plancha abdominal',
];

const RoutineIdentityMark: React.FC<{
  exercises: Exercise[];
  name?: string;
  appearance?: RoutineAppearance;
  compact?: boolean;
}> = React.memo(({ exercises, name, appearance, compact = false }) => {
  const identity = getRoutineIdentity(exercises, name, appearance);
  return (
    <div
      aria-hidden="true"
      className={`gym-routine-mark relative shrink-0 overflow-hidden rounded-2xl bg-gradient-to-br ${identity.surface} ring-1 ring-inset ring-[var(--border)] ${compact ? 'h-12 w-12' : 'h-14 w-14 sm:h-16 sm:w-16'}`}
    >
      <GymIcon icon={identity.icon} decorative className="absolute inset-0 h-full w-full p-1" />
    </div>
  );
});

export const GimnasioView: React.FC<GimnasioViewProps> = ({
  state,
  onUpdateState,
  storageUserId,
  onOpenNote,
  initialTab = 'entrenar',
  initialEditingTemplateId = null,
  initialReorderingRoutines = false,
}) => {
  const privacy = usePrivacyMode();
  const todayContext = useMemo(() => state.dailyContext?.find(c => c.date === todayISO()), [state.dailyContext]);
  const isLowEnergy = useMemo(() => {
    if (!todayContext) return false;
    return (todayContext.energy != null && todayContext.energy < 3) || (todayContext.sleepHours != null && todayContext.sleepHours < 6);
  }, [todayContext]);
  const [activeTab, setActiveTab] = useState<'entrenar' | 'rutinas' | 'historial' | 'progresion'>(
    initialEditingTemplateId ? 'rutinas' : initialTab
  );

  const [sessionDate, setSessionDate] = useState(todayISO());
  const [downloadedHistoryChunks, setDownloadedHistoryChunks] = useState<GymSession[][]>([]);
  const [isLoadingMoreHistory, setIsLoadingMoreHistory] = useState(false);
  const [hasMoreHistoryChunks, setHasMoreHistoryChunks] = useState(true);
  const [historyFetchError, setHistoryFetchError] = useState<string | null>(null);
  const [historyChunkIndex, setHistoryChunkIndex] = useState(0);
  const [sessionWeekLabel, setSessionWeekLabel] = useState('');
  const { today: launcherToday, plan: launcherPlan, select: setSessionTemplate } = useGymLauncher(state, activeTab);
  const sessionTemplate = launcherPlan.templateId;

  const [templateName, setTemplateName] = useState('');
  const [calendarHistorySessionId, setCalendarHistorySessionId] = useState<string | null>(null);
  const historyRootRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLElement>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showStarterTemplates, setShowStarterTemplates] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(initialEditingTemplateId);
  const [openAppearanceTemplateId, setOpenAppearanceTemplateId] = useState<string | null>(null);
  const [reorderingTemplateId, setReorderingTemplateId] = useState<string | null>(null);
  const [isReorderingRoutineList, setIsReorderingRoutineList] = useState(initialReorderingRoutines);
  const [openExerciseIconKey, setOpenExerciseIconKey] = useState<string | null>(null);

  // Live Workout Mobile Navigation State (restored by activeExerciseId from gymActiveResume)
  const [liveCursor, setLiveCursor] = useState<{ exerciseIndex: number; setIndex: number }>(() => {
    const active = getActiveGymSession(state.gym);
    const resume = active ? loadGymActiveResume(active.id) : null;
    return resolveGymActiveResumePosition(active, resume, state.gym.activeTimer);
  });
  const liveExIdx = liveCursor.exerciseIndex;
  const liveSetIdx = liveCursor.setIndex;
  const setLiveExIdx = useCallback((next: number | ((prev: number) => number)) => {
    setLiveCursor((prev) => ({
      ...prev,
      exerciseIndex: typeof next === 'function' ? next(prev.exerciseIndex) : next,
    }));
  }, []);
  const setLiveSetIdx = useCallback((next: number | ((prev: number) => number)) => {
    setLiveCursor((prev) => ({
      ...prev,
      setIndex: typeof next === 'function' ? next(prev.setIndex) : next,
    }));
  }, []);

  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [setCompletionMotion, setSetCompletionMotion] = useState<{
    setKey: string;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    if (!setCompletionMotion) return;
    const timeout = window.setTimeout(() => setSetCompletionMotion(null), 1100);
    return () => window.clearTimeout(timeout);
  }, [setCompletionMotion]);

  const advanceAfterRest = useCallback((timer: GymActiveTimer) => {
    if (timer.kind === 'exercise') {
      const activeSession = getActiveGymSession(state.gym);
      if (activeSession) {
        const originIdx = typeof timer.exerciseIndex === 'number' ? timer.exerciseIndex : liveExIdx;
        const nextIdx = typeof timer.targetExerciseIndex === 'number'
          ? timer.targetExerciseIndex
          : findNextPendingExerciseIndex(activeSession, originIdx);
        if (nextIdx >= 0 && nextIdx < activeSession.exercises.length) {
          const nextEx = activeSession.exercises[nextIdx];
          const firstIncomplete = nextEx?.sets?.findIndex((s) => !s.completed) ?? -1;
          setLiveExIdx(nextIdx);
          setLiveSetIdx(firstIncomplete >= 0 ? firstIncomplete : 0);
        }
      }
    } else if (timer.kind === 'set') {
      const activeSession = getActiveGymSession(state.gym);
      if (activeSession) {
        const currentExIdx = typeof timer.exerciseIndex === 'number' ? timer.exerciseIndex : liveExIdx;
        const currentEx = activeSession.exercises[currentExIdx];
        if (currentEx) {
          const firstIncomplete = currentEx.sets?.findIndex((s) => !s.completed) ?? -1;
          if (firstIncomplete >= 0) {
            setLiveSetIdx(firstIncomplete);
          }
        }
      }
    }
  }, [state.gym, liveExIdx, setLiveExIdx, setLiveSetIdx]);

  const handleRestTimerFinish = useCallback(() => {
    let completedTimer: GymActiveTimer | null = null;
    const saved = onUpdateState((draft) => {
      completedTimer = draft.gym.activeTimer || null;
      draft.gym.activeTimer = null;
    });
    if (!saved) return false;
    if (completedTimer) advanceAfterRest(completedTimer);
    return true;
  }, [onUpdateState, advanceAfterRest]);

  const handleAdjustRestTimer = (delta: number) => {
    let completedTimer: GymActiveTimer | null = null;
    const saved = onUpdateState((draft) => {
      const timer = draft.gym.activeTimer;
      if (!timer) return;
      const result = applyGymRestTimerAdjustment(timer, delta);
      draft.gym.activeTimer = result.timer;
      if (result.completed) completedTimer = timer;
    });
    if (saved && completedTimer) advanceAfterRest(completedTimer);
  };

  // Plate Calculator Modal state
  const [calculatorTarget, setCalculatorTarget] = useState<{
    sessionId: string;
    exerciseIndex: number;
    setIndex: number;
    initialWeight: number;
    barWeight: number;
  } | null>(null);

  // Exercise History Modal state
  const [historyExercise, setHistoryExercise] = useState<ExerciseMetricTarget | null>(null);

  // Workout Summary Modal state (after finishing a workout)
  const [completedSummarySession, setCompletedSummarySession] = useState<{
    session: GymSession;
    newPRs: NewPRRecord[];
    streakIncrease: { previous: number; current: number } | null;
  } | null>(null);

  const [selectedExercise, setSelectedExercise] = useState<string>('');
  const [selectedBodyDate, setSelectedBodyDate] = useState<string | null>(null);
  const gymProgress = useMemo(
    () => activeTab === 'progresion'
      ? getUnifiedGymProgressMetrics(state.gym.sessions, todayISO())
      : { exercises: [], frequency: { last7Days: { count: 0, volume: 0 }, last30Days: { count: 0, volume: 0 }, previous30Days: { count: 0, volume: 0 } } },
    [activeTab, state.gym.sessions]
  );
  const activeExerciseMetric = gymProgress.exercises.find((exercise) => exercise.key === selectedExercise)
    || gymProgress.exercises[0]
    || null;
  const activeExercise = activeExerciseMetric?.exerciseName || '';

  const isRestDayToday = launcherPlan.explicitRest;
  const localGymSessions = state.gym.sessions;
  const allVisibleGymSessions = useMemo(() => {
    const flattenedDownloaded = downloadedHistoryChunks.flat();
    if (flattenedDownloaded.length === 0) return localGymSessions || [];
    const localIds = new Set((localGymSessions || []).map((s) => s.id));
    const uniqueDownloaded = flattenedDownloaded.filter((s) => !localIds.has(s.id));
    return [...(localGymSessions || []), ...uniqueDownloaded];
  }, [localGymSessions, downloadedHistoryChunks]);
  const gymSessions = allVisibleGymSessions;
  const sortedSessions = useMemo(() => {
    return [...(allVisibleGymSessions || [])].sort((a, b) =>
      (b.date || '').localeCompare(a.date || '') ||
      (b.finishedAt || b.startedAt || '').localeCompare(a.finishedAt || a.startedAt || '')
    );
  }, [allVisibleGymSessions]);

  const calendarOverview = useMemo(
    () => activeTab === 'progresion'
      ? getGymCalendarOverview(state.gym.sessions, todayISO())
      : { weekCount: 0, monthCount: 0, activeDays: new Set<string>(), restDays: new Set<string>() },
    [activeTab, state.gym.sessions]
  );

  const performedSessionCount = useMemo(
    () => sortedSessions.filter(isPerformedGymSession).length,
    [sortedSessions]
  );

  const todayCompletedSession = useMemo(
    () => sortedSessions.find((session) => session.date === launcherToday && isPerformedGymSession(session)) || null,
    [sortedSessions, launcherToday]
  );

  const todayPresentation = useMemo(
    () => todayCompletedSession
      ? buildGymSessionPresentation(todayCompletedSession, sortedSessions)
      : null,
    [sortedSessions, todayCompletedSession]
  );

  const activeWorkoutSession = getActiveGymSession(state.gym);
  const gymSettings = getGymSettings(state.gym);

  const staleActiveSessions = (state.gym?.sessions || []).filter(
    (s) => s.status === 'active' && s.id !== activeWorkoutSession?.id
  );

  const handleCompleteStaleSession = (sessionId: string) => {
    let result: ReturnType<typeof finishGymSession> | null = null;
    const saved = onUpdateState((draft) => {
      result = finishGymSession(draft.gym, sessionId, { finishedAt: 'Cerrada' });
    });
    if (result?.status === 'no_completed_sets') {
      showToast('Completá al menos una serie o descartá la sesión.', 'error');
      return;
    }
    if (!saved || result?.status !== 'completed') return;
    clearGymActiveResume(sessionId);
    showToast('Sesión anterior completada.', 'info');
  };

  const handleDiscardStaleSession = (sessionId: string) => {
    const saved = onUpdateState((draft) => {
      discardGymSession(draft.gym, sessionId, storageUserId);
    });
    if (!saved) return;
    clearGymActiveResume(sessionId);
    showToast('Sesión descartada.', 'info');
  };

  const handleToggleRestDay = () => {
    const today = todayISO();
    let cancelled = false;
    const saved = onUpdateState((draft) => {
      if (!draft.gym) draft.gym = { sessions: [], exercises: [], routineTemplates: [], weight: [] } as any;
      if (!draft.gym.restDays) draft.gym.restDays = [];
      const idx = draft.gym.restDays.indexOf(today);
      if (idx >= 0 || draft.checkoutLog?.[today]?.trainedSkipped) {
        if (idx >= 0) draft.gym.restDays.splice(idx, 1);
        if (draft.checkoutLog?.[today]) {
          draft.checkoutLog[today].trainedSkipped = false;
        }
        cancelled = true;
      } else {
        draft.gym.restDays.push(today);
        if (!draft.checkoutLog) draft.checkoutLog = {};
        if (!draft.checkoutLog[today]) draft.checkoutLog[today] = {};
        draft.checkoutLog[today].trainedSkipped = true;
      }
    });
    if (!saved) return;
    showToast(cancelled ? 'Descanso cancelado.' : 'Hoy marcado como descanso. No suma un entrenamiento.', cancelled ? 'info' : 'success');
  };

  const bodyWeightChartData = useMemo(() => {
    if (activeTab !== 'progresion') return [];
    return buildBodyMeasurementHistory(state).map((p) => ({
      dateLabel: fmtDate(p.date),
      rawDate: p.date,
      kg: p.kg,
      waist: p.waist,
    }));
  }, [activeTab, state]);

  const liftingChartData = useMemo(() => {
    if (activeTab !== 'progresion' || !activeExerciseMetric) return [];
    const rawPoints = getExerciseHistory(gymSessions || [], {
      exerciseId: activeExerciseMetric.exerciseId,
      exerciseName: activeExerciseMetric.exerciseName,
    }).chartPoints;

    const distinctDates = new Set(rawPoints.map((p) => p.date));
    if (distinctDates.size >= 2) {
      const byDate = new Map<string, { pointKey: string; dateLabel: string; rawDate: string; kg: number }>();
      for (const point of rawPoints) {
        const prev = byDate.get(point.date);
        if (!prev || point.maxWeight >= prev.kg) {
          byDate.set(point.date, {
            pointKey: point.date,
            dateLabel: fmtDate(point.date),
            rawDate: point.date,
            kg: point.maxWeight,
          });
        }
      }
      return [...byDate.values()];
    }

    return rawPoints.map((point, idx) => ({
      pointKey: `${point.sessionId}-${idx}`,
      dateLabel: rawPoints.length > 1 ? `${fmtDate(point.date)} #${idx + 1}` : fmtDate(point.date),
      rawDate: point.date,
      kg: point.maxWeight,
    }));
  }, [activeTab, activeExerciseMetric, gymSessions]);

  const liftingTickByKey = useMemo(
    () => new Map(liftingChartData.map((d) => [d.pointKey, d.dateLabel])),
    [liftingChartData]
  );

  const liftVals = liftingChartData.map((d) => d.kg);
  const liftMin = liftVals.length > 0 ? Math.max(0, Math.floor(Math.min(...liftVals) - 5)) : 0;
  const liftMax = liftVals.length > 0 ? Math.ceil(Math.max(...liftVals) + 5) : 100;

  const CustomChartTooltip = ({ active, payload, unit }: any) => {
    if (active && payload && payload.length) {
      const item = payload[0];
      return (
        <div
          data-exercise-chart-tooltip
          className="z-50 w-max rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 shadow-xl space-y-0.5"
        >
          <p className="text-xs font-semibold text-[var(--text-soft)]">
            {item.payload.dateLabel || item.payload.rawDate}
          </p>
          <p className="tabular-nums text-sm font-extrabold text-[#4F46E5] dark:text-[#A5A0FF]">
            {item.value} {unit || 'kg'}
          </p>
        </div>
      );
    }
    return null;
  };

  // Workout sessions
  const handleStartWorkout = async (templateId?: string) => {
    const template = templateId
      ? state.gym.routineTemplates.find((routine) => routine.id === templateId)
      : null;
    if (templateId && !template) {
      showToast('La rutina seleccionada ya no está disponible.', 'error');
      return;
    }
    if (template && template.exercises.length === 0) {
      showToast('Agregá al menos un ejercicio a esta rutina antes de iniciarla.', 'error');
      return;
    }
    if (isRestDayToday) {
      const confirmed = await requestConfirm({
        title: 'Descanso registrado hoy',
        message: 'Hoy tenés un descanso registrado. ¿Querés entrenar de todos modos? El descanso seguirá registrado.',
        confirmLabel: 'Entrenar igual',
        tone: 'primary',
      });
      if (!confirmed) return;
    }
    const today = todayISO();
    let result: ReturnType<typeof startGymSession> | null = null;
    const saved = onUpdateState((draft) => {
      result = startGymSession(draft.gym, {
        templateId,
        date: today,
        startedAt: nowTimeHHmm(),
        sessionId: uid(),
      });
    });
    if (!saved) return;
    if (result?.created && result.session) {
      setLiveCursor({ exerciseIndex: 0, setIndex: 0 });
      saveGymActiveResume({
        sessionId: result.session.id,
        activeExerciseId: result.session.exercises[0]?.id || '',
        activeExerciseIndex: 0,
        activeSetIndex: 0,
        rest: null,
        updatedAt: Date.now(),
      });
    } else if (result?.session) {
      const restored = resolveGymActiveResumePosition(
        result.session,
        loadGymActiveResume(result.session.id),
        state.gym.activeTimer
      );
      setLiveCursor(restored);
    }
    setActiveTab('entrenar');
    playSound('click');
    showToast(result?.created
      ? 'Entrenamiento iniciado. Las cargas son sugeridas hasta que completes cada serie.'
      : 'Entrenamiento activo reanudado.');
  };

  const handleSelectRoutine = (templateId: string) => {
    setSessionTemplate(templateId);
    setActiveTab('entrenar');
    if (window.innerWidth < 640) {
      window.requestAnimationFrame(() => {
        launcherRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const handleFinishWorkout = (sessionId: string) => {
    const sessionToFinish = state.gym.sessions.find((x) => x.id === sessionId);
    const finishTime = nowTimeHHmm();
    const previousStreak = calcGymStreakDetails(state).streakDays;
    let currentStreak = previousStreak;
    let result: ReturnType<typeof finishGymSession> | null = null;
    const saved = onUpdateState((draft) => {
      result = finishGymSession(draft.gym, sessionId, { finishedAt: finishTime });
      if (result?.status === 'completed') currentStreak = calcGymStreakDetails(draft).streakDays;
    });
    if (result?.status === 'no_completed_sets') {
      showToast('Completá al menos una serie antes de finalizar, o descartá la sesión.', 'error');
      return;
    }
    if (!saved || result?.status !== 'completed' || !sessionToFinish) return;
    clearGymActiveResume(sessionId);

    const finishedSnapshot: GymSession = {
      ...sessionToFinish,
      status: 'completed',
      finishedAt: finishTime,
    };
    const summaryPayload = {
      session: finishedSnapshot,
      newPRs: getSessionExercisePRs(finishedSnapshot, state.gym.sessions).flatMap((entry) => entry.records),
      streakIncrease: currentStreak > previousStreak
        ? { previous: previousStreak, current: currentStreak }
        : null,
    };
    playSound('success');
    triggerHaptic('success');
    setCompletedSummarySession(summaryPayload);
  };

  const handleAddSession = (overrideWeek?: string) => {
    let result: ReturnType<typeof startGymSession> | null = null;
    const saved = onUpdateState((draft) => {
      result = startGymSession(draft.gym, {
        date: sessionDate || todayISO(),
        weekLabel: overrideWeek || sessionWeekLabel.trim() || undefined,
        startedAt: nowTimeHHmm(),
        sessionId: uid(),
      });
    });
    if (!saved) return;
    setSessionWeekLabel('');
    if (result?.created) setActiveTab('entrenar');
    showToast(result?.created ? 'Sesión iniciada.' : 'Ya existe una sesión activa; se reanudó esa sesión.');
  };

  const handleEditSessionWeek = (sessionId: string, weekLabel: string) => {
    onUpdateState((draft) => {
      updateGymSession(draft.gym, sessionId, { weekLabel });
    });
  };

  const handleEditSessionDate = (sessionId: string, date: string) => {
    onUpdateState((draft) => {
      updateGymSession(draft.gym, sessionId, { date });
    });
  };

  const handleEditSessionTimes = (sessionId: string, startedAt: string | null, finishedAt: string | null) => {
    let success = false;
    onUpdateState((draft) => {
      success = updateGymSession(draft.gym, sessionId, { startedAt, finishedAt });
    });
    if (!success) {
      showToast('Horario no válido: la hora de fin no puede ser anterior a la de inicio.', 'error');
    }
  };

  const handleDeleteSession = async (id: string) => {
    const session = state.gym.sessions.find((candidate) => candidate.id === id);
    if (!session) return;
    const label = session.status === 'completed' ? 'histórica' : 'activa';
    const confirmed = await requestConfirm({
      title: `Eliminar sesión ${label}`,
      message: `¿Eliminar esta sesión ${label}? Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar sesión',
      tone: 'danger',
    });
    if (!confirmed) return;
    const saved = onUpdateState((draft) => {
      deleteGymSession(draft.gym, id, storageUserId);
    });
    if (!saved) return;
    clearGymActiveResume(id);
    showToast('Sesión eliminada.', 'info');
  };

  // Exercise & Sets handlers
  const handleAddExerciseToSession = (
    sessionId: string,
    exName: string,
    muscleGroup?: MuscleGroup,
    equipment?: ExerciseEquipment,
    barWeight?: number,
    initialWeight = 20,
    initialReps = 10,
    insertAtIndex?: number
  ) => {
    if (!exName.trim()) return;
    const saved = onUpdateState((draft) => {
      addExerciseToGymSession(draft.gym, sessionId, {
        name: exName,
        muscleGroup,
        equipment,
        barWeight,
        initialWeight,
        initialReps,
        insertAtIndex,
      });
    });
    if (!saved) return false;
    showToast(`Ejercicio agregado: ${exName.trim()}`);
    return true;
  };

  const handleChangeAvailablePlates = (nextPlates: number[]) => {
    const normalized = normalizeAvailablePlates(nextPlates);
    onUpdateState((draft) => {
      draft.gym.settings = {
        ...getGymSettings(draft.gym),
        availablePlates: normalized,
      };
    });
  };

  const handleAddCustomBar = useCallback((input: { weightKg: number; label: string }): CustomGymBar | undefined => {
    const created = createCustomBar({
      weightInput: input.weightKg,
      label: input.label,
      id: uid(),
    });
    if (!created.bar) return undefined;
    let savedBar: CustomGymBar = created.bar;
    const saved = onUpdateState((draft) => {
      const currentSettings = getGymSettings(draft.gym);
      const existing = currentSettings.customBars.find(
        (b) => Math.abs(b.weightKg - created.bar!.weightKg) < 0.001
          && b.label.trim().toLowerCase() === created.bar!.label.trim().toLowerCase()
      );
      if (existing) {
        savedBar = existing;
        return;
      }
      const nextBars = normalizeCustomBars([...currentSettings.customBars, created.bar!]);
      draft.gym.settings = {
        ...currentSettings,
        customBars: nextBars,
      };
    });
    if (!saved) return undefined;
    showToast(`Barra guardada: ${formatCustomBarOptionLabel(savedBar)}`, 'success');
    return savedBar;
  }, [onUpdateState]);

  const handleDeleteCustomBar = useCallback((barId: string) => {
    let removed: CustomGymBar | undefined;
    const saved = onUpdateState((draft) => {
      const currentSettings = getGymSettings(draft.gym);
      removed = currentSettings.customBars.find((b) => b.id === barId);
      const nextBars = currentSettings.customBars.filter((b) => b.id !== barId);
      const nextSettings: typeof draft.gym.settings = { ...currentSettings };
      if (nextBars.length > 0) {
        nextSettings.customBars = nextBars;
      } else {
        delete nextSettings.customBars;
      }
      draft.gym.settings = nextSettings;
    });
    if (!saved || !removed) return;
    showToast(`Barra eliminada: ${formatCustomBarOptionLabel(removed)}`, 'info');
  }, [onUpdateState]);

  const handleAddSet = (sessionId: string, exerciseIndex: number) => {
    onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      addSetToGymSession(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex });
    });
  };

  const handleUpdateSet = (
    sessionId: string,
    exerciseIndex: number,
    setIndex: number,
    updates: Partial<GymSet>,
    onCommitted?: (detail: { startedTimer: GymActiveTimer | null; session: GymSession | null }) => void
  ) => {
    let completedSetKey: string | null = null;
    let startedTimer: GymActiveTimer | null = null;
    let updatedSessionSnapshot: GymSession | null = null;
    const saved = onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      const targetSet = ex?.sets[setIndex];
      const wasCompleted = Boolean(targetSet?.completed);
      const result = updateGymSessionSet(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex }, setIndex, updates);
      if (result.updated && shouldPlayCompletionMotion(wasCompleted, Boolean(updates.completed))) {
        completedSetKey = motionItemKey(ex?.id, targetSet?.id, setIndex);
        if (areAllSessionSetsCompleted(s)) {
          if (draft.gym.activeTimer?.sessionId === sessionId) {
            draft.gym.activeTimer = null;
          }
        } else {
          const nextTimer = resolveNextRestTimer(
            draft.gym,
            sessionId,
            { exerciseId: ex?.id, exerciseIndex },
            setIndex,
            Date.now()
          );
          if (nextTimer) {
            draft.gym.activeTimer = nextTimer;
            startedTimer = nextTimer;
          } else if (draft.gym.activeTimer?.sessionId === sessionId) {
            draft.gym.activeTimer = null;
          }
        }
      }
      updatedSessionSnapshot = s ? structuredClone(s) : null;
    });
    if (saved && completedSetKey) {
      playSound('success');
      triggerHaptic('success');
      setSetCompletionMotion((current) => ({
        setKey: completedSetKey as string,
        nonce: (current?.nonce || 0) + 1,
      }));
    }
    if (saved && onCommitted) {
      onCommitted({ startedTimer, session: updatedSessionSnapshot });
    }
    return saved;
  };

  const handleDeleteSet = (sessionId: string, exerciseIndex: number, setIndex: number) => {
    const existingSession = state.gym.sessions.find((x) => x.id === sessionId);
    const existingExercise = existingSession?.exercises[exerciseIndex];
    const existingSet = existingExercise?.sets[setIndex];
    const snapshotSet = existingSet ? structuredClone(existingSet) : null;
    const exerciseId = existingExercise?.id;
    const saved = onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      deleteGymSessionSet(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex }, setIndex);
    });
    if (!saved || !snapshotSet) return;
    showToast('Serie eliminada.', 'info', {
      actionLabel: 'Deshacer',
      onAction: () => {
        onUpdateState((draft) => {
          const s = draft.gym.sessions.find((x) => x.id === sessionId);
          const ex = exerciseId
            ? s?.exercises.find((candidate) => candidate.id === exerciseId) || s?.exercises[exerciseIndex]
            : s?.exercises[exerciseIndex];
          if (!ex) return;
          if (!ex.sets.some((item) => item.id === snapshotSet.id)) {
            const insertAt = Math.min(Math.max(0, setIndex), ex.sets.length);
            ex.sets.splice(insertAt, 0, { ...snapshotSet, updatedAt: Date.now() });
            ex.updatedAt = Date.now();
            if (s) s.updatedAt = Date.now();
          }
        });
      },
    });
  };

  const handleDeleteExercise = (sessionId: string, exerciseIndex: number) => {
    const existingSession = state.gym.sessions.find((x) => x.id === sessionId);
    const existingExercise = existingSession?.exercises[exerciseIndex];
    const snapshotEx = existingExercise ? structuredClone(existingExercise) : null;
    const saved = onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      deleteGymSessionExercise(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex });
    });
    if (!saved || !snapshotEx) return;
    showToast(`Ejercicio "${snapshotEx.name}" quitado.`, 'info', {
      actionLabel: 'Deshacer',
      onAction: () => {
        onUpdateState((draft) => {
          const s = draft.gym.sessions.find((x) => x.id === sessionId);
          if (!s) return;
          if (!s.exercises.some((item) => item.id && item.id === snapshotEx.id)) {
            const insertAt = Math.min(Math.max(0, exerciseIndex), s.exercises.length);
            s.exercises.splice(insertAt, 0, { ...snapshotEx, updatedAt: Date.now() });
            s.updatedAt = Date.now();
          }
        });
      },
    });
  };

  const handleUpdateExerciseBar = (sessionId: string, exerciseIndex: number, barWeight: number) => {
    onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      updateGymSessionExercise(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex }, { barWeight });
    });
  };

  const handleUpdateExerciseEquipment = (
    sessionId: string,
    exerciseIndex: number,
    equipment: ExerciseEquipment,
    barWeight?: number
  ) => {
    onUpdateState((draft) => {
      const s = draft.gym.sessions.find((x) => x.id === sessionId);
      const ex = s?.exercises[exerciseIndex];
      updateGymSessionExercise(draft.gym, sessionId, { exerciseId: ex?.id, exerciseIndex }, { equipment, barWeight });
    });
  };

  // Templates
  const handleAddTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!templateName.trim()) return;
    const saved = onUpdateState((draft) => {
      draft.gym.routineTemplates.push({
        id: uid(),
        name: templateName.trim(),
        exercises: [],
      });
    });
    if (!saved) return;
    setTemplateName('');
    showToast('Rutina creada.');
  };

  const handleLoadStarterPack = (packId: GymStarterPackId) => {
    const templates = buildGymStarterTemplates(packId);
    if (templates.length === 0) return;
    const saved = onUpdateState((draft) => {
      if (!draft.gym.routineTemplates) draft.gym.routineTemplates = [];
      draft.gym.routineTemplates.push(...templates);
    });
    if (!saved) return;
    setShowStarterTemplates(false);
    playSound('success');
    const packMeta = GYM_STARTER_PACKS.find((p) => p.id === packId);
    showToast(
      `Plantilla cargada: ${packMeta?.title || 'Rutina inicial'} (${templates.length} rutinas).`,
      'success'
    );
  };

  const handleDeleteTemplate = async (id: string) => {
    const template = state.gym.routineTemplates.find((candidate) => candidate.id === id);
    if (!template) return;
    const confirmed = await requestConfirm({
      title: 'Eliminar rutina',
      message: `¿Eliminar la plantilla "${template.name}"? Tu historial de entrenamientos no se verá afectado.`,
      confirmLabel: 'Eliminar rutina',
      tone: 'danger',
    });
    if (!confirmed) return;
    const snapshot = structuredClone(template);
    const saved = onUpdateState((draft) => {
      deleteGymTemplate(draft.gym, id);
    });
    if (!saved) return;
    if (editingTemplateId === id) setEditingTemplateId(null);
    showToast('Plantilla eliminada.', 'info', {
      actionLabel: 'Deshacer',
      onAction: () => {
        if (onUpdateState((draft) => {
          if (!draft.gym.routineTemplates.some((t) => t.id === snapshot.id)) {
            draft.gym.routineTemplates.push({ ...snapshot, updatedAt: Date.now() });
          }
        })) {
          showToast(`Plantilla "${snapshot.name}" restaurada.`, 'success');
        }
      },
    });
  };

  const handleDuplicateTemplate = (id: string) => {
    let duplicateId: string | null = null;
    const saved = onUpdateState((draft) => {
      duplicateId = duplicateGymTemplate(draft.gym, id)?.id || null;
    });
    if (!saved || !duplicateId) return false;
    setEditingTemplateId(duplicateId);
    showToast('Rutina duplicada.');
    return true;
  };

  const handleToggleTemplateDay = (templateId: string, day: DayKey) => {
    onUpdateState((draft) => {
      const template = draft.gym.routineTemplates.find((candidate) => candidate.id === templateId);
      if (!template) return;
      const currentDays = template.days || [];
      updateGymTemplate(draft.gym, templateId, {
        days: currentDays.includes(day)
          ? currentDays.filter((candidate) => candidate !== day)
          : [...currentDays, day],
      });
    });
  };

  const handleSaveSessionAsTemplate = async (session: GymSession) => {
    const defaultName = session.weekLabel ? `Rutina ${session.weekLabel}` : `Rutina del ${fmtDate(session.date)}`;
    const name = await requestPrompt({
      title: 'Guardar como plantilla de rutina',
      message: 'Elegí un nombre para reutilizar esta estructura en futuros entrenamientos.',
      defaultValue: defaultName,
      placeholder: 'Ej: Empuje A',
      confirmLabel: 'Guardar plantilla',
    });
    if (!name || !name.trim()) return;

    const saved = onUpdateState((draft) => {
      draft.gym.routineTemplates.push({
        id: uid(),
        name: name.trim(),
        exercises: session.exercises.map((ex) => {
          const eq = ex.equipment || inferExerciseEquipment(ex.name).equipment;
          return {
            id: ex.id || uid(),
            name: ex.name,
            equipment: eq,
            ...(ex.icon ? { icon: ex.icon } : {}),
            muscleGroup: ex.muscleGroup,
            barWeight: eq === 'barra' ? (ex.barWeight ?? 20) : 0,
            restSeconds: ex.restSeconds,
            restSecondsMode: ex.restSecondsMode || 'inherit',
            timerEnabled: ex.timerEnabled ?? true,
            sets: ex.sets.map((s) => ({
              id: uid(),
              weight: s.weight,
              reps: s.reps,
              completed: false,
              type: s.type,
            })),
          };
        }),
      });
    });
    if (!saved) return;
    showToast('Plantilla guardada a partir de la sesión.');
  };

  const handleUpdateTemplateExercise = (
    templateId: string,
    exerciseIndex: number,
    updates: Partial<Exercise>
  ) => {
    onUpdateState((draft) => {
      const t = draft.gym.routineTemplates.find((x) => x.id === templateId);
      const exercise = t?.exercises[exerciseIndex];
      updateGymTemplateExercise(draft.gym, templateId, {
        exerciseId: exercise?.id,
        exerciseIndex,
      }, updates);
      if ('icon' in updates && exercise) {
        const active = getActiveGymSession(draft.gym);
        if (active) {
          for (const sessEx of active.exercises) {
            if ((exercise.id && sessEx.id === exercise.id) || sessEx.name.trim().toLowerCase() === exercise.name.trim().toLowerCase()) {
              if (updates.icon) {
                sessEx.icon = updates.icon;
              } else {
                delete sessEx.icon;
              }
            }
          }
        }
      }
    });
  };

  const handleConfigureTemplateExercise = (
    templateId: string,
    exerciseIndex: number,
    input: { setsCount?: number; reps?: number; targetWeight?: number; restSeconds?: number }
  ) => {
    onUpdateState((draft) => {
      const template = draft.gym.routineTemplates.find((candidate) => candidate.id === templateId);
      const exercise = template?.exercises[exerciseIndex];
      configureGymTemplateExercise(draft.gym, templateId, {
        exerciseId: exercise?.id,
        exerciseIndex,
      }, input);
    });
  };

  const handleReorderTemplateExercise = (templateId: string, exerciseIndex: number, toIndex: number) => {
    onUpdateState((draft) => {
      const template = draft.gym.routineTemplates.find((candidate) => candidate.id === templateId);
      const exercise = template?.exercises[exerciseIndex];
      reorderGymTemplateExercise(draft.gym, templateId, {
        exerciseId: exercise?.id,
        exerciseIndex,
      }, toIndex);
    });
  };

  const handleReorderRoutineTemplate = useCallback(
    (fromIndex: number, toIndex: number) => {
      onUpdateState((draft) => {
        reorderGymRoutineTemplate(draft.gym, fromIndex, toIndex);
      });
    },
    [onUpdateState]
  );

  const canReorderRoutineTemplates =
    state.gym.routineTemplates.length >= 2 && editingTemplateId === null;
  const activeReorderRoutineTemplates =
    isReorderingRoutineList && canReorderRoutineTemplates;
  const routineTemplateIds = useMemo(
    () => state.gym.routineTemplates.map((tpl) => tpl.id),
    [state.gym.routineTemplates]
  );
  const routineTemplatesReorder = usePointerVerticalReorder({
    itemIds: routineTemplateIds,
    disabled: !activeReorderRoutineTemplates,
    onReorder: handleReorderRoutineTemplate,
  });

  useEffect(() => {
    if (!canReorderRoutineTemplates && isReorderingRoutineList) {
      setIsReorderingRoutineList(false);
    }
  }, [canReorderRoutineTemplates, isReorderingRoutineList]);

  useEffect(() => {
    if (!activeReorderRoutineTemplates) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !routineTemplatesReorder.isDragging) {
        setIsReorderingRoutineList(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeReorderRoutineTemplates, routineTemplatesReorder.isDragging]);

  const handleDeleteExerciseFromTemplate = (templateId: string, exerciseIndex: number) => {
    let deleted = false;
    const saved = onUpdateState((draft) => {
      const t = draft.gym.routineTemplates.find((x) => x.id === templateId);
      const exercise = t?.exercises[exerciseIndex];
      deleted = deleteGymTemplateExercise(draft.gym, templateId, {
        exerciseId: exercise?.id,
        exerciseIndex,
      });
    });
    if (!saved || !deleted) return;
    showToast('Ejercicio eliminado de la plantilla.', 'info');
  };

  const handleAddExerciseToTemplate = (
    templateId: string,
    name: string,
    muscleGroup?: MuscleGroup,
    equipment?: ExerciseEquipment,
    barWeight?: number,
    icon?: GymIconName,
    setsCount = 3,
    reps = 10,
    weight = 20
  ) => {
    if (!name.trim()) return;
    const inferred = inferExerciseEquipment(name);
    const eq = equipment || inferred.equipment;
    const barW = eq === 'barra' ? (barWeight !== undefined ? barWeight : inferred.barWeight) : 0;
    const group = muscleGroup || inferMuscleGroup(name);
    const newSets: GymSet[] = Array.from({ length: setsCount }, () => ({
      id: uid(),
      weight,
      reps,
      completed: false,
    }));

    const saved = onUpdateState((draft) => {
      const t = draft.gym.routineTemplates.find((x) => x.id === templateId);
      if (t) {
        t.exercises.push({
          id: uid(),
          name: name.trim(),
          equipment: eq,
          ...(icon ? { icon } : {}),
          muscleGroup: group,
          barWeight: barW,
          restSecondsMode: 'inherit',
          timerEnabled: true,
          sets: newSets,
          weight,
        });
      }
    });
    if (!saved) return false;
    showToast(`Ejercicio agregado a plantilla: ${name.trim()}`);
    return true;
  };

  const handleNormalizeAllHistory = async () => {
    const preview = previewNormalizeGymHistory(state.gym);
    if (preview.affectedSessionIds.length === 0) {
      showToast('El historial completado ya está normalizado.', 'info');
      return;
    }
    const confirmed = await requestConfirm({
      title: 'Normalizar historial de gimnasio',
      message: `Se corregirán ${preview.affectedExerciseCount} ejercicios en ${preview.affectedSessionIds.length} sesiones completadas. ¿Continuar?`,
      confirmLabel: 'Normalizar',
      tone: 'primary',
    });
    if (!confirmed) return;
    const saved = onUpdateState((draft) => {
      const current = previewNormalizeGymHistory(draft.gym);
      draft.gym.sessions = current.updatedSessions;
    });
    if (!saved) return;
    showToast(`Historial normalizado: ${preview.affectedExerciseCount} ejercicios corregidos.`);
  };

  const handlePropagateExerciseToHistory = async (
    exerciseName: string,
    config: { equipment: ExerciseEquipment; barWeight: number; muscleGroup?: MuscleGroup | string }
  ) => {
    const preview = previewExerciseHistoryPropagation(state.gym, exerciseName, config);
    if (preview.affectedSessionIds.length === 0) {
      showToast(`El historial completado de "${exerciseName}" ya usa esta configuración.`, 'info');
      return;
    }
    const confirmed = await requestConfirm({
      title: 'Actualizar historial del ejercicio',
      message: `Se actualizará "${exerciseName}" en ${preview.affectedSessionIds.length} sesiones completadas. ¿Continuar?`,
      confirmLabel: 'Actualizar',
      tone: 'primary',
    });
    if (!confirmed) return;
    const saved = onUpdateState((draft) => {
      const current = previewExerciseHistoryPropagation(draft.gym, exerciseName, config);
      draft.gym.sessions = current.updatedSessions;
      draft.gym.routineTemplates = current.updatedTemplates;
    });
    if (!saved) return;
    showToast(`"${exerciseName}" aplicado a ${preview.affectedSessionIds.length} sesiones históricas.`);
  };

  const gymHistory = useMemo(() => {
    if (activeTab !== 'historial') return { recentWeeks: [], archivedMonths: [] };
    return buildGymHistory(allVisibleGymSessions);
  }, [activeTab, allVisibleGymSessions]);

  const handleLoadMoreHistory = async () => {
    if (isLoadingMoreHistory || !storageUserId) return;
    setHistoryFetchError(null);

    const isUnlocked = cryptoSession.isUnlocked(storageUserId);
    if (!isUnlocked) {
      setHistoryFetchError('Desbloqueá la sesión para ver el historial completo.');
      return;
    }

    setIsLoadingMoreHistory(true);
    try {
      const sessionKey = cryptoSession.getKey(storageUserId);
      const res = await fetchGymHistoryChunk(storageUserId, historyChunkIndex, sessionKey);
      if (res.status === 'locked') {
        setHistoryFetchError('Desbloqueá la sesión para ver el historial completo.');
      } else if (res.status === 'error') {
        setHistoryFetchError(res.message || 'Error al cargar fragmentos anteriores.');
      } else if (res.status === 'success') {
        const newSessions = (res.sessions || []) as GymSession[];
        if (newSessions.length === 0) {
          setHasMoreHistoryChunks(false);
        } else {
          setDownloadedHistoryChunks((prev) => [...prev, newSessions]);
          setHistoryChunkIndex((prev) => prev + 1);
          if (newSessions.length < GYM_CHUNK_SIZE) {
            setHasMoreHistoryChunks(false);
          }
        }
      }
    } catch (err: any) {
      setHistoryFetchError(err?.message || 'Error al conectar con la nube.');
    } finally {
      setIsLoadingMoreHistory(false);
    }
  };

  const calendarRestDates = useMemo(() => [
    ...(state.gym.restDays || []),
    ...Object.keys(state.checkoutLog || {}).filter(date => state.checkoutLog?.[date]?.trainedSkipped),
  ], [state.gym.restDays, state.checkoutLog]);

  useEffect(() => {
    if (activeTab !== 'historial' || !calendarHistorySessionId) return;
    const root = historyRootRef.current;
    const target = root && [...root.querySelectorAll<HTMLElement>('[data-gym-history-session]')]
      .find(element => element.dataset.gymHistorySession === calendarHistorySessionId);
    if (!target) return;
    for (let parent = target.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    target.scrollIntoView({ block: 'start', behavior: 'auto' });
    target.focus({ preventScroll: true });
    setCalendarHistorySessionId(null);
  }, [activeTab, calendarHistorySessionId]);

  // Calculations for live workout
  const liveSafeExIdx = activeWorkoutSession
    ? Math.max(0, Math.min(liveExIdx, activeWorkoutSession.exercises.length - 1))
    : 0;
  const liveCurrentEx = activeWorkoutSession?.exercises[liveSafeExIdx];
  const liveSets = liveCurrentEx?.sets || [];
  const liveSafeSetIdx = Math.max(0, Math.min(liveSetIdx, Math.max(0, liveSets.length - 1)));
  const liveCurrentSet = liveSets[liveSafeSetIdx];

  // Exact session resume cursor + rest timer persistence across reloads & module switches
  const lastActiveSessionIdRef = useRef<string | null>(activeWorkoutSession?.id ?? null);
  const rehydratedTimerSessionRef = useRef<string | null>(null);
  const latestResumeRecordRef = useRef<Omit<GymActiveResumeState, 'updatedAt'> | null>(null);

  useEffect(() => {
    if (!activeWorkoutSession) {
      lastActiveSessionIdRef.current = null;
      rehydratedTimerSessionRef.current = null;
      latestResumeRecordRef.current = null;
      clearGymActiveResume();
      return;
    }

    if (lastActiveSessionIdRef.current !== activeWorkoutSession.id) {
      lastActiveSessionIdRef.current = activeWorkoutSession.id;
      const storedResume = loadGymActiveResume(activeWorkoutSession.id);
      const pos = resolveGymActiveResumePosition(activeWorkoutSession, storedResume, state.gym.activeTimer);
      setLiveCursor(pos);
    }

    if (rehydratedTimerSessionRef.current !== activeWorkoutSession.id) {
      rehydratedTimerSessionRef.current = activeWorkoutSession.id;
      if (!state.gym.activeTimer) {
        const storedResume = loadGymActiveResume(activeWorkoutSession.id);
        const restoredTimer = rehydrateTimerFromResume(storedResume?.rest, activeWorkoutSession);
        if (restoredTimer) {
          onUpdateState((draft) => {
            if (!draft.gym.activeTimer) {
              draft.gym.activeTimer = restoredTimer;
            }
          });
        }
      }
    }
  }, [activeWorkoutSession, state.gym.activeTimer, onUpdateState]);

  const currentResumePayload: Omit<GymActiveResumeState, 'updatedAt'> | null = useMemo(() => {
    if (!activeWorkoutSession) return null;
    const matchingTimer =
      state.gym.activeTimer && (!state.gym.activeTimer.sessionId || state.gym.activeTimer.sessionId === activeWorkoutSession.id)
        ? state.gym.activeTimer
        : null;
    return {
      sessionId: activeWorkoutSession.id,
      activeExerciseId: liveCurrentEx?.id || '',
      activeExerciseIndex: liveSafeExIdx,
      activeSetIndex: liveSafeSetIdx,
      rest: buildGymRestResume(matchingTimer, activeWorkoutSession),
    };
  }, [activeWorkoutSession, liveCurrentEx?.id, liveSafeExIdx, liveSafeSetIdx, state.gym.activeTimer]);

  latestResumeRecordRef.current = currentResumePayload;

  useEffect(() => {
    if (!currentResumePayload) return;
    // Avoid clobbering a stored resume record on the exact render before session switch restoration applies.
    if (lastActiveSessionIdRef.current !== currentResumePayload.sessionId) return;
    saveGymActiveResume({
      ...currentResumePayload,
      updatedAt: Date.now(),
    });
  }, [currentResumePayload]);

  useEffect(() => {
    const flushResume = () => {
      const record = latestResumeRecordRef.current;
      if (!record) return;
      saveGymActiveResume({
        ...record,
        updatedAt: Date.now(),
      });
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushResume();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', flushResume);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', flushResume);
    };
  }, []);
  const liveGhost = useMemo(
    () => liveCurrentEx
      ? getExerciseGhostValues(state.gym.sessions, {
          exerciseId: liveCurrentEx.id,
          exerciseName: liveCurrentEx.name,
        }, activeWorkoutSession?.id)
      : null,
    [activeWorkoutSession?.id, liveCurrentEx, state.gym.sessions]
  );
  const livePreviousSet = liveGhost?.sets[liveSafeSetIdx] || null;
  const livePreviousSessionBest = useMemo(
    () => activeWorkoutSession && liveCurrentEx
      ? getPreviousSessionBestLabel(state.gym.sessions, activeWorkoutSession.id, liveCurrentEx.name, liveCurrentEx.id)
      : null,
    [activeWorkoutSession, liveCurrentEx, state.gym.sessions]
  );
  const matchingSessionTemplate = useMemo(
    () => (activeWorkoutSession ? findMatchingRoutineTemplateForSession(state.gym, activeWorkoutSession) : null),
    [activeWorkoutSession, state.gym]
  );
  const hasSessionOrderDiff = useMemo(
    () => doesSessionOrderDifferFromTemplate(activeWorkoutSession, matchingSessionTemplate),
    [activeWorkoutSession, matchingSessionTemplate]
  );
  const liveConfiguredRestSeconds = useMemo(() => {
    if (!liveCurrentEx) return gymSettings.restBetweenSetsSeconds;
    if (
      !gymSettings.autoTimerEnabled
      || liveCurrentEx.timerEnabled === false
      || liveCurrentEx.restSecondsMode === 'disabled'
      || liveCurrentEx.restSeconds === 0
    ) {
      return null;
    }
    return getEffectiveExerciseRestSeconds(liveCurrentEx, gymSettings);
  }, [liveCurrentEx, gymSettings]);

  const handleReorderActiveSessionExercise = (fromIndex: number, toIndex: number) => {
    if (!activeWorkoutSession || fromIndex === toIndex) return;
    const saved = onUpdateState((draft) => {
      reorderGymSessionExercise(draft.gym, activeWorkoutSession.id, fromIndex, toIndex);
    });
    if (!saved) return;
    setLiveExIdx((prev) => {
      if (prev === fromIndex) return toIndex;
      if (fromIndex < toIndex && prev > fromIndex && prev <= toIndex) return prev - 1;
      if (toIndex < fromIndex && prev >= toIndex && prev < fromIndex) return prev + 1;
      return prev;
    });
  };

  const handleSaveSessionOrderToTemplate = () => {
    if (!activeWorkoutSession || !matchingSessionTemplate) return;
    let synced = false;
    const saved = onUpdateState((draft) => {
      synced = syncSessionOrderToTemplate(draft.gym, activeWorkoutSession.id, matchingSessionTemplate.id);
    });
    if (!saved || !synced) return;
    triggerHaptic('success');
    showToast(`Orden guardado en "${matchingSessionTemplate.name}".`, 'success');
  };
  const keepGymScreenAwake = Boolean(
    activeWorkoutSession || (state.gym.activeTimer && !state.gym.activeTimer.pausedAt)
  );
  const wakeLockStatus = useScreenWakeLock(keepGymScreenAwake);

  const handleLiveAdjustWeight = (delta: number) => {
    if (!activeWorkoutSession || !liveCurrentSet) return;
    const currentW = Number(liveCurrentSet.weight) || 0;
    const nextW = Math.max(0, Math.round((currentW + delta) * 10) / 10);
    handleUpdateSet(activeWorkoutSession.id, liveSafeExIdx, liveSafeSetIdx, { weight: nextW });
  };

  const handleLiveAdjustReps = (delta: number) => {
    if (!activeWorkoutSession || !liveCurrentSet) return;
    const currentR = Number(liveCurrentSet.reps) || 0;
    const nextR = Math.max(1, currentR + delta);
    handleUpdateSet(activeWorkoutSession.id, liveSafeExIdx, liveSafeSetIdx, { reps: nextR });
  };

  const advancePositionAfterSetCompletion = (
    exerciseIndex: number,
    setIndex: number,
    detail: { startedTimer: GymActiveTimer | null; session: GymSession | null }
  ) => {
    const nextPos = resolveNextWorkoutPositionAfterSetCompletion(
      detail.session,
      exerciseIndex,
      setIndex,
      Boolean(detail.startedTimer)
    );
    if (!nextPos) return;
    if (nextPos.exerciseIndex !== exerciseIndex) {
      setLiveExIdx(nextPos.exerciseIndex);
    }
    if (nextPos.setIndex !== setIndex || nextPos.exerciseIndex !== exerciseIndex) {
      setLiveSetIdx(nextPos.setIndex);
    }
  };

  const handleLiveCompleteCurrentSet = () => {
    if (!activeWorkoutSession || !liveCurrentSet) return;
    const nextCompleted = !liveCurrentSet.completed;
    handleUpdateSet(
      activeWorkoutSession.id,
      liveSafeExIdx,
      liveSafeSetIdx,
      { completed: nextCompleted },
      (detail) => {
        if (!nextCompleted) return;
        advancePositionAfterSetCompletion(liveSafeExIdx, liveSafeSetIdx, detail);
      }
    );
  };

  return (
    <div className="gym-page w-full min-w-0 space-y-6">
      {/* La sesión activa usa su propio encabezado operativo para priorizar el primer viewport móvil. */}
      {!(activeWorkoutSession && activeTab === 'entrenar') && (
        <div className="gym-page-heading"><PageHeader
          title="Gimnasio"
        /></div>
      )}

      {/* Gym sections */}
      {!(activeWorkoutSession && activeTab === 'entrenar') && (
      <nav aria-label="Secciones de Gimnasio" className="gym-section-nav min-w-0">
        <button
          type="button"
          onClick={() => setActiveTab('entrenar')}
          aria-label={activeWorkoutSession ? 'Continuar entrenamiento' : undefined}
          aria-current={activeTab === 'entrenar' ? 'page' : undefined}
          className="flex min-h-11 min-w-0 items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--blue)]"
        >
          <AppIcon name="dumbbell" className="h-4 w-4" />
          <span className="truncate">{activeWorkoutSession ? 'Continuar' : 'Entrenar'}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rutinas')}
          aria-current={activeTab === 'rutinas' ? 'page' : undefined}
          className="flex min-h-11 min-w-0 items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--blue)]"
        >
          <AppIcon name="list" className="h-4 w-4" />
          <span className="truncate">Rutinas</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('historial')}
          aria-current={activeTab === 'historial' ? 'page' : undefined}
          className="flex min-h-11 min-w-0 items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--blue)]"
        >
          <AppIcon name="history" className="h-4 w-4" />
          <span className="truncate">Historial</span>
          <span className="gym-nav-count hidden sm:inline-flex">
            {performedSessionCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('progresion')}
          aria-current={activeTab === 'progresion' ? 'page' : undefined}
          className="flex min-h-11 min-w-0 items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--blue)]"
        >
          <AppIcon name="activity" className="h-4 w-4" />
          <span className="truncate">Progreso</span>
        </button>
      </nav>
      )}

      {isLowEnergy && todayContext?.dismissedRecommendationKey !== 'gym_low_energy_banner' && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-start justify-between gap-4 animate-in fade-in">
          <div className="flex gap-3 items-start">
            <span className="text-amber-600 dark:text-amber-500 mt-0.5">
              <AppIcon name="bell" className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-amber-900 dark:text-amber-300">Energía baja</h3>
              <p className="text-xs text-amber-800 dark:text-amber-400/80 mt-1 max-w-2xl">
                Tenés energía {todayContext?.energy}/5. Si te sentís cansado, priorizá la técnica, bajá la intensidad o hacé movilidad.
              </p>
            </div>
          </div>
          <button 
            type="button"
            onClick={() => {
              onUpdateState((draft) => {
                const today = todayISO();
                if (!draft.dailyContext) draft.dailyContext = [];
                let entry = draft.dailyContext.find(c => c.date === today);
                if (!entry) {
                  entry = { date: today, sleepHours: null, energy: null, mood: null, connection: null };
                  draft.dailyContext.push(entry);
                }
                entry.dismissedRecommendationKey = 'gym_low_energy_banner';
                entry.updatedAt = new Date().toISOString();
              });
            }}
            className="text-amber-600 hover:text-amber-800 dark:text-amber-500 dark:hover:text-amber-400 p-1 shrink-0 cursor-pointer"
            aria-label="Cerrar aviso de baja energía"
          >
            <AppIcon name="x" className="h-4 w-4" />
          </button>
        </div>
      )}

      {activeWorkoutSession && state.gym.activeTimer && activeTab !== 'entrenar' && (
        <GymRestTimerBar
          state={state}
          onUpdateState={onUpdateState}
          onComplete={handleRestTimerFinish}
          onSkip={handleRestTimerFinish}
          onOpenSettings={() => setIsSettingsModalOpen(true)}
        />
      )}

      {/* TAB 1: ENTRENAR (MODO EN VIVO / HOY) */}
      {activeTab === 'entrenar' && (
        <div className="space-y-6 animate-in fade-in">
          {/* ACTIVE WORKOUT LIVE CONSOLE (COCKPIT MÓVIL) */}
          {activeWorkoutSession ? (
            <ActiveWorkoutView
              session={activeWorkoutSession}
              exerciseIndex={liveSafeExIdx}
              setIndex={liveSafeSetIdx}
              previousSet={livePreviousSet}
              previousSessionBest={livePreviousSessionBest}
              previousGhostSets={liveGhost?.sets || null}
              availablePlates={gymSettings.availablePlates}
              customBars={gymSettings.customBars}
              onAddCustomBar={handleAddCustomBar}
              onDeleteCustomBar={handleDeleteCustomBar}
              configuredRestSeconds={liveConfiguredRestSeconds}
              hasOrderDiffFromTemplate={hasSessionOrderDiff}
              wakeLockStatus={wakeLockStatus}
              completionMotion={setCompletionMotion}
              exerciseSuggestions={COMMON_EXERCISE_SUGGESTIONS}
              activeTimer={state.gym.activeTimer}
              showQuickRestAdjustments={gymSettings.showQuickRestAdjustments}
              onAdjustRestTimer={handleAdjustRestTimer}
              onTogglePauseRestTimer={() => {
                onUpdateState((draft) => {
                  if (draft.gym.activeTimer) {
                    draft.gym.activeTimer = toggleGymRestTimerPause(draft.gym.activeTimer);
                  }
                });
              }}
              onSkipRestTimer={handleRestTimerFinish}
              onCompleteRestTimer={handleRestTimerFinish}
              onToggleMinimizeRest={() => {
                onUpdateState((draft) => {
                  if (draft.gym.activeTimer) {
                    draft.gym.activeTimer.minimized = !draft.gym.activeTimer.minimized;
                  }
                });
              }}
              restTimer={
                state.gym.activeTimer ? (
                  <GymRestTimerBar
                    state={state}
                    onUpdateState={onUpdateState}
                    onComplete={handleRestTimerFinish}
                    onSkip={handleRestTimerFinish}
                    onOpenSettings={() => setIsSettingsModalOpen(true)}
                    nextExerciseName={
                      state.gym.activeTimer.kind === 'exercise' && activeWorkoutSession
                        ? activeWorkoutSession.exercises[
                            typeof state.gym.activeTimer.targetExerciseIndex === 'number'
                              ? state.gym.activeTimer.targetExerciseIndex
                              : findNextPendingExerciseIndex(activeWorkoutSession, liveSafeExIdx)
                          ]?.name || null
                        : null
                    }
                  />
                ) : undefined
              }
              onOpenSettings={() => setIsSettingsModalOpen(true)}
              onSelectExercise={setLiveExIdx}
              onSelectSet={setLiveSetIdx}
              onAdjustWeight={handleLiveAdjustWeight}
              onAdjustReps={handleLiveAdjustReps}
              onUpdateCurrentSet={(updates) =>
                handleUpdateSet(activeWorkoutSession.id, liveSafeExIdx, liveSafeSetIdx, updates)
              }
              onToggleCurrentSet={handleLiveCompleteCurrentSet}
              onToggleSet={(sIdx) => {
                if (!activeWorkoutSession || !liveCurrentEx?.sets[sIdx]) return;
                const targetSet = liveCurrentEx.sets[sIdx];
                const nextCompleted = !targetSet.completed;
                handleUpdateSet(
                  activeWorkoutSession.id,
                  liveSafeExIdx,
                  sIdx,
                  { completed: nextCompleted },
                  (detail) => {
                    if (!nextCompleted || sIdx !== liveSafeSetIdx) return;
                    advancePositionAfterSetCompletion(liveSafeExIdx, sIdx, detail);
                  }
                );
              }}
              onUpdateSetByIndex={(sIdx, updates) =>
                handleUpdateSet(activeWorkoutSession.id, liveSafeExIdx, sIdx, updates)
              }
              onAddSet={(exerciseIndex) => handleAddSet(activeWorkoutSession.id, exerciseIndex)}
              onDeleteSet={(exerciseIndex, setIndex) =>
                handleDeleteSet(activeWorkoutSession.id, exerciseIndex, setIndex)
              }
              onAddExercise={({ name, muscleGroup, equipment, barWeight, initialWeight, initialReps, insertPosition }) =>
                handleAddExerciseToSession(
                  activeWorkoutSession.id,
                  name,
                  muscleGroup,
                  equipment,
                  barWeight,
                  initialWeight,
                  initialReps,
                  insertPosition === 'after_current' ? liveSafeExIdx + 1 : undefined
                )
              }
              onDeleteExercise={(exerciseIndex) =>
                handleDeleteExercise(activeWorkoutSession.id, exerciseIndex)
              }
              onReorderExercise={handleReorderActiveSessionExercise}
              onSaveOrderToTemplate={matchingSessionTemplate ? handleSaveSessionOrderToTemplate : undefined}
              onUpdateEquipment={(exerciseIndex, equipment, barWeight) =>
                handleUpdateExerciseEquipment(activeWorkoutSession.id, exerciseIndex, equipment, barWeight)
              }
              onUpdateBarWeight={(exerciseIndex, barWeight) =>
                handleUpdateExerciseBar(activeWorkoutSession.id, exerciseIndex, barWeight)
              }
              onPropagateExercise={handlePropagateExerciseToHistory}
              onOpenCalculator={(exerciseIndex, setIndex, initialWeight, barWeight) =>
                setCalculatorTarget({
                  sessionId: activeWorkoutSession.id,
                  exerciseIndex,
                  setIndex,
                  initialWeight,
                  barWeight,
                })
              }
              onOpenHistory={setHistoryExercise}
              onOpenHistoryTab={() => setActiveTab('historial')}
              onOpenProgressTab={() => setActiveTab('progresion')}
              onFinish={() => handleFinishWorkout(activeWorkoutSession.id)}
              onDeleteSession={() => handleDeleteSession(activeWorkoutSession.id)}
              onSaveAsTemplate={() => handleSaveSessionAsTemplate(activeWorkoutSession)}
              onEditSessionDate={(date) => handleEditSessionDate(activeWorkoutSession.id, date)}
              onEditSessionWeek={(weekLabel) => handleEditSessionWeek(activeWorkoutSession.id, weekLabel)}
              onEditSessionTimes={(startedAt, finishedAt) =>
                handleEditSessionTimes(activeWorkoutSession.id, startedAt, finishedAt)
              }
            />
          ) : (
            /* NO ACTIVE WORKOUT: TODAY LAUNCHER OR GUIDED START */
            <div className="space-y-6">
              {state.gym.routineTemplates.length === 0 && !todayPresentation && !isRestDayToday ? (
                <GymStarterPanel
                  onLoadPack={handleLoadStarterPack}
                  onCreateCustom={() => {
                    setActiveTab('rutinas');
                    setShowTemplates(true);
                  }}
                  onStartFreeWorkout={() => handleStartWorkout(undefined)}
                />
              ) : (
                <GymWorkoutLauncher
                  launcherRef={launcherRef}
                  plan={launcherPlan}
                  routines={state.gym.routineTemplates}
                  completed={todayPresentation}
                  onSelect={setSessionTemplate}
                  onStart={() => { if (launcherPlan.canStart) handleStartWorkout(sessionTemplate || undefined); }}
                  onToggleRest={handleToggleRestDay}
                  onEditRoutine={(id) => { setActiveTab('rutinas'); if (id) setEditingTemplateId(id); else setShowTemplates(true); }}
                />
              )}

              {GYM_NOTE_PLACEMENTS_ENABLED && <GymNoteSurface notes={state.notes.postits} storageUserId={storageUserId} privacyMode={state.settings.privacyMode} onOpenNote={onOpenNote} />}


            </div>
          )}
        </div>
      )}

      {!activeWorkoutSession && <div hidden={activeTab !== 'entrenar'}>
        <GymActivityCalendar
          sessions={state.gym.sessions}
          restDates={calendarRestDates}
          onOpenSession={(sessionId) => { setCalendarHistorySessionId(sessionId); setActiveTab('historial'); }}
        />
      </div>}

      {/* TAB 2: RUTINAS */}
      {activeTab === 'rutinas' && (
        <div className="space-y-6 animate-in fade-in">
              {/* Routine Templates Manager */}
              <section data-gym-routines className="space-y-4 py-2">
                <div className="flex flex-col gap-3 px-1 sm:flex-row sm:items-end sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="min-w-0">
                      <h2 className="text-lg font-black tracking-tight text-[var(--text)]">Rutinas</h2>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:justify-end">
                    {canReorderRoutineTemplates && (
                      <button
                        type="button"
                        onClick={() => setIsReorderingRoutineList((v) => !v)}
                        data-gym-routines-reorder-toggle="true"
                        aria-pressed={activeReorderRoutineTemplates}
                        aria-label={activeReorderRoutineTemplates ? 'Terminar de reordenar' : 'Reordenar'}
                        title={activeReorderRoutineTemplates ? 'Terminar de reordenar' : 'Reordenar'}
                        className={`inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border text-xs font-semibold transition-colors cursor-pointer outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${
                          activeReorderRoutineTemplates
                            ? 'gap-1.5 px-3 border-[#4F46E5] bg-[#4F46E5]/10 text-[#4F46E5] dark:text-[#818CF8]'
                            : 'w-11 border-[var(--border)] bg-[var(--card)] text-[var(--text-soft)] hover:border-[#4F46E5] hover:text-[var(--text)]'
                        }`}
                      >
                        {activeReorderRoutineTemplates ? (
                          <>
                            <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                            <span>Listo</span>
                          </>
                        ) : (
                          <ArrowUpDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                    )}
                    {state.gym.routineTemplates.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowStarterTemplates((v) => !v)}
                        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-semibold text-[var(--text-soft)] transition-colors hover:border-[#4F46E5] hover:text-[var(--text)] cursor-pointer"
                      >
                        <span>{showStarterTemplates ? 'Ocultar plantillas' : 'Cargar plantilla inicial'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsSettingsModalOpen(true)}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-bold text-[var(--text-soft)] transition-colors hover:border-[var(--blue)] hover:text-[var(--text)]"
                      title="Configurar descansos automáticos"
                    >
                      <AppIcon name="stopwatch" className="h-4 w-4" />
                      <span>Descansos</span>
                    </button>
                    {(state.gym.routineTemplates.length > 0 || showTemplates) && (
                      <button
                        type="button"
                        onClick={() => setShowTemplates((v) => !v)}
                        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-sm font-semibold text-[var(--blue)] transition-colors hover:bg-[var(--surface-muted)]"
                      >
                        <AppIcon name={showTemplates ? 'x' : 'plus'} className="h-4 w-4" />
                        {showTemplates ? 'Cancelar' : 'Nueva rutina'}
                      </button>
                    )}
                  </div>
                </div>

                {showStarterTemplates && state.gym.routineTemplates.length > 0 && (
                  <GymStarterPanel
                    compact
                    onLoadPack={handleLoadStarterPack}
                    onClose={() => setShowStarterTemplates(false)}
                  />
                )}

                {showTemplates && (
                  <div className="rounded-2xl bg-[var(--surface-muted)] p-3 animate-in fade-in sm:p-4">
                    <form onSubmit={handleAddTemplate} className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        aria-label="Nombre de la nueva rutina"
                        value={templateName}
                        onChange={(e) => setTemplateName(e.target.value)}
                        placeholder="Ej. Empuje"
                        className="min-h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--blue)]"
                      />
                      <button
                        type="submit"
                        className="min-h-11 rounded-xl bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg-elevated)] hover:opacity-90"
                      >
                        Crear rutina
                      </button>
                    </form>
                  </div>
                )}

                <div className="gym-routine-list overflow-visible">
                  {state.gym.routineTemplates.length === 0 && !showTemplates && (
                    <GymStarterPanel
                      onLoadPack={handleLoadStarterPack}
                      onCreateCustom={() => setShowTemplates(true)}
                      onStartFreeWorkout={() => handleStartWorkout(undefined)}
                    />
                  )}
                  {state.gym.routineTemplates.map((t, routineIdx) => {
                    const isEditing = editingTemplateId === t.id;
                    const isAppearanceOpen = isEditing && openAppearanceTemplateId === t.id;
                    const isReordering = isEditing && reorderingTemplateId === t.id;
                    const isSelected = sessionTemplate === t.id;
                    const isEmpty = t.exercises.length === 0;
                    const identity = getRoutineIdentity(t.exercises, t.name, t.appearance);
                    const hasLegacyIcon = Boolean(
                      t.appearance?.icon
                      && !ROUTINE_ICON_OPTIONS.some((option) => option.name === t.appearance?.icon)
                    );
                    const routineItemProps = routineTemplatesReorder.getItemProps(routineIdx);
                    const isDraggingRoutine = routineItemProps['data-dragging'] === 'true';
                    return (
                      <article
                        key={t.id}
                        {...routineItemProps}
                        data-gym-routine-card={t.id}
                        data-editing={isEditing || undefined}
                        className={`overflow-visible rounded-2xl border shadow-[var(--card-shadow-subtle)] transition-colors ${
                          isDraggingRoutine
                            ? 'bg-white dark:bg-[#0D111A] border-[#4F46E5] ring-2 ring-[#4F46E5]/50 shadow-xl z-20'
                            : isSelected
                            ? 'bg-[var(--card)] border-[#4F46E5] ring-1 ring-inset ring-[#4F46E5]/25'
                            : 'bg-[var(--card)] border-[var(--border)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 p-2.5 sm:flex-nowrap sm:gap-3 sm:px-4 sm:py-3">
                          {isEditing ? (
                            <div className="flex min-h-14 min-w-0 flex-1 basis-full items-center gap-3 px-1 py-1 sm:basis-auto">
                              <button
                                type="button"
                                data-routine-appearance-toggle="true"
                                aria-label={`Cambiar apariencia de ${t.name}`}
                                aria-expanded={isAppearanceOpen}
                                title={isAppearanceOpen ? 'Ocultar iconos de rutina' : 'Cambiar icono de la rutina'}
                                onClick={() => setOpenAppearanceTemplateId((prev) => (prev === t.id ? null : t.id))}
                                className={`relative shrink-0 rounded-2xl cursor-pointer transition-all outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${
                                  isAppearanceOpen
                                    ? 'ring-2 ring-[#4F46E5] ring-offset-2 ring-offset-[var(--card)]'
                                    : 'hover:ring-2 hover:ring-[#4F46E5]/50'
                                }`}
                              >
                                <RoutineIdentityMark exercises={t.exercises} name={t.name} appearance={t.appearance} compact />
                                <span
                                  aria-hidden="true"
                                  className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--card)] text-[#4F46E5] dark:text-[#818CF8] shadow-xs"
                                >
                                  <AppIcon name="sparkles" className="h-2.5 w-2.5" />
                                </span>
                              </button>
                              <div className="min-w-0 flex-1">
                                <span className="block break-words text-sm font-bold text-[var(--text)] sm:text-base">{t.name}</span>
                                <span className="mt-0.5 block text-xs leading-4 text-[var(--text-soft)]">
                                  {isEmpty ? (
                                    <>
                                      Sin ejercicios{' '}
                                      <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)]">·</span>{' '}
                                      Editá para empezar
                                    </>
                                  ) : (
                                    <>
                                      {t.exercises.length} ejercicio{t.exercises.length === 1 ? '' : 's'}{' '}
                                      <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)]">·</span>{' '}
                                      {t.days?.length ? t.days.map((day) => DAY_LABELS[day]).join(', ') : 'Sin días asignados'}
                                    </>
                                  )}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="flex min-w-0 flex-1 basis-full items-center gap-1 sm:basis-auto">
                              {activeReorderRoutineTemplates && (
                                <button
                                  {...routineTemplatesReorder.getHandleProps(routineIdx, t.name)}
                                  data-gym-routine-handle="true"
                                  className="-ml-1 flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-soft)] hover:text-[var(--text)] cursor-grab active:cursor-grabbing outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
                                >
                                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                              <button
                                type="button"
                                aria-pressed={isSelected}
                                aria-label={`${isEmpty ? 'Rutina sin ejercicios' : 'Seleccionar rutina'}: ${t.name}`}
                                disabled={isEmpty}
                                onClick={() => handleSelectRoutine(t.id)}
                                className={`flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${isEmpty ? 'cursor-not-allowed opacity-75' : 'hover:bg-[var(--surface-muted)] cursor-pointer'} ${isSelected ? 'bg-[#4F46E5]/8' : ''}`}
                              >
                                <RoutineIdentityMark exercises={t.exercises} name={t.name} appearance={t.appearance} compact />
                                <span className="min-w-0 flex-1">
                                  <span className="block break-words text-sm font-bold text-[var(--text)] sm:text-base">{t.name}</span>
                                  <span className="mt-0.5 block text-xs leading-4 text-[var(--text-soft)]">
                                    {isEmpty ? (
                                      <>
                                        Sin ejercicios{' '}
                                        <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)]">·</span>{' '}
                                        Editá para empezar
                                      </>
                                    ) : (
                                      <>
                                        {t.exercises.length} ejercicio{t.exercises.length === 1 ? '' : 's'}{' '}
                                        <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)]">·</span>{' '}
                                        {t.days?.length ? t.days.map((day) => DAY_LABELS[day]).join(', ') : 'Sin días asignados'}
                                      </>
                                    )}
                                  </span>
                                </span>
                                {isSelected && <span className="shrink-0 rounded-full bg-[#4F46E5]/12 px-2 py-0.5 text-[11px] font-bold text-[#4F46E5] dark:text-[#818CF8]">Elegida</span>}
                              </button>
                            </div>
                          )}
                          <div className="ml-auto flex shrink-0 items-center gap-1.5">
                            {!isEmpty && <button
                              type="button"
                              onClick={() => handleStartWorkout(t.id)}
                              className="inline-flex min-h-11 items-center rounded-xl bg-[#4F46E5]/12 px-3 text-xs font-bold text-[#4F46E5] dark:text-[#818CF8] transition-colors hover:bg-[#4F46E5] hover:text-white cursor-pointer outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
                            >
                              Iniciar
                            </button>}
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditing) {
                                  setEditingTemplateId(null);
                                  if (openAppearanceTemplateId === t.id) setOpenAppearanceTemplateId(null);
                                  if (reorderingTemplateId === t.id) setReorderingTemplateId(null);
                                } else {
                                  setEditingTemplateId(t.id);
                                }
                              }}
                              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-xl px-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)] sm:px-3 cursor-pointer outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
                            >
                              <AppIcon name="edit" className="h-4 w-4 text-[var(--text-soft)]" />
                              {isEditing ? 'Cerrar' : 'Editar'}
                            </button>
                            <details className="group relative">
                              <summary aria-label={`Más acciones para ${t.name}`} className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-xl text-[var(--text-soft)] hover:bg-[var(--surface-muted)]">
                                <AppIcon name="more" className="h-5 w-5" />
                              </summary>
                              <div className="absolute right-0 top-12 z-30 w-48 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1.5 shadow-xl">
                                <button type="button" onClick={(event) => {
                                  const menu = event.currentTarget.closest('details');
                                  if (handleDuplicateTemplate(t.id)) {
                                    menu?.removeAttribute('open');
                                    menu?.querySelector('summary')?.focus();
                                  }
                                }} className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]">
                                  Duplicar rutina
                                </button>
                                <button type="button" onClick={() => handleDeleteTemplate(t.id)} className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-sm font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400">
                                  Eliminar rutina
                                </button>
                              </div>
                            </details>
                          </div>
                        </div>

                        {isEditing && (
                          <div data-gym-routine-editor className="space-y-4 border-t border-[var(--border)] bg-[var(--card-subtle)] p-4 animate-in fade-in sm:p-5">
                            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_1.1fr]">
                              <label className="block text-xs font-semibold text-[var(--text-soft)]">
                                Nombre de la rutina
                                <input
                                  type="text"
                                  value={t.name}
                                  onChange={(event) => onUpdateState((draft) => {
                                    updateGymTemplate(draft.gym, t.id, { name: event.target.value });
                                  })}
                                  className="celestian-clean-field mt-1.5 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 text-base font-bold text-[var(--text)] shadow-2xs"
                                />
                              </label>
                              <div>
                                <p className="text-xs font-semibold text-[var(--text-soft)]">Días de entrenamiento</p>
                                <div className="mt-1.5 grid grid-cols-4 gap-1.5 sm:flex" aria-label="Días de rutina">
                                    {DAYS.map((day) => {
                                      const selected = t.days?.includes(day) || false;
                                      return (
                                        <button
                                          key={day}
                                          type="button"
                                          aria-pressed={selected}
                                          onClick={() => handleToggleTemplateDay(t.id, day)}
                                          className={`min-h-11 rounded-xl px-3 text-xs font-semibold cursor-pointer transition-colors outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${selected
                                            ? 'bg-indigo-500/12 text-indigo-700 ring-1 ring-indigo-500/30 dark:text-indigo-300'
                                            : 'bg-[var(--surface-muted)] text-[var(--text-soft)] hover:text-[var(--text)]'
                                          }`}
                                        >
                                          {DAY_LABELS[day].slice(0, 3)}
                                        </button>
                                      );
                                    })}
                                </div>
                              </div>
                            </div>

                            {isAppearanceOpen && (
                              <div
                                data-routine-appearance-panel="true"
                                className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3.5 sm:p-4 animate-in fade-in"
                              >
                                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="flex items-center justify-between gap-2">
                                    <div>
                                      <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-soft)]">Icono de rutina</p>
                                      <p className="mt-0.5 text-xs text-[var(--text-faint)]">
                                        {t.appearance?.icon
                                          ? `Personalizado (${ROUTINE_ICON_LABELS[t.appearance.icon] || t.appearance.icon})`
                                          : `Automático (${identity.label})`}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setOpenAppearanceTemplateId(null)}
                                      aria-label="Cerrar selector de icono"
                                      className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-soft)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)] sm:hidden cursor-pointer"
                                    >
                                      <AppIcon name="x" className="h-4 w-4" />
                                    </button>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      aria-pressed={!t.appearance?.icon}
                                      onClick={() => onUpdateState((draft) => {
                                        updateGymTemplate(draft.gym, t.id, { appearance: null });
                                      })}
                                      className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-colors cursor-pointer ${
                                        !t.appearance?.icon
                                          ? 'bg-[#4F46E5] text-white shadow-xs'
                                          : 'bg-[var(--surface-muted)] text-[var(--text-soft)] hover:text-[var(--text)]'
                                      }`}
                                    >
                                      <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                                      Automático
                                    </button>

                                    <span className="hidden h-5 w-px bg-[var(--border)] sm:inline-block" aria-hidden="true" />

                                    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Icono de rutina" onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
                                      if (event.altKey || event.ctrlKey || event.metaKey) return;
                                      const radios = Array.from((event.currentTarget as HTMLDivElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')) as HTMLButtonElement[];
                                      const current = radios.indexOf(event.target as HTMLButtonElement);
                                      if (current < 0 || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                                      event.preventDefault();
                                      const index = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : (current + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + radios.length) % radios.length;
                                      radios[index]?.focus(); radios[index]?.click();
                                    }}>
                                      {hasLegacyIcon && t.appearance?.icon && (
                                        <button
                                          type="button"
                                          role="radio"
                                          aria-checked="true"
                                          title={ROUTINE_ICON_LABELS[t.appearance.icon] || 'Icono anterior'}
                                          aria-label={`${ROUTINE_ICON_LABELS[t.appearance.icon] || 'Icono anterior'}; selección conservada`}
                                          onClick={() => onUpdateState((draft) => {
                                            updateGymTemplate(draft.gym, t.id, { appearance: { icon: t.appearance?.icon } });
                                          })}
                                          className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-600 ring-2 ring-indigo-500 dark:text-indigo-300"
                                        >
                                          <GymIcon icon={identity.icon} decorative className="h-8 w-8" />
                                        </button>
                                      )}
                                      {ROUTINE_ICON_OPTIONS.map((opt) => {
                                        const isSelectedIcon = t.appearance?.icon === opt.name;
                                        return (
                                          <button
                                            key={opt.name}
                                            type="button"
                                            role="radio"
                                            aria-checked={isSelectedIcon}
                                            tabIndex={isSelectedIcon || (!t.appearance?.icon && opt === ROUTINE_ICON_OPTIONS[0]) ? 0 : -1}
                                            title={opt.label}
                                            aria-label={opt.label}
                                            onClick={() => onUpdateState((draft) => {
                                              updateGymTemplate(draft.gym, t.id, { appearance: { icon: opt.name } });
                                            })}
                                            className={`flex h-11 w-11 items-center justify-center rounded-xl transition-all cursor-pointer ${
                                              isSelectedIcon
                                                ? 'bg-indigo-500/15 text-indigo-600 ring-2 ring-indigo-500 dark:text-indigo-300'
                                                : 'bg-[var(--surface-muted)] text-[var(--text-soft)] hover:bg-[var(--border)] hover:text-[var(--text)]'
                                            }`}
                                          >
                                            <GymIcon icon={opt.icon} decorative className="h-8 w-8" />
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )}

                            {t.exercises.length === 0 ? (
                              <p className="rounded-xl bg-[var(--surface-muted)] px-4 py-5 text-sm text-[var(--text-soft)]">
                                Agregá el primer ejercicio de esta rutina.
                              </p>
                            ) : (
                              <RoutineExercisesEditorList
                                templateId={t.id}
                                exercises={t.exercises}
                                defaultRestSeconds={gymSettings.restBetweenSetsSeconds}
                                customBars={gymSettings.customBars}
                                onAddCustomBar={handleAddCustomBar}
                                onDeleteCustomBar={handleDeleteCustomBar}
                                isReordering={isReordering}
                                onToggleReordering={() => setReorderingTemplateId((prev) => (prev === t.id ? null : t.id))}
                                openExerciseIconKey={openExerciseIconKey}
                                onToggleExerciseIconKey={(key) => setOpenExerciseIconKey((prev) => (prev === key ? null : key))}
                                onReorder={(fromIdx, toIdx) => handleReorderTemplateExercise(t.id, fromIdx, toIdx)}
                                onUpdateExercise={(exIdx, updates) => handleUpdateTemplateExercise(t.id, exIdx, updates)}
                                onConfigureExercise={(exIdx, input) => handleConfigureTemplateExercise(t.id, exIdx, input)}
                                onDeleteExercise={(exIdx) => handleDeleteExerciseFromTemplate(t.id, exIdx)}
                              />
                            )}

                            <TemplateAddExerciseForm
                              customBars={gymSettings.customBars}
                              onAddCustomBar={handleAddCustomBar}
                              onDeleteCustomBar={handleDeleteCustomBar}
                              onAdd={(name, muscle, equipment, barWeight, icon) =>
                                handleAddExerciseToTemplate(t.id, name, muscle, equipment, barWeight, icon)
                              }
                            />
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>

        </div>
      )}

      {/* TAB 3: SESIONES EJECUTADAS */}
      {activeTab === 'historial' && (
        <div ref={historyRootRef} className="space-y-6 animate-in fade-in">
          {staleActiveSessions.length > 0 && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <AppIcon name="bell" className="h-4 w-4 shrink-0" />
                  <span>Tenés {staleActiveSessions.length} sesión(es) de fechas anteriores sin finalizar</span>
                </span>
                <span className="text-[11px] text-[var(--text-soft)]">No bloquean tu entrenamiento de hoy</span>
              </div>
              <div className="space-y-1.5">
                {staleActiveSessions.map((s) => (
                  <div key={s.id} className="flex items-center justify-between text-xs bg-[var(--card)] p-2.5 rounded-xl border border-[var(--border)]">
                    <span className="tabular-nums font-bold text-[var(--text)]">
                      {fmtDate(s.date)} — {s.exercises.length} {s.exercises.length === 1 ? 'ejercicio' : 'ejercicios'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCompleteStaleSession(s.id)}
                        className="min-h-11 px-2.5 py-1 text-xs font-semibold bg-[var(--blue)] hover:bg-[var(--blue-hover)] text-white rounded-lg cursor-pointer"
                      >
                        Finalizar sesión
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDiscardStaleSession(s.id)}
                        className="min-h-11 px-2.5 py-1 text-xs font-semibold text-rose-500 hover:bg-rose-500/10 rounded-lg cursor-pointer"
                      >
                        Descartar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Secondary creation and maintenance actions stay out of the reading flow. */}
          <details className="group rounded-2xl border border-[var(--border)] bg-[var(--card)] px-4 shadow-[var(--card-shadow-subtle)]">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-[var(--text)]">
              <span className="flex items-center gap-2">
                <AppIcon name="plus" className="h-4 w-4 text-[var(--blue)]" />
                <span>Cargar una sesión pasada</span>
              </span>
              <AppIcon name="chevronDown" className="h-4 w-4 text-[var(--text-soft)] transition-transform group-open:rotate-180" />
            </summary>
            <div className="flex flex-col gap-3 border-t border-[var(--border)] py-4 sm:flex-row sm:items-end sm:justify-between">
              <label className="flex flex-1 flex-col gap-1.5 text-xs font-medium text-[var(--text-soft)]">
                Fecha de la sesión
                <input
                  type="date"
                  value={sessionDate}
                  onChange={(e) => setSessionDate(e.target.value)}
                  className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text)]"
                />
              </label>
              <button
                type="button"
                onClick={() => handleAddSession()}
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg-elevated)] hover:opacity-90"
              >
                Crear sesión
              </button>
              <button
                type="button"
                onClick={handleNormalizeAllHistory}
                className="min-h-11 rounded-xl px-3 text-sm font-semibold text-[var(--text-soft)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                title="Revisa el equipamiento y los pesos de barra del historial"
              >
                Revisar datos históricos
              </button>
            </div>
          </details>

          {/* Recent Weeks */}
          {gymHistory.recentWeeks.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] px-5 py-7">
              <h2 className="text-base font-bold text-[var(--text)]">Sin sesiones ejecutadas</h2>
              <p className="mt-1 max-w-xl text-sm text-[var(--text-soft)]">Las rutinas son planes. Acá aparecen los entrenamientos con series registradas; todavía no hay sesiones para mostrar.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => setActiveTab('entrenar')} className="min-h-11 rounded-xl bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg-elevated)] hover:opacity-90">Preparar entrenamiento</button>
                <button type="button" onClick={() => setActiveTab('rutinas')} className="min-h-11 rounded-xl px-3 text-sm font-semibold text-[var(--blue)] hover:bg-[var(--surface-muted)]">Ver rutinas</button>
              </div>
            </div>
          ) : (
            gymHistory.recentWeeks.map((week) => (
              <section key={week.key} className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
                  <h2 className="text-sm font-bold text-[var(--text)]">{week.weekName}</h2>
                  <p className="text-xs text-[var(--text-soft)]">
                    {week.rangeLabel} · {week.sessions.length} sesión{week.sessions.length === 1 ? '' : 'es'}
                  </p>
                </div>

                <div className="space-y-3">
                  {week.sessions.map((session) => (
                    <LatestWorkoutSession
                      key={session.id}
                      initiallyExpanded={session.id === calendarHistorySessionId}
                      session={session}
                      allSessions={allVisibleGymSessions}
                      customBars={gymSettings.customBars}
                      onAddCustomBar={handleAddCustomBar}
                      onDeleteCustomBar={handleDeleteCustomBar}
                      onFinishWorkout={() => handleFinishWorkout(session.id)}
                      onDeleteSession={() => handleDeleteSession(session.id)}
                      onEditSessionDate={(d) => handleEditSessionDate(session.id, d)}
                      onEditSessionWeek={(w) => handleEditSessionWeek(session.id, w)}
                      onSaveAsTemplate={() => handleSaveSessionAsTemplate(session)}
                      onAddExercise={(name, muscle, eq, barW, w, r) =>
                        handleAddExerciseToSession(session.id, name, muscle, eq, barW, w, r)
                      }
                      onDeleteExercise={(exIdx) => handleDeleteExercise(session.id, exIdx)}
                      onAddSet={(exIdx) => handleAddSet(session.id, exIdx)}
                      onUpdateSet={(exIdx, setIdx, updates) =>
                        handleUpdateSet(session.id, exIdx, setIdx, updates)
                      }
                      onDeleteSet={(exIdx, setIdx) => handleDeleteSet(session.id, exIdx, setIdx)}
                      onUpdateExerciseBar={(exIdx, barW) =>
                        handleUpdateExerciseBar(session.id, exIdx, barW)
                      }
                      onUpdateExerciseEquipment={(exIdx, eq, barW) =>
                        handleUpdateExerciseEquipment(session.id, exIdx, eq, barW)
                      }
                      onPropagateExercise={(name, config) =>
                        handlePropagateExerciseToHistory(name, config)
                      }
                      onOpenCalculator={(exIdx, setIdx, initialW, barW) =>
                        setCalculatorTarget({
                          sessionId: session.id,
                          exerciseIndex: exIdx,
                          setIndex: setIdx,
                          initialWeight: initialW,
                          barWeight: barW,
                        })
                      }
                      onOpenHistory={setHistoryExercise}
                      onEditSessionTimes={(s, f) => handleEditSessionTimes(session.id, s, f)}
                    />
                  ))}
                </div>
              </section>
            ))
          )}

          {/* Archived Older Months */}
          {gymHistory.archivedMonths.length > 0 && (
            <div className="space-y-2 pt-4">
              <h3 className="text-xs font-semibold text-[var(--text-soft)]">
                Historial anterior
              </h3>
              {gymHistory.archivedMonths.map((month) => (
                <details
                  key={month.key}
                  className="group rounded-2xl border border-[var(--border)] bg-[var(--card)] overflow-hidden shadow-2xs"
                >
                  <summary className="flex cursor-pointer items-center justify-between p-4 list-none hover:bg-[var(--surface-muted)] transition-colors">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[var(--text)]">{month.label}</span>
                      <span className="text-xs font-semibold text-[var(--text-soft)]">
                        {month.sessionsCount} sesiones
                      </span>
                    </div>
                    <AppIcon name="chevronDown" className="h-4 w-4 text-[var(--text-soft)] group-open:rotate-180 transition-transform" />
                  </summary>

                  <div className="p-4 pt-0 space-y-4 border-t border-[var(--border)] mt-2">
                    {month.weeks.flatMap((w) => w.sessions).map((session) => (
                      <LatestWorkoutSession
                        key={session.id}
                        initiallyExpanded={session.id === calendarHistorySessionId}
                        session={session}
                        allSessions={allVisibleGymSessions}
                        customBars={gymSettings.customBars}
                        onAddCustomBar={handleAddCustomBar}
                        onDeleteCustomBar={handleDeleteCustomBar}
                        onFinishWorkout={() => handleFinishWorkout(session.id)}
                        onDeleteSession={() => handleDeleteSession(session.id)}
                        onEditSessionDate={(d) => handleEditSessionDate(session.id, d)}
                        onEditSessionWeek={(w) => handleEditSessionWeek(session.id, w)}
                        onSaveAsTemplate={() => handleSaveSessionAsTemplate(session)}
                        onAddExercise={(name, muscle, eq, barW, w, r) =>
                          handleAddExerciseToSession(session.id, name, muscle, eq, barW, w, r)
                        }
                        onDeleteExercise={(exIdx) => handleDeleteExercise(session.id, exIdx)}
                        onAddSet={(exIdx) => handleAddSet(session.id, exIdx)}
                        onUpdateSet={(exIdx, setIdx, updates) =>
                          handleUpdateSet(session.id, exIdx, setIdx, updates)
                        }
                        onDeleteSet={(exIdx, setIdx) => handleDeleteSet(session.id, exIdx, setIdx)}
                        onUpdateExerciseBar={(exIdx, barW) =>
                          handleUpdateExerciseBar(session.id, exIdx, barW)
                        }
                        onUpdateExerciseEquipment={(exIdx, eq, barW) =>
                          handleUpdateExerciseEquipment(session.id, exIdx, eq, barW)
                        }
                        onPropagateExercise={(name, config) =>
                          handlePropagateExerciseToHistory(name, config)
                        }
                        onOpenCalculator={(exIdx, setIdx, initialW, barW) =>
                          setCalculatorTarget({
                            sessionId: session.id,
                            exerciseIndex: exIdx,
                            setIndex: setIdx,
                            initialWeight: initialW,
                            barWeight: barW,
                          })
                        }
                        onOpenHistory={setHistoryExercise}
                        onEditSessionTimes={(s, f) => handleEditSessionTimes(session.id, s, f)}
                      />
                    ))}
                  </div>
                </details>
              ))}
            </div>
          )}

          {/* Lazy Loading: Cargar más historial */}
          <div className="pt-4 pb-8 flex flex-col items-center justify-center gap-3">
            {historyFetchError && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <AppIcon name="lock" className="h-4 w-4 shrink-0" />
                <span>{historyFetchError}</span>
              </div>
            )}

            {hasMoreHistoryChunks ? (
              <button
                type="button"
                onClick={handleLoadMoreHistory}
                disabled={isLoadingMoreHistory}
                className="min-h-11 inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--card)] px-5 py-2.5 text-xs font-bold text-[var(--text)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer disabled:opacity-50"
              >
                {isLoadingMoreHistory ? (
                  <>
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--text)] border-t-transparent" />
                    <span>Cargando historial anterior...</span>
                  </>
                ) : (
                  <>
                    <AppIcon name="history" className="h-4 w-4 text-[var(--blue)]" />
                    <span>Cargar más historial</span>
                  </>
                )}
              </button>
            ) : (
              <p className="text-xs text-[var(--text-faint)]">
                {allVisibleGymSessions.length > 0 ? 'Fin del historial de entrenamientos.' : ''}
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: PROGRESIÓN & SALUD */}
      {activeTab === 'progresion' && (
        <div className="space-y-6 animate-in fade-in">
          <section data-gym-progress-overview className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--card-shadow)]">
            <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
              <div>
                <div className="flex items-center gap-2 text-[#4F46E5] dark:text-[#A5A0FF]">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-500/20 bg-indigo-500/12">
                    <AppIcon name="activity" className="h-4 w-4" />
                  </span>
                  <h2 className="text-sm font-bold text-[var(--text)]">Entrenamientos esta semana</h2>
                </div>
                <p className="mt-3 flex items-end gap-2.5 text-[var(--text)]">
                  <span className="text-5xl font-black leading-none tracking-[-0.04em] tabular-nums sm:text-6xl">
                    {calendarOverview.weekCount}
                  </span>
                  <span className="pb-1 text-sm font-semibold leading-tight text-[var(--text-soft)]">
                    {calendarOverview.weekCount === 1 ? 'sesión' : 'sesiones'}<br />esta semana
                  </span>
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-6 border-t border-[var(--border)] pt-4 lg:min-w-80 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
                <div>
                  <dt className="text-xs font-medium text-[var(--text-faint)]">Frecuencia este mes</dt>
                  <dd className="mt-1 text-2xl font-black tabular-nums text-[var(--text)]">
                    {calendarOverview.monthCount}
                    <span className="ml-1 text-xs font-semibold text-[var(--text-soft)]">sesiones</span>
                  </dd>
                </div>
                {gymProgress.frequency.last30Days.volume > 0 && (
                  <div>
                    <dt className="text-xs font-medium text-[var(--text-faint)]">Volumen en 30 días</dt>
                    <dd className="mt-1 text-2xl font-black tabular-nums text-[var(--text)]">
                      {gymProgress.frequency.last30Days.volume.toLocaleString('es-UY')}
                      <span className="ml-1 text-xs font-semibold text-[var(--text-soft)]">kg</span>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </section>

          <div id="gym-body-health" className="scroll-mt-24">
            <div id="qa-focus-peso" tabIndex={-1} className="outline-none">
              <BodyCompositionCard
                state={state}
                onUpdateState={onUpdateState}
                selectedDate={selectedBodyDate}
                onSelectDate={setSelectedBodyDate}
              >
                {!privacy && bodyWeightChartData.length >= 2 && (
                  <BodyWeightHistoryChart
                    data={bodyWeightChartData}
                    selectedDate={selectedBodyDate}
                    onSelectDate={setSelectedBodyDate}
                  />
                )}
              </BodyCompositionCard>
            </div>
          </div>

          {activeExerciseMetric ? (
            <section
              data-gym-exercise-progress
              className="gym-progress-exercise rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5 shadow-[var(--card-shadow)] space-y-3.5"
            >
              {/* Header — same clean structure as Composición corporal */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-500/20 bg-indigo-500/12 text-[#4F46E5] dark:text-[#A5A0FF]">
                    <AppIcon name="activity" className="h-4.5 w-4.5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-[var(--text)]">Evolución por ejercicio</h2>
                    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--text-soft)]">
                      <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-semibold text-[var(--text)]">{activeExerciseMetric.exerciseName}</span>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => setHistoryExercise({ exerciseId: activeExerciseMetric.exerciseId, exerciseName: activeExerciseMetric.exerciseName })}
                        className="inline-flex items-center gap-1 font-bold text-[#4F46E5] dark:text-[#A5A0FF] hover:underline cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 rounded"
                      >
                        <span>Ver ficha completa</span>
                        <AppIcon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="ml-auto flex w-full min-w-0 max-w-full items-center gap-2 sm:w-auto sm:max-w-[260px]">
                  <select
                    aria-label="Elegir ejercicio"
                    value={activeExerciseMetric.key}
                    onChange={(e) => setSelectedExercise(e.target.value)}
                    className="min-h-10 w-full min-w-0 max-w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-xs font-bold text-[var(--text)] outline-none focus:border-[#4F46E5] dark:focus:border-[#A5A0FF] focus-visible:ring-2 focus-visible:ring-indigo-400/35"
                  >
                    {gymProgress.exercises.map((exercise) => (
                      <option key={exercise.key} value={exercise.key}>{exercise.exerciseName}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 4 Metric Boxes — matching Composición corporal */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5">
                <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                    Mejor serie
                  </span>
                  <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                    {activeExerciseMetric.bestSet
                      ? `${activeExerciseMetric.bestSet.weight} kg × ${activeExerciseMetric.bestSet.reps}`
                      : '—'}
                  </strong>
                  <span className={`mt-0.5 block text-[10px] font-semibold ${
                    activeExerciseMetric.state === 'improved'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-[var(--text-faint)]'
                  }`}>
                    {activeExerciseMetric.state === 'improved'
                      ? 'Mejorando'
                      : activeExerciseMetric.state === 'stable'
                        ? 'Estable'
                        : 'Sin tendencia aún'}
                  </span>
                </div>

                <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                    Última ejecución
                  </span>
                  <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                    {activeExerciseMetric.lastExecution ? fmtDate(activeExerciseMetric.lastExecution.date) : '—'}
                  </strong>
                </div>

                <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                    Sesiones en 30 días
                  </span>
                  <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                    {activeExerciseMetric.recentSessionCount}
                  </strong>
                </div>

                <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                    Volumen reciente
                  </span>
                  <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                    {`${activeExerciseMetric.recentVolume.toLocaleString('es-UY')} kg`}
                  </strong>
                  <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">
                    Últimos 30 días
                  </span>
                </div>
              </div>

              {/* Full-width Evolution Chart inside the same card */}
              {liftingChartData.length >= 2 ? (
                <div className="border-t border-[var(--border)]/60 pt-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-[var(--text-soft)]">Carga máxima por sesión</h3>
                    <span className="text-[11px] tabular-nums text-[var(--text-faint)]">
                      {liftingChartData.length} sesiones
                    </span>
                  </div>
                  <div
                    data-exercise-load-chart
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    className="celestian-chart-surface h-44 w-full sm:h-48 rounded-xl outline-none"
                  >
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={liftingChartData} margin={{ top: 8, right: 10, left: -18, bottom: 0 }}>
                        <defs>
                          <linearGradient id="colorLift" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0.22} />
                            <stop offset="95%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.45} vertical={false} />
                        <XAxis
                          dataKey="pointKey"
                          interval="preserveStartEnd"
                          minTickGap={28}
                          padding={{ left: 8, right: 8 }}
                          tickFormatter={(key) => liftingTickByKey.get(String(key)) || ''}
                          tick={{ fill: 'var(--text-faint)', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis domain={[liftMin, liftMax]} tick={{ fill: 'var(--text-faint)', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v} kg`} />
                        <Tooltip content={<CustomChartTooltip unit="kg" />} />
                        <Area
                          type="monotone"
                          dataKey="kg"
                          stroke={CELESTIAN_CHART_STROKE}
                          strokeWidth={2.5}
                          isAnimationActive={false}
                          fillOpacity={1}
                          fill="url(#colorLift)"
                          dot={{ r: 3, fill: CELESTIAN_CHART_STROKE, stroke: 'var(--card)', strokeWidth: 2 }}
                          activeDot={{ r: 4.5, fill: CELESTIAN_CHART_STROKE, stroke: 'var(--card)', strokeWidth: 2 }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              ) : (
                <p data-gym-progress-low-data className="min-w-0 break-words [overflow-wrap:anywhere] rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs text-[var(--text-soft)]">
                  Registrá otra sesión de {activeExercise} para ver el gráfico de carga.
                </p>
              )}
            </section>
          ) : (
            <section data-gym-progress-low-data className="rounded-2xl bg-[var(--surface-muted)] px-5 py-7">
              <h2 className="text-base font-bold text-[var(--text)]">Tu progreso aparecerá acá</h2>
              <p className="mt-1 max-w-xl text-sm text-[var(--text-soft)]">
                Completá series en una sesión para ver última ejecución, mejor serie y evolución por ejercicio.
              </p>
            </section>
          )}

          {gymProgress.exercises.length > 0 && (
            <PersonalRecordsCard state={state} onSelectExercise={setHistoryExercise} />
          )}
        </div>
      )}

      {/* Global Plate Calculator Modal */}
      {calculatorTarget && (
        <GymPlateCalculator
          isOpen={Boolean(calculatorTarget)}
          initialWeight={calculatorTarget.initialWeight}
          initialBarWeight={calculatorTarget.barWeight}
          availablePlates={gymSettings.availablePlates}
          onChangeAvailablePlates={handleChangeAvailablePlates}
          customBars={gymSettings.customBars}
          onAddCustomBar={handleAddCustomBar}
          onDeleteCustomBar={handleDeleteCustomBar}
          onClose={() => setCalculatorTarget(null)}
          onApplyWeight={(totalW, barW) => {
            onUpdateState((draft) => {
              const s = draft.gym.sessions.find((x) => x.id === calculatorTarget.sessionId);
              const ex = s?.exercises[calculatorTarget.exerciseIndex];
              const target = { exerciseId: ex?.id, exerciseIndex: calculatorTarget.exerciseIndex };
              updateGymSessionSet(draft.gym, calculatorTarget.sessionId, target, calculatorTarget.setIndex, {
                weight: totalW,
              });
              updateGymSessionExercise(draft.gym, calculatorTarget.sessionId, target, {
                barWeight: barW,
              });
            });
          }}
        />
      )}

      {/* Workout Completion Summary Modal */}
      {completedSummarySession && (
        <WorkoutSummaryModal
          session={completedSummarySession.session}
          newPRs={completedSummarySession.newPRs}
          streakIncrease={completedSummarySession.streakIncrease}
          onClose={() => setCompletedSummarySession(null)}
        />
      )}

      {/* Exercise History Modal */}
      {historyExercise && (
        <ExerciseHistoryModal
          exerciseName={historyExercise.exerciseName}
          exerciseId={historyExercise.exerciseId}
          sessions={state.gym?.sessions || []}
          onClose={() => setHistoryExercise(null)}
        />
      )}

      {/* Gym Rest Timer Settings Modal */}
      <GymRestSettingsModal
        settings={getGymSettings(state.gym)}
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        onSave={(nextSettings) => {
          return onUpdateState((draft) => {
            draft.gym.settings = {
              ...getGymSettings(draft.gym),
              ...nextSettings,
            };
          });
        }}
      />
    </div>
  );
};

interface TemplateAddExerciseFormProps {
  customBars?: readonly CustomGymBar[];
  onAddCustomBar?: (input: { weightKg: number; label: string }) => CustomGymBar | void;
  onDeleteCustomBar?: (barId: string) => void;
  onAdd: (
    name: string,
    muscleGroup: MuscleGroup,
    equipment: ExerciseEquipment,
    barWeight: number,
    icon?: GymIconName
  ) => boolean | void;
}

interface RoutineExercisesEditorListProps {
  templateId: string;
  exercises: Exercise[];
  defaultRestSeconds: number;
  customBars?: readonly CustomGymBar[];
  onAddCustomBar?: (input: { weightKg: number; label: string }) => CustomGymBar | void;
  onDeleteCustomBar?: (barId: string) => void;
  isReordering: boolean;
  onToggleReordering: () => void;
  openExerciseIconKey: string | null;
  onToggleExerciseIconKey: (key: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onUpdateExercise: (exerciseIndex: number, updates: Partial<Exercise>) => void;
  onConfigureExercise: (
    exerciseIndex: number,
    input: { setsCount?: number; reps?: number; targetWeight?: number; restSeconds?: number }
  ) => void;
  onDeleteExercise: (exerciseIndex: number) => void;
}

const RoutineExercisesEditorList: React.FC<RoutineExercisesEditorListProps> = ({
  templateId,
  exercises,
  defaultRestSeconds,
  customBars,
  onAddCustomBar,
  onDeleteCustomBar,
  isReordering,
  onToggleReordering,
  openExerciseIconKey,
  onToggleExerciseIconKey,
  onReorder,
  onUpdateExercise,
  onConfigureExercise,
  onDeleteExercise,
}) => {
  const reorder = usePointerVerticalReorder({
    itemCount: exercises.length,
    disabled: exercises.length <= 1,
    onReorder,
  });

  useEffect(() => {
    if (!isReordering) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !reorder.isDragging) {
        onToggleReordering();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isReordering, reorder.isDragging, onToggleReordering]);

  return (
    <div className="space-y-2.5" data-routine-reorder-mode={isReordering ? 'true' : 'false'}>
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-semibold text-[var(--text-soft)]">
          Ejercicios ({exercises.length})
        </span>
        {exercises.length > 1 && (
          <button
            type="button"
            onClick={onToggleReordering}
            aria-pressed={isReordering}
            aria-label={isReordering ? 'Terminar de reordenar' : 'Reordenar'}
            title={isReordering ? 'Terminar de reordenar' : 'Reordenar'}
            data-routine-reorder-toggle="true"
            className={`inline-flex min-h-10 items-center justify-center rounded-xl border text-xs font-semibold transition-colors cursor-pointer outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${
              isReordering
                ? 'gap-1.5 px-3 border-[#4F46E5] bg-[#4F46E5]/10 text-[#4F46E5] dark:text-[#818CF8]'
                : 'w-10 border-[var(--border)] bg-[var(--card)] text-[var(--text-soft)] hover:border-[#4F46E5]/50 hover:text-[var(--text)]'
            }`}
          >
            {isReordering ? (
              <>
                <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                <span>Listo</span>
              </>
            ) : (
              <>
                <ArrowUpDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <span className="sr-only">Reordenar</span>
              </>
            )}
          </button>
        )}
      </div>

      {isReordering ? (
        <div className="space-y-1.5" data-routine-compact-list="true">
          {exercises.map((ex, exIdx) => {
            const firstSet = ex.sets?.[0];
            const setsCount = ex.sets?.length || 1;
            const reps = firstSet?.reps ?? 10;
            const targetWeight = firstSet?.weight ?? ex.weight ?? 0;
            const loadLabel = targetWeight > 0
              ? `${targetWeight} kg`
              : ex.equipment === 'corporal'
                ? 'Corporal'
                : '0 kg';
            const itemProps = reorder.getItemProps(exIdx);
            const isDraggingRow = itemProps['data-dragging'] === 'true';

            return (
              <div
                key={ex.id || exIdx}
                {...itemProps}
                {...reorder.getCompactRowDragProps(exIdx)}
                className={`relative flex min-h-12 items-center gap-2 rounded-xl border pr-2.5 pl-0.5 py-1 select-none md:cursor-grab md:active:cursor-grabbing ${
                  isDraggingRow
                    ? 'bg-white dark:bg-[#0D111A] border-[#4F46E5] ring-2 ring-[#4F46E5]/40 shadow-xl z-20'
                    : 'bg-[var(--card)] border-[var(--border)] hover:border-[var(--border-strong)]'
                }`}
              >
                <button
                  {...reorder.getHandleProps(exIdx, ex.name)}
                  className="flex min-h-12 w-12 shrink-0 items-center justify-center rounded-lg text-[var(--text-soft)] hover:text-[var(--text)] cursor-grab active:cursor-grabbing outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
                >
                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="w-5 shrink-0 text-center text-[11px] font-bold tabular-nums text-[var(--text-faint)]">
                  {String(exIdx + 1).padStart(2, '0')}
                </span>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-[#4F46E5] dark:text-indigo-300">
                  <GymExerciseArtwork
                    name={ex.name}
                    equipment={ex.equipment || (ex.barWeight && ex.barWeight > 0 ? 'barra' : undefined)}
                    icon={ex.icon || undefined}
                    compact
                  />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text)]">
                  {ex.name}
                </span>
                <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--text-soft)] pr-1">
                  {setsCount}×{reps}{' '}
                  <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)]">·</span>{' '}
                  {loadLabel}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2.5">
          {exercises.map((ex, exIdx) => {
            const exEq = ex.equipment || (ex.barWeight && ex.barWeight > 0 ? 'barra' : 'mancuerna');
            const hasCustomRest = ex.restSecondsMode === 'custom'
              || (ex.restSecondsMode === undefined && typeof ex.restSeconds === 'number' && ex.restSeconds !== 90);
            const isRestDisabled = ex.restSecondsMode === 'disabled' || ex.timerEnabled === false;
            const exerciseIconKey = `${templateId}-${ex.id || exIdx}`;
            const isIconPickerOpen = openExerciseIconKey === exerciseIconKey;
            const selectedIconOption = ex.icon
              ? GYM_EXERCISE_ICON_OPTIONS.find((opt) => opt.id === ex.icon)
              : null;
            const itemProps = reorder.getItemProps(exIdx);
            const isDraggingCard = itemProps['data-dragging'] === 'true';

            return (
              <section
                key={ex.id || exIdx}
                {...itemProps}
                className={`group relative rounded-2xl p-3 shadow-xs sm:p-4 ${
                  isDraggingCard
                    ? 'bg-white dark:bg-[#0D111A] ring-2 ring-[#4F46E5]/70 shadow-xl z-20'
                    : 'bg-[var(--card)] ring-1 ring-inset ring-[var(--border)]'
                }`}
              >
                <div className="flex items-center gap-2">
                  {exercises.length > 1 && (
                    <button
                      {...reorder.getHandleProps(exIdx, ex.name)}
                      className={`-ml-1 h-11 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-soft)] hover:text-[var(--text)] cursor-grab active:cursor-grabbing transition-opacity outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${
                        isDraggingCard
                          ? 'flex opacity-100'
                          : 'hidden sm:flex sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 focus-visible:opacity-100'
                      }`}
                    >
                      <GripVertical className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleExerciseIconKey(exerciseIconKey)}
                    title="Elegir icono para este ejercicio"
                    aria-label={`Elegir icono de ${ex.name}`}
                    aria-expanded={isIconPickerOpen}
                    className={`relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-all outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70 ${
                      isIconPickerOpen || ex.icon
                        ? 'bg-indigo-500/15 text-[#4F46E5] dark:text-indigo-300 ring-2 ring-[#4F46E5]'
                        : 'bg-indigo-500/10 text-[#4F46E5] dark:text-indigo-300 hover:ring-2 hover:ring-[#4F46E5]/50'
                    }`}
                  >
                    <GymExerciseArtwork
                      name={ex.name}
                      equipment={ex.equipment || (ex.barWeight && ex.barWeight > 0 ? 'barra' : undefined)}
                      icon={ex.icon || undefined}
                      compact
                    />
                    <span className="absolute -bottom-1 -right-1 rounded-md bg-[var(--card)] px-1 text-[9px] font-black tabular-nums text-[var(--text-faint)] ring-1 ring-[var(--border)]">
                      {String(exIdx + 1).padStart(2, '0')}
                    </span>
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="break-words text-sm font-bold text-[var(--text)]">{ex.name}</h4>
                      <button
                        type="button"
                        onClick={() => onToggleExerciseIconKey(exerciseIconKey)}
                        aria-pressed={isIconPickerOpen}
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                          isIconPickerOpen || ex.icon
                            ? 'bg-indigo-500/15 text-[#4F46E5] dark:text-indigo-300 ring-1 ring-indigo-500/30'
                            : 'bg-[var(--surface-muted)] text-[var(--text-soft)] hover:text-[var(--text)]'
                        }`}
                        title="Cambiar icono del ejercicio"
                      >
                        <AppIcon name="sparkles" className="h-3 w-3" />
                        <span>{selectedIconOption ? selectedIconOption.label : 'Icono'}</span>
                      </button>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-soft)]">{ex.muscleGroup || 'Sin grupo muscular'}</p>
                  </div>
                </div>

                {isIconPickerOpen && (
                  <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={!ex.icon}
                        onClick={() => onUpdateExercise(exIdx, { icon: undefined })}
                        className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-colors cursor-pointer ${
                          !ex.icon
                            ? 'bg-[#4F46E5] text-white shadow-xs'
                            : 'bg-[var(--card)] text-[var(--text-soft)] hover:text-[var(--text)]'
                        }`}
                      >
                        <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                        Automático
                      </button>
                      <span className="hidden h-5 w-px bg-[var(--border)] sm:inline-block" aria-hidden="true" />
                      {GYM_EXERCISE_ICON_OPTIONS.map((opt) => {
                        const isSelectedIcon = ex.icon === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.label}
                            aria-label={opt.label}
                            aria-pressed={isSelectedIcon}
                            onClick={() => onUpdateExercise(exIdx, { icon: opt.id })}
                            className={`flex h-10 w-10 items-center justify-center rounded-xl transition-all cursor-pointer ${
                              isSelectedIcon
                                ? 'bg-indigo-500/15 text-indigo-600 ring-2 ring-indigo-500 dark:text-indigo-300'
                                : 'bg-[var(--card)] text-[var(--text-soft)] hover:bg-[var(--border)] hover:text-[var(--text)]'
                            }`}
                          >
                            <GymIcon icon={opt.id} decorative className="h-7 w-7" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
                  <label className="text-xs font-medium text-[var(--text-soft)]">
                    Series
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={20}
                      value={ex.sets.length || 1}
                      onChange={(event) => onConfigureExercise(exIdx, {
                        setsCount: Number(event.target.value),
                      })}
                      className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-transparent bg-[var(--surface-muted)] px-3 text-sm font-semibold tabular-nums text-[var(--text)]"
                    />
                  </label>
                  <label className="text-xs font-medium text-[var(--text-soft)]">
                    Reps
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={1000}
                      value={ex.sets[0]?.reps || 10}
                      onChange={(event) => onConfigureExercise(exIdx, {
                        reps: Number(event.target.value),
                      })}
                      className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-transparent bg-[var(--surface-muted)] px-3 text-sm font-semibold tabular-nums text-[var(--text)]"
                    />
                  </label>
                  <label className="text-xs font-medium text-[var(--text-soft)]">
                    Objetivo (kg)
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.5"
                      value={ex.sets[0]?.weight ?? ex.weight ?? 0}
                      onChange={(event) => onConfigureExercise(exIdx, {
                        targetWeight: Number(event.target.value),
                      })}
                      className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-transparent bg-[var(--surface-muted)] px-3 text-sm font-semibold tabular-nums text-[var(--text)]"
                    />
                  </label>
                  <div className="text-xs font-medium text-[var(--text-soft)]">
                    <label htmlFor={`rest-mode-${templateId}-${ex.id || exIdx}`}>Descanso (s)</label>
                    <div className="mt-1 flex items-center gap-1.5" data-inline-rest-row="true">
                      <select
                        id={`rest-mode-${templateId}-${ex.id || exIdx}`}
                        value={isRestDisabled ? 'disabled' : (hasCustomRest ? 'custom' : 'inherit')}
                        onChange={(event) => {
                          const val = event.target.value;
                          if (val === 'disabled') {
                            onUpdateExercise(exIdx, {
                              restSecondsMode: 'disabled',
                              timerEnabled: false,
                            });
                          } else if (val === 'custom') {
                            onUpdateExercise(exIdx, {
                              restSecondsMode: 'custom',
                              timerEnabled: true,
                              restSeconds: ex.restSeconds && ex.restSeconds > 0 ? ex.restSeconds : defaultRestSeconds,
                            });
                          } else {
                            onUpdateExercise(exIdx, {
                              restSecondsMode: 'inherit',
                              timerEnabled: true,
                            });
                          }
                        }}
                        className="celestian-clean-field min-h-11 min-w-0 flex-1 rounded-xl border border-transparent bg-[var(--surface-muted)] px-2 text-sm font-semibold text-[var(--text)]"
                      >
                        <option value="inherit">General ({defaultRestSeconds} s)</option>
                        <option value="custom">Personalizado</option>
                        <option value="disabled">Sin descanso</option>
                      </select>
                      {hasCustomRest && !isRestDisabled && (
                        <input
                          aria-label={`Descanso personalizado de ${ex.name} en segundos`}
                          type="number"
                          inputMode="numeric"
                          min={15}
                          max={600}
                          step={15}
                          value={ex.restSeconds || defaultRestSeconds}
                          onChange={(event) => onUpdateExercise(exIdx, {
                            restSecondsMode: 'custom',
                            timerEnabled: true,
                            restSeconds: Math.min(600, Math.max(15, Number(event.target.value) || defaultRestSeconds)),
                          })}
                          className="celestian-clean-field min-h-11 w-[72px] shrink-0 rounded-xl border border-[#4F46E5]/35 bg-[var(--bg-elevated)] px-2 text-center text-sm font-semibold tabular-nums text-[var(--text)]"
                        />
                      )}
                    </div>
                  </div>
                </div>

                {/* Compact Footer Controls */}
                <div className="mt-2.5 flex min-w-0 flex-wrap items-center justify-between gap-2" data-exercise-footer-controls="true">
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                    <select
                      aria-label={`Equipamiento de ${ex.name}`}
                      value={exEq}
                      onChange={(e) => {
                        const eq = e.target.value as ExerciseEquipment;
                        const bw = eq === 'barra' ? 20 : 0;
                        onUpdateExercise(exIdx, { equipment: eq, barWeight: bw });
                      }}
                      className="celestian-clean-field min-h-11 w-auto max-w-full rounded-xl border border-transparent bg-[var(--surface-muted)] px-3 text-sm font-semibold text-[var(--text)] cursor-pointer"
                    >
                      <option value="barra">Barra</option>
                      <option value="mancuerna">Mancuerna</option>
                      <option value="polea">Polea</option>
                      <option value="maquina">Máquina</option>
                      <option value="corporal">Peso corporal</option>
                    </select>

                    {exEq === 'barra' && (
                      <div className="min-w-0 max-w-full">
                        <GymBarSelector
                          value={ex.barWeight ?? 20}
                          customBars={customBars}
                          onChange={(nextBar) => onUpdateExercise(exIdx, { barWeight: nextBar })}
                          onAddCustomBar={onAddCustomBar}
                          onDeleteCustomBar={onDeleteCustomBar}
                          ariaLabel={`Peso de barra de ${ex.name}`}
                          selectClassName="celestian-clean-field min-h-11 w-full max-w-[220px] sm:max-w-[260px] rounded-xl border border-transparent bg-[var(--surface-muted)] px-3 text-sm font-semibold tabular-nums text-[var(--text)] cursor-pointer"
                        />
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onDeleteExercise(exIdx)}
                    aria-label={`Eliminar ${ex.name}`}
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400 cursor-pointer"
                  >
                    <AppIcon name="trash" className="h-4 w-4" />
                    <span>Eliminar</span>
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};

const TemplateAddExerciseForm: React.FC<TemplateAddExerciseFormProps> = ({
  customBars,
  onAddCustomBar,
  onDeleteCustomBar,
  onAdd,
}) => {
  const [name, setName] = useState('');
  const [muscleGroup, setMuscleGroup] = useState<MuscleGroup>('Pecho');
  const [equipment, setEquipment] = useState<ExerciseEquipment>('barra');
  const [barWeight, setBarWeight] = useState(20);
  const [customIcon, setCustomIcon] = useState<GymIconName | undefined>(undefined);
  const [showIconPicker, setShowIconPicker] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const saved = onAdd(name.trim(), muscleGroup, equipment, equipment === 'barra' ? barWeight : 0, customIcon);
    if (saved === false) return;
    setName('');
    setCustomIcon(undefined);
    setShowIconPicker(false);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid gap-3 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--card)] p-3 sm:grid-cols-2 lg:grid-cols-[minmax(14rem,1fr)_auto_auto_auto_auto] lg:items-end"
    >
      <div className="sm:col-span-2 lg:col-span-1">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label className="block text-xs font-medium text-[var(--text-soft)]">
            Ejercicio
          </label>
          <button
            type="button"
            onClick={() => setShowIconPicker((v) => !v)}
            aria-pressed={showIconPicker}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors ${
              showIconPicker || customIcon
                ? 'bg-indigo-500/15 text-[#4F46E5] dark:text-indigo-300 ring-1 ring-indigo-500/30'
                : 'bg-[var(--surface-muted)] text-[var(--text-soft)] hover:text-[var(--text)]'
            }`}
          >
            <AppIcon name="sparkles" className="h-3 w-3" />
            <span>{customIcon ? 'Icono elegido' : 'Elegir icono'}</span>
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowIconPicker((v) => !v)}
            title="Elegir icono del ejercicio"
            aria-label="Elegir icono del ejercicio"
            className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-all ${
              showIconPicker || customIcon
                ? 'bg-indigo-500/15 text-[#4F46E5] dark:text-indigo-300 ring-2 ring-[#4F46E5]'
                : 'bg-indigo-500/10 text-[#4F46E5] dark:text-indigo-300 ring-1 ring-inset ring-[var(--border)] hover:ring-2 hover:ring-[#4F46E5]/50'
            }`}
          >
            <GymExerciseArtwork
              name={name.trim() || muscleGroup}
              equipment={name.trim() ? equipment : undefined}
              icon={customIcon}
              compact
            />
          </button>
          <input
            type="text"
            list="template-gym-suggestions"
            aria-label="Nombre del ejercicio de la rutina"
            value={name}
            onChange={(e) => {
              const val = e.target.value;
              setName(val);
              if (val.trim()) {
                setMuscleGroup(inferMuscleGroup(val));
                const inferred = inferExerciseEquipment(val);
                setEquipment(inferred.equipment);
                setBarWeight(inferred.barWeight);
              }
            }}
            placeholder="Ej: Curls, Martillo, Bench press, Pull..."
            className="min-h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text)] outline-none focus:border-[var(--blue)]"
          />
        </div>
        <datalist id="template-gym-suggestions">
          {COMMON_EXERCISE_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>

      {showIconPicker && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3 sm:col-span-2 lg:col-span-full">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={!customIcon}
              onClick={() => setCustomIcon(undefined)}
              className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-colors ${
                !customIcon
                  ? 'bg-[var(--blue)] text-white shadow-xs'
                  : 'bg-[var(--card)] text-[var(--text-soft)] hover:text-[var(--text)]'
              }`}
            >
              <AppIcon name="sparkles" className="h-3.5 w-3.5" />
              Automático
            </button>
            <span className="hidden h-5 w-px bg-[var(--border)] sm:inline-block" aria-hidden="true" />
            {GYM_EXERCISE_ICON_OPTIONS.map((opt) => {
              const isSelected = customIcon === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.label}
                  aria-label={opt.label}
                  aria-pressed={isSelected}
                  onClick={() => setCustomIcon(opt.id)}
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition-all ${
                    isSelected
                      ? 'bg-indigo-500/15 text-indigo-600 ring-2 ring-indigo-500 dark:text-indigo-300'
                      : 'bg-[var(--card)] text-[var(--text-soft)] hover:bg-[var(--border)] hover:text-[var(--text)]'
                  }`}
                >
                  <GymIcon icon={opt.id} decorative className="h-7 w-7" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="min-w-0">
        <label className="mb-1.5 block text-xs font-medium text-[var(--text-soft)]">
          Músculo
        </label>
        <select
          aria-label="Grupo muscular del ejercicio de la rutina"
          value={muscleGroup}
          onChange={(e) => setMuscleGroup(e.target.value as MuscleGroup)}
          className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-semibold text-[var(--text)]"
        >
          {['Pecho', 'Espalda', 'Piernas', 'Hombros', 'Brazos', 'Core', 'Cardio', 'Otros'].map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      <div className="min-w-0">
        <label className="mb-1.5 block text-xs font-medium text-[var(--text-soft)]">
          Equipo
        </label>
        <select
          aria-label="Equipamiento del ejercicio de la rutina"
          value={equipment}
          onChange={(e) => {
            const eq = e.target.value as ExerciseEquipment;
            setEquipment(eq);
            if (eq !== 'barra') {
              setBarWeight(0);
            } else if (barWeight === 0) {
              setBarWeight(20);
            }
          }}
          className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-semibold text-[var(--text)]"
        >
          {EXERCISE_EQUIPMENT_OPTIONS.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      {equipment === 'barra' && (
        <div className="min-w-0">
          <span className="mb-1.5 block text-xs font-medium text-[var(--text-soft)]">
            Barra
          </span>
          <GymBarSelector
            value={barWeight}
            customBars={customBars}
            onChange={setBarWeight}
            onAddCustomBar={onAddCustomBar}
            onDeleteCustomBar={onDeleteCustomBar}
            ariaLabel="Barra del ejercicio de la rutina"
            selectClassName="celestian-clean-field min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-semibold text-[var(--text)]"
          />
        </div>
      )}

      <button
        type="submit"
        className="min-h-11 rounded-xl bg-[var(--blue)] px-4 text-sm font-bold text-white hover:bg-[var(--blue-hover)] sm:col-span-2 lg:col-span-1"
      >
        Agregar
      </button>
    </form>
  );
};

interface WorkoutSessionCardProps {
  session: GymSession;
  allSessions: GymSession[];
  customBars?: readonly CustomGymBar[];
  onAddCustomBar?: (input: { weightKg: number; label: string }) => CustomGymBar | void;
  onDeleteCustomBar?: (barId: string) => void;
  onFinishWorkout: () => void;
  onDeleteSession: () => void;
  onEditSessionDate: (date: string) => void;
  onEditSessionWeek: (weekLabel: string) => void;
  onSaveAsTemplate: () => void;
  onAddExercise: (
    name: string,
    muscleGroup: MuscleGroup,
    equipment: ExerciseEquipment,
    barWeight: number,
    initialWeight: number,
    initialReps: number
  ) => boolean | void;
  onDeleteExercise: (exerciseIndex: number) => void;
  onAddSet: (exerciseIndex: number) => void;
  onUpdateSet: (exerciseIndex: number, setIndex: number, updates: Partial<GymSet>) => void;
  onDeleteSet: (exerciseIndex: number, setIndex: number) => void;
  onUpdateExerciseBar: (exerciseIndex: number, barWeight: number) => void;
  onUpdateExerciseEquipment?: (
    exerciseIndex: number,
    equipment: ExerciseEquipment,
    barWeight: number
  ) => void;
  onPropagateExercise?: (
    name: string,
    config: { equipment: ExerciseEquipment; barWeight: number; muscleGroup?: MuscleGroup }
  ) => void;
  onOpenCalculator: (
    exerciseIndex: number,
    setIndex: number,
    initialWeight: number,
    barWeight: number
  ) => void;
  onOpenHistory?: (target: ExerciseMetricTarget) => void;
  onEditSessionTimes?: (startedAt: string | null, finishedAt: string | null) => void;
  showSessionActions?: boolean;
}

const WorkoutSessionCard: React.FC<WorkoutSessionCardProps> = ({
  session,
  allSessions,
  customBars,
  onAddCustomBar,
  onDeleteCustomBar,
  onFinishWorkout,
  onDeleteSession,
  onEditSessionDate,
  onEditSessionWeek,
  onEditSessionTimes,
  onSaveAsTemplate,
  onAddExercise,
  onDeleteExercise,
  onAddSet,
  onUpdateSet,
  onDeleteSet,
  onUpdateExerciseBar,
  onUpdateExerciseEquipment,
  onPropagateExercise,
  onOpenCalculator,
  onOpenHistory,
  showSessionActions = true,
}) => {
  const [newExName, setNewExName] = useState('');
  const [newExMuscle, setNewExMuscle] = useState<MuscleGroup>('Pecho');
  const [newExEquipment, setNewExEquipment] = useState<ExerciseEquipment>('barra');
  const [newExBar, setNewExBar] = useState(20);
  const [newExWeight, setNewExWeight] = useState('40');
  const [newExReps, setNewExReps] = useState('10');
  const [isEditingHeader, setIsEditingHeader] = useState(false);

  const isActive = session.status === 'active';
  const totalVol = getPerformedGymVolume(session);
  const duration = calculateSessionDuration(session.startedAt, session.finishedAt);
  const setsCount = session.exercises.reduce((s, e) => s + (e.sets?.length || 0), 0);
  const completedCount = session.exercises.reduce(
    (s, e) => s + (e.sets ? e.sets.filter((x) => x.completed).length : 0),
    0
  );

  const handleCreateExercise = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newExName.trim()) return;
    const saved = onAddExercise(
      newExName.trim(),
      newExMuscle,
      newExEquipment,
      newExEquipment === 'barra' ? newExBar : 0,
      Number(newExWeight) || 20,
      Number(newExReps) || 10
    );
    if (saved === false) return;
    setNewExName('');
  };

  return (
    <div
      data-workout-session-card
      className={`rounded-2xl border transition-all p-4 space-y-4 ${
        isActive
          ? 'border-indigo-500/50 bg-[var(--card)] shadow-lg ring-2 ring-indigo-500/20'
          : 'border-[var(--border)] bg-[var(--card)] shadow-2xs'
      }`}
    >
      {/* Session Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div className="flex items-center gap-2">
          {isEditingHeader ? (
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="date"
                value={session.date}
                onChange={(e) => onEditSessionDate(e.target.value)}
                className="px-2 py-1 text-xs tabular-nums font-bold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
              />
              <input
                type="text"
                value={session.weekLabel || ''}
                onChange={(e) => onEditSessionWeek(e.target.value)}
                placeholder="Semana (ej: Semana 1)"
                className="w-28 px-2 py-1 text-xs font-semibold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
              />
              <input
                type="time"
                value={session.startedAt || ''}
                onChange={(e) => onEditSessionTimes?.(e.target.value || null, session.finishedAt || null)}
                className="px-2 py-1 text-xs tabular-nums font-bold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
                title="Hora de inicio"
              />
              <input
                type="time"
                value={session.finishedAt || ''}
                onChange={(e) => onEditSessionTimes?.(session.startedAt || null, e.target.value || null)}
                className="px-2 py-1 text-xs tabular-nums font-bold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
                title="Hora de fin"
              />
              <button
                type="button"
                onClick={() => setIsEditingHeader(false)}
                className="px-2.5 py-1 text-xs font-bold rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-white cursor-pointer"
              >
                OK
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-extrabold tabular-nums text-sm text-[var(--text)]">
                {fmtDate(session.date)}
              </span>
              {session.weekLabel && (
                <span className="px-2 py-0.5 text-[10px] font-extrabold uppercase rounded-md bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
                  {session.weekLabel}
                </span>
              )}
              {duration.minutes > 0 && (
                <span className="px-2 py-0.5 text-[10px] font-bold rounded-md bg-[var(--surface-muted)] text-[var(--text-soft)] border border-[var(--border)] tabular-nums">
                  {duration.formatted}
                </span>
              )}
              {isActive ? (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded-md bg-[var(--blue-soft)] text-[var(--gym-visual-accent)] border border-[var(--border)]">
                  ● En curso
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[10px] font-bold rounded-md bg-[var(--surface-muted)] text-[var(--text-soft)] border border-[var(--border)]">
                  Completado
                </span>
              )}
              <button
                type="button"
                onClick={() => setIsEditingHeader(true)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--text-soft)] hover:text-[var(--blue)] text-xs p-1 cursor-pointer"
                title="Editar fecha, semana u horarios"
                aria-label="Editar fecha, semana u horarios"
              >
                <AppIcon name="edit" className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        {/* Volume & Stats */}
        <div className="flex items-center gap-3">
          <div className="text-right text-xs">
            <span className="tabular-nums font-extrabold text-[var(--text)]">{totalVol} kg</span>
            <span className="text-[10px] text-[var(--text-faint)] block">
              {completedCount}/{setsCount} series
            </span>
          </div>

          {isActive && (
            <button
              type="button"
              onClick={onFinishWorkout}
              className="min-h-11 px-3 py-1 bg-[var(--blue)] hover:bg-[var(--blue-hover)] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              Terminar ✓
            </button>
          )}

          {showSessionActions && (
            <>
              <button
                type="button"
                onClick={onSaveAsTemplate}
                className="text-[11px] font-semibold text-[var(--text-soft)] hover:text-[var(--blue)] cursor-pointer p-1"
                title="Guardar esta rutina como plantilla"
              >
                <AppIcon name="note" className="h-4 w-4" /> Plantilla
              </button>

              <button
                type="button"
                onClick={onDeleteSession}
                className="text-[11px] text-[var(--text-faint)] hover:text-rose-500 cursor-pointer p-1"
                title="Eliminar sesión"
              >
                ✕
              </button>
            </>
          )}
        </div>
      </div>

      {/* Exercises List */}
      <div className="space-y-4">
        {session.exercises.length === 0 ? (
          <p className="py-4 text-xs text-[var(--text-faint)] text-center">
            Sin ejercicios todavía. Agregá uno debajo para comenzar a cargar tus series.
          </p>
        ) : (
          session.exercises.map((exercise, exIdx) => {
            const previousBest = getPreviousSessionBestLabel(allSessions, session.id, exercise.name, exercise.id);
            const exerciseGhost = getExerciseGhostValues(allSessions, {
              exerciseId: exercise.id,
              exerciseName: exercise.name,
            }, session.id);
            const inferred = inferExerciseEquipment(exercise.name);
            const currentEquipment: ExerciseEquipment =
              exercise.equipment ||
              (exercise.barWeight && exercise.barWeight > 0 ? 'barra' : inferred.equipment);
            const currentBarWeight =
              currentEquipment === 'barra' ? (exercise.barWeight ?? inferred.barWeight) : 0;

            return (
              <div
                key={exercise.id || exIdx}
                className="p-3.5 rounded-xl bg-[var(--surface-muted)] border border-[var(--border)] space-y-2.5"
              >
                {/* Exercise Header */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenHistory?.({ exerciseId: exercise.id, exerciseName: exercise.name })}
                      className="text-sm font-extrabold text-[var(--text)] hover:text-[var(--blue)] transition text-left cursor-pointer flex items-center gap-1"
                      title="Ver historial de este ejercicio"
                    >
                      <span>{exercise.name}</span>
                      <span className="text-xs font-normal text-[var(--blue)]">↗</span>
                    </button>
                    {exercise.muscleGroup && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--text-soft)]">
                        {exercise.muscleGroup}
                      </span>
                    )}
                    {previousBest && (
                      <span className="text-[10px] tabular-nums text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-md">
                        Ant: {previousBest}
                      </span>
                    )}
                  </div>

                  {/* Equipment, Bar Weight & Actions */}
                  <div className="flex items-center gap-1.5 text-xs flex-wrap">
                    <select
                      value={currentEquipment}
                      onChange={(e) => {
                        const newEq = e.target.value as ExerciseEquipment;
                        const newBar = newEq === 'barra' ? (currentBarWeight > 0 ? currentBarWeight : 20) : 0;
                        onUpdateExerciseEquipment?.(exIdx, newEq, newBar);
                      }}
                      className="bg-[var(--card)] border border-[var(--border)] rounded-md px-1.5 py-0.5 text-xs font-semibold cursor-pointer text-[var(--text)]"
                    >
                      <option value="barra">Barra</option>
                      <option value="mancuerna">Mancuerna</option>
                      <option value="polea">Polea</option>
                      <option value="maquina">Máquina</option>
                      <option value="corporal">Peso corporal</option>
                    </select>

                    {currentEquipment === 'barra' && (
                      <div className="flex items-center gap-1 text-[11px] text-[var(--text-soft)]">
                        <span>Barra:</span>
                        <GymBarSelector
                          value={currentBarWeight}
                          customBars={customBars}
                          onChange={(nextBar) => onUpdateExerciseBar(exIdx, nextBar)}
                          onAddCustomBar={onAddCustomBar}
                          onDeleteCustomBar={onDeleteCustomBar}
                          ariaLabel={`Barra de ${exercise.name}`}
                          selectClassName="bg-[var(--card)] border border-[var(--border)] rounded-md px-1.5 py-0.5 text-xs tabular-nums font-bold cursor-pointer text-[var(--text)]"
                          compact
                        />
                      </div>
                    )}

                    {onPropagateExercise && (
                      <button
                        type="button"
                        onClick={() =>
                          onPropagateExercise(exercise.name, {
                            equipment: currentEquipment,
                            barWeight: currentBarWeight,
                            muscleGroup: exercise.muscleGroup,
                          })
                        }
                        className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 hover:bg-amber-500/20 font-bold text-[10px] cursor-pointer"
                        title={`Aplicar "${exercise.name}" como ${currentEquipment} en todo el historial`}
                      >
                        Al historial
                      </button>
                    )}

                    {currentEquipment === 'barra' && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenCalculator(
                            exIdx,
                            0,
                            Number(exercise.sets?.[0]?.weight) || 40,
                            currentBarWeight
                          )
                        }
                        className="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 hover:bg-indigo-500/20 font-bold text-[10px] cursor-pointer flex items-center gap-1"
                        title="Calculadora y desglose de discos por lado"
                      >
                        <AppIcon name="dumbbell" className="h-4 w-4" /><span>Discos</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onDeleteExercise(exIdx)}
                      className="text-[var(--text-faint)] hover:text-rose-500 text-xs px-1 cursor-pointer"
                      title="Eliminar ejercicio"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {/* Sets Table */}
                <div className="space-y-2 sm:hidden">
                  {(exercise.sets || []).map((set, setIdx) => {
                    const setWeight = Number(set.weight) || 0;
                    const ghostSet = exerciseGhost?.sets[setIdx];
                    return (
                      <div key={set.id || setIdx} className="rounded-xl bg-[var(--card)] p-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-[var(--text-soft)]">
                              {set.type === 'warmup' ? 'Aprox' : `Serie ${setIdx + 1}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const nextType = set.type === 'warmup' ? 'normal' : 'warmup';
                                onUpdateSet(exIdx, setIdx, { type: nextType });
                              }}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase transition-colors ${
                                set.type === 'warmup'
                                  ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                                  : 'bg-[var(--surface-muted)] text-[var(--text-faint)] hover:text-[var(--text)]'
                              }`}
                              title="Alternar entre serie de aproximación y serie efectiva"
                            >
                              {set.type === 'warmup' ? 'Aprox' : 'Efectiva'}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => onUpdateSet(exIdx, setIdx, { completed: !set.completed })}
                            className={`group inline-flex min-h-[44px] min-w-[44px] items-center gap-2 rounded-xl px-3 text-sm font-semibold active:scale-90 transition-transform ${
                              set.completed
                                ? 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                                : 'bg-[var(--surface-muted)] text-[var(--text-soft)]'
                            }`}
                          >
                            <CompletionCheck checked={Boolean(set.completed)} size="sm" />
                            <span>{set.completed ? 'Realizada' : 'Marcar realizada'}</span>
                          </button>
                        </div>
                        {ghostSet && (
                          <p className="mt-1 text-xs text-[var(--text-faint)]">
                            Anterior: {ghostSet.weight} kg × {ghostSet.reps}
                          </p>
                        )}
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          <label className="text-xs font-medium text-[var(--text-soft)]">
                            Peso (kg)
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              min="0"
                              value={set.weight}
                              onChange={(event) => onUpdateSet(exIdx, setIdx, { weight: Number(event.target.value) || 0 })}
                              className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-bold text-[var(--text)]"
                            />
                          </label>
                          <label className="text-xs font-medium text-[var(--text-soft)]">
                            Reps
                            <input
                              type="number"
                              inputMode="numeric"
                              min="1"
                              value={set.reps}
                              onChange={(event) => onUpdateSet(exIdx, setIdx, { reps: Number(event.target.value) || 0 })}
                              className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-bold text-[var(--text)]"
                            />
                          </label>
                        </div>
                        <div className="mt-2 flex items-center justify-between">
                          {currentEquipment === 'barra' ? (
                            <button
                              type="button"
                              onClick={() => onOpenCalculator(exIdx, setIdx, setWeight, currentBarWeight)}
                              className="min-h-11 rounded-xl px-3 text-sm font-semibold text-[var(--blue)] hover:bg-[var(--surface-muted)]"
                            >
                              Calcular discos
                            </button>
                          ) : <span />}
                          <button
                            type="button"
                            onClick={() => onDeleteSet(exIdx, setIdx)}
                            className="flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                          >
                            <AppIcon name="trash" className="h-4 w-4" />
                            Eliminar
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="text-[10px] uppercase font-bold text-[var(--text-faint)] border-b border-[var(--border)]">
                        <th className="py-1 w-10">Serie</th>
                        <th className="py-1 w-36">Peso Total</th>
                        <th className="py-1 w-32">Carga / Discos</th>
                        <th className="py-1 w-32">Reps</th>
                        <th className="py-1 w-12 text-center">Hecha</th>
                        <th className="py-1 w-8"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {(exercise.sets || []).map((set, setIdx) => {
                        const setWeight = Number(set.weight) || 0;
                        const platePerSide = Math.max(0, (setWeight - currentBarWeight) / 2);
                        const ghostSet = exerciseGhost?.sets[setIdx];

                        return (
                          <tr
                            key={set.id || setIdx}
                            className={`transition-colors ${
                              set.completed ? 'bg-[var(--blue-soft)]' : 'hover:bg-[var(--card)]/50'
                            }`}
                          >
                            <td className="py-1.5 tabular-nums text-[var(--text-soft)]">
                              <div className="flex items-center gap-1">
                                <span className="font-bold">#{setIdx + 1}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextType = set.type === 'warmup' ? 'normal' : 'warmup';
                                    onUpdateSet(exIdx, setIdx, { type: nextType });
                                  }}
                                  className={`rounded px-1 py-0.5 text-[9px] font-extrabold uppercase transition-colors ${
                                    set.type === 'warmup'
                                      ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                                      : 'bg-[var(--surface-muted)] text-[var(--text-faint)] hover:text-[var(--text)]'
                                  }`}
                                  title="Alternar entre serie de aproximación y serie efectiva"
                                >
                                  {set.type === 'warmup' ? 'Aprox' : 'Ef'}
                                </button>
                              </div>
                              {ghostSet && (
                                <div
                                  className="text-[10px] text-[var(--text-faint)] leading-tight whitespace-nowrap"
                                  title={`Sesión previa: ${ghostSet.weight}kg × ${ghostSet.reps}`}
                                >
                                  <span className="opacity-70">Ant:</span> {ghostSet.weight}k×{ghostSet.reps}
                                  {!set.completed &&
                                    (Number(set.weight) !== ghostSet.weight ||
                                      Number(set.reps) !== ghostSet.reps) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateSet(exIdx, setIdx, {
                                            weight: ghostSet.weight,
                                            reps: ghostSet.reps,
                                          })
                                        }
                                        className="ml-1 text-[9px] text-indigo-500 hover:text-indigo-600 dark:text-indigo-400 dark:hover:text-indigo-300 underline cursor-pointer font-sans"
                                        title="Copiar valores de la sesión anterior"
                                      >
                                        Usar
                                      </button>
                                    )}
                                </div>
                              )}
                            </td>
                            <td className="py-1.5">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateSet(exIdx, setIdx, {
                                      weight: Math.max(0, Math.round((setWeight - 2.5) * 10) / 10),
                                    })
                                  }
                                  className="h-11 w-11 rounded-xl bg-[var(--card)] hover:bg-[var(--surface-muted)] border border-[var(--border)] text-[var(--text)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                  title="-2.5 kg"
                                >
                                  −
                                </button>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  step="0.5"
                                  min="0"
                                  placeholder={ghostSet ? String(ghostSet.weight) : undefined}
                                  value={set.weight}
                                  onChange={(e) =>
                                    onUpdateSet(exIdx, setIdx, {
                                      weight: Number(e.target.value) || 0,
                                    })
                                  }
                                  className="celestian-clean-field h-11 w-16 px-1.5 text-xs tabular-nums font-bold rounded-xl bg-[var(--card)] border border-[var(--border)] text-[var(--text)] text-center"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateSet(exIdx, setIdx, {
                                      weight: Math.round((setWeight + 2.5) * 10) / 10,
                                    })
                                  }
                                  className="h-11 w-11 rounded-xl bg-[var(--card)] hover:bg-[var(--surface-muted)] border border-[var(--border)] text-[var(--text)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                  title="+2.5 kg"
                                >
                                  +
                                </button>
                                {currentEquipment === 'barra' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenCalculator(exIdx, setIdx, setWeight, currentBarWeight)
                                    }
                                    className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--card)] flex items-center justify-center text-[var(--blue)] hover:bg-[var(--blue-soft)] cursor-pointer shrink-0"
                                    title="Calcular discos para esta serie"
                                  >
                                    <AppIcon name="dumbbell" className="h-4 w-4" />
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-1.5 tabular-nums text-[11px] text-[var(--text-soft)]">
                              {currentEquipment === 'barra' && (
                                <button type="button"
                                  onClick={() =>
                                    onOpenCalculator(exIdx, setIdx, setWeight, currentBarWeight)
                                  }
                                  className="min-h-11 cursor-pointer hover:underline text-[var(--blue)] font-bold"
                                >
                                  {platePerSide > 0 ? `${platePerSide} kg/lado` : 'Solo barra'}
                                </button>
                              )}
                              {currentEquipment === 'mancuerna' && (
                                <span className="font-semibold text-[var(--text-soft)]">
                                  {setWeight > 0 ? `${setWeight} kg manc.` : '—'}
                                </span>
                              )}
                              {currentEquipment === 'polea' && (
                                <span className="font-semibold text-[var(--text-soft)]">
                                  {setWeight > 0 ? `${setWeight} kg polea` : '—'}
                                </span>
                              )}
                              {currentEquipment === 'maquina' && (
                                <span className="font-semibold text-[var(--text-soft)]">
                                  {setWeight > 0 ? `${setWeight} kg máq.` : '—'}
                                </span>
                              )}
                              {currentEquipment === 'corporal' && (
                                <span className="font-semibold text-[var(--text-soft)]">
                                  {setWeight > 0 ? `+${setWeight} kg lastre` : 'Corporal'}
                                </span>
                              )}
                            </td>
                            <td className="py-1.5">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateSet(exIdx, setIdx, {
                                      reps: Math.max(1, Number(set.reps) - 1),
                                    })
                                  }
                                  className="h-11 w-11 rounded-xl bg-[var(--card)] hover:bg-[var(--surface-muted)] border border-[var(--border)] text-[var(--text)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                  title="-1 rep"
                                >
                                  −
                                </button>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min="1"
                                  placeholder={ghostSet ? String(ghostSet.reps) : undefined}
                                  value={set.reps}
                                  onChange={(e) =>
                                    onUpdateSet(exIdx, setIdx, {
                                      reps: Number(e.target.value) || 0,
                                    })
                                  }
                                  className="celestian-clean-field h-11 w-14 px-1.5 text-xs tabular-nums font-bold rounded-xl bg-[var(--card)] border border-[var(--border)] text-[var(--text)] text-center"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateSet(exIdx, setIdx, {
                                      reps: Number(set.reps) + 1,
                                    })
                                  }
                                  className="h-11 w-11 rounded-xl bg-[var(--card)] hover:bg-[var(--surface-muted)] border border-[var(--border)] text-[var(--text)] font-bold text-xs flex items-center justify-center cursor-pointer shrink-0"
                                  title="+1 rep"
                                >
                                  +
                                </button>
                              </div>
                            </td>
                            <td className="py-1.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateSet(exIdx, setIdx, { completed: !set.completed })
                                }
                                aria-label={set.completed ? 'Desmarcar serie' : 'Marcar serie como realizada'}
                                className="group min-h-[44px] min-w-[44px] rounded-xl inline-flex items-center justify-center transition-all hover:bg-[var(--surface-muted)] active:scale-90 cursor-pointer"
                              >
                                <CompletionCheck checked={Boolean(set.completed)} size="md" />
                              </button>
                            </td>
                            <td className="py-1.5 text-right">
                              <button
                                type="button"
                                onClick={() => onDeleteSet(exIdx, setIdx)}
                                aria-label="Eliminar serie"
                                className="h-11 w-11 rounded-xl inline-flex items-center justify-center text-[var(--text-faint)] hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                              >
                                <AppIcon name="x" className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Set Actions */}
                <div className="flex items-center justify-between pt-1 border-t border-[var(--border)]">
                  <button
                    type="button"
                    onClick={() => onAddSet(exIdx)}
                    className="inline-flex min-h-11 sm:min-h-0 items-center gap-1 px-1.5 sm:px-0 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    <AppIcon name="plus" className="h-3.5 w-3.5" />
                    <span>Agregar serie</span>
                  </button>
                  <span className="text-[10px] text-[var(--text-faint)]">
                    Descanso: {exercise.restSecondsMode === 'custom' && typeof exercise.restSeconds === 'number'
                      ? `${exercise.restSeconds}s personalizado`
                      : 'configuración general'}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Form to add an exercise to this session */}
      <form
        onSubmit={handleCreateExercise}
        className="p-3 bg-[var(--surface-muted)] border border-dashed border-[var(--border)] rounded-xl flex flex-wrap items-end gap-2"
      >
        <div className="flex-1 min-w-[160px]">
          <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
            Nuevo ejercicio
          </label>
          <input
            type="text"
            list="gym-suggestions"
            value={newExName}
            onChange={(e) => {
              const val = e.target.value;
              setNewExName(val);
              if (val) {
                setNewExMuscle(inferMuscleGroup(val));
                const inferred = inferExerciseEquipment(val);
                setNewExEquipment(inferred.equipment);
                setNewExBar(inferred.barWeight);
              }
            }}
            placeholder="Ej: Press banca plano"
            className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] outline-hidden focus:border-[var(--blue)]"
          />
          <datalist id="gym-suggestions">
            {COMMON_EXERCISE_SUGGESTIONS.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>

        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
            Músculo
          </label>
          <select
            value={newExMuscle}
            onChange={(e) => setNewExMuscle(e.target.value as MuscleGroup)}
            className="px-2 py-1.5 text-xs font-semibold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] cursor-pointer"
          >
            {['Pecho', 'Espalda', 'Piernas', 'Hombros', 'Brazos', 'Core', 'Cardio', 'Otros'].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
            Tipo
          </label>
          <select
            value={newExEquipment}
            onChange={(e) => {
              const eq = e.target.value as ExerciseEquipment;
              setNewExEquipment(eq);
              if (eq !== 'barra') {
                setNewExBar(0);
              } else if (newExBar === 0) {
                setNewExBar(20);
              }
            }}
            className="px-2 py-1.5 text-xs font-semibold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] cursor-pointer"
          >
            {EXERCISE_EQUIPMENT_OPTIONS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        {newExEquipment === 'barra' && (
          <div>
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
              Barra
            </span>
            <GymBarSelector
              value={newExBar}
              customBars={customBars}
              onChange={setNewExBar}
              onAddCustomBar={onAddCustomBar}
              onDeleteCustomBar={onDeleteCustomBar}
              ariaLabel="Barra del nuevo ejercicio"
              selectClassName="px-2 py-1.5 text-xs font-semibold rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] cursor-pointer"
              compact
            />
          </div>
        )}

        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
            Peso kg
          </label>
          <input
            type="number"
            inputMode="decimal"
            step="0.5"
            value={newExWeight}
            onChange={(e) => setNewExWeight(e.target.value)}
            className="celestian-clean-field min-h-11 sm:min-h-0 w-20 sm:w-16 px-2 py-1.5 text-xs tabular-nums rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
          />
        </div>

        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] mb-1">
            Reps
          </label>
          <input
            type="number"
            inputMode="numeric"
            value={newExReps}
            onChange={(e) => setNewExReps(e.target.value)}
            className="celestian-clean-field min-h-11 sm:min-h-0 w-16 sm:w-14 px-2 py-1.5 text-xs tabular-nums rounded-lg bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
          />
        </div>

        <button
          type="submit"
          className="inline-flex min-h-11 sm:min-h-0 items-center justify-center gap-1.5 px-3.5 py-1.5 bg-[#4F46E5] hover:bg-[#4338CA] text-white text-xs font-bold rounded-lg cursor-pointer transition-all shadow-2xs"
        >
          <AppIcon name="plus" className="h-3.5 w-3.5" />
          <span>Añadir</span>
        </button>
      </form>
    </div>
  );
};

const EQUIPMENT_LABELS: Record<ExerciseEquipment, string> = {
  barra: 'Barra',
  mancuerna: 'Mancuernas',
  polea: 'Polea',
  maquina: 'Máquina',
  corporal: 'Peso corporal',
};

const LatestWorkoutSession: React.FC<WorkoutSessionCardProps & { initiallyExpanded?: boolean }> = React.memo((props) => {
  const { session, allSessions, onDeleteSession, onSaveAsTemplate } = props;
  const [isExpanded, setIsExpanded] = useState(Boolean(props.initiallyExpanded));
  const [isEditing, setIsEditing] = useState(false);
  const presentation = useMemo(
    () => buildGymSessionPresentation(session, allSessions),
    [allSessions, session]
  );

  const secondaryActions = (
    <details className="group relative">
      <summary
        aria-label="Más acciones de la sesión"
        className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-xl text-[var(--text-soft)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
      >
        <AppIcon name="more" className="h-5 w-5" />
      </summary>
      <div className="absolute right-0 top-12 z-20 w-52 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1.5 shadow-xl">
        <button
          type="button"
          onClick={onSaveAsTemplate}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-muted)]"
        >
          <AppIcon name="repeat" className="h-4 w-4 text-[var(--text-soft)]" />
          Guardar como plantilla
        </button>
        <button
          type="button"
          onClick={onDeleteSession}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
        >
          <AppIcon name="trash" className="h-4 w-4" />
          Eliminar sesión
        </button>
      </div>
    </details>
  );

  if (isEditing) {
    return (
      <div data-historical-session-editor className="space-y-3">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-muted)] px-3 py-2">
          <div>
            <p className="text-sm font-bold text-[var(--text)]">Editando sesión</p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="min-h-11 rounded-xl px-3 text-sm font-semibold text-[var(--blue)] hover:bg-[var(--card)]"
            >
              Volver al detalle
            </button>
            {secondaryActions}
          </div>
        </div>
        <WorkoutSessionCard {...props} showSessionActions={false} />
      </div>
    );
  }

  return (
    <article
      data-latest-session-summary
      data-history-session-summary
      data-gym-history-session={session.id}
      tabIndex={-1}
      style={{ scrollMarginTop: 96 }}
      className="overflow-visible rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--card-shadow-subtle)] transition-all hover:border-[var(--border-strong)]"
    >
      <div className="p-3.5 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-[#4F46E5] dark:text-indigo-300">
              <AppIcon name="calendar" className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <time className="text-xs font-semibold text-[var(--text-soft)]" dateTime={session.date}>
                  {formatGymSessionDateTime(session)}
                </time>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--gym-visual-accent)]">
                  <AppIcon name="check" className="h-3 w-3" />
                  Completada
                </span>
                {presentation.durationLabel && (
                  <span className="text-[10px] font-semibold text-[var(--text-faint)]" title="Tiempo entre las horas de inicio y fin guardadas">
                    · {presentation.durationLabel}
                  </span>
                )}
                {presentation.prExerciseCount > 0 && (
                  <span className="text-[10px] font-bold text-amber-600 dark:text-amber-300">
                    · {presentation.prExerciseCount} PR{presentation.prExerciseCount === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <h3 className="mt-0.5 break-words text-base font-black tracking-tight text-[var(--text)] sm:text-lg">
                {presentation.name}
              </h3>
              {session.exercises.length > 0 && (
                <p className="mt-0.5 break-words text-xs text-[var(--text-soft)]">
                  {session.exercises.map((e) => e.name).join(' · ')}
                </p>
              )}
            </div>
          </div>
          {secondaryActions}
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--border)]/70 pt-3 sm:grid-cols-[1.2fr_repeat(4,minmax(0,1fr))] sm:items-end">
          {presentation.volumeKg > 0 && (
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">Volumen</dt>
              <dd className="mt-0.5 text-2xl font-black tracking-tight tabular-nums text-[var(--text)]">
                {presentation.volumeKg.toLocaleString('es-UY')}
                <span className="ml-1 text-xs font-semibold text-[var(--text-soft)]">kg</span>
              </dd>
            </div>
          )}
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">Series realizadas</dt>
            <dd className="mt-0.5 text-base font-black tabular-nums text-[var(--text)]">{presentation.completedSetCount}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">Ejercicios</dt>
            <dd className="mt-0.5 text-base font-black tabular-nums text-[var(--text)]">{presentation.exerciseCount}</dd>
          </div>
          {presentation.durationLabel && (
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]" title="Diferencia entre la hora de inicio y la hora de fin guardadas">Tiempo registrado</dt>
              <dd className="mt-0.5 text-base font-black tabular-nums text-[var(--text)]">{presentation.durationLabel}</dd>
            </div>
          )}
          {presentation.prExerciseCount > 0 && (
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">Mejores marcas</dt>
              <dd className="mt-0.5 text-base font-black tabular-nums text-amber-600 dark:text-amber-300">
                {presentation.prExerciseCount} PR{presentation.prExerciseCount === 1 ? '' : 's'}
              </dd>
            </div>
          )}
        </dl>

        <div className="mt-3.5 flex flex-col gap-2 rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-xs text-[var(--text-soft)]">
            {presentation.bestSet ? (
              <>
                <span className="font-bold text-[var(--text-faint)]">Mejor serie: </span>
                <span className="font-semibold text-[var(--text)] break-words [overflow-wrap:anywhere]">
                  {presentation.bestSet.exerciseName} · <strong className="tabular-nums">{presentation.bestSet.weight} kg × {presentation.bestSet.reps}</strong>
                </span>
              </>
            ) : (
              <>
                <span className="font-bold text-[var(--text-faint)]">Mejor serie: </span>
                <span>Sin una mejor serie registrada.</span>
              </>
            )}
          </p>
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => setIsExpanded((value) => !value)}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold text-[var(--blue)] transition-colors hover:bg-[var(--card)]"
          >
            {isExpanded ? 'Ocultar detalle' : 'Ver detalle'}
            <AppIcon name={isExpanded ? 'chevronUp' : 'chevronDown'} className="h-4 w-4" />
          </button>
        </div>
      </div>

      {isExpanded && (
        <div data-latest-session-detail className="border-t border-[var(--border)] bg-[var(--card-subtle)] px-4 py-4 sm:px-5">
          <div className="divide-y divide-[var(--border)]">
            {session.exercises.map((exercise, exerciseIndex) => {
              const inferred = inferExerciseEquipment(exercise.name);
              const equipment = exercise.equipment ||
                (exercise.barWeight && exercise.barWeight > 0 ? 'barra' : inferred.equipment);
              const previousBest = getPreviousSessionBestLabel(allSessions, session.id, exercise.name, exercise.id);
              return (
                <section key={exercise.id || exerciseIndex} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <div className="flex items-center gap-2.5">
                      <GymExerciseArtwork
                        name={exercise.name}
                        equipment={exercise.equipment || (exercise.barWeight && exercise.barWeight > 0 ? 'barra' : undefined)}
                        className="gym-history-exercise-icon"
                      />
                      <div>
                        <h4 className="text-sm font-bold text-[var(--text)]">{exercise.name}</h4>
                        <p className="text-xs text-[var(--text-soft)]">
                          {[exercise.muscleGroup, EQUIPMENT_LABELS[equipment]].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                    </div>
                    {previousBest && (
                      <p className="text-xs text-[var(--text-soft)] sm:text-right">
                        Referencia anterior: <span className="tabular-nums font-semibold text-[var(--text)]">{previousBest}</span>
                      </p>
                    )}
                  </div>

                  <div className="mt-3 space-y-1">
                    {(exercise.sets || []).map((set, setIndex) => (
                      <div
                        key={set.id || setIndex}
                        className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-2.5 hover:bg-[var(--surface-muted)]"
                      >
                        <span className="text-[11px] font-semibold text-[var(--text-faint)]">
                          {set.type === 'warmup' ? (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300 border border-amber-500/20">Aprox</span>
                          ) : (
                            `Serie ${setIndex + 1}`
                          )}
                        </span>
                        <span className="text-right text-sm font-black tabular-nums text-[var(--text)]">
                          {Number(set.weight) || 0} kg × {Number(set.reps) || 0}
                        </span>
                        {set.completed ? (
                          <span className="h-2 w-2 rounded-full bg-[var(--gym-visual-accent)]" aria-label="Serie realizada" />
                        ) : (
                          <span className="text-[10px] font-semibold text-[var(--text-faint)]">No realizada</span>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>

          <div className="mt-4 flex justify-end border-t border-[var(--border)] pt-3">
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-xs font-bold text-[var(--text)] transition-colors hover:border-[var(--blue)]"
            >
              <AppIcon name="edit" className="h-3.5 w-3.5 text-[var(--blue)]" />
              Editar sesión
            </button>
          </div>
        </div>
      )}
    </article>
  );
});
