import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowUpDown,
  Check,
  ChevronDown,
  ExternalLink,
  Gift,
  GripVertical,
  Link2,
  MapPin,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Radio,
  Search,
  ShoppingCart,
  StickyNote,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type { LifeOSState, Goal, Postit } from '../types';
import {
  todayISO,
  fmtDate,
  fmtMoney,
  uid,
  clamp,
} from '../lib/storage';
import {
  streamSessionsInMonth,
  todayStreamStatus,
  goalCurrentValue,
  goalProgressPct,
} from '../lib/calculations';
import {
  addNote,
  updateNote,
  deleteNote,
  togglePinNote,
  toggleArchiveNote,
  convertNoteToTask,
  getSortedNotes,
  hasManualNoteOrder,
  reorderNotesGroup,
  formatRelativeTime,
} from '../lib/notesFlows';
import { maskFinancialText } from '../lib/financialPrivacy';
import { usePointerVerticalReorder } from '../hooks/usePointerVerticalReorder';
import { showToast } from '../lib/toast';
import { requestConfirm } from '../lib/confirmDialog';
import { isStreamingEnabled } from '../lib/moduleVisibility';
import { ProjectsManager } from './ProjectsManager';
import { PrivacyAmount, PrivateFinancialText, PrivacyProvider, usePrivacyMode } from './PrivacyAmount';
import { CompletionCheck } from './ui/CompletionCheck';
import { CelestianSwitch } from './ui/CelestianSwitch';
import { ListDivider, SectionHeader, SurfaceCard } from './ui/SurfacePrimitives';
import { addGymPlacement, GYM_NOTE_PLACEMENTS_ENABLED, loadPlacements, placementStorageKey, removePlacement, savePlacements } from '../lib/notePlacements';

const TagEditor: React.FC<{ value: string; onChange: (value: string) => void }> = ({ value, onChange }) => {
  const [input, setInput] = useState('');
  const tags = value.split(',').map((tag) => tag.trim()).filter(Boolean);
  const add = () => {
    const tag = input.trim().replace(/^#/, '').toLocaleLowerCase('es');
    if (!tag) return;
    if (!tags.some((existing) => existing.toLocaleLowerCase('es') === tag)) onChange([...tags, tag].join(', '));
    setInput('');
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white p-2 focus-within:border-[#4F46E5] dark:border-white/[0.08] dark:bg-white/[0.03]">
      {tags.map((tag) => (
        <span key={tag} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 text-sm text-slate-800 dark:border-white/[0.08] dark:bg-white/[0.05] dark:text-slate-200">
          #{tag}
          <button type="button" onClick={() => onChange(tags.filter((item) => item !== tag).join(', '))} aria-label={`Quitar etiqueta ${tag}`} className="ml-0.5 inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#4F46E5] cursor-pointer">
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </span>
      ))}
      <input type="text" value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); add(); }
      }} placeholder="Agregar etiqueta…" aria-label="Agregar etiqueta" className="celestian-clean-field-bare min-h-10 min-w-32 flex-1 bg-transparent px-1.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none dark:text-slate-100 dark:placeholder:text-slate-500" />
      <button type="button" onClick={add} disabled={!input.trim()} className="min-h-10 rounded-lg border border-slate-200/80 px-3 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-white/[0.08] dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer">Agregar</button>
    </div>
  );
};

interface NotesReorderGridProps {
  notes: readonly Postit[];
  reordering: boolean;
  privacyActive: boolean;
  onReorder: (groupIds: readonly string[], fromIndex: number, toIndex: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  id?: string;
  dataGroup?: string;
  className?: string;
  renderCard: (
    note: Postit,
    helpers?: {
      itemProps: ReturnType<ReturnType<typeof usePointerVerticalReorder>['getItemProps']>;
      handle: React.ReactNode;
      isDragging: boolean;
    }
  ) => React.ReactNode;
}

const NotesReorderGrid: React.FC<NotesReorderGridProps> = ({
  notes,
  reordering,
  privacyActive,
  onReorder,
  onDraggingChange,
  id,
  dataGroup,
  className,
  renderCard,
}) => {
  const noteIds = useMemo(() => notes.map((n) => n.id), [notes]);
  const canReorder = reordering && notes.length >= 2;
  const reorder = usePointerVerticalReorder({
    itemIds: noteIds,
    disabled: !canReorder,
    onReorder: (fromIndex, toIndex) => onReorder(noteIds, fromIndex, toIndex),
  });

  React.useEffect(() => {
    onDraggingChange?.(reorder.isDragging);
  }, [reorder.isDragging, onDraggingChange]);

  return (
    <div
      id={id}
      data-notes-reorder-group={dataGroup}
      className={className || 'grid grid-cols-1 items-start gap-4 md:grid-cols-2 2xl:grid-cols-3'}
    >
      {notes.map((p, idx) => {
        const itemProps = reorder.getItemProps(idx);
        const isDragging = itemProps['data-dragging'] === 'true';
        const rawLabel = p.title || p.text.slice(0, 45) || 'nota';
        const safeLabel = maskFinancialText(rawLabel, privacyActive);
        const handle = canReorder ? (
          <button
            {...reorder.getHandleProps(idx, safeLabel)}
            data-note-reorder-handle="true"
            className="-ml-1 mt-0.5 flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null;
        return renderCard(p, { itemProps, handle, isDragging });
      })}
    </div>
  );
};

const NOTES_ORDER_STORAGE_KEY = 'lifeos-notes-order-v1';
type NotesUiOrder = 'manual' | 'recent' | 'oldest' | 'az';

function loadInitialNoteOrder(postits: readonly Postit[]): NotesUiOrder {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(NOTES_ORDER_STORAGE_KEY);
      if (saved === 'manual' || saved === 'recent' || saved === 'oldest' || saved === 'az') {
        return saved;
      }
    }
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return hasManualNoteOrder(postits) ? 'manual' : 'recent';
}

interface NotasViewProps {
  state: LifeOSState;
  onUpdateState: (updater: (draft: LifeOSState) => void) => boolean;
  initialNoteId?: string | null;
  initialTab?: 'notas' | 'proyectos' | 'streaming' | null;
  initialFocusId?: string | null;
  focusNonce?: number;
  storageUserId: string | null;
  onOpenGym: () => void;
  /** Optional initial new-note modal visibility for deterministic testing. */
  initialShowAddForm?: boolean;
  /** Optional initial reorder mode for deterministic testing. */
  initialReorderingNotes?: boolean;
}

export const NotasView: React.FC<NotasViewProps> = ({
  state,
  onUpdateState,
  initialNoteId,
  initialTab,
  initialFocusId,
  focusNonce,
  storageUserId,
  onOpenGym,
  initialShowAddForm = false,
  initialReorderingNotes = false,
}) => {
  const contextPrivacy = usePrivacyMode();
  const privacyActive = Boolean(state.settings?.privacyMode) || contextPrivacy;
  const initialNote = initialNoteId ? (state.notes?.postits || []).find((note) => note.id === initialNoteId) || null : null;
  type NotesSection = 'notas' | 'herramientas' | 'proyectos' | 'streaming' | 'cosas' | 'compras' | 'links';
  const streamingEnabled = isStreamingEnabled(state);
  const resolvedInitialTab: NotesSection =
    initialTab === 'streaming' && !streamingEnabled ? 'proyectos' : (initialTab || 'notas');
  const [activeTab, setActiveTab] = useState<NotesSection>(resolvedInitialTab);
  const [toolMessage, setToolMessage] = useState('');
  const [projectView, setProjectView] = useState<'projects' | 'goals'>('projects');
  const [openNoteMenuId, setOpenNoteMenuId] = useState<string | null>(null);
  const [placements, setPlacements] = useState(() => loadPlacements(storageUserId));
  const [placementOwner, setPlacementOwner] = useState(() => placementStorageKey(storageUserId));
  const currentPlacements = placementOwner === placementStorageKey(storageUserId) ? placements : [];
  React.useEffect(() => { setPlacements(loadPlacements(storageUserId)); setPlacementOwner(placementStorageKey(storageUserId)); }, [storageUserId]);
  React.useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === placementStorageKey(storageUserId)) setPlacements(loadPlacements(storageUserId));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [storageUserId]);

  React.useEffect(() => {
    if (!openNoteMenuId) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!(event.target as Element).closest('[data-note-menu]')) setOpenNoteMenuId(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenNoteMenuId(null);
        document.getElementById(`note-menu-trigger-${openNoteMenuId}`)?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [openNoteMenuId]);

  React.useEffect(() => {
    if (initialTab) {
      const nextTab = initialTab === 'streaming' && !streamingEnabled ? 'proyectos' : initialTab;
      setActiveTab(nextTab);
      if (nextTab === 'proyectos') setProjectView('projects');
    }
  }, [initialTab, focusNonce, streamingEnabled]);

  React.useEffect(() => {
    if (activeTab === 'streaming' && !streamingEnabled) {
      setActiveTab('proyectos');
    }
  }, [activeTab, streamingEnabled]);
  const [streamDate, setStreamDate] = useState(todayISO());
  const [streamHours, setStreamHours] = useState('');
  const [checklistLabel, setChecklistLabel] = useState('');
  const [contentTitle, setContentTitle] = useState('');

  const [goalName, setGoalName] = useState('');
  const [goalInitial, setGoalInitial] = useState('');
  const [goalTarget, setGoalTarget] = useState('');
  const [goalLinked, setGoalLinked] = useState<'weight' | 'available' | null>(null);
  const [updatingGoal, setUpdatingGoal] = useState<Goal | null>(null);
  const [updatingGoalValue, setUpdatingGoalValue] = useState('');

  const [postitText, setPostitText] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [notePinned, setNotePinned] = useState(false);
  const [showAddForm, setShowAddForm] = useState(initialShowAddForm);
  const addModalRef = React.useRef<HTMLDivElement>(null);
  const [noteSearch, setNoteSearch] = useState('');
  const [noteOrder, setNoteOrder] = useState<NotesUiOrder>(() =>
    initialReorderingNotes ? 'manual' : loadInitialNoteOrder(state.notes?.postits || [])
  );
  const setAndPersistNoteOrder = React.useCallback((next: NotesUiOrder) => {
    setNoteOrder(next);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(NOTES_ORDER_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage write errors.
    }
  }, []);
  const [noteError, setNoteError] = useState('');
  const editorRef = React.useRef<HTMLDivElement>(null);
  const [noteFilter, setNoteFilter] = useState<'activas' | 'fijadas' | 'archivadas'>('activas');
  const [noteWindow, setNoteWindow] = useState(() => ({ query: '', filter: 'activas', order: noteOrder, count: 50 }));
  React.useEffect(() => {
    setNoteWindow(previous => previous.query === noteSearch && previous.filter === noteFilter && previous.order === noteOrder
      ? previous : { query: noteSearch, filter: noteFilter, order: noteOrder, count: 50 });
  }, [noteSearch, noteFilter, noteOrder]);

  // Edit note modal state
  const [editingNote, setEditingNote] = useState<Postit | null>(initialNote);
  const [editTitle, setEditTitle] = useState(initialNote?.title || '');
  const [editText, setEditText] = useState(initialNote?.text || '');
  const [editTags, setEditTags] = useState(initialNote?.tags?.join(', ') || '');
  const [editPinned, setEditPinned] = useState(Boolean(initialNote?.pinned));
  const [editArchived, setEditArchived] = useState(Boolean(initialNote?.archived));

  const [shopItem, setShopItem] = useState('');

  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [possessionName, setPossessionName] = useState('');
  const [possessionCategory, setPossessionCategory] = useState('Regalo');
  const [possessionLocation, setPossessionLocation] = useState('');
  const [possessionDate, setPossessionDate] = useState(todayISO());
  const [possessionNote, setPossessionNote] = useState('');
  const [possessionSearch, setPossessionSearch] = useState('');

  const status = todayStreamStatus(state);
  const streamGoal = Number(state.streaming?.monthlyGoal || 0);
  const streamCount = streamSessionsInMonth(state, 0).length;
  const streamPct = streamGoal > 0 ? clamp((streamCount / streamGoal) * 100, 0, 100) : 0;
  const pipelineStages = [
    { id: 'idea', label: 'Idea' },
    { id: 'outline', label: 'Guión' },
    { id: 'recording', label: 'Grabación' },
    { id: 'editing', label: 'Edición' },
    { id: 'published', label: 'Publicado' },
  ] as const;

  const pendingShopCount = (state.notes?.shopping || []).filter((s) => !s.done).length;

  const saveToolChange = (updater: (draft: LifeOSState) => void) => {
    try {
      if (onUpdateState(updater)) { setToolMessage('Guardado.'); return true; }
    } catch { /* Keep the form available after a persistence failure. */ }
    setToolMessage('No se pudo guardar. Conservá el formulario y volvé a intentarlo.');
    return false;
  };

  const handleAddStream = (e: React.FormEvent) => {
    e.preventDefault();
    const hours = Number(streamHours);
    if (!hours) return;
    const saved = saveToolChange((draft) => {
      const date = streamDate || todayISO();
      if (!draft.streaming) draft.streaming = { sessions: [], monthlyGoal: 12, preStreamChecklist: [], contentPipeline: [] };
      if (!draft.streaming.sessions) draft.streaming.sessions = [];
      draft.streaming.sessions = draft.streaming.sessions.filter((s) => s.date !== date);
      draft.streaming.sessions.push({ id: uid(), date, hours });
    });
    if (!saved) return;
    setStreamHours('');
  };

  const handleAddChecklistItem = (event: React.FormEvent) => {
    event.preventDefault();
    if (!checklistLabel.trim()) return;
    const saved = saveToolChange((draft) => {
      if (!draft.streaming) draft.streaming = { sessions: [], monthlyGoal: 12, preStreamChecklist: [], contentPipeline: [] };
      if (!draft.streaming.preStreamChecklist) draft.streaming.preStreamChecklist = [];
      draft.streaming.preStreamChecklist.push({ id: uid(), label: checklistLabel.trim(), done: false });
    });
    if (!saved) return;
    setChecklistLabel('');
  };

  const handleAddContent = (event: React.FormEvent) => {
    event.preventDefault();
    if (!contentTitle.trim()) return;
    const saved = saveToolChange((draft) => {
      if (!draft.streaming) draft.streaming = { sessions: [], monthlyGoal: 12, preStreamChecklist: [], contentPipeline: [] };
      if (!draft.streaming.contentPipeline) draft.streaming.contentPipeline = [];
      draft.streaming.contentPipeline.push({ id: uid(), title: contentTitle.trim(), status: 'idea', note: '', updatedAt: new Date().toISOString() });
    });
    if (!saved) return;
    setContentTitle('');
  };

  const handleAddGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalName.trim()) return;
    const initial = Number(goalInitial) || 0;
    const target = Number(goalTarget) || 0;
    const saved = saveToolChange((draft) => {
      if (!draft.goals) draft.goals = [];
      draft.goals.push({
        id: uid(),
        name: goalName.trim(),
        initial,
        target,
        current: initial,
        linked: goalLinked,
      });
    });
    if (!saved) return;
    setGoalName('');
    setGoalInitial('');
    setGoalTarget('');
  };

  const handleUpdateGoal = (g: Goal) => {
    setUpdatingGoal(g);
    setUpdatingGoalValue(String(g.current));
  };

  const handleSaveGoalValue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!updatingGoal) return;
    const num = Number(updatingGoalValue.replace(',', '.').trim());
    if (!Number.isFinite(num)) return;
    const saved = saveToolChange((draft) => {
      if (!draft.goals) draft.goals = [];
      const targetGoal = draft.goals.find((x) => x.id === updatingGoal.id);
      if (targetGoal) targetGoal.current = num;
    });
    if (saved) {
      setUpdatingGoal(null);
      setUpdatingGoalValue('');
    }
  };

  React.useEffect(() => {
    if (!updatingGoal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setUpdatingGoal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [updatingGoal]);

  React.useEffect(() => {
    if (!showAddForm) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setShowAddForm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAddForm]);

  const handleDeleteGoal = (id: string) => {
    saveToolChange((draft) => {
      if (!draft.goals) draft.goals = [];
      draft.goals = draft.goals.filter((g) => g.id !== id);
    });
  };

  const saveNoteChange = (updater: (draft: LifeOSState) => void) => {
    setNoteError('');
    try {
      if (onUpdateState(updater)) return true;
      setNoteError('No se pudo guardar. El contenido sigue acá para que puedas reintentar.');
    } catch (error) { setNoteError(error instanceof Error ? error.message : 'No se pudo guardar la nota.'); }
    return false;
  };
  const closeEditor = async () => {
    const hasUnsaved = Boolean(
      editingNote && (
        editTitle !== (editingNote.title || '') ||
        editText !== editingNote.text ||
        editTags !== (editingNote.tags?.join(', ') || '') ||
        editPinned !== Boolean(editingNote.pinned) ||
        editArchived !== Boolean(editingNote.archived)
      )
    );
    if (hasUnsaved) {
      const confirmed = await requestConfirm({
        title: 'Descartar cambios sin guardar',
        message: 'Editaste esta nota pero todavía no guardaste los cambios. ¿Querés descartarlos y cerrar?',
        confirmLabel: 'Descartar y cerrar',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    setEditingNote(null); setNoteError('');
  };
  React.useEffect(() => {
    if (!editingNote) return;
    const previous = document.activeElement as HTMLElement | null;
    editorRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    return () => previous?.focus();
  }, [editingNote]);
  React.useEffect(() => {
    const pending = Boolean((showAddForm && (noteContent || noteTitle)) || (editingNote &&
      (editText !== editingNote.text || editTitle !== (editingNote.title || '') || editTags !== (editingNote.tags?.join(', ') || '')
       || editPinned !== Boolean(editingNote.pinned) || editArchived !== Boolean(editingNote.archived))));
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [showAddForm, noteContent, noteTitle, editingNote, editText, editTitle, editTags, editPinned, editArchived]);

  const handleAddPostit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = noteContent.trim() || postitText.trim();
    if (!content) return;
    const rawTags = noteTags.split(',').map((t) => t.trim()).filter(Boolean);
    const saved = saveNoteChange((draft) => {
      addNote(draft, {
        title: noteTitle.trim() || undefined,
        text: content,
        tags: rawTags.length > 0 ? rawTags : undefined,
        pinned: notePinned,
      });
    });
    if (!saved) return;
    setPostitText('');
    setNoteTitle('');
    setNoteContent('');
    setNoteTags('');
    setNotePinned(false);
    setShowAddForm(false);
    showToast('Nota guardada', 'success');
  };

  const handleStartEdit = (note: Postit) => {
    setNoteError('');
    setEditingNote(structuredClone(note));
    setEditTitle(note.title || '');
    setEditText(note.text);
    setEditTags(note.tags ? note.tags.join(', ') : '');
    setEditPinned(Boolean(note.pinned));
    setEditArchived(Boolean(note.archived));
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNote || !editText.trim()) return;
    const rawTags = editTags.split(',').map((t) => t.trim()).filter(Boolean);
    const saved = saveNoteChange((draft) => {
      updateNote(draft, editingNote.id, {
        title: editTitle.trim(),
        text: editText.trim(),
        tags: rawTags,
        pinned: editPinned,
        archived: editArchived,
      }, editingNote);
    });
    if (!saved) return;
    setEditingNote(null);
    showToast('Nota actualizada', 'success');
  };

  const handleTogglePin = (id: string, currentlyPinned: boolean) => {
    const saved = saveNoteChange((draft) => {
      togglePinNote(draft, id);
    });
    if (!saved) return;
    showToast(currentlyPinned ? 'Nota desfijada' : 'Nota fijada arriba', 'info');
  };

  const handleToggleArchive = (id: string, currentlyArchived: boolean) => {
    const saved = saveNoteChange((draft) => {
      toggleArchiveNote(draft, id);
    });
    if (!saved) return;
    showToast(currentlyArchived ? 'Nota restaurada a activas' : 'Nota archivada', 'info');
  };

  const handleConvertToTask = (id: string) => {
    const saved = saveNoteChange((draft) => {
      convertNoteToTask(draft, id, todayISO());
    });
    if (!saved) return;
    showToast('Nota convertida en tarea para Hoy', 'success');
  };

  const handleDeletePostit = async (id: string) => {
    const note = state.notes?.postits.find((item) => item.id === id);
    const placed = currentPlacements.some((p) => p.noteId === id);
    if (note?.pinned || placed) {
      const confirmed = await requestConfirm({
        title: placed ? 'Eliminar nota colocada en Gimnasio' : 'Eliminar nota fijada',
        message: placed
          ? `Eliminar esta nota${note?.pinned ? ' fijada' : ''} también retirará su colocación local en Gimnasio. ¿Querés continuar?`
          : 'Esta nota está fijada arriba. ¿Querés eliminarla?',
        confirmLabel: 'Eliminar nota',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    const snapshot = note ? structuredClone(note) : null;
    const saved = saveNoteChange((draft) => {
      deleteNote(draft, id);
    });
    if (!saved) return;
    if (placed) {
      const next = removePlacement(currentPlacements, id);
      if (!savePlacements(storageUserId, next)) { showToast('No se pudo actualizar la ubicación local', 'error'); return; }
      setPlacements(next);
    }
    setOpenNoteMenuId(null);
    showToast('Nota eliminada', 'info', snapshot ? {
      actionLabel: 'Deshacer',
      onAction: () => {
        if (saveNoteChange((draft) => {
          if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
          if (!draft.notes.postits.some((item) => item.id === snapshot.id)) {
            draft.notes.postits.unshift({ ...snapshot, updatedAt: new Date().toISOString() });
          }
        })) {
          showToast('Nota restaurada', 'success');
        }
      },
    } : undefined);
  };

  const handlePlaceInGym = (noteId: string) => {
    const next = addGymPlacement(currentPlacements, noteId, uid());
    if (next === currentPlacements) { showToast('No hay espacio disponible para otra nota en Gimnasio', 'error'); return; }
    if (!savePlacements(storageUserId, next)) { showToast('No se pudo guardar la ubicación local', 'error'); return; }
    setPlacements(next);
    setOpenNoteMenuId(null);
    showToast('Nota colocada en Gimnasio solo en este dispositivo', 'success');
  };

  const handleRemoveFromGym = (noteId: string) => {
    const next = removePlacement(currentPlacements, noteId);
    if (!savePlacements(storageUserId, next)) { showToast('No se pudo actualizar la ubicación local', 'error'); return; }
    setPlacements(next);
    setOpenNoteMenuId(null);
  };

  const handleAddShop = (e: React.FormEvent) => {
    e.preventDefault();
    if (!shopItem.trim()) return;
    const saved = saveToolChange((draft) => {
      if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
      if (!draft.notes.shopping) draft.notes.shopping = [];
      draft.notes.shopping.push({
        id: uid(),
        text: shopItem.trim(),
        done: false,
      });
    });
    if (!saved) return;
    setShopItem('');
  };

  const handleToggleShop = (id: string) => {
    saveToolChange((draft) => {
      if (!draft.notes?.shopping) return;
      const item = draft.notes.shopping.find((s) => s.id === id);
      if (item) item.done = !item.done;
    });
  };

  const handleDeleteShop = (id: string) => {
    const existing = state.notes?.shopping.find((s) => s.id === id);
    const snapshot = existing ? structuredClone(existing) : null;
    const saved = saveToolChange((draft) => {
      if (!draft.notes?.shopping) return;
      draft.notes.shopping = draft.notes.shopping.filter((s) => s.id !== id);
    });
    if (!saved || !snapshot) return;
    showToast('Ítem quitado de compras', 'info', {
      actionLabel: 'Deshacer',
      onAction: () => {
        saveToolChange((draft) => {
          if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
          if (!draft.notes.shopping) draft.notes.shopping = [];
          if (!draft.notes.shopping.some((s) => s.id === snapshot.id)) {
            draft.notes.shopping.push(snapshot);
          }
        });
      },
    });
  };

  const handleAddLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkName.trim() || !linkUrl.trim()) return;
    let url = linkUrl.trim();
    if (!/^https?:\/\//.test(url)) url = 'https://' + url;
    const saved = saveToolChange((draft) => {
      if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
      if (!draft.notes.links) draft.notes.links = [];
      draft.notes.links.push({
        id: uid(),
        name: linkName.trim(),
        url,
      });
    });
    if (!saved) return;
    setLinkName('');
    setLinkUrl('');
  };

  const handleDeleteLink = (id: string) => {
    const existing = state.notes?.links.find((l) => l.id === id);
    const snapshot = existing ? structuredClone(existing) : null;
    const saved = saveToolChange((draft) => {
      if (!draft.notes?.links) return;
      draft.notes.links = draft.notes.links.filter((l) => l.id !== id);
    });
    if (!saved || !snapshot) return;
    showToast('Enlace eliminado', 'info', {
      actionLabel: 'Deshacer',
      onAction: () => {
        saveToolChange((draft) => {
          if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
          if (!draft.notes.links) draft.notes.links = [];
          if (!draft.notes.links.some((l) => l.id === snapshot.id)) {
            draft.notes.links.push(snapshot);
          }
        });
      },
    });
  };

  const handleAddPossession = (event: React.FormEvent) => {
    event.preventDefault();
    if (!possessionName.trim()) return;
    const saved = saveToolChange((draft) => {
      if (!draft.notes) draft.notes = { postits: [], shopping: [], links: [], possessions: [] };
      if (!draft.notes.possessions) draft.notes.possessions = [];
      draft.notes.possessions.push({
        id: uid(), name: possessionName.trim(), category: possessionCategory.trim() || 'Otros',
        location: possessionLocation.trim(), receivedAt: possessionDate || null, note: possessionNote.trim(),
      });
    });
    if (!saved) return;
    setPossessionName('');
    setPossessionLocation('');
    setPossessionNote('');
  };

  const possessionQuery = possessionSearch.trim().toLocaleLowerCase('es');
  const visiblePossessions = (state.notes?.possessions || []).filter((item) => !possessionQuery || [item.name, item.category, item.location, item.note].some((value) => String(value || '').toLocaleLowerCase('es').includes(possessionQuery)));

  const allNotes = useMemo(() => state.notes?.postits || [], [state.notes?.postits]);
  const totalActiveNotes = allNotes.filter((n) => !n.archived).length;
  const totalPinnedNotes = allNotes.filter((n) => !n.archived && n.pinned).length;
  const totalArchivedNotes = allNotes.filter((n) => n.archived).length;

  const displayedNotes = useMemo(() => getSortedNotes(allNotes, {
    filter: noteFilter === 'archivadas' ? 'archived' : 'active', searchQuery: noteSearch, order: noteOrder,
  }).filter((note) => noteFilter !== 'fijadas' || note.pinned), [allNotes, noteFilter, noteSearch, noteOrder]);
  const visibleNoteCount = noteWindow.query === noteSearch && noteWindow.filter === noteFilter && noteWindow.order === noteOrder ? noteWindow.count : 50;
  const renderedNotes = useMemo(() => displayedNotes.slice(0, visibleNoteCount), [displayedNotes, visibleNoteCount]);
  const pinnedRenderedNotes = useMemo(() => renderedNotes.filter((n) => Boolean(n.pinned)), [renderedNotes]);
  const regularRenderedNotes = useMemo(() => renderedNotes.filter((n) => !n.pinned), [renderedNotes]);
  const [isReorderingNotes, setIsReorderingNotes] = useState(initialReorderingNotes);
  const [isDraggingAnyNote, setIsDraggingAnyNote] = useState(false);
  const canReorderNotes =
    !noteSearch.trim() &&
    noteFilter !== 'archivadas' &&
    (pinnedRenderedNotes.length >= 2 || regularRenderedNotes.length >= 2);
  const activeReorderNotes = isReorderingNotes && canReorderNotes;

  React.useEffect(() => {
    if (!canReorderNotes && isReorderingNotes) {
      setIsReorderingNotes(false);
    }
  }, [canReorderNotes, isReorderingNotes]);

  React.useEffect(() => {
    if (!activeReorderNotes) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDraggingAnyNote) {
        setIsReorderingNotes(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeReorderNotes, isDraggingAnyNote]);

  const handleReorderNotesGroup = React.useCallback(
    (groupIds: readonly string[], fromIndex: number, toIndex: number) => {
      onUpdateState((draft) => {
        reorderNotesGroup(draft, groupIds, fromIndex, toIndex);
      });
      setAndPersistNoteOrder('manual');
    },
    [onUpdateState, setAndPersistNoteOrder]
  );

  const expandNotes = (count: number) => setNoteWindow({ query: noteSearch, filter: noteFilter, order: noteOrder, count });
  const navigationNotes = React.useRef({ notes: allNotes, order: noteOrder });
  navigationNotes.current = { notes: allNotes, order: noteOrder };
  const pendingNoteFocus = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!initialFocusId?.startsWith('note-')) return;
    const { notes, order } = navigationNotes.current;
    const note = notes.find(note => `note-${note.id}` === initialFocusId);
    if (!note) return;
    // An explicit search result must remain reachable even outside the first batch.
    // This changes only presentation, never the note or an open editor's draft.
    setActiveTab('notas'); setNoteSearch('');
    const filter = note.archived ? 'archivadas' : 'activas';
    setNoteFilter(filter);
    setNoteWindow({ query: '', filter, order, count: notes.length });
    pendingNoteFocus.current = initialFocusId;
  }, [initialFocusId, focusNonce]);
  React.useEffect(() => {
    const target = pendingNoteFocus.current && document.getElementById(pendingNoteFocus.current);
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'auto' });
    target.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    pendingNoteFocus.current = null;
  }, [renderedNotes.length, initialFocusId, focusNonce]);
  const inTools = activeTab !== 'notas';


  const fieldClass =
    'celestian-clean-field w-full min-h-11 sm:min-h-10 rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-100 dark:placeholder:text-slate-500';
  const segmentedBtnBase =
    'outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70 transition-colors cursor-pointer';
  const primaryBtnClass =
    `inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-xl bg-[#4F46E5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4338CA] disabled:opacity-40 disabled:cursor-not-allowed ${segmentedBtnBase}`;
  const secondaryBtnClass =
    `inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-transparent px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-white/[0.08] dark:text-slate-200 dark:hover:bg-white/[0.04] ${segmentedBtnBase}`;

  const viewContent = (
    <div className="notes-refinement space-y-5">
      {noteError && !editingNote && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{noteError}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">Notas y herramientas</h1>
          {activeTab === 'notas' && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{totalActiveNotes} {totalActiveNotes === 1 ? 'nota activa' : 'notas activas'}</p>}
        </div>
        <div className="flex items-center">
          {activeTab === 'notas' && (totalActiveNotes > 0 || showAddForm || Boolean(noteSearch.trim()) || noteFilter !== 'activas') && (
            <button type="button" onClick={() => setShowAddForm(!showAddForm)} className={primaryBtnClass}>
              {showAddForm ? <X size={16} strokeWidth={1.75} aria-hidden="true" /> : <Plus size={16} strokeWidth={1.75} aria-hidden="true" />}
              <span>{showAddForm ? 'Cerrar' : 'Nueva nota'}</span>
            </button>
          )}
        </div>
      </div>

      <nav aria-label="Secciones de Notas" className="no-scrollbar inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-slate-100/75 p-1 dark:border-white/[0.08] dark:bg-white/[0.03]">
        <button type="button" onClick={() => setActiveTab('notas')} aria-current={!inTools ? 'page' : undefined} className={`min-h-10 shrink-0 whitespace-nowrap rounded-lg px-4 text-sm font-semibold ${segmentedBtnBase} ${!inTools ? 'bg-[#4F46E5] text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>Mis notas</button>
        <button type="button" onClick={() => setActiveTab('proyectos')} aria-current={inTools ? 'page' : undefined} className={`min-h-10 shrink-0 whitespace-nowrap rounded-lg px-4 text-sm font-semibold ${segmentedBtnBase} ${inTools ? 'bg-[#4F46E5] text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>Herramientas<span className={`hidden sm:inline font-normal ml-2 ${inTools ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-500'}`}>Proyectos, listas y enlaces</span></button>
      </nav>

      {inTools && toolMessage && <p role="status" className="text-sm font-medium text-slate-700 dark:text-slate-300">{toolMessage}</p>}
      {inTools && (
        <nav aria-label="Herramientas personales" className="flex items-center gap-1.5 overflow-x-auto p-0.5 pb-1">
          {([
            ['proyectos', 'Proyectos y objetivos'],
            ...(streamingEnabled ? ([['streaming', 'Streaming y contenido']] as const) : []),
            ['cosas', 'Objetos y regalos'],
            ['compras', 'Lista de compras'],
            ['links', 'Enlaces'],
          ] as const).map(([section, label]) => (
            <button
              key={section}
              type="button"
              aria-current={activeTab === section ? 'page' : undefined}
              onClick={() => setActiveTab(section)}
              className={`min-h-10 shrink-0 whitespace-nowrap rounded-xl border px-3.5 text-sm font-semibold transition-colors outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]/50 cursor-pointer ${
                activeTab === section
                  ? 'border-[#4F46E5] bg-[#4F46E5] text-white'
                  : 'border-slate-200/80 text-slate-600 hover:bg-slate-50 dark:border-white/[0.08] dark:text-slate-400 dark:hover:bg-white/[0.04]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      {/* Tab: Proyectos & Metas */}
      {activeTab === 'proyectos' && (
        <div className="space-y-5">
          <div className="flex items-center gap-1.5 overflow-x-auto p-0.5 pb-1" role="group" aria-label="Tipo de seguimiento">
            <button
              type="button"
              aria-pressed={projectView === 'projects'}
              onClick={() => setProjectView('projects')}
              className={`min-h-10 shrink-0 whitespace-nowrap rounded-xl border px-3.5 text-sm font-medium transition-colors outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]/50 cursor-pointer ${
                projectView === 'projects'
                  ? 'border-[#4F46E5] bg-[#4F46E5] text-white'
                  : 'border-slate-200/80 text-slate-600 hover:bg-slate-50 dark:border-white/[0.08] dark:text-slate-400 dark:hover:bg-white/[0.04]'
              }`}
            >
              Proyectos<span className="hidden sm:inline"> · tareas y próximo paso</span>
            </button>
            <button
              type="button"
              aria-pressed={projectView === 'goals'}
              onClick={() => setProjectView('goals')}
              className={`min-h-10 shrink-0 whitespace-nowrap rounded-xl border px-3.5 text-sm font-medium transition-colors outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]/50 cursor-pointer ${
                projectView === 'goals'
                  ? 'border-[#4F46E5] bg-[#4F46E5] text-white'
                  : 'border-slate-200/80 text-slate-600 hover:bg-slate-50 dark:border-white/[0.08] dark:text-slate-400 dark:hover:bg-white/[0.04]'
              }`}
            >
              Objetivos<span className="hidden sm:inline"> · avance numérico</span>
            </button>
          </div>

          <div hidden={projectView !== 'projects'}>
            <ProjectsManager state={state} onUpdateState={saveToolChange} initialFocusId={projectView === 'projects' ? initialFocusId : null} focusNonce={focusNonce} />
          </div>

          {/* Quantitative Goals */}
          <div hidden={projectView !== 'goals'} className="space-y-4">
            <SurfaceCard className="p-4 sm:p-5 space-y-4">
              <div>
                <SectionHeader
                  icon={<Target size={16} strokeWidth={1.75} />}
                  title="Objetivos con progreso"
                  count={(state.goals || []).length > 0 ? (state.goals || []).length : null}
                />
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Un valor actual y una meta. Actualizalos manualmente o vinculalos a tus registros.
                </p>
              </div>

              <form onSubmit={handleAddGoal} className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3.5 sm:grid-cols-2 lg:grid-cols-[1.4fr_0.7fr_0.7fr_1fr_auto] lg:items-end dark:border-white/[0.06]">
                <div className="min-w-0">
                  <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Nombre</label>
                  <input
                    type="text"
                    aria-label="Nombre del objetivo"
                    value={goalName}
                    onChange={(e) => setGoalName(e.target.value)}
                    placeholder="Ej.: Leer 8 capítulos"
                    className={fieldClass}
                  />
                </div>
                <div className="min-w-0">
                  <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Valor inicial</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    aria-label="Valor inicial"
                    value={goalInitial}
                    onChange={(e) => setGoalInitial(e.target.value)}
                    placeholder="0"
                    className={`${fieldClass} tabular-nums`}
                  />
                </div>
                <div className="min-w-0">
                  <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Meta</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    aria-label="Meta"
                    value={goalTarget}
                    onChange={(e) => setGoalTarget(e.target.value)}
                    placeholder="8"
                    className={`${fieldClass} tabular-nums`}
                  />
                </div>
                <div className="min-w-0">
                  <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Actualizar desde</label>
                  <select
                    aria-label="Origen del avance"
                    value={goalLinked || ''}
                    onChange={(e) => setGoalLinked((e.target.value as any) || null)}
                    className={fieldClass}
                  >
                    <option value="">Manual</option>
                    <option value="weight">Peso corporal (kg)</option>
                    <option value="available">Dinero disponible ($)</option>
                    <option value="net_worth">Patrimonio neto ($)</option>
                    <option value="gym_sessions">Sesiones de gimnasio</option>
                    <option value="study_hours">Horas de estudio</option>
                    <option value="resale_profit">Ganancia de reventa ($)</option>
                  </select>
                </div>
                <button type="submit" className={`${primaryBtnClass} sm:col-span-2 lg:col-span-1`}>
                  <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>Crear objetivo</span>
                </button>
              </form>
            </SurfaceCard>

            {(state.goals || []).length === 0 ? (
              <SurfaceCard className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                <Target size={22} strokeWidth={1.75} className="text-slate-400 dark:text-slate-500" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Todavía no creaste objetivos.</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Definí un valor inicial y una meta para seguir tu avance manual o automáticamente.
                </p>
              </SurfaceCard>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {(state.goals || []).map((g) => {
                  const cur = goalCurrentValue(state, g);
                  const pct = goalProgressPct(g, cur);
                  const isFinancial = g.linked === 'available' || g.linked === 'net_worth' || g.linked === 'resale_profit';

                  const fmtVal = (val: number) => {
                    if (!Number.isFinite(val)) return 'No comparable';
                    if (isFinancial) return fmtMoney(val);
                    if (g.linked === 'study_hours') return `${Number(val).toFixed(1)}h`;
                    if (g.linked === 'weight') return `${Number(val).toFixed(1)} kg`;
                    if (g.linked === 'gym_sessions') return `${Math.round(val)}`;
                    return Number(val).toFixed(1);
                  };

                  const getBadge = () => {
                    switch (g.linked) {
                      case 'weight': return 'Peso';
                      case 'available': return 'Disponible';
                      case 'net_worth': return 'Patrimonio';
                      case 'gym_sessions': return 'Gimnasio';
                      case 'study_hours': return 'Estudio';
                      case 'resale_profit': return 'Reventa';
                      default: return 'Manual';
                    }
                  };

                  return (
                    <SurfaceCard key={g.id} className={`p-4 space-y-3 ${isFinancial ? 'privacy-sensitive' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words">{g.name}</span>
                        <button
                          type="button"
                          aria-label={`Eliminar objetivo ${g.name}`}
                          title={`Eliminar objetivo ${g.name}`}
                          onClick={() => handleDeleteGoal(g.id)}
                          className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </div>

                      <div className="tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                        {isFinancial ? <PrivacyAmount>{fmtVal(cur)}</PrivacyAmount> : fmtVal(cur)}
                        <span className="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">
                          / {isFinancial ? <PrivacyAmount>{fmtVal(g.target)}</PrivacyAmount> : fmtVal(g.target)}
                        </span>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
                        <div className="h-full rounded-full bg-[#4F46E5] transition-all duration-300" style={{ width: `${pct}%` }} />
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                        <span className="rounded-md bg-[#4F46E5]/10 px-2 py-0.5 font-semibold text-[#4F46E5] dark:text-indigo-300">
                          {getBadge()}
                        </span>
                        {!g.linked && (
                          <button
                            type="button"
                            onClick={() => handleUpdateGoal(g)}
                            className="min-h-10 rounded-lg border border-slate-200/80 px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-white/[0.08] dark:text-slate-300 dark:hover:bg-white/[0.04] cursor-pointer"
                          >
                            Actualizar
                          </button>
                        )}
                      </div>
                    </SurfaceCard>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab: Notas & Personal */}
      {activeTab === 'notas' && (
        <div className="space-y-4">
          {/* Quick Add / New Note Modal (Bottom Sheet on mobile, centered on desktop) */}
          {showAddForm && (
            <div
              className="celestian-modal-backdrop fixed inset-0 z-50 !m-0 flex items-end justify-center bg-black/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
              onClick={() => setShowAddForm(false)}
            >
              <div
                ref={addModalRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="new-note-modal-title"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.stopPropagation(); setShowAddForm(false); }
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    addModalRef.current?.querySelector('form')?.requestSubmit();
                  }
                }}
                className="celestian-modal-panel w-full max-w-2xl max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-2xl sm:rounded-2xl border border-slate-200/80 bg-white p-5 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl dark:border-white/[0.07] dark:bg-[#0D111A]"
              >
                <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-slate-300 dark:bg-white/20 sm:hidden" aria-hidden="true" />
                <div className="flex items-center justify-between gap-2">
                  <h3 id="new-note-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">Nueva nota</h3>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    aria-label="Cerrar nueva nota"
                    className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/[0.06] dark:hover:text-slate-100 ${segmentedBtnBase}`}
                  >
                    <X size={17} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>

                <form onSubmit={handleAddPostit} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Ctrl/Cmd + Enter para guardar rápido</p>
                    <div className="inline-flex min-h-10 items-center gap-2.5 text-xs font-medium text-slate-600 dark:text-slate-400 select-none">
                      <Pin size={13} strokeWidth={1.75} aria-hidden="true" className={notePinned ? 'text-[#4F46E5] dark:text-indigo-400' : ''} />
                      <span id="new-note-pin-label">Fijar arriba</span>
                      <CelestianSwitch
                        checked={notePinned}
                        onChange={setNotePinned}
                        ariaLabelledBy="new-note-pin-label"
                        size="sm"
                      />
                    </div>
                  </div>

                  <input
                    type="text"
                    aria-label="Título de la nueva nota"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="Título (opcional)..."
                    className={`${fieldClass} font-semibold`}
                  />

                  <textarea
                    aria-label="Contenido de la nueva nota"
                    autoFocus
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                    placeholder="Escribí el contenido de la nota..."
                    rows={5}
                    className="celestian-clean-field w-full rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 text-sm leading-6 text-slate-900 placeholder:text-slate-400 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-100 resize-y"
                    required
                  />

                  <TagEditor value={noteTags} onChange={setNoteTags} />

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                    <button type="button" onClick={() => setShowAddForm(false)} className={secondaryBtnClass}>
                      Cancelar
                    </button>
                    <button type="submit" disabled={!noteContent.trim()} className={primaryBtnClass}>
                      Guardar nota
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Search & Filter Bar */}
          <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-md">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500">
                <Search size={15} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <input
                type="text"
                value={noteSearch}
                onChange={(e) => setNoteSearch(e.target.value)}
                aria-label="Buscar notas"
                placeholder="Buscar por título, texto o etiqueta"
                className="celestian-clean-field w-full min-h-10 rounded-xl border border-slate-200/80 bg-white pl-9 pr-10 py-2 text-sm text-slate-900 placeholder:text-slate-400 dark:border-white/[0.08] dark:bg-[#0D111A] dark:text-slate-100"
              />
              {noteSearch && (
                <button
                  type="button"
                  onClick={() => setNoteSearch('')}
                  aria-label="Limpiar búsqueda"
                  className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  title="Limpiar búsqueda"
                >
                  <X size={14} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-slate-100/75 p-1 text-xs font-semibold dark:border-white/[0.08] dark:bg-white/[0.03]">
              <button
                type="button"
                aria-pressed={noteFilter === 'activas'}
                onClick={() => setNoteFilter('activas')}
                className={`min-h-10 shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 ${segmentedBtnBase} ${
                  noteFilter === 'activas'
                    ? 'bg-[#4F46E5] text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Activas ({totalActiveNotes})
              </button>
              <button
                type="button"
                aria-pressed={noteFilter === 'fijadas'}
                onClick={() => setNoteFilter('fijadas')}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-3 py-1.5 ${segmentedBtnBase} ${
                  noteFilter === 'fijadas'
                    ? 'bg-[#4F46E5] text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>Fijadas ({totalPinnedNotes})</span>
              </button>
              <button
                type="button"
                aria-pressed={noteFilter === 'archivadas'}
                onClick={() => setNoteFilter('archivadas')}
                className={`min-h-10 shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 ${segmentedBtnBase} ${
                  noteFilter === 'archivadas'
                    ? 'bg-[#4F46E5] text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Archivadas ({totalArchivedNotes})
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span role="status">{displayedNotes.length} {displayedNotes.length === 1 ? 'nota' : 'notas'}{noteSearch ? ' encontradas' : ''}</span>
            <div className="flex flex-wrap items-center gap-2">
              {canReorderNotes && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !isReorderingNotes;
                    setIsReorderingNotes(next);
                    if (next && noteOrder !== 'manual') {
                      setAndPersistNoteOrder('manual');
                    }
                  }}
                  data-notes-reorder-toggle="true"
                  aria-pressed={activeReorderNotes}
                  aria-label={activeReorderNotes ? 'Terminar de reordenar' : 'Reordenar'}
                  title={activeReorderNotes ? 'Terminar de reordenar' : 'Reordenar'}
                  className={`inline-flex min-h-10 items-center justify-center rounded-xl border text-xs font-semibold ${segmentedBtnBase} ${
                    activeReorderNotes
                      ? 'gap-1.5 px-3 border-[#4F46E5] bg-[#4F46E5]/10 text-[#4F46E5] dark:text-[#818CF8]'
                      : 'w-10 border-slate-200/80 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-white/[0.08] dark:bg-[#0D111A] dark:text-slate-300 dark:hover:bg-white/[0.04] dark:hover:text-slate-100'
                  }`}
                >
                  {activeReorderNotes ? (
                    <>
                      <Check size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Listo</span>
                    </>
                  ) : (
                    <ArrowUpDown size={15} strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              )}
              <label className="flex items-center gap-2">
                <span>Ordenar</span>
                <span className="relative inline-flex items-center">
                  <select
                    aria-label="Ordenar notas"
                    value={noteOrder}
                    onChange={(event) => {
                      const nextOrder = event.target.value as NotesUiOrder;
                      setAndPersistNoteOrder(nextOrder);
                      if (nextOrder !== 'manual' && isReorderingNotes) {
                        setIsReorderingNotes(false);
                      }
                    }}
                    className="celestian-clean-field min-h-10 appearance-none rounded-xl border border-slate-200/80 bg-white pl-3 pr-9 text-sm text-slate-900 dark:border-white/[0.08] dark:bg-[#0D111A] dark:text-slate-100 cursor-pointer"
                  >
                    <option value="manual">Manual</option>
                    <option value="recent">Más recientes</option>
                    <option value="oldest">Más antiguas</option>
                    <option value="az">A–Z</option>
                  </select>
                  <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" className="pointer-events-none absolute right-2.5 text-slate-400 dark:text-slate-500" />
                </span>
              </label>
            </div>
          </div>

          {/* Notes Grid */}
          {(() => {
            const renderNoteCard = (
              p: Postit,
              helpers?: {
                itemProps: ReturnType<ReturnType<typeof usePointerVerticalReorder>['getItemProps']>;
                handle: React.ReactNode;
                isDragging: boolean;
              }
            ) => {
              const relative = formatRelativeTime(p.updatedAt || p.date);
              const isPinned = Boolean(p.pinned);
              const isArchived = Boolean(p.archived);
              const isDraggingNote = Boolean(helpers?.isDragging);

              return (
                <div
                  key={p.id}
                  id={`note-${p.id}`}
                  data-note-card-id={p.id}
                  {...(helpers?.itemProps || {})}
                  className={`relative flex flex-col gap-3 rounded-2xl border p-4 sm:p-5 transition-colors ${
                    isDraggingNote
                      ? 'bg-white dark:bg-[#0D111A] border-[#4F46E5] ring-2 ring-[#4F46E5]/50 shadow-xl z-20'
                      : isPinned
                      ? `border-[#4F46E5]/35 bg-[#4F46E5]/[0.04] shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-indigo-400/35 dark:bg-indigo-500/[0.08] dark:shadow-none ${openNoteMenuId === p.id ? 'z-20' : ''}`
                      : `border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-white/[0.07] dark:bg-[#0D111A] dark:shadow-none ${openNoteMenuId === p.id ? 'z-20' : ''} ${
                          isArchived ? 'opacity-85' : 'hover:border-[#4F46E5]/30'
                        }`
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      {helpers?.handle}
                      {isPinned && <Pin size={15} strokeWidth={1.75} aria-label="Nota fijada" className="mt-1 shrink-0 text-[#4F46E5] dark:text-indigo-400" />}
                      {p.title && (
                        <button type="button" onClick={() => handleStartEdit(p)} className="min-w-0 flex-1 text-left cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#4F46E5]" aria-label={`Abrir nota ${p.title}`}>
                          <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-slate-900 dark:text-slate-100 break-words [overflow-wrap:anywhere]">
                            <PrivateFinancialText>{p.title}</PrivateFinancialText>
                          </h3>
                        </button>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => handleTogglePin(p.id, isPinned)}
                        aria-label={`${isPinned ? 'Desfijar' : 'Fijar'} nota ${p.title || p.text.slice(0, 45)}`}
                        aria-pressed={isPinned}
                        title={isPinned ? 'Desfijar nota' : 'Fijar arriba'}
                        className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl transition-colors cursor-pointer ${segmentedBtnBase} ${
                          isPinned
                            ? 'text-[#4F46E5] bg-indigo-500/10 hover:bg-indigo-500/15 dark:text-indigo-300'
                            : 'text-slate-400 hover:bg-slate-100 hover:text-[#4F46E5] dark:hover:bg-white/[0.06] dark:hover:text-indigo-300'
                        }`}
                      >
                        <Pin size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStartEdit(p)}
                        aria-label={`Editar nota ${p.title || p.text.slice(0, 45)}`}
                        title="Editar nota"
                        className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-[#4F46E5] dark:hover:bg-white/[0.06] dark:hover:text-indigo-300 ${segmentedBtnBase}`}
                      >
                        <Pencil size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePostit(p.id)}
                        aria-label={`Eliminar nota ${p.title || p.text.slice(0, 45)}`}
                        title="Eliminar nota"
                        className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 ${segmentedBtnBase}`}
                      >
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <div className="relative shrink-0" data-note-menu onBlur={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget)) setOpenNoteMenuId(null);
                      }}>
                        <button
                          id={`note-menu-trigger-${p.id}`}
                          type="button"
                          onClick={() => setOpenNoteMenuId(openNoteMenuId === p.id ? null : p.id)}
                          aria-label={`Acciones de la nota ${p.title || p.text.slice(0, 45)}`}
                          title="Más acciones"
                          aria-haspopup="menu"
                          aria-expanded={openNoteMenuId === p.id}
                          className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/[0.06] dark:hover:text-slate-100 ${segmentedBtnBase}`}
                        >
                          <MoreHorizontal size={18} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        {openNoteMenuId === p.id && (
                          <div
                            role="menu"
                            aria-label="Acciones de nota"
                            onKeyDown={(event) => {
                              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                              event.preventDefault();
                              const items = Array.from(event.currentTarget.querySelectorAll('[role="menuitem"]')) as HTMLButtonElement[];
                              const current = items.indexOf(document.activeElement as HTMLButtonElement);
                              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length;
                              items[next]?.focus();
                            }}
                            className="absolute right-0 top-full z-30 mt-1 w-48 rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-lg dark:border-white/[0.08] dark:bg-[#0D111A]"
                          >
                            <button role="menuitem" type="button" onClick={() => { setOpenNoteMenuId(null); handleStartEdit(p); }} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">Editar</button>
                            <button role="menuitem" type="button" onClick={() => { setOpenNoteMenuId(null); handleTogglePin(p.id, isPinned); }} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">{isPinned ? 'Desfijar' : 'Fijar'}</button>
                            <button role="menuitem" type="button" onClick={() => { setOpenNoteMenuId(null); handleConvertToTask(p.id); }} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">Convertir a tarea</button>
                            {GYM_NOTE_PLACEMENTS_ENABLED && (currentPlacements.some((placement) => placement.noteId === p.id) ? (
                              <>
                                <button role="menuitem" type="button" onClick={() => { setOpenNoteMenuId(null); onOpenGym(); }} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">Ver en Gimnasio</button>
                                <button role="menuitem" type="button" onClick={() => handleRemoveFromGym(p.id)} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">Retirar de Gimnasio</button>
                              </>
                            ) : <button role="menuitem" type="button" onClick={() => handlePlaceInGym(p.id)} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">Colocar en… Gimnasio</button>)}
                            <button role="menuitem" type="button" onClick={() => { setOpenNoteMenuId(null); handleToggleArchive(p.id, isArchived); }} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] cursor-pointer">{isArchived ? 'Restaurar' : 'Archivar'}</button>
                            <button role="menuitem" type="button" onClick={() => handleDeletePostit(p.id)} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-sm text-rose-600 hover:bg-rose-500/10 dark:text-rose-400 cursor-pointer">Eliminar</button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <button type="button" onClick={() => handleStartEdit(p)} className="min-w-0 text-left cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#4F46E5]" aria-label={`Abrir contenido de la nota ${p.title || p.text.slice(0, 45)}`}>
                    <span className="line-clamp-5 text-sm leading-6 text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                      <PrivateFinancialText>{p.text}</PrivateFinancialText>
                    </span>
                  </button>

                  {/* Footer: Tags and Relative Date */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs dark:border-white/[0.06]">
                    {p.tags && p.tags.length > 0 ? (
                      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                        {p.tags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => setNoteSearch(tag)}
                            className="min-h-10 max-w-full truncate rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 text-xs font-medium text-slate-600 hover:border-[#4F46E5] hover:text-[#4F46E5] dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:text-indigo-300 cursor-pointer"
                            title={`Filtrar por #${tag}`}
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div />
                    )}

                    <div className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums text-slate-400 dark:text-slate-500">
                      {isPinned && (
                        <>
                          <span className="font-medium text-[#4F46E5] dark:text-indigo-400">Fijada</span>
                          <span aria-hidden="true">{' · '}</span>
                        </>
                      )}
                      {isArchived && (
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-white/[0.06] dark:text-slate-400">
                          Archivada
                        </span>
                      )}
                      <span title={p.updatedAt ? `Modificada: ${p.updatedAt}` : `Creada: ${p.date}`}>
                        {relative}
                      </span>
                    </div>
                  </div>
                </div>
              );
            };

            if (displayedNotes.length === 0) {
              return (
                <div id="notes-grid" className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 2xl:grid-cols-3">
                  <SurfaceCard className="col-span-full flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
                    <StickyNote size={24} strokeWidth={1.75} className="text-slate-400 dark:text-slate-500" aria-hidden="true" />
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      {noteSearch.trim()
                        ? `No se encontraron notas para "${noteSearch}".`
                        : noteFilter === 'fijadas'
                        ? 'No tenés notas fijadas. Fijá una nota importante para verla arriba.'
                        : noteFilter === 'archivadas'
                        ? 'No hay notas archivadas.'
                        : 'No tenés notas guardadas. Creá una nota para comenzar.'}
                    </p>
                    {!showAddForm && !noteSearch.trim() && noteFilter === 'activas' && (
                      <button
                        type="button"
                        onClick={() => setShowAddForm(true)}
                        className={primaryBtnClass}
                      >
                        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                        <span>Crear primera nota</span>
                      </button>
                    )}
                  </SurfaceCard>
                </div>
              );
            }

            const showSplitSections =
              noteFilter === 'activas' &&
              !noteSearch.trim() &&
              pinnedRenderedNotes.length > 0 &&
              regularRenderedNotes.length > 0;

            if (showSplitSections) {
              return (
                <div id="notes-grid" className="space-y-5">
                  <div className="space-y-2" data-notes-section="pinned">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <Pin size={13} strokeWidth={1.75} aria-hidden="true" className="text-[#4F46E5] dark:text-indigo-400" />
                      <span>Fijadas ({pinnedRenderedNotes.length})</span>
                    </div>
                    <NotesReorderGrid
                      notes={pinnedRenderedNotes}
                      reordering={activeReorderNotes}
                      privacyActive={privacyActive}
                      dataGroup="pinned"
                      onReorder={handleReorderNotesGroup}
                      onDraggingChange={setIsDraggingAnyNote}
                      renderCard={renderNoteCard}
                    />
                  </div>
                  <div className="space-y-2" data-notes-section="regular">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Notas ({regularRenderedNotes.length})
                    </div>
                    <NotesReorderGrid
                      notes={regularRenderedNotes}
                      reordering={activeReorderNotes}
                      privacyActive={privacyActive}
                      dataGroup="regular"
                      onReorder={handleReorderNotesGroup}
                      onDraggingChange={setIsDraggingAnyNote}
                      renderCard={renderNoteCard}
                    />
                  </div>
                </div>
              );
            }

            return (
              <NotesReorderGrid
                id="notes-grid"
                notes={renderedNotes}
                reordering={activeReorderNotes}
                privacyActive={privacyActive}
                dataGroup={noteFilter === 'fijadas' || (pinnedRenderedNotes.length > 0 && regularRenderedNotes.length === 0) ? 'pinned' : 'regular'}
                onReorder={handleReorderNotesGroup}
                onDraggingChange={setIsDraggingAnyNote}
                renderCard={renderNoteCard}
              />
            );
          })()}

          {renderedNotes.length < displayedNotes.length && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-4">
              <span role="status" className="text-sm text-slate-500 dark:text-slate-400">Mostrando {renderedNotes.length} de {displayedNotes.length} notas</span>
              <button type="button" aria-controls="notes-grid" onClick={() => expandNotes(visibleNoteCount + 50)} className={secondaryBtnClass}>Cargar 50 más</button>
              <button type="button" aria-controls="notes-grid" onClick={() => expandNotes(displayedNotes.length)} className="min-h-10 rounded-xl px-3 text-sm font-semibold text-[#4F46E5] hover:underline dark:text-indigo-400 cursor-pointer">Ver todas</button>
            </div>
          )}

          {/* Edit Note Modal (Bottom Sheet on mobile, centered on desktop) */}
          {editingNote && (
            <div className="celestian-modal-backdrop fixed inset-0 z-50 !m-0 flex items-end justify-center bg-black/60 p-0 backdrop-blur-xs sm:items-center sm:p-4" onClick={() => { void closeEditor(); }}>
              <div
                ref={editorRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="note-editor-title"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.stopPropagation(); void closeEditor(); }
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); editorRef.current?.querySelector('form')?.requestSubmit(); }
                  if (event.key === 'Tab') {
                    const controls = Array.from(editorRef.current?.querySelectorAll('button:not(:disabled), input, textarea, select') || []) as HTMLElement[];
                    const first = controls[0], last = controls[controls.length - 1];
                    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                  }
                }}
                className="celestian-modal-panel w-full max-w-3xl max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-2xl sm:rounded-2xl border border-slate-200/80 bg-white p-5 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl dark:border-white/[0.07] dark:bg-[#0D111A]"
              >
                <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-slate-300 dark:bg-white/20 sm:hidden" aria-hidden="true" />
                <div className="flex items-center justify-between gap-2">
                  <h3 id="note-editor-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">Editar nota</h3>
                  <button
                    type="button"
                    onClick={closeEditor}
                    aria-label="Cerrar editor de nota"
                    className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/[0.06] dark:hover:text-slate-100 ${segmentedBtnBase}`}
                  >
                    <X size={17} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>

                <form onSubmit={handleSaveEdit} className="space-y-3">
                  {noteError && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{noteError}</p>}
                  <p className="text-xs text-slate-500 dark:text-slate-400">Guardado manual · Ctrl/Cmd + Enter para guardar</p>
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-400">
                      Título (opcional)
                    </label>
                    <input
                      type="text"
                      aria-label="Título de la nota"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="Título de la nota..."
                      className={`${fieldClass} font-semibold`}
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-400">
                      Contenido
                    </label>
                    <textarea
                      aria-label="Contenido de la nota"
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      rows={10}
                      className="celestian-clean-field w-full rounded-xl border border-slate-200/80 bg-white px-3 py-3 text-sm leading-6 text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-100 resize-y"
                      required
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-400">
                      Etiquetas
                    </label>
                    <TagEditor value={editTags} onChange={setEditTags} />
                  </div>

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <div className="inline-flex min-h-10 items-center gap-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 select-none">
                      <Pin size={13} strokeWidth={1.75} aria-hidden="true" className={editPinned ? 'text-[#4F46E5] dark:text-indigo-400' : ''} />
                      <span id="edit-note-pin-label">Fijar arriba</span>
                      <CelestianSwitch
                        checked={editPinned}
                        onChange={setEditPinned}
                        ariaLabelledBy="edit-note-pin-label"
                        size="sm"
                      />
                    </div>
                    <div className="inline-flex min-h-10 items-center gap-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 select-none">
                      <Archive size={13} strokeWidth={1.75} aria-hidden="true" className={editArchived ? 'text-[#4F46E5] dark:text-indigo-400' : ''} />
                      <span id="edit-note-archive-label">Archivada</span>
                      <CelestianSwitch
                        checked={editArchived}
                        onChange={setEditArchived}
                        ariaLabelledBy="edit-note-archive-label"
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                    <button type="button" onClick={closeEditor} className={secondaryBtnClass}>
                      Cancelar
                    </button>
                    <button type="submit" disabled={!editText.trim()} className={primaryBtnClass}>
                      Guardar cambios
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mis cosas */}
      {activeTab === 'cosas' && (
        <div className="space-y-4">
          <SurfaceCard className="p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <SectionHeader
                  icon={<Gift size={16} strokeWidth={1.75} />}
                  title="Objetos y regalos"
                  count={(state.notes?.possessions || []).length > 0 ? (state.notes?.possessions || []).length : null}
                />
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Guardá dónde está cada objeto y los detalles que quieras recordar.
                </p>
              </div>
              {(state.notes?.possessions || []).length > 4 && (
                <input
                  value={possessionSearch}
                  onChange={(event) => setPossessionSearch(event.target.value)}
                  placeholder="Buscar en mis cosas…"
                  className="celestian-clean-field min-h-10 rounded-xl border border-slate-200/80 bg-white px-3 text-sm text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-100"
                />
              )}
            </div>

            <form onSubmit={handleAddPossession} className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3.5 sm:grid-cols-2 lg:grid-cols-[1.3fr_120px_1fr_145px_auto] dark:border-white/[0.06]">
              <input aria-label="Objeto o regalo" value={possessionName} onChange={(event) => setPossessionName(event.target.value)} placeholder="Qué recibiste o querés recordar" className={fieldClass} />
              <input aria-label="Categoría" value={possessionCategory} onChange={(event) => setPossessionCategory(event.target.value)} placeholder="Categoría" className={fieldClass} />
              <input aria-label="Ubicación (opcional)" value={possessionLocation} onChange={(event) => setPossessionLocation(event.target.value)} placeholder="Dónde está (opcional)" className={fieldClass} />
              <input type="date" max={todayISO()} aria-label="Fecha del objeto" value={possessionDate} onChange={(event) => setPossessionDate(event.target.value)} className={fieldClass} />
              <button type="submit" className={`${primaryBtnClass} sm:col-span-2 lg:col-span-1`}>Guardar</button>
              <textarea aria-label="Detalles del objeto" value={possessionNote} onChange={(event) => setPossessionNote(event.target.value)} placeholder="Qué te gusta, quién te lo regaló o por qué lo valorás…" rows={2} className="celestian-clean-field w-full rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-100 sm:col-span-2 lg:col-span-5" />
            </form>
          </SurfaceCard>

          {visiblePossessions.length === 0 ? (
            <SurfaceCard className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
              <Gift size={22} strokeWidth={1.75} className="text-slate-400 dark:text-slate-500" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                {(state.notes?.possessions || []).length ? 'No encontré coincidencias.' : 'Agregá un objeto o regalo con el formulario.'}
              </p>
            </SurfaceCard>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {visiblePossessions.map((item) => (
                <SurfaceCard as="div" key={item.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-[#4F46E5] dark:text-indigo-400">{item.category}</span>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words">{item.name}</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => saveToolChange((draft) => {
                        if (!draft.notes?.possessions) return;
                        draft.notes.possessions = draft.notes.possessions.filter((candidate) => candidate.id !== item.id);
                      })}
                      aria-label={`Eliminar ${item.name}`}
                      title={`Eliminar ${item.name}`}
                      className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                  {item.note && <p className="whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-400">{item.note}</p>}
                  {(item.location || item.receivedAt) && (
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-500 dark:text-slate-400">
                      {item.location && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin size={13} strokeWidth={1.75} aria-hidden="true" />
                          <span>{item.location}</span>
                        </span>
                      )}
                      {item.receivedAt && (
                        <span className="inline-flex items-center gap-1">
                          <Gift size={13} strokeWidth={1.75} aria-hidden="true" />
                          <span>{fmtDate(item.receivedAt)}</span>
                        </span>
                      )}
                    </div>
                  )}
                </SurfaceCard>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Shopping list */}
      {activeTab === 'compras' && (
        <SurfaceCard className="p-4 sm:p-5 space-y-4">
          <SectionHeader
            icon={<ShoppingCart size={16} strokeWidth={1.75} />}
            title="Lista de compras"
            count={pendingShopCount > 0 ? `${pendingShopCount} pendientes` : null}
          />
          <form onSubmit={handleAddShop} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              aria-label="Artículo para comprar"
              value={shopItem}
              onChange={(e) => setShopItem(e.target.value)}
              placeholder="Ej: Leche, avena..."
              className={`${fieldClass} flex-1`}
            />
            <button type="submit" className={`${primaryBtnClass} shrink-0`}>Agregar</button>
          </form>

          {(state.notes?.shopping || []).length === 0 ? (
            <div className="border-t border-slate-100 py-6 text-center dark:border-white/[0.06]">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Lista vacía.</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Sumá artículos arriba para tacharlos cuando compres.</p>
            </div>
          ) : (
            <ListDivider className="border-t border-slate-100 dark:border-white/[0.06]">
              {(state.notes?.shopping || []).map((s) => (
                <div key={s.id} className="flex items-center gap-2 py-2">
                  <button
                    type="button"
                    aria-label={`${s.done ? 'Marcar pendiente' : 'Marcar comprado'}: ${s.text}`}
                    aria-pressed={s.done}
                    onClick={() => handleToggleShop(s.id)}
                    className={`group inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 shrink-0 items-center justify-center rounded-full ${segmentedBtnBase}`}
                  >
                    <CompletionCheck checked={s.done} size="md" />
                  </button>
                  <span className={`min-w-0 flex-1 text-sm break-words ${s.done ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-slate-100'}`}>
                    {s.text}
                  </span>
                  <button
                    type="button"
                    aria-label={`Eliminar ${s.text}`}
                    title={`Eliminar ${s.text}`}
                    onClick={() => handleDeleteShop(s.id)}
                    className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </ListDivider>
          )}
        </SurfaceCard>
      )}

      {/* Useful Links */}
      {activeTab === 'links' && (
        <SurfaceCard className="p-4 sm:p-5 space-y-4">
          <SectionHeader
            icon={<Link2 size={16} strokeWidth={1.75} />}
            title="Enlaces"
            count={(state.notes?.links || []).length > 0 ? (state.notes?.links || []).length : null}
          />
          <form onSubmit={handleAddLink} className="grid grid-cols-1 gap-2 sm:grid-cols-[0.8fr_1.4fr_auto]">
            <input
              type="text"
              aria-label="Nombre del enlace"
              value={linkName}
              onChange={(e) => setLinkName(e.target.value)}
              placeholder="Nombre (ej: Campus)"
              className={fieldClass}
            />
            <input
              type="text"
              aria-label="Dirección del enlace"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://..."
              className={fieldClass}
            />
            <button type="submit" className={primaryBtnClass}>Agregar</button>
          </form>

          {(state.notes?.links || []).length === 0 ? (
            <div className="border-t border-slate-100 py-6 text-center dark:border-white/[0.06]">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Guardá un enlace con su nombre y dirección.</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Tené a mano accesos frecuentes de estudio, trabajo o trámites.</p>
            </div>
          ) : (
            <ListDivider className="border-t border-slate-100 dark:border-white/[0.06]">
              {(state.notes?.links || []).map((l) => (
                <div key={l.id} className="flex items-center justify-between gap-2 py-2">
                  <a
                    href={l.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-10 min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold text-[#4F46E5] hover:underline dark:text-indigo-400 break-words"
                  >
                    <span className="truncate">{l.name}</span>
                    <ExternalLink size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    aria-label={`Eliminar enlace ${l.name}`}
                    title={`Eliminar enlace ${l.name}`}
                    onClick={() => handleDeleteLink(l.id)}
                    className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </ListDivider>
          )}
        </SurfaceCard>
      )}

      {/* Tab: Streaming & Contenido (flattened to depth = 1 sibling SurfaceCards) */}
      {activeTab === 'streaming' && streamingEnabled && (
        <div className="space-y-4">
          <SurfaceCard className="p-4 sm:p-5 space-y-4">
            <SectionHeader
              icon={<Radio size={16} strokeWidth={1.75} />}
              title={status.live ? `En directo hoy (${status.hours} h)` : 'Sin directo registrado hoy'}
              action={
                <span className="rounded-lg bg-[#4F46E5]/10 px-2.5 py-1 text-xs font-semibold tabular-nums text-[#4F46E5] dark:text-indigo-300">
                  {streamCount}/{streamGoal} este mes
                </span>
              }
            />
            <p className="text-sm text-slate-500 dark:text-slate-400">Sesiones del mes y contenido en preparación.</p>

            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
              <div className="h-full rounded-full bg-[#4F46E5] transition-all duration-300" style={{ width: `${streamPct}%` }} />
            </div>

            <form onSubmit={handleAddStream} className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3.5 sm:grid-cols-[1fr_110px_auto] sm:items-end dark:border-white/[0.06]">
              <div className="min-w-0">
                <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Fecha</label>
                <input
                  type="date"
                  aria-label="Fecha del directo"
                  value={streamDate}
                  onChange={(e) => setStreamDate(e.target.value)}
                  className={fieldClass}
                />
              </div>
              <div className="min-w-0">
                <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Horas</label>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  aria-label="Horas del directo"
                  value={streamHours}
                  onChange={(e) => setStreamHours(e.target.value)}
                  placeholder="2.5"
                  className={`${fieldClass} tabular-nums`}
                />
              </div>
              <button type="submit" className={primaryBtnClass}>
                <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>Registrar horas</span>
              </button>
            </form>
          </SurfaceCard>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[0.85fr_1.15fr]">
            <SurfaceCard className="p-4 sm:p-5 space-y-3.5">
              <SectionHeader
                title="Antes del directo"
                action={
                  <button
                    type="button"
                    onClick={() => saveToolChange((draft) => (draft.streaming?.preStreamChecklist || []).forEach((item) => { item.done = false; }))}
                    className="inline-flex min-h-10 items-center rounded-lg px-2.5 text-xs font-semibold text-[#4F46E5] hover:bg-[#4F46E5]/10 dark:text-indigo-400 cursor-pointer"
                  >
                    Reiniciar
                  </button>
                }
              />

              {(state.streaming?.preStreamChecklist || []).length === 0 ? (
                <p className="border-t border-slate-100 py-4 text-center text-xs text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                  Agregá controles previos (micrófono, escenas, iluminación) para no olvidar nada.
                </p>
              ) : (
                <ListDivider className="border-t border-slate-100 dark:border-white/[0.06]">
                  {(state.streaming?.preStreamChecklist || []).map((item) => (
                    <div key={item.id} className="flex items-center gap-2 py-2">
                      <button
                        type="button"
                        aria-label={`${item.done ? 'Desmarcar' : 'Marcar'} ${item.label}`}
                        aria-pressed={item.done}
                        onClick={() => saveToolChange((draft) => { const target = (draft.streaming?.preStreamChecklist || []).find((candidate) => candidate.id === item.id); if (target) target.done = !target.done; })}
                        className={`group inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 shrink-0 items-center justify-center rounded-full ${segmentedBtnBase}`}
                      >
                        <CompletionCheck checked={item.done} size="md" />
                      </button>
                      <span className={`min-w-0 flex-1 text-sm break-words ${item.done ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-slate-100'}`}>{item.label}</span>
                      <button
                        type="button"
                        aria-label={`Eliminar control ${item.label}`}
                        title={`Eliminar control ${item.label}`}
                        onClick={() => saveToolChange((draft) => { if (draft.streaming?.preStreamChecklist) draft.streaming.preStreamChecklist = draft.streaming.preStreamChecklist.filter((candidate) => candidate.id !== item.id); })}
                        className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </ListDivider>
              )}

              <form onSubmit={handleAddChecklistItem} className="flex flex-col gap-2 pt-1 sm:flex-row">
                <input
                  aria-label="Control antes del directo"
                  value={checklistLabel}
                  onChange={(event) => setChecklistLabel(event.target.value)}
                  placeholder="Nuevo control…"
                  className={`${fieldClass} flex-1`}
                />
                <button type="submit" aria-label="Agregar control" className={`${primaryBtnClass} shrink-0`}>Agregar</button>
              </form>
            </SurfaceCard>

            <SurfaceCard className="min-w-0 p-4 sm:p-5 space-y-3.5">
              <SectionHeader title="Contenido en preparación" />
              <form onSubmit={handleAddContent} className="flex flex-col gap-2 sm:flex-row">
                <input
                  aria-label="Título del contenido"
                  value={contentTitle}
                  onChange={(event) => setContentTitle(event.target.value)}
                  placeholder="Nueva idea de contenido…"
                  className={`${fieldClass} flex-1`}
                />
                <button type="submit" className={`${primaryBtnClass} shrink-0`}>Agregar</button>
              </form>

              <div className="flex gap-3 overflow-x-auto border-t border-slate-100 pt-3 pb-1 dark:border-white/[0.06]">
                {pipelineStages.map((stage) => {
                  const cards = (state.streaming?.contentPipeline || []).filter((item) => item.status === stage.id);
                  return (
                    <div key={stage.id} className="w-[172px] shrink-0 space-y-2 border-r border-slate-100 pr-3 last:border-r-0 last:pr-0 dark:border-white/[0.06]">
                      <div className="flex items-center justify-between">
                        <strong className="text-xs font-semibold text-slate-700 dark:text-slate-300">{stage.label}</strong>
                        <span className="text-xs font-medium tabular-nums text-slate-400 dark:text-slate-500">{cards.length}</span>
                      </div>
                      <ListDivider>
                        {cards.map((item) => (
                          <article key={item.id} className="py-2 space-y-1.5">
                            <p className="text-xs font-medium text-slate-900 dark:text-slate-100 break-words">{item.title}</p>
                            <div className="flex items-center gap-1">
                              <select
                                aria-label={`Estado de ${item.title}`}
                                value={item.status}
                                onChange={(event) => saveToolChange((draft) => { const target = (draft.streaming?.contentPipeline || []).find((candidate) => candidate.id === item.id); if (target) { target.status = event.target.value as typeof item.status; target.updatedAt = new Date().toISOString(); } })}
                                className="celestian-clean-field min-h-10 min-w-0 flex-1 rounded-lg border border-slate-200/80 bg-white px-1.5 text-xs text-slate-800 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-200"
                              >
                                {pipelineStages.map((option) => (
                                  <option key={option.id} value={option.id}>{option.label}</option>
                                ))}
                              </select>
                              <button
                                type="button"
                                aria-label={`Eliminar ${item.title}`}
                                title={`Eliminar ${item.title}`}
                                onClick={() => saveToolChange((draft) => { if (draft.streaming?.contentPipeline) draft.streaming.contentPipeline = draft.streaming.contentPipeline.filter((candidate) => candidate.id !== item.id); })}
                                className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                              </button>
                            </div>
                          </article>
                        ))}
                        {!cards.length && <p className="py-3 text-center text-xs text-slate-400 dark:text-slate-500">Sin elementos</p>}
                      </ListDivider>
                    </div>
                  );
                })}
              </div>
            </SurfaceCard>
          </div>
        </div>
      )}
      {/* Update Goal Value Modal (replaces native window.prompt with Block 30 bottom sheet) */}
      {updatingGoal && (
        <div
          className="celestian-modal-backdrop fixed inset-0 z-50 !m-0 flex items-end justify-center bg-black/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={() => setUpdatingGoal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="update-goal-title"
            className="celestian-modal-panel w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-2xl sm:rounded-2xl border border-slate-200/80 bg-white p-5 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl dark:border-white/[0.08] dark:bg-[#0D111A]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-slate-300 dark:bg-white/20 sm:hidden" aria-hidden="true" />
            <div className="flex items-center justify-between gap-2">
              <h3 id="update-goal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Actualizar avance
              </h3>
              <button
                type="button"
                onClick={() => setUpdatingGoal(null)}
                aria-label="Cerrar actualización de objetivo"
                className={`inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/[0.06] dark:hover:text-slate-100 ${segmentedBtnBase}`}
              >
                <X size={17} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveGoalValue} className="space-y-4">
              <div>
                <label htmlFor="update-goal-value" className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Valor actual para «{updatingGoal.name}»
                </label>
                <input
                  id="update-goal-value"
                  type="number"
                  inputMode="decimal"
                  step="any"
                  autoFocus
                  required
                  value={updatingGoalValue}
                  onChange={(e) => setUpdatingGoalValue(e.target.value)}
                  className={`${fieldClass} tabular-nums`}
                />
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                <button type="button" onClick={() => setUpdatingGoal(null)} className={secondaryBtnClass}>
                  Cancelar
                </button>
                <button type="submit" className={primaryBtnClass}>
                  Guardar avance
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );

  if (privacyActive && !contextPrivacy) {
    return <PrivacyProvider active={true}>{viewContent}</PrivacyProvider>;
  }

  return viewContent;
};
