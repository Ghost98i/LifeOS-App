import type { DayKey, Finance, LifeOSState } from '../types';
import { dayKeyFromDate } from './storage';

export function arrayMove<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number
): T[] | null {
  if (
    !Array.isArray(items) ||
    items.length <= 1 ||
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= items.length ||
    toIndex < 0 ||
    toIndex >= items.length
  ) {
    return null;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Reorders a visible subset inside a full collection while keeping every
 * hidden/filtered item anchored at its exact original slot.
 */
export function reorderSubsetInPlace<T extends { id: string }>(
  fullList: readonly T[],
  visibleIds: readonly string[],
  fromIndex: number,
  toIndex: number
): T[] | null {
  if (!Array.isArray(fullList) || fullList.length <= 1) return null;
  const reorderedIds = arrayMove(visibleIds, fromIndex, toIndex);
  if (!reorderedIds) return null;

  const visibleIdSet = new Set(visibleIds);
  const slotIndices: number[] = [];
  const itemById = new Map<string, T>();

  for (let i = 0; i < fullList.length; i += 1) {
    const item = fullList[i];
    if (visibleIdSet.has(item.id)) {
      slotIndices.push(i);
      itemById.set(item.id, item);
    }
  }

  if (slotIndices.length !== reorderedIds.length) {
    return null;
  }

  const next = [...fullList];
  for (let i = 0; i < slotIndices.length; i += 1) {
    const replacement = itemById.get(reorderedIds[i]);
    if (!replacement) return null;
    next[slotIndices[i]] = replacement;
  }
  return next;
}

export function sortUntimedWithSortOrder<T>(
  items: readonly T[],
  getSortOrder: (item: T) => number | undefined
): T[] {
  const hasAnyOrder = items.some((item) => {
    const order = getSortOrder(item);
    return typeof order === 'number' && Number.isFinite(order);
  });
  if (!hasAnyOrder) return [...items];

  return items
    .map((item, idx) => ({ item, idx, order: getSortOrder(item) }))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
      const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
      return ao !== bo ? ao - bo : a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export interface UntimedOrderRef {
  kind: 'extra' | 'block' | 'event' | 'project_task' | 'priority' | 'other';
  id: string;
  projectId?: string;
}

function stampUntimedEntitySortOrder(
  draft: LifeOSState,
  dayKey: DayKey,
  ref: UntimedOrderRef,
  sortOrder: number
): boolean {
  if (ref.kind === 'extra') {
    const target = (draft.todayExtras || []).find((item) => item.id === ref.id);
    if (!target) return false;
    target.sortOrder = sortOrder;
    return true;
  }
  if (ref.kind === 'block') {
    const target = (draft.agenda?.[dayKey] || []).find((item) => item.id === ref.id);
    if (!target) return false;
    target.sortOrder = sortOrder;
    return true;
  }
  if (ref.kind === 'event') {
    const target = (draft.calendarEvents || []).find((item) => item.id === ref.id);
    if (!target) return false;
    target.sortOrder = sortOrder;
    return true;
  }
  if (ref.kind === 'priority') {
    const target = (draft.dailyPriorities || []).find((item) => item.id === ref.id);
    if (!target) return false;
    target.sortOrder = sortOrder;
    return true;
  }
  if (ref.kind === 'project_task') {
    for (const project of draft.projects || []) {
      if (ref.projectId && project.id !== ref.projectId) continue;
      const target = (project.tasks || []).find((item) => item.id === ref.id);
      if (target) {
        target.sortOrder = sortOrder;
        return true;
      }
    }
    return false;
  }
  return false;
}

/**
 * Reorders untimed tasks/items for a given date and persists a unified
 * `sortOrder` across underlying entities so Agenda and Hoy stay 100% consistent.
 */
export function reorderUntimedDayEntries(
  draft: LifeOSState,
  dateIso: string,
  entries: readonly UntimedOrderRef[],
  fromIndex: number,
  toIndex: number
): boolean {
  const reordered = arrayMove(entries, fromIndex, toIndex);
  if (!reordered) return false;

  const dayKey = dayKeyFromDate(new Date(`${dateIso}T12:00:00`));
  let stampedAny = false;
  for (let i = 0; i < reordered.length; i += 1) {
    if (stampUntimedEntitySortOrder(draft, dayKey, reordered[i], i)) {
      stampedAny = true;
    }
  }

  // Also keep matching untimed todayExtras in relative order inside draft.todayExtras.
  const orderedExtraIds = reordered
    .filter((item) => item.kind === 'extra')
    .map((item) => item.id);
  if (orderedExtraIds.length >= 2 && Array.isArray(draft.todayExtras)) {
    const idSet = new Set(orderedExtraIds);
    const slotIndices: number[] = [];
    const byId = new Map<string, LifeOSState['todayExtras'][number]>();
    for (let i = 0; i < draft.todayExtras.length; i += 1) {
      const extra = draft.todayExtras[i];
      if (idSet.has(extra.id)) {
        slotIndices.push(i);
        byId.set(extra.id, extra);
      }
    }
    if (slotIndices.length === orderedExtraIds.length) {
      for (let i = 0; i < slotIndices.length; i += 1) {
        const replacement = byId.get(orderedExtraIds[i]);
        if (replacement) draft.todayExtras[slotIndices[i]] = replacement;
      }
    }
  }

  return stampedAny;
}

/**
 * Reorders a visible subset of Agenda routines (`tasksRecurring`) in place
 * while preserving routines from other frequencies/days untouched.
 */
export function reorderAgendaRoutinesSubset(
  draft: LifeOSState,
  visibleRoutineIds: readonly string[],
  fromIndex: number,
  toIndex: number
): boolean {
  if (!Array.isArray(draft.tasksRecurring) || draft.tasksRecurring.length <= 1) return false;
  const next = reorderSubsetInPlace(draft.tasksRecurring, visibleRoutineIds, fromIndex, toIndex);
  if (!next) return false;
  draft.tasksRecurring = next.map((routine, idx) => ({
    ...routine,
    sortOrder: idx,
  }));
  return true;
}

/**
 * Reorders Finance accounts without altering any balances or financial formulas.
 */
export function reorderFinanceAccounts(
  finance: Finance,
  fromIndex: number,
  toIndex: number
): boolean {
  if (!finance || !Array.isArray(finance.accounts) || finance.accounts.length <= 1) return false;
  const next = arrayMove(finance.accounts, fromIndex, toIndex);
  if (!next) return false;
  finance.accounts = next.map((account, idx) => ({
    ...account,
    sortOrder: idx,
  }));
  return true;
}
