import type { LifeOSState, Postit } from '../types';
import { todayISO, uid } from './storage';

export interface CreateNoteInput {
  text: string;
  title?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
  date?: string;
}

export interface UpdateNoteInput {
  text?: string;
  title?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
}

export interface DashboardNotes {
  pinned: Postit[];
  recent: Postit[];
}

function getNoteTimestamp(note: Postit): number {
  const value = note.updatedAt || note.createdAt || note.date;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function hasFiniteSortOrder(note: Postit): boolean {
  return typeof note.sortOrder === 'number' && Number.isFinite(note.sortOrder);
}

function compareNotesInGroup(a: Postit, b: Postit): number {
  const aHas = hasFiniteSortOrder(a);
  const bHas = hasFiniteSortOrder(b);
  if (aHas && bHas && a.sortOrder !== b.sortOrder) {
    return (a.sortOrder as number) - (b.sortOrder as number);
  }
  if (aHas !== bHas) {
    return aHas ? -1 : 1;
  }
  return getNoteTimestamp(b) - getNoteTimestamp(a);
}

function getMinGroupSortOrder(notes: readonly Postit[], pinned: boolean): number | null {
  let min: number | null = null;
  for (const n of notes) {
    if (n.archived || Boolean(n.pinned) !== pinned) continue;
    if (hasFiniteSortOrder(n)) {
      const value = n.sortOrder as number;
      min = min === null ? value : Math.min(min, value);
    }
  }
  return min;
}

/**
 * Selects the two note levels shown in Hoy.
 * Pinned notes preserve manual sortOrder (or existing array order when none is set).
 * Recent notes exclude pinned notes to avoid repeating the same memory twice.
 */
export function getDashboardNotes(
  notes: Postit[] = [],
  limits: { pinned?: number; recent?: number } = {}
): DashboardNotes {
  const pinnedLimit = limits.pinned ?? 3;
  const recentLimit = limits.recent ?? 3;
  const active = notes.filter((note) => !note.archived);
  const pinnedActive = active.filter((note) => note.pinned);
  const pinnedSorted = pinnedActive.some(hasFiniteSortOrder)
    ? pinnedActive
        .map((note, index) => ({ note, index }))
        .sort((a, b) => {
          const aHas = hasFiniteSortOrder(a.note);
          const bHas = hasFiniteSortOrder(b.note);
          if (aHas && bHas && a.note.sortOrder !== b.note.sortOrder) {
            return (a.note.sortOrder as number) - (b.note.sortOrder as number);
          }
          if (aHas !== bHas) return aHas ? -1 : 1;
          return a.index - b.index;
        })
        .map((entry) => entry.note)
    : pinnedActive;

  return {
    pinned: pinnedSorted.slice(0, pinnedLimit),
    recent: active
      .filter((note) => !note.pinned)
      .sort((a, b) => getNoteTimestamp(b) - getNoteTimestamp(a))
      .slice(0, recentLimit),
  };
}

/**
 * Creates and appends a new note to state.notes.postits.
 * If the destination group (pinned or common) already has manual sortOrder, places the new note at the top.
 */
export function addNote(state: LifeOSState, input: CreateNoteInput): Postit {
  const cleanText = (input.text || '').trim();
  const cleanTitle = (input.title || '').trim();

  if (!cleanText && !cleanTitle) {
    throw new Error('La nota no puede estar vacía.');
  }

  if (!state.notes) {
    state.notes = { postits: [], shopping: [], links: [], possessions: [] };
  }
  if (!Array.isArray(state.notes.postits)) {
    state.notes.postits = [];
  }

  const isPinned = Boolean(input.pinned);
  const minGroupSort = !input.archived ? getMinGroupSortOrder(state.notes.postits, isPinned) : null;
  const now = new Date().toISOString();
  const newNote: Postit = {
    id: uid(),
    text: cleanText,
    title: cleanTitle || undefined,
    date: input.date || todayISO(),
    pinned: isPinned ? true : undefined,
    archived: input.archived ? true : undefined,
    tags: Array.isArray(input.tags)
      ? input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)
      : undefined,
    ...(minGroupSort !== null ? { sortOrder: minGroupSort - 1 } : {}),
    createdAt: now,
    updatedAt: now,
  };

  state.notes.postits.push(newNote);
  return newNote;
}

/**
 * Updates an existing note by ID
 */
export function updateNote(state: LifeOSState, id: string, updates: UpdateNoteInput, expected?: Postit): Postit {
  const postits = state.notes?.postits || [];
  const note = postits.find((n) => n.id === id);
  if (!note) {
    throw new Error('Nota no encontrada.');
  }

  if (expected && JSON.stringify(note) !== JSON.stringify(expected)) {
    throw new Error('Esta nota cambió mientras la editabas. Tu texto sigue en el editor; copialo antes de volver a abrir la versión actual.');
  }

  if (updates.text !== undefined) {
    note.text = updates.text.trim();
  }
  if (updates.title !== undefined) {
    note.title = updates.title.trim() || undefined;
  }
  if (updates.tags !== undefined) {
    note.tags = updates.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
  }
  if (updates.pinned !== undefined) {
    note.pinned = updates.pinned ? true : undefined;
  }
  if (updates.archived !== undefined) {
    note.archived = updates.archived ? true : undefined;
  }

  note.updatedAt = new Date().toISOString();
  return note;
}

/**
 * Deletes a note by ID
 */
export function deleteNote(state: LifeOSState, id: string): boolean {
  if (!state.notes?.postits) return false;
  const initialLen = state.notes.postits.length;
  state.notes.postits = state.notes.postits.filter((n) => n.id !== id);
  return state.notes.postits.length < initialLen;
}

/**
 * Toggles the pinned status of a note
 */
export function togglePinNote(state: LifeOSState, id: string): boolean {
  const postits = state.notes?.postits || [];
  const note = postits.find((n) => n.id === id);
  if (!note) throw new Error('Nota no encontrada.');
  const nextPinned = !note.pinned;
  note.pinned = nextPinned ? true : undefined;
  const minDestSort = getMinGroupSortOrder(
    postits.filter((n) => n.id !== id),
    nextPinned
  );
  if (minDestSort !== null) {
    note.sortOrder = minDestSort - 1;
  } else {
    delete note.sortOrder;
  }
  note.updatedAt = new Date().toISOString();
  return Boolean(note.pinned);
}

/**
 * Reorders notes strictly within a single pin group (pinned with pinned, common with common).
 * Never mixes pinned and common blocks, and never alters createdAt/updatedAt timestamps.
 */
export function reorderNotesGroup(
  state: LifeOSState,
  visibleGroupIds: readonly string[],
  fromIndex: number,
  toIndex: number
): boolean {
  const postits = state.notes?.postits;
  if (!Array.isArray(postits) || visibleGroupIds.length <= 1) return false;
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= visibleGroupIds.length ||
    toIndex >= visibleGroupIds.length ||
    fromIndex === toIndex
  ) {
    return false;
  }

  const byId = new Map<string, Postit>();
  for (const n of postits) {
    byId.set(n.id, n);
  }

  const first = byId.get(visibleGroupIds[0]);
  if (!first || first.archived) return false;
  const groupPinned = Boolean(first.pinned);

  // Verify every visible ID exists, is active, and belongs to the exact same pin group.
  for (const id of visibleGroupIds) {
    const candidate = byId.get(id);
    if (!candidate || candidate.archived || Boolean(candidate.pinned) !== groupPinned) {
      return false;
    }
  }

  const fromId = visibleGroupIds[fromIndex];
  const toId = visibleGroupIds[toIndex];

  // Start from the full sorted group so paginated/unloaded notes in the same group keep stable order.
  const fullGroup = postits
    .filter((n) => !n.archived && Boolean(n.pinned) === groupPinned)
    .sort(compareNotesInGroup);

  const fullFrom = fullGroup.findIndex((n) => n.id === fromId);
  const fullTo = fullGroup.findIndex((n) => n.id === toId);
  if (fullFrom === -1 || fullTo === -1 || fullFrom === fullTo) return false;

  const [moved] = fullGroup.splice(fullFrom, 1);
  fullGroup.splice(fullTo, 0, moved);

  fullGroup.forEach((note, idx) => {
    note.sortOrder = idx;
  });

  // Also reflect the reordered group in-place inside state.notes.postits so array order stays aligned.
  let groupCursor = 0;
  for (let i = 0; i < postits.length; i += 1) {
    const item = postits[i];
    if (!item.archived && Boolean(item.pinned) === groupPinned) {
      postits[i] = fullGroup[groupCursor];
      groupCursor += 1;
    }
  }

  return true;
}

/**
 * Toggles the archived status of a note
 */
export function toggleArchiveNote(state: LifeOSState, id: string): boolean {
  const postits = state.notes?.postits || [];
  const note = postits.find((n) => n.id === id);
  if (!note) throw new Error('Nota no encontrada.');
  note.archived = note.archived ? undefined : true;
  note.updatedAt = new Date().toISOString();
  return Boolean(note.archived);
}

/**
 * Converts a note into an actionable task in todayExtras without deleting or altering the original note.
 */
export function convertNoteToTask(
  state: LifeOSState,
  noteId: string,
  options?: { priority?: 'alta' | 'media' | 'baja'; date?: string } | string
): { taskId: string; taskText: string } {
  const opts = typeof options === 'string' ? { date: options } : options;
  const postits = state.notes?.postits || [];
  const note = postits.find((n) => n.id === noteId);
  if (!note) throw new Error('Nota no encontrada.');

  // Deriva el texto de la tarea: preferir título si existe, o la primera línea significativa del texto
  let taskText = '';
  if (note.title && note.title.trim()) {
    taskText = note.title.trim();
  } else if (note.text && note.text.trim()) {
    const firstLine = note.text.trim().split('\n')[0].trim();
    taskText = firstLine.slice(0, 100);
  }

  if (!taskText) {
    taskText = 'Tarea desde nota';
  }

  if (!Array.isArray(state.todayExtras)) {
    state.todayExtras = [];
  }

  const taskId = uid();
  state.todayExtras.push({
    id: taskId,
    text: taskText,
    date: opts?.date || todayISO(),
    priority: opts?.priority || 'media',
    done: false,
    effort: 'medium',
    linkedType: null,
    linkedId: note.id,
  });

  return { taskId, taskText };
}

export type NoteSortOrder = 'manual' | 'recent' | 'oldest' | 'az' | 'pinned';

export function hasManualNoteOrder(notes: readonly Postit[] = []): boolean {
  return notes.some((n) => !n.archived && hasFiniteSortOrder(n));
}

function getNoteSortTitle(note: Postit): string {
  return (note.title || note.text || '').trim();
}

/**
 * Filters and sorts notes for display:
 * - 'manual' / 'pinned' / default: pinned notes first, then manual sortOrder (falling back to newest first)
 * - 'recent': newest first by timestamp (ignores pinning & manual sortOrder)
 * - 'oldest': oldest first by timestamp
 * - 'az': alphabetical A–Z (Spanish locale)
 */
export function getSortedNotes(
  notes: Postit[] = [],
  options?: {
    filter?: 'active' | 'archived' | 'all';
    includeArchived?: boolean;
    searchQuery?: string;
    order?: NoteSortOrder;
  }
): Postit[] {
  const filter = options?.includeArchived
    ? 'all'
    : options?.filter || 'active';
  const order: NoteSortOrder = options?.order || 'pinned';
  const terms = normalizeNoteSearch(options?.searchQuery || '').split(/\s+/).filter(Boolean);

  return [...notes]
    .filter((n) => {
      // Archive filter
      if (filter === 'active' && n.archived) return false;
      if (filter === 'archived' && !n.archived) return false;

      // Query filter
      if (terms.length) {
        const content = normalizeNoteSearch([n.title, n.text, ...(n.tags || []), n.date].join(' '));
        return terms.every((term) => content.includes(term));
      }
      return true;
    })
    .sort((a, b) => {
      if (order === 'recent') {
        return getNoteTimestamp(b) - getNoteTimestamp(a);
      }
      if (order === 'oldest') {
        return getNoteTimestamp(a) - getNoteTimestamp(b);
      }
      if (order === 'az') {
        const cmp = getNoteSortTitle(a).localeCompare(getNoteSortTitle(b), 'es', { sensitivity: 'base' });
        if (cmp !== 0) return cmp;
        return getNoteTimestamp(b) - getNoteTimestamp(a);
      }

      // 'manual' | 'pinned' (default): keep pinned first, then manual sortOrder within group (fallback newest first)
      const samePinGroup = Boolean(a.pinned) === Boolean(b.pinned);
      if (!samePinGroup) {
        return a.pinned ? -1 : 1;
      }
      return compareNotesInGroup(a, b);
    });
}

export function normalizeNoteSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim();
}

/**
 * Formats a timestamp or ISO date into human-readable relative time (es-UY).
 * e.g. "Hace 15 min", "Hace 2 h", "Ayer", "Hace 3 d", "15 mar"
 */
export function formatRelativeTime(dateString?: string): string {
  if (!dateString) return '';

  if (/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
    const today = todayISO();
    if (dateString === today) return 'Hoy';
    const [y1, m1, d1] = today.split('-').map(Number);
    const [y2, m2, d2] = dateString.split('-').map(Number);
    const dt1 = new Date(y1, m1 - 1, d1);
    const dt2 = new Date(y2, m2 - 1, d2);
    if (Number.isNaN(dt2.getTime()) || dt2.getFullYear() !== y2 || dt2.getMonth() !== m2 - 1 || dt2.getDate() !== d2) {
      return '';
    }
    const diffDays = Math.round((dt1.getTime() - dt2.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays === 1) return 'Ayer';
    if (diffDays > 1 && diffDays < 7) return `Hace ${diffDays} d`;
    return dt2.toLocaleDateString('es-UY', { day: 'numeric', month: 'short' });
  }

  const now = new Date();
  const date = new Date(dateString);

  if (Number.isNaN(date.getTime())) {
    return dateString;
  }

  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 60) return 'Ahora';
  if (diffMin < 60) return `Hace ${diffMin} min`;
  if (diffHours < 24 && now.getDate() === date.getDate()) return `Hace ${diffHours} h`;
  if (diffDays === 1 || (diffHours < 48 && now.getDate() - date.getDate() === 1)) return 'Ayer';
  if (diffDays < 7) return `Hace ${diffDays} d`;

  return date.toLocaleDateString('es-UY', { day: 'numeric', month: 'short' });
}
