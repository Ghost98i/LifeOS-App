import type { Gym, GymActiveTimer, GymSession, LifeOSState, ViewType } from '../types';
import { isModuleEnabled, isUserPendingOnboarding } from './moduleVisibility';

export const GYM_ACTIVE_RESUME_STORAGE_KEY = 'lifeos-gym-active-resume-v1';

export interface GymActiveRestResume {
  startedAt: number;
  endsAt: number;
  durationSec: number;
  exerciseId?: string;
  setIndex?: number;
  kind?: 'set' | 'exercise';
  setId?: string | null;
  exerciseIndex?: number;
  targetExerciseIndex?: number;
  minimized?: boolean;
  pausedAt?: number | null;
  remainingSecondsWhenPaused?: number | null;
}

export interface GymActiveResumeState {
  sessionId: string;
  activeExerciseId: string;
  activeExerciseIndex?: number;
  activeSetIndex?: number;
  rest: GymActiveRestResume | null;
  updatedAt: number;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function hasActiveGymSession(gym: Gym | null | undefined): boolean {
  if (!gym || !Array.isArray(gym.sessions)) return false;
  return gym.sessions.some((session) => session && session.status === 'active');
}

export function resolveInitialAppView(
  state: LifeOSState,
  storageBackend: 'localStorage' | 'ninguno' | 'claude'
): ViewType {
  if (isUserPendingOnboarding(state, storageBackend)) return 'dashboard';
  if (!isModuleEnabled(state, 'gimnasio')) return 'dashboard';
  return hasActiveGymSession(state.gym) ? 'gimnasio' : 'dashboard';
}

export function hasStoredActiveGymSessionHint(): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    if (storage.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY)) return true;
    const rawState = storage.getItem('lifeos-state-v1');
    if (rawState && rawState.includes('"status":"active"')) return true;
    return false;
  } catch {
    return false;
  }
}

function sanitizeRestResume(raw: unknown): GymActiveRestResume | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const endsAt = Number(rec.endsAt);
  const durationSec = Number(rec.durationSec);
  if (!Number.isFinite(endsAt) || endsAt <= 0) return null;
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 90;
  const rawStartedAt = Number(rec.startedAt);
  const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0
    ? rawStartedAt
    : endsAt - safeDuration * 1000;

  const rest: GymActiveRestResume = {
    startedAt,
    endsAt,
    durationSec: safeDuration,
  };
  if (typeof rec.exerciseId === 'string' && rec.exerciseId.trim()) {
    rest.exerciseId = rec.exerciseId.trim();
  }
  if (typeof rec.setIndex === 'number' && Number.isInteger(rec.setIndex) && rec.setIndex >= 0) {
    rest.setIndex = rec.setIndex;
  }
  if (rec.kind === 'exercise' || rec.kind === 'set') {
    rest.kind = rec.kind;
  }
  if (typeof rec.setId === 'string') {
    rest.setId = rec.setId;
  } else if (rec.setId === null) {
    rest.setId = null;
  }
  if (typeof rec.exerciseIndex === 'number' && Number.isInteger(rec.exerciseIndex) && rec.exerciseIndex >= 0) {
    rest.exerciseIndex = rec.exerciseIndex;
  }
  if (typeof rec.targetExerciseIndex === 'number' && Number.isInteger(rec.targetExerciseIndex) && rec.targetExerciseIndex >= 0) {
    rest.targetExerciseIndex = rec.targetExerciseIndex;
  }
  if (rec.minimized === true) {
    rest.minimized = true;
  }
  if (typeof rec.pausedAt === 'number' && Number.isFinite(rec.pausedAt) && rec.pausedAt > 0) {
    rest.pausedAt = rec.pausedAt;
    if (
      typeof rec.remainingSecondsWhenPaused === 'number'
      && Number.isFinite(rec.remainingSecondsWhenPaused)
      && rec.remainingSecondsWhenPaused >= 0
    ) {
      rest.remainingSecondsWhenPaused = rec.remainingSecondsWhenPaused;
    }
  }
  return rest;
}

export function loadGymActiveResume(expectedSessionId?: string | null): GymActiveResumeState | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
      return null;
    }
    const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : '';
    if (!sessionId) {
      storage.removeItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
      return null;
    }
    if (expectedSessionId !== undefined) {
      if (!expectedSessionId || sessionId !== expectedSessionId) {
        storage.removeItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
        return null;
      }
    }
    const activeExerciseId = typeof parsed.activeExerciseId === 'string' ? parsed.activeExerciseId : '';
    const activeExerciseIndex =
      typeof parsed.activeExerciseIndex === 'number'
      && Number.isInteger(parsed.activeExerciseIndex)
      && parsed.activeExerciseIndex >= 0
        ? parsed.activeExerciseIndex
        : undefined;
    const activeSetIndex =
      typeof parsed.activeSetIndex === 'number'
      && Number.isInteger(parsed.activeSetIndex)
      && parsed.activeSetIndex >= 0
        ? parsed.activeSetIndex
        : undefined;
    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
      ? parsed.updatedAt
      : Date.now();
    return {
      sessionId,
      activeExerciseId,
      ...(activeExerciseIndex !== undefined ? { activeExerciseIndex } : {}),
      ...(activeSetIndex !== undefined ? { activeSetIndex } : {}),
      rest: sanitizeRestResume(parsed.rest),
      updatedAt,
    };
  } catch {
    try {
      storage.removeItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

export function saveGymActiveResume(record: GymActiveResumeState): boolean {
  const storage = getStorage();
  if (!storage || !record.sessionId) return false;
  try {
    const payload: GymActiveResumeState = {
      sessionId: record.sessionId,
      activeExerciseId: record.activeExerciseId || '',
      ...(typeof record.activeExerciseIndex === 'number' && record.activeExerciseIndex >= 0
        ? { activeExerciseIndex: Math.floor(record.activeExerciseIndex) }
        : {}),
      ...(typeof record.activeSetIndex === 'number' && record.activeSetIndex >= 0
        ? { activeSetIndex: Math.floor(record.activeSetIndex) }
        : {}),
      rest: record.rest ? sanitizeRestResume(record.rest) : null,
      updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
    };
    storage.setItem(GYM_ACTIVE_RESUME_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearGymActiveResume(expectedSessionId?: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (expectedSessionId) {
      const existing = loadGymActiveResume();
      if (existing && existing.sessionId !== expectedSessionId) return;
    }
    storage.removeItem(GYM_ACTIVE_RESUME_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function buildGymRestResume(
  timer: GymActiveTimer | null | undefined,
  session?: GymSession | null
): GymActiveRestResume | null {
  if (!timer || !Number.isFinite(timer.endsAt) || timer.endsAt <= 0) return null;
  const durationSec = Math.max(1, Math.round(timer.durationSeconds) || 90);
  const startedAt = timer.endsAt - durationSec * 1000;

  let exerciseId = typeof timer.exerciseId === 'string' && timer.exerciseId.trim()
    ? timer.exerciseId.trim()
    : undefined;
  let exerciseIndex = typeof timer.exerciseIndex === 'number' && timer.exerciseIndex >= 0
    ? timer.exerciseIndex
    : undefined;
  let setIndex: number | undefined;

  if (session && Array.isArray(session.exercises)) {
    const matchedIdx = exerciseId
      ? session.exercises.findIndex((ex) => ex.id === exerciseId)
      : (exerciseIndex !== undefined && exerciseIndex < session.exercises.length ? exerciseIndex : -1);
    if (matchedIdx >= 0) {
      exerciseIndex = matchedIdx;
      const ex = session.exercises[matchedIdx];
      if (!exerciseId && ex?.id) exerciseId = ex.id;
      if (timer.setId && Array.isArray(ex?.sets)) {
        const sIdx = ex.sets.findIndex((s) => s.id === timer.setId);
        if (sIdx >= 0) setIndex = sIdx;
      }
    }
  }

  return {
    startedAt,
    endsAt: timer.endsAt,
    durationSec,
    ...(exerciseId ? { exerciseId } : {}),
    ...(setIndex !== undefined ? { setIndex } : {}),
    ...(timer.kind ? { kind: timer.kind } : {}),
    ...(timer.setId !== undefined ? { setId: timer.setId } : {}),
    ...(exerciseIndex !== undefined ? { exerciseIndex } : {}),
    ...(typeof timer.targetExerciseIndex === 'number' ? { targetExerciseIndex: timer.targetExerciseIndex } : {}),
    ...(timer.minimized ? { minimized: true } : {}),
    ...(typeof timer.pausedAt === 'number' && timer.pausedAt > 0
      ? {
          pausedAt: timer.pausedAt,
          ...(typeof timer.remainingSecondsWhenPaused === 'number'
            ? { remainingSecondsWhenPaused: timer.remainingSecondsWhenPaused }
            : {}),
        }
      : {}),
  };
}

export function rehydrateTimerFromResume(
  rest: GymActiveRestResume | null | undefined,
  session: GymSession
): GymActiveTimer | null {
  if (!rest || !Number.isFinite(rest.endsAt) || rest.endsAt <= 0) return null;
  let exerciseIndex = typeof rest.exerciseIndex === 'number' ? rest.exerciseIndex : undefined;
  if (rest.exerciseId) {
    const byId = session.exercises.findIndex((ex) => ex.id === rest.exerciseId);
    if (byId >= 0) exerciseIndex = byId;
  }
  if (exerciseIndex !== undefined && (exerciseIndex < 0 || exerciseIndex >= session.exercises.length)) {
    exerciseIndex = undefined;
  }
  const exercise = exerciseIndex !== undefined ? session.exercises[exerciseIndex] : undefined;
  const setId =
    rest.setId !== undefined
      ? rest.setId
      : (typeof rest.setIndex === 'number' ? exercise?.sets?.[rest.setIndex]?.id ?? null : null);

  return {
    endsAt: rest.endsAt,
    durationSeconds: Math.max(1, Math.round(rest.durationSec) || 90),
    sessionId: session.id,
    exerciseId: rest.exerciseId ?? exercise?.id ?? null,
    setId,
    kind: rest.kind === 'exercise' ? 'exercise' : 'set',
    ...(exerciseIndex !== undefined ? { exerciseIndex } : {}),
    ...(typeof rest.targetExerciseIndex === 'number' ? { targetExerciseIndex: rest.targetExerciseIndex } : {}),
    ...(rest.minimized ? { minimized: true } : {}),
    ...(typeof rest.pausedAt === 'number' && rest.pausedAt > 0
      ? {
          pausedAt: rest.pausedAt,
          ...(typeof rest.remainingSecondsWhenPaused === 'number'
            ? { remainingSecondsWhenPaused: rest.remainingSecondsWhenPaused }
            : {}),
        }
      : {}),
  };
}

export function syncGymActiveResumeTimer(
  sessionId: string | null | undefined,
  timer: GymActiveTimer | null | undefined,
  session?: GymSession | null
): void {
  if (!sessionId) return;
  const existing = loadGymActiveResume(sessionId);
  const rest = timer && (!timer.sessionId || timer.sessionId === sessionId)
    ? buildGymRestResume(timer, session)
    : null;
  if (existing) {
    saveGymActiveResume({
      ...existing,
      rest,
      updatedAt: Date.now(),
    });
    return;
  }
  if (!session) return;
  const fallbackIdx =
    (timer?.exerciseId ? session.exercises.findIndex((ex) => ex.id === timer.exerciseId) : -1)
    >= 0
      ? session.exercises.findIndex((ex) => ex.id === timer?.exerciseId)
      : (typeof timer?.exerciseIndex === 'number' && timer.exerciseIndex >= 0 && timer.exerciseIndex < session.exercises.length
          ? timer.exerciseIndex
          : 0);
  const ex = session.exercises[fallbackIdx];
  const firstIncomplete = ex?.sets?.findIndex((s) => !s.completed) ?? -1;
  saveGymActiveResume({
    sessionId,
    activeExerciseId: ex?.id || '',
    activeExerciseIndex: fallbackIdx,
    activeSetIndex: firstIncomplete >= 0 ? firstIncomplete : 0,
    rest,
    updatedAt: Date.now(),
  });
}

export function resolveGymActiveResumePosition(
  session: GymSession | null | undefined,
  resume: GymActiveResumeState | null | undefined,
  activeTimer?: GymActiveTimer | null
): { exerciseIndex: number; setIndex: number } {
  if (!session || !Array.isArray(session.exercises) || session.exercises.length === 0) {
    return { exerciseIndex: 0, setIndex: 0 };
  }

  const pickSetForExercise = (exerciseIndex: number, preferredSetIndex?: number): number => {
    const sets = session.exercises[exerciseIndex]?.sets || [];
    if (sets.length === 0) return 0;
    if (
      typeof preferredSetIndex === 'number'
      && Number.isInteger(preferredSetIndex)
      && preferredSetIndex >= 0
      && preferredSetIndex < sets.length
    ) {
      return preferredSetIndex;
    }
    const firstIncomplete = sets.findIndex((s) => !s.completed);
    return firstIncomplete >= 0 ? firstIncomplete : 0;
  };

  if (resume && resume.sessionId === session.id) {
    // Always prioritize activeExerciseId so exercise reordering never shifts the cursor.
    if (resume.activeExerciseId) {
      const byId = session.exercises.findIndex((ex) => ex.id === resume.activeExerciseId);
      if (byId >= 0) {
        return {
          exerciseIndex: byId,
          setIndex: pickSetForExercise(byId, resume.activeSetIndex),
        };
      }
    }
    if (
      typeof resume.activeExerciseIndex === 'number'
      && Number.isInteger(resume.activeExerciseIndex)
      && resume.activeExerciseIndex >= 0
    ) {
      const clampedIdx = Math.min(resume.activeExerciseIndex, session.exercises.length - 1);
      return {
        exerciseIndex: clampedIdx,
        setIndex: pickSetForExercise(clampedIdx, resume.activeSetIndex),
      };
    }
  }

  if (activeTimer && (!activeTimer.sessionId || activeTimer.sessionId === session.id)) {
    if (activeTimer.exerciseId) {
      const byTimerId = session.exercises.findIndex((ex) => ex.id === activeTimer.exerciseId);
      if (byTimerId >= 0) {
        return {
          exerciseIndex: byTimerId,
          setIndex: pickSetForExercise(byTimerId),
        };
      }
    }
    if (
      typeof activeTimer.exerciseIndex === 'number'
      && Number.isInteger(activeTimer.exerciseIndex)
      && activeTimer.exerciseIndex >= 0
      && activeTimer.exerciseIndex < session.exercises.length
    ) {
      return {
        exerciseIndex: activeTimer.exerciseIndex,
        setIndex: pickSetForExercise(activeTimer.exerciseIndex),
      };
    }
  }

  const firstIncompleteExIdx = session.exercises.findIndex((ex) =>
    (ex.sets || []).some((s) => !s.completed)
  );
  const fallbackExIdx = firstIncompleteExIdx >= 0 ? firstIncompleteExIdx : 0;
  return {
    exerciseIndex: fallbackExIdx,
    setIndex: pickSetForExercise(fallbackExIdx),
  };
}
