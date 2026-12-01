import {
  LifeOSState,
  Account,
  DayKey,
  InstallmentSchedule,
  InstallmentFrequency,
  FinancedAcquisition,
  AttentionDismissalRecord,
  AttentionDismissalStatus,
  StudyQuestion,
  StudyPracticeAttempt,
  StudyPracticeSession,
  StudyProgram,
  StudyProgramKind,
  StudyTopicPracticeStats,
  Subject,
  TaskRecurring,
} from '../types';
import { assertCommercialTransition } from './commercialTransition';
import { migrateGym } from './gymMigration';
import { DEFAULT_AVAILABLE_PLATES } from './gymPlates';
import { DEFAULT_FINANCE_CATEGORIES, normalizeCategories } from './financeCategories';
import { isAttentionOccurrenceEligible } from './todayAttention';
import { normalizeJobKeyDates } from './jobApplications';
import { type CommercialIssue, type CommercialSet } from './commercialContract';
import { reconstructDurableCommercial, validateDurableCommercial, type ReconstructedCommercial } from './commercialDurable';

export const DAYS: DayKey[] = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
export const DAY_LABELS: Record<DayKey, string> = {
  lunes: 'Lunes',
  martes: 'Martes',
  miercoles: 'Miércoles',
  jueves: 'Jueves',
  viernes: 'Viernes',
  sabado: 'Sábado',
  domingo: 'Domingo',
};

export const FREQ_LABELS = {
  daily: 'Diarias',
  '2-3x': '2-3 veces/semana',
  weekly: 'Semanales',
};

export const ESTADO_LABELS = {
  pendiente: 'Pendiente',
  cv_enviado: 'CV enviado',
  entrevista: 'Entrevista',
  oferta: 'Oferta',
  rechazado: 'Rechazado',
};

export const STORAGE_KEY = 'lifeos-state-v1';
export const CURRENT_SCHEMA_VERSION = 2;

export type RecoveryAction =
  | 'import_backup'
  | 'reset_data'
  | 'cloud_conflict'
  | 'repair_balances'
  | 'manual_snapshot';

export interface RecoveryMetadata {
  savedAt: string;
  action: RecoveryAction;
  description: string;
  transactionsCount: number;
  notesCount: number;
  tasksCount: number;
  gymSessionsCount: number;
  commitmentsCount: number;
  studyQuestionsCount?: number;
  studyPracticeAttemptsCount?: number;
  jobApplicationsCount?: number;
  schemaVersion?: number;
}

export interface RecoveryEnvelope {
  meta: RecoveryMetadata;
  state: LifeOSState;
}

export interface BackupPreviewSummary {
  schemaVersion: number;
  profileName: string | null;
  transactionsCount: number;
  accountsCount: number;
  notesCount: number;
  tasksCount: number;
  gymSessionsCount: number;
  studySubjectsCount: number;
  studyQuestionsCount?: number;
  studyPracticeAttemptsCount?: number;
  jobApplicationsCount?: number;
  commitmentsCount: number;
  backupDate?: string | null;
  lastBackupAt?: string | null;
  warnings: string[];
  state: LifeOSState;
}

export interface StorageDiagnostics {
  backend: string;
  schemaVersion: number;
  primaryBytes: number;
  recoveryAvailable: boolean;
  recoveryBytes: number;
  recoveryMeta?: RecoveryMetadata | null;
}

export function getStorageKey(userId?: string | null): string {
  return userId ? `${STORAGE_KEY}:${userId}` : STORAGE_KEY;
}

export function getRecoveryKey(userId?: string | null): string {
  return `${getStorageKey(userId)}:recovery`;
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function localISODate(d: Date): string {
  const safe = d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
  const year = safe.getFullYear();
  const month = String(safe.getMonth() + 1).padStart(2, '0');
  const day = String(safe.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayISO(): string {
  return localISODate(new Date());
}

/**
 * Converts a monetary amount to integer cents safely.
 * Uses exponential representation to avoid IEEE-754 scaling issues (e.g. 1.005 * 100).
 */
export function toCents(val: number | string | undefined | null): number {
  const n = typeof val === 'string' ? parseFloat(val) : Number(val);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  return sign * Math.round(Number(`${abs}e2`));
}

/**
 * Converts integer cents back to floating-point number.
 */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Number(`${cents}e-2`);
}

/**
 * Rounds a monetary amount cleanly to 2 decimal places.
 */
export function roundMoney(val: number | string | undefined | null): number {
  const n = typeof val === 'string' ? parseFloat(val) : Number(val);
  if (!Number.isFinite(n)) return 0;
  return fromCents(toCents(n));
}

/**
 * Calculates the exact difference (a - b) in cents, eliminating IEEE-754 representation noise.
 */
export function diffMoney(a: number | string | undefined | null, b: number | string | undefined | null): number {
  return fromCents(toCents(a) - toCents(b));
}

/**
 * Calculates the exact sum of multiple monetary amounts via integer cents.
 */
export function sumMoney(...args: (number | string | undefined | null | Iterable<number | string | undefined | null>)[]): number {
  let totalCents = 0;
  for (const arg of args) {
    if (arg != null && typeof arg === 'object' && Symbol.iterator in (arg as any)) {
      for (const item of (arg as Iterable<any>)) {
        totalCents += toCents(item);
      }
    } else {
      totalCents += toCents(arg as number | string | undefined | null);
    }
  }
  return fromCents(totalCents);
}

/**
 * Parses user-typed decimal input, supporting both comma and dot as decimal separators,
 * while preventing ambiguous 3-digit inputs (e.g. 249,505) from being converted to thousands.
 */
export function parseDecimalInput(raw: string): { value: number | null; error?: string } {
  const str = (raw || '').trim();
  if (!str) return { value: null, error: 'Ingresá un importe.' };

  if (!/^-?[\d\s.,]+$/.test(str)) {
    return { value: null, error: 'Formato numérico no válido.' };
  }

  const clean = str.replace(/\s+/g, '');
  const dotCount = (clean.match(/\./g) || []).length;
  const commaCount = (clean.match(/,/g) || []).length;

  let normalized = clean;

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = clean.lastIndexOf('.');
    const lastComma = clean.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Uruguayan format: 1.234,56
      const intPart = clean.slice(0, lastComma).replace(/\./g, '');
      const decPart = clean.slice(lastComma + 1);
      if (decPart.length > 2) {
        return { value: null, error: 'Los importes financieros admiten hasta 2 decimales.' };
      }
      normalized = intPart + '.' + decPart;
    } else {
      // International format: 1,234.56
      const intPart = clean.slice(0, lastDot).replace(/,/g, '');
      const decPart = clean.slice(lastDot + 1);
      if (decPart.length > 2) {
        return { value: null, error: 'Los importes financieros admiten hasta 2 decimales.' };
      }
      normalized = intPart + '.' + decPart;
    }
  } else if (commaCount === 1 && dotCount === 0) {
    const [intPart, decPart = ''] = clean.split(',');
    if (decPart.length > 2) {
      return { value: null, error: 'Los importes financieros admiten hasta 2 decimales.' };
    }
    normalized = intPart + '.' + decPart;
  } else if (dotCount === 1 && commaCount === 0) {
    const [intPart, decPart = ''] = clean.split('.');
    if (decPart.length > 2) {
      if (decPart === '000' || (decPart.endsWith('00') && intPart.length <= 3)) {
        normalized = intPart + decPart;
      } else {
        return { value: null, error: 'Importe ambiguo con más de dos decimales. Revisá los separadores.' };
      }
    } else {
      normalized = intPart + '.' + decPart;
    }
  } else if (dotCount > 1 && commaCount === 0) {
    normalized = clean.replace(/\./g, '');
  } else if (commaCount > 1 && dotCount === 0) {
    normalized = clean.replace(/,/g, '');
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { value: null, error: 'Número inválido.' };
  }
  return { value: roundMoney(num) };
}

export interface FormatMoneyOptions {
  /** If true, always shows 2 decimals even for integer amounts (e.g. "$U 1.250,00"). Default: false */
  forceDecimals?: boolean;
  /** Custom fallback text if amount is invalid/null. Default: shows "$U 0" or "US$ 0" */
  fallback?: string;
  /** If true, does not prepend the currency symbol (e.g. "1.250" or "1.250,50"). Default: false */
  noSymbol?: boolean;
}

/**
 * Canonical monetary formatter for LifeOS.
 * - Respects Uruguayan conventions: dot for thousands, comma for decimals.
 * - UYU symbol: "$U ", USD symbol: "US$ ".
 * - Never truncates significant non-zero cents ($U 249,50 or $U 0,01).
 * - Avoids duplicate currency prefixes and handles negative numbers cleanly.
 */
export function formatMoney(
  amount: number | string | undefined | null,
  currency: string | null = 'UYU',
  options: FormatMoneyOptions = {},
): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : Number(amount);
  const cur = (currency || 'UYU').toUpperCase();
  const prefix = cur === 'USD' ? 'US$ ' : '$U ';

  if (!Number.isFinite(num)) {
    return options.fallback ?? (options.noSymbol ? '0' : prefix + '0');
  }

  const cents = toCents(num);
  const isNegative = cents < 0;
  const absNum = Math.abs(fromCents(cents));
  const hasCents = (cents % 100) !== 0;
  const decimals = (hasCents || options.forceDecimals) ? 2 : 0;

  const formattedNum = absNum.toLocaleString('es-UY', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  const signStr = isNegative ? '−' : '';
  if (options.noSymbol) {
    return signStr + formattedNum;
  }
  return signStr + prefix + formattedNum;
}

/**
 * Compatible wrapper defaulting to UYU.
 * Preserves cents without rounding to whole integers.
 */
export function fmtMoney(n: number | string | undefined | null): string {
  return formatMoney(n, 'UYU');
}

export function fmtDate(iso?: string | null): string {
  if (!iso || typeof iso !== 'string') return '';
  const trimmed = iso.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) return '';
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  if (month < 0 || month > 11 || day < 1 || day > 31) return '';
  const d = new Date(year, month, day);
  if (Number.isNaN(d.getTime()) || d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) {
    return '';
  }
  return d.toLocaleDateString('es-UY', { day: '2-digit', month: 'short' });
}

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function daysBetween(a: string, b: string): number {
  if (typeof a !== 'string' || typeof b !== 'string') return 0;
  const da = new Date(a.slice(0, 10) + 'T00:00:00');
  const db = new Date(b.slice(0, 10) + 'T00:00:00');
  const ms = db.getTime() - da.getTime();
  if (!Number.isFinite(ms)) return 0;
  return Math.round(ms / 86400000);
}

export function isoWeekMonday(d: Date): Date {
  const dt = new Date(d);
  const day = (dt.getDay() + 6) % 7;
  dt.setDate(dt.getDate() - day);
  dt.setHours(0, 0, 0, 0);
  return dt;
}

export function dayKeyFromDate(d: Date): DayKey {
  const idx = (d.getDay() + 6) % 7;
  return DAYS[idx];
}

function parseStrictLocalDate(iso: string): Date | null {
  if (!iso || typeof iso !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const d = new Date(year, month, day);
  if (Number.isNaN(d.getTime()) || d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) {
    return null;
  }
  return d;
}

export function withinCurrentWeek(iso: string): boolean {
  const d = parseStrictLocalDate(iso);
  if (!d) return false;
  const mon = isoWeekMonday(new Date());
  const sun = new Date(mon);
  sun.setDate(sun.getDate() + 6);
  return d >= mon && d <= sun;
}

export function sameMonth(iso: string, ref: Date): boolean {
  const d = parseStrictLocalDate(iso);
  if (!d) return false;
  return d.getMonth() === ref.getMonth() && d.getFullYear() === ref.getFullYear();
}

export function sameYear(iso: string, ref: Date): boolean {
  const d = parseStrictLocalDate(iso);
  if (!d) return false;
  return d.getFullYear() === ref.getFullYear();
}

export function monthLabel(offset: number): Date {
  const now = new Date();
  // Calendar-month identity only: retaining today's day can skip a short month.
  // Local noon avoids midnight DST transitions; due-date anchors are handled separately.
  return new Date(now.getFullYear(), now.getMonth() + offset, 1, 12);
}

export function stars(n?: number): string {
  const val = clamp(Math.round(n || 0), 0, 5);
  return '★'.repeat(val) + '☆'.repeat(5 - val);
}

export const TEMPLATE_ESTUDIANTE: Record<DayKey, { time: string; activity: string }[]> = {
  lunes: [
    { time: '08:00', activity: 'Clases' },
    { time: '13:00', activity: 'Almuerzo' },
    { time: '14:00', activity: 'Estudio' },
    { time: '18:00', activity: 'Gimnasio' },
    { time: '20:00', activity: 'Cena' },
  ],
  martes: [
    { time: '08:00', activity: 'Clases' },
    { time: '13:00', activity: 'Almuerzo' },
    { time: '14:30', activity: 'Estudio' },
    { time: '19:00', activity: 'Stream' },
  ],
  miercoles: [
    { time: '08:00', activity: 'Clases' },
    { time: '13:00', activity: 'Almuerzo' },
    { time: '14:00', activity: 'Estudio' },
    { time: '18:00', activity: 'Gimnasio' },
  ],
  jueves: [
    { time: '08:00', activity: 'Clases' },
    { time: '13:00', activity: 'Almuerzo' },
    { time: '14:30', activity: 'Estudio' },
    { time: '19:00', activity: 'Stream' },
  ],
  viernes: [
    { time: '08:00', activity: 'Clases' },
    { time: '13:00', activity: 'Almuerzo' },
    { time: '15:00', activity: 'Estudio' },
    { time: '18:00', activity: 'Gimnasio' },
  ],
  sabado: [
    { time: '10:00', activity: 'Tareas del hogar' },
    { time: '16:00', activity: 'Stream' },
  ],
  domingo: [
    { time: '11:00', activity: 'Descanso' },
    { time: '17:00', activity: 'Planificación semanal' },
  ],
};

export function defaultState(): LifeOSState {
  const accEfectivoId = uid();
  const accBancoId = uid();

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile: { name: '', height: 170, bodyCompositionSex: null },
    agenda: {
      lunes: [],
      martes: [],
      miercoles: [],
      jueves: [],
      viernes: [],
      sabado: [],
      domingo: [],
    },
    tasksRecurring: [
      { id: uid(), name: 'Tender la cama', freq: 'daily' },
      { id: uid(), name: 'Tomar 2L de agua', freq: 'daily' },
      { id: uid(), name: 'Repasar apuntes', freq: '2-3x' },
      { id: uid(), name: 'Ordenar el cuarto', freq: 'weekly' },
    ],
    taskLog: {},
    todayExtras: [],
    dailyPriorities: [],
    dailyContext: [],
    finance: {
      transactions: [],
      transfers: [],
      reconciliations: [],
      categories: [...DEFAULT_FINANCE_CATEGORIES],
      budgets: {},
      monthlyBudgets: {},
      accounts: [
        { id: accEfectivoId, name: 'Efectivo', balance: 0, initialBalance: 0 },
        { id: accBancoId, name: 'Banco', balance: 0, initialBalance: 0 },
      ],
      debts: [],
      investments: [],
      subscriptions: [],
      expectedIncomes: [],
      commitments: [],
      agreements: [],
      minCushion: 5000,
      cushionEnabled: true,
      heroDisplayMode: 'actual',
    },
    gym: {
      weight: [],
      measurements: [],
      sessions: [],
      routineTemplates: [],
      restDays: [],
      activeTimer: null,
      settings: {
        restBetweenSetsSeconds: 120,
        restBetweenExercisesSeconds: 180,
        autoTimerEnabled: true,
        showQuickRestAdjustments: true,
        allowManualRestEditing: false,
        availablePlates: [...DEFAULT_AVAILABLE_PLATES],
      },
    },
    study: {
      subjects: [],
      exams: [],
      studyLog: [],
      activeSession: null,
      questions: [],
      practiceAttempts: [],
      activePracticeSession: null,
    },
    streaming: { sessions: [], monthlyGoal: 12, preStreamChecklist: [], contentPipeline: [] },
    jobs: { opportunities: [], applications: [] },
    resale: { opportunities: [], inventory: [] },
    ideas: [],
    calendarEvents: [],
    goals: [],
    projects: [],
    inbox: [],
    notes: { postits: [], shopping: [], links: [], possessions: [] },
    settings: { darkMode: false, lastBackupAt: null, hiddenTabs: ['ia'], onboardingCompleted: false, lastWeeklyReviewAt: null, dismissedAttentionKeys: [], attentionDismissals: {} },
    checkoutLog: {},
  };
}

export function hasMeaningfulData(state: LifeOSState): boolean {
  if (!state) return false;
  const def = defaultState();
  const agendaHasData = state.agenda ? Object.values(state.agenda).some((blocks) => Array.isArray(blocks) && blocks.length > 0) : false;
  const recurringSignature = (items: LifeOSState['tasksRecurring']) => (items || []).map(({ name, freq, days }) => ({ name, freq, days: days || [] }));
  const accounts = state.finance?.accounts || [];
  const defaultAccounts = accounts.length === 2
    && accounts[0]?.name === 'Efectivo'
    && accounts[1]?.name === 'Banco'
    && accounts.every((account) => Number(account.balance) === 0);
  const collections = [
    state.todayExtras || [], state.dailyPriorities || [], state.dailyContext || [],
    state.finance?.transactions || [], state.finance?.transfers || [], state.finance?.reconciliations || [],
    state.finance?.debts || [], state.finance?.investments || [], state.finance?.subscriptions || [],
    state.finance?.expectedIncomes || [], state.finance?.commitments || [], state.finance?.agreements || [],
    state.gym?.weight || [], state.gym?.measurements || [], state.gym?.sessions || [], state.gym?.routineTemplates || [],
    state.study?.subjects || [], state.study?.exams || [], state.study?.studyLog || [],
    state.study?.questions || [], state.study?.practiceAttempts || [],
    state.streaming?.sessions || [], state.jobs?.opportunities || [], state.jobs?.applications || [],
    state.resale?.opportunities || [], state.resale?.inventory || [], state.ideas || [], state.calendarEvents || [],
    state.goals || [], state.projects || [], state.inbox || [],
    state.notes?.postits || [], state.notes?.shopping || [], state.notes?.links || [], state.notes?.possessions || [],
  ];

  return Boolean(
    (state.resale && Object.prototype.hasOwnProperty.call(state.resale, 'commercial'))
      ||
    state.profile?.name?.trim()
      || (state.profile?.height !== undefined && state.profile?.height !== def.profile.height)
      || state.profile?.bodyCompositionSex
      || agendaHasData
      || JSON.stringify(recurringSignature(state.tasksRecurring)) !== JSON.stringify(recurringSignature(def.tasksRecurring))
      || !defaultAccounts
      || Object.keys(state.finance?.budgets || {}).some((key) => Number(state.finance?.budgets?.[key]) !== 0)
      || (state.streaming?.monthlyGoal !== undefined && state.streaming?.monthlyGoal !== def.streaming.monthlyGoal)
      || state.settings?.darkMode
      || (state.settings?.hiddenTabs && (
        state.settings.hiddenTabs.length !== def.settings.hiddenTabs.length
        || state.settings.hiddenTabs.some((tab) => !def.settings.hiddenTabs.includes(tab))
      ))
      || state.settings?.onboardingCompleted
      || collections.some((items) => items.length > 0)
      || Object.keys(state.checkoutLog || {}).length > 0
      || Object.keys(state.taskLog || {}).length > 0
  );
}

/**
 * Normalizes an InstallmentSchedule preserving real contractual properties
 * or returning null if missing, incomplete, or invalid.
 */
export function normalizeInstallmentSchedule(raw: any): InstallmentSchedule | null {
  if (!raw || typeof raw !== 'object') return null;

  const totalInstallments = typeof raw.totalInstallments === 'number' && Number.isFinite(raw.totalInstallments)
    ? Math.max(1, Math.round(raw.totalInstallments))
    : (typeof raw.count === 'number' && Number.isFinite(raw.count) ? Math.max(1, Math.round(raw.count)) : 0);

  const installmentAmount = typeof raw.installmentAmount === 'number' && Number.isFinite(raw.installmentAmount) && raw.installmentAmount > 0
    ? roundMoney(raw.installmentAmount)
    : 0;

  const rawFirstDate = typeof raw.firstDueDate === 'string' ? raw.firstDueDate.trim() : '';
  const firstDueDate = /^\d{4}-\d{2}-\d{2}$/.test(rawFirstDate.slice(0, 10))
    ? rawFirstDate.slice(0, 10)
    : null;

  if (totalInstallments <= 0 || installmentAmount <= 0 || !firstDueDate) {
    return null;
  }

  const rawDueDay = typeof raw.dueDay === 'number' && Number.isFinite(raw.dueDay)
    ? Math.round(raw.dueDay)
    : parseInt(firstDueDate.split('-')[2], 10);
  const dueDay = Math.min(31, Math.max(1, Number.isFinite(rawDueDay) ? rawDueDay : 1));

  const frequency: InstallmentFrequency = ['monthly', 'biweekly', 'weekly'].includes(raw.frequency)
    ? raw.frequency
    : 'monthly';

  return {
    totalInstallments,
    installmentAmount,
    firstDueDate,
    dueDay,
    frequency,
  };
}

/**
 * Normalizes a FinancedAcquisition preserving real contractual properties
 * or returning null if missing, incomplete, or invalid.
 */
export function normalizeFinancedAcquisition(raw: any): FinancedAcquisition | null {
  if (!raw || typeof raw !== 'object') return null;

  const rawDate = typeof raw.acquisitionDate === 'string' ? raw.acquisitionDate.trim() : '';
  const acquisitionDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate.slice(0, 10))
    ? rawDate.slice(0, 10)
    : null;

  const category = typeof raw.category === 'string' && raw.category.trim().length > 0
    ? raw.category.trim()
    : 'Varios';

  const totalPurchaseAmount = typeof raw.totalPurchaseAmount === 'number' && Number.isFinite(raw.totalPurchaseAmount) && raw.totalPurchaseAmount > 0
    ? roundMoney(raw.totalPurchaseAmount)
    : 0;

  if (!acquisitionDate || totalPurchaseAmount <= 0) {
    return null;
  }

  return {
    acquisitionDate,
    category,
    totalPurchaseAmount,
  };
}

export function pruneAttentionDismissals(
  dismissals: Record<string, AttentionDismissalRecord>,
  state?: LifeOSState,
  referenceDateIso?: string
): Record<string, AttentionDismissalRecord> {
  const refDate = referenceDateIso || todayISO();
  const pruned: Record<string, AttentionDismissalRecord> = {};
  const maxActiveAgeMs = 90 * 24 * 60 * 60 * 1000;
  const now = Date.now();

  for (const [key, record] of Object.entries(dismissals)) {
    if (!record || typeof record.updatedAt !== 'number' || (record.status !== 'dismissed' && record.status !== 'active')) {
      continue;
    }

    if (state) {
      const isEligible = isAttentionOccurrenceEligible(key, state, refDate);
      if (isEligible) {
        // Protected: occurrence is still alive and eligible!
        // Preserves 'active' as a persistent tombstone against ancient dismissals from disconnected replicas.
        // Preserves 'dismissed' so living overdue matters remain silenced.
        pruned[key] = record;
        continue;
      }

      // Occurrence is NO LONGER eligible (completed, paid, or date passed)
      if (record.status === 'active') {
        // Active status for an inactive occurrence can be pruned if older than 30 days
        if (now - record.updatedAt > 30 * 24 * 60 * 60 * 1000) {
          continue;
        }
        pruned[key] = record;
        continue;
      }

      // If dismissed on an ineligible occurrence, prune if past retention window
      const parts = key.split(':');
      const prefix = parts[0];

      if (prefix === 'backup_urgent' || prefix === 'weekly_review_due') {
        const date = parts[1];
        if (date && daysBetween(date, refDate) > 14) {
          continue;
        }
        pruned[key] = record;
        continue;
      }

      if (prefix === 'study_exam' || prefix === 'agenda_event') {
        const date = parts[2];
        if (date && date < refDate && daysBetween(date, refDate) > 14) {
          continue;
        }
        pruned[key] = record;
        continue;
      }

      if (prefix === 'job_deadline') {
        const date = parts[3];
        if (date && date < refDate && daysBetween(date, refDate) > 14) {
          continue;
        }
        pruned[key] = record;
        continue;
      }

      if (
        prefix === 'finance_commitment' ||
        prefix === 'finance_agreement' ||
        prefix === 'project_task' ||
        prefix === 'today_extra'
      ) {
        const dueDate = prefix === 'finance_agreement' ? parts[3] : parts[2];
        if (dueDate && dueDate < refDate && daysBetween(dueDate, refDate) > 30) {
          continue;
        }
        pruned[key] = record;
        continue;
      }

      pruned[key] = record;
      continue;
    }

    // Fallback when state is not provided
    if (record.status === 'active') {
      if (now - record.updatedAt > maxActiveAgeMs) {
        continue;
      }
      pruned[key] = record;
      continue;
    }

    const parts = key.split(':');
    const prefix = parts[0];

    if (prefix === 'backup_urgent' || prefix === 'weekly_review_due') {
      const date = parts[1];
      if (date && daysBetween(date, refDate) > 14) {
        continue;
      }
      pruned[key] = record;
      continue;
    }

    if (prefix === 'study_exam' || prefix === 'agenda_event') {
      const date = parts[2];
      if (date && date < refDate && daysBetween(date, refDate) > 14) {
        continue;
      }
      pruned[key] = record;
      continue;
    }

    if (prefix === 'job_deadline') {
      const date = parts[3];
      if (date && date < refDate && daysBetween(date, refDate) > 14) {
        continue;
      }
      pruned[key] = record;
      continue;
    }

    if (
      prefix === 'finance_commitment' ||
      prefix === 'finance_agreement' ||
      prefix === 'project_task' ||
      prefix === 'today_extra'
    ) {
      const dueDate = prefix === 'finance_agreement' ? parts[3] : parts[2];
      if (dueDate && dueDate < refDate && daysBetween(dueDate, refDate) > 30) {
        continue;
      }
      pruned[key] = record;
      continue;
    }

    pruned[key] = record;
  }

  return pruned;
}

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sortByOptionalSortOrder<T extends { sortOrder?: number }>(items: T[]): T[] {
  if (!items.some((item) => typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder))) {
    return items;
  }
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ao = typeof a.item.sortOrder === 'number' && Number.isFinite(a.item.sortOrder) ? a.item.sortOrder : Number.MAX_SAFE_INTEGER;
      const bo = typeof b.item.sortOrder === 'number' && Number.isFinite(b.item.sortOrder) ? b.item.sortOrder : Number.MAX_SAFE_INTEGER;
      return ao !== bo ? ao - bo : a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export function normalizeStoredState(raw: unknown): LifeOSState {
  const def = defaultState();
  if (!isPlainRecord(raw)) {
    return def;
  }
  const candidate = raw as Partial<LifeOSState> & Record<string, any>;

  // Profile
  const rawProfile: any = isPlainRecord(candidate.profile) ? candidate.profile : {};
  let bodyCompositionSex: 'male' | 'female' | null = null;
  if (rawProfile.bodyCompositionSex === 'male' || rawProfile.bodyCompositionSex === 'female') {
    bodyCompositionSex = rawProfile.bodyCompositionSex;
  }
  const profile = {
    name: typeof rawProfile.name === 'string' ? rawProfile.name : def.profile.name,
    height: typeof rawProfile.height === 'number' && Number.isFinite(rawProfile.height) ? rawProfile.height : def.profile.height,
    bodyCompositionSex,
  };

  // Notes & possessions
  const rawNotes: any = isPlainRecord(candidate.notes) ? candidate.notes : {};
  const possessions = Array.isArray(rawNotes.possessions)
    ? rawNotes.possessions
        .filter(isPlainRecord)
        .map((item: any) => ({
          id: typeof item.id === 'string' ? item.id : uid(),
          name: typeof item.name === 'string' ? item.name : '',
          category: (typeof item.category === 'string' && item.category.trim()) ? item.category : 'Otros',
          location: typeof item.location === 'string' ? item.location : undefined,
          receivedAt: typeof item.receivedAt === 'string' ? item.receivedAt : null,
          note: typeof item.note === 'string' ? item.note : undefined,
        }))
    : [];

  const postits = Array.isArray(rawNotes.postits)
    ? rawNotes.postits
        .filter((p: any) => p && typeof p === 'object' && (typeof p.text === 'string' || typeof p.title === 'string'))
        .map((p: any) => ({
          id: typeof p.id === 'string' ? p.id : uid(),
          text: typeof p.text === 'string' ? p.text : '',
          title: typeof p.title === 'string' && p.title.trim().length > 0 ? p.title.trim() : undefined,
          date: typeof p.date === 'string' ? p.date : todayISO(),
          pinned: p.pinned ? true : undefined,
          archived: p.archived ? true : undefined,
          tags: Array.isArray(p.tags) && p.tags.length > 0
            ? p.tags.map((t: any) => String(t || '').trim().toLowerCase()).filter(Boolean)
            : undefined,
          ...(typeof p.sortOrder === 'number' && Number.isFinite(p.sortOrder) ? { sortOrder: p.sortOrder } : {}),
          createdAt: typeof p.createdAt === 'string' ? p.createdAt : undefined,
          updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
        }))
    : [];

  const notes = {
    postits,
    shopping: Array.isArray(rawNotes.shopping) ? rawNotes.shopping.filter(isPlainRecord) : [],
    links: Array.isArray(rawNotes.links) ? rawNotes.links.filter(isPlainRecord) : [],
    possessions,
  };

  // Finance
  const rawFinance: any = isPlainRecord(candidate.finance) ? candidate.finance : {};
  const rawTransactions = Array.isArray(rawFinance.transactions) ? rawFinance.transactions.filter(isPlainRecord) : [];
  const rawTransfersSafe = Array.isArray(rawFinance.transfers) ? rawFinance.transfers.filter(isPlainRecord) : [];
  const categories = normalizeCategories(rawFinance.categories, rawTransactions);
  const finance = {
    transactions: rawTransactions,
    transfers: rawTransfersSafe,
    reconciliations: Array.isArray(rawFinance.reconciliations) ? rawFinance.reconciliations.filter(isPlainRecord) : [],
    categories,
    budgets: isPlainRecord(rawFinance.budgets) ? rawFinance.budgets : {},
    monthlyBudgets: (() => {
      const mb = isPlainRecord(rawFinance.monthlyBudgets) ? rawFinance.monthlyBudgets : {};
      const normalized: Record<string, any> = {};
      for (const [k, v] of Object.entries(mb)) {
        if (!isPlainRecord(v)) continue;
        const cfg = v as any;
        const cur = String(cfg.currency || (k.includes(':') ? k.split(':')[1] : 'UYU')).trim().toUpperCase();
        const m = String(cfg.month || (k.includes(':') ? k.split(':')[0] : k)).trim();
        const canonKey = `${m}:${cur}`;
        normalized[canonKey] = {
          month: m,
          currency: cur,
          globalLimit: typeof cfg.globalLimit === 'number' && Number.isFinite(cfg.globalLimit) && cfg.globalLimit > 0 ? cfg.globalLimit : null,
          categoryLimits: isPlainRecord(cfg.categoryLimits) ? { ...cfg.categoryLimits } : {},
        };
      }
      return normalized;
    })(),
    accounts: Array.isArray(rawFinance.accounts)
      ? sortByOptionalSortOrder<Account>(rawFinance.accounts.filter(isPlainRecord).map((acc: any): Account => {
          const id = typeof acc.id === 'string' ? acc.id : uid();
          const name = typeof acc.name === 'string' ? acc.name : 'Cuenta';
          const parsedBalance = Number(acc.balance ?? 0);
          const balance = Number.isFinite(parsedBalance) ? parsedBalance : 0;
          let initialBalance = typeof acc.initialBalance === 'number' && Number.isFinite(acc.initialBalance)
            ? acc.initialBalance
            : undefined;
          if (initialBalance === undefined) {
            let delta = 0;
            for (const tx of rawTransactions) {
              if (tx.accountId !== id) continue;
              const amt = Number(tx.amount ?? 0);
              if (!Number.isFinite(amt)) continue;
              if (tx.type === 'ingreso') delta += amt;
              else delta -= amt;
            }
            for (const tr of rawTransfersSafe) {
              const amt = Number(tr.amount ?? 0);
              if (!Number.isFinite(amt)) continue;
              if (tr.toAccountId === id) delta += amt;
              if (tr.fromAccountId === id) delta -= amt;
            }
            initialBalance = Math.round((balance - delta) * 100) / 100;
          }
          return {
            id,
            name,
            balance,
            initialBalance,
            lastReconciledAt: typeof acc.lastReconciledAt === 'string' ? acc.lastReconciledAt : undefined,
            currency: typeof acc.currency === 'string' && acc.currency.trim() ? acc.currency.trim() : undefined,
            ...(typeof acc.sortOrder === 'number' && Number.isFinite(acc.sortOrder) ? { sortOrder: acc.sortOrder } : {}),
          };
        }))
      : def.finance.accounts,
    debts: Array.isArray(rawFinance.debts) ? rawFinance.debts.filter(isPlainRecord) : [],
    investments: Array.isArray(rawFinance.investments) ? rawFinance.investments.filter(isPlainRecord) : [],
    subscriptions: Array.isArray(rawFinance.subscriptions) ? rawFinance.subscriptions.filter(isPlainRecord) : [],
    expectedIncomes: Array.isArray(rawFinance.expectedIncomes)
      ? rawFinance.expectedIncomes
          .filter((inc: any) => inc && typeof inc === 'object' && String(inc.name || '').trim().length > 0 && Number(inc.amount || 0) > 0)
          .map((inc: any) => {
            const startDate = typeof inc.startDate === 'string' ? inc.startDate : todayISO();
            const frequency = ['once', 'weekly', 'biweekly', 'monthly', 'yearly'].includes(inc.frequency)
              ? inc.frequency
              : 'monthly';
            const endDate = typeof inc.endDate === 'string' ? inc.endDate : null;
            let active = inc.active !== false;
            // Auto-heal: restore active status if prematurely deactivated before the end month/year elapsed
            if (!active && endDate && frequency !== 'once') {
              const isWithinValidHorizon = frequency === 'monthly'
                ? startDate.slice(0, 7) <= endDate.slice(0, 7)
                : frequency === 'yearly'
                  ? startDate.slice(0, 4) <= endDate.slice(0, 4)
                  : startDate <= endDate;
              if (isWithinValidHorizon) {
                active = true;
              }
            }
            return {
              id: typeof inc.id === 'string' ? inc.id : uid(),
              name: String(inc.name).trim(),
              amount: Number(inc.amount || 0),
              // Preserve the supplied code, including unknown strings for review; never infer a missing currency.
              ...(typeof inc.currency === 'string' ? { currency: inc.currency } : {}),
              startDate,
              frequency,
              active,
              category: typeof inc.category === 'string' ? inc.category : null,
              accountId: typeof inc.accountId === 'string' ? inc.accountId : null,
              endDate,
              lastSettledTxId: typeof inc.lastSettledTxId === 'string' ? inc.lastSettledTxId : undefined,
              settledTxIds: Array.isArray(inc.settledTxIds) ? inc.settledTxIds : undefined,
              updatedAt: typeof inc.updatedAt === 'string' ? inc.updatedAt : undefined,
            };
          })
      : [],
    commitments: Array.isArray(rawFinance.commitments)
      ? rawFinance.commitments
          .filter((c: any) => c && typeof c === 'object' && String(c.name || '').trim().length > 0 && Number(c.amount || 0) > 0)
          .map((c: any) => {
            const hasPaidOrCancelled = c.status === 'paid' || c.status === 'cancelled';
            const remOcc = typeof c.remainingOccurrences === 'number' && Number.isFinite(c.remainingOccurrences)
              ? Math.max(0, Math.round(c.remainingOccurrences))
              : null;
            return {
              id: typeof c.id === 'string' ? c.id : uid(),
              name: String(c.name).trim(),
              amount: Number(c.amount || 0),
              ...(typeof c.currency === 'string' ? { currency: c.currency } : {}),
              category: typeof c.category === 'string' ? c.category : 'Varios',
              frequency: ['once', 'weekly', 'biweekly', 'monthly', 'yearly'].includes(c.frequency) ? c.frequency : 'monthly',
              nextDueDate: typeof c.nextDueDate === 'string' ? c.nextDueDate : todayISO(),
              active: c.active !== false && !hasPaidOrCancelled && (remOcc === null || remOcc > 0),
              ...(['pending', 'paid', 'cancelled'].includes(c.status) ? { status: c.status } : {}),
              accountId: typeof c.accountId === 'string' ? c.accountId : null,
              endDate: typeof c.endDate === 'string' ? c.endDate : null,
              totalOccurrences: typeof c.totalOccurrences === 'number' && Number.isFinite(c.totalOccurrences) && c.totalOccurrences > 0 ? Math.round(c.totalOccurrences) : null,
              remainingOccurrences: remOcc,
              ...(typeof c.currentInstallment === 'number' && Number.isFinite(c.currentInstallment) && c.currentInstallment > 0
                ? { currentInstallment: Math.round(c.currentInstallment) }
                : c.currentInstallment === null ? { currentInstallment: null } : {}),
              ...(typeof c.totalInstallments === 'number' && Number.isFinite(c.totalInstallments) && c.totalInstallments > 0
                ? { totalInstallments: Math.round(c.totalInstallments) }
                : c.totalInstallments === null ? { totalInstallments: null } : {}),
              ...(typeof c.installmentAmount === 'number' && Number.isFinite(c.installmentAmount) && c.installmentAmount > 0
                ? { installmentAmount: roundMoney(c.installmentAmount) }
                : c.installmentAmount === null ? { installmentAmount: null } : {}),
              dueDay: typeof c.dueDay === 'number' && Number.isFinite(c.dueDay)
                ? Math.max(1, Math.min(31, Math.round(c.dueDay)))
                : (() => {
                    if (typeof c.nextDueDate !== 'string') return null;
                    const parsedDay = new Date(`${c.nextDueDate}T12:00:00`).getDate();
                    return Number.isFinite(parsedDay) ? parsedDay : null;
                  })(),
              notes: typeof c.notes === 'string' ? c.notes : undefined,
              ...(typeof c.lastSettledTxId === 'string' ? { lastSettledTxId: c.lastSettledTxId } : c.lastSettledTxId === null ? { lastSettledTxId: null } : {}),
              ...(Array.isArray(c.settledTxIds) ? { settledTxIds: c.settledTxIds.filter((id: any) => typeof id === 'string') } : {}),
              createdAt: typeof c.createdAt === 'string' ? c.createdAt : undefined,
              updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : undefined,
            };
          })
      : [],
    agreements: Array.isArray(rawFinance.agreements)
      ? rawFinance.agreements
          .filter((a: any) => a && typeof a === 'object' && String(a.title || a.name || '').trim().length > 0)
          .map((a: any) => ({
            id: typeof a.id === 'string' ? a.id : uid(),
            title: String(a.title || a.name || '').trim(),
            creditorName: String(a.creditorName || a.creditor || 'Contraparte').trim(),
            currency: (typeof a.currency === 'string' && a.currency.toUpperCase() === 'USD') ? 'USD' : 'UYU',
            initialRemainingBalance: typeof a.initialRemainingBalance === 'number' && Number.isFinite(a.initialRemainingBalance) && a.initialRemainingBalance >= 0
              ? roundMoney(a.initialRemainingBalance)
              : (typeof a.amount === 'number' && Number.isFinite(a.amount) ? roundMoney(a.amount) : 0),
            initialReferenceDate: typeof a.initialReferenceDate === 'string' ? a.initialReferenceDate : (typeof a.createdAt === 'string' ? a.createdAt.slice(0, 10) : todayISO()),
            originalPrincipal: typeof a.originalPrincipal === 'number' && Number.isFinite(a.originalPrincipal) && a.originalPrincipal > 0
              ? roundMoney(a.originalPrincipal)
              : null,
            priorPaidAmount: typeof a.priorPaidAmount === 'number' && Number.isFinite(a.priorPaidAmount) && a.priorPaidAmount >= 0
              ? roundMoney(a.priorPaidAmount)
              : null,
            notes: typeof a.notes === 'string' ? a.notes.trim() : null,
            status: ['active', 'settled', 'cancelled'].includes(a.status) ? a.status : 'active',
            settledAt: typeof a.settledAt === 'string' ? a.settledAt : null,
            linkedLegacyDebtId: typeof a.linkedLegacyDebtId === 'string' ? a.linkedLegacyDebtId : null,
            schedule: normalizeInstallmentSchedule(a.schedule),
            acquisition: normalizeFinancedAcquisition(a.acquisition),
            createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
            updatedAt: typeof a.updatedAt === 'string' ? a.updatedAt : new Date().toISOString(),
            deletedAt: typeof a.deletedAt === 'string' ? a.deletedAt : null,
          }))
      : [],
    minCushion: typeof rawFinance.minCushion === 'number' && Number.isFinite(rawFinance.minCushion)
      ? rawFinance.minCushion
      : rawFinance.minCushion === null ? null : 5000,
    cushionEnabled: rawFinance.cushionEnabled !== undefined ? Boolean(rawFinance.cushionEnabled) : true,
    heroDisplayMode: ['actual', 'real_available', 'both'].includes(rawFinance.heroDisplayMode)
      ? rawFinance.heroDisplayMode
      : 'actual',
  };

  // Jobs
  const rawJobs: any = isPlainRecord(candidate.jobs) ? candidate.jobs : {};
  const jobs = {
    opportunities: Array.isArray(rawJobs.opportunities) ? rawJobs.opportunities.filter(isPlainRecord) : [],
    applications: Array.isArray(rawJobs.applications)
      ? rawJobs.applications
          .filter(isPlainRecord)
          .map((app: any) => {
            const { followUpNotes: rawFollowUp, keyDates: rawKeyDates, source: rawSource, ...rest } = app;
            const trimmedSource = typeof rawSource === 'string' ? rawSource.trim() : '';
            return {
              ...rest,
              id: typeof app.id === 'string' && app.id ? app.id : uid(),
              ...(trimmedSource ? { source: trimmedSource } : {}),
              ...(typeof rawFollowUp === 'string' ? { followUpNotes: rawFollowUp } : {}),
              keyDates: normalizeJobKeyDates(rawKeyDates),
            };
          })
      : [],
  };

  // Gym
  const gym = migrateGym(isPlainRecord(candidate.gym) ? candidate.gym : undefined);

  // Projects normalization
  const projects = Array.isArray(candidate.projects)
    ? candidate.projects.filter(isPlainRecord).map((p: any) => ({
        id: typeof p.id === 'string' ? p.id : uid(),
        name: typeof p.name === 'string' ? p.name : 'Proyecto sin título',
        objective: typeof p.objective === 'string' ? p.objective : '',
        status: ['activo', 'en_pausa', 'completado', 'cancelado'].includes(p.status) ? p.status : 'activo',
        nextStep: typeof p.nextStep === 'string' ? p.nextStep : '',
        tasks: Array.isArray(p.tasks)
          ? p.tasks.filter(isPlainRecord).map((t: any) => ({
              id: typeof t.id === 'string' ? t.id : uid(),
              text: typeof t.text === 'string' ? t.text : '',
              done: Boolean(t.done),
              dueDate: typeof t.dueDate === 'string' ? t.dueDate : undefined,
              priority: ['alta', 'media', 'baja'].includes(t.priority) ? t.priority : undefined,
              effort: typeof t.effort === 'string' ? t.effort : undefined,
              dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter((id: any) => typeof id === 'string') : undefined,
              ...(typeof t.sortOrder === 'number' && Number.isFinite(t.sortOrder) ? { sortOrder: t.sortOrder } : {}),
            }))
          : [],
        blockers: typeof p.blockers === 'string' ? p.blockers : undefined,
        reviewDate: typeof p.reviewDate === 'string' ? p.reviewDate : undefined,
        notes: typeof p.notes === 'string' ? p.notes : undefined,
        createdAt: typeof p.createdAt === 'string' ? p.createdAt : todayISO(),
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
      }))
    : [];

  // Inbox normalization
  const inbox = Array.isArray(candidate.inbox)
    ? candidate.inbox.filter(isPlainRecord).map((item: any) => ({
        id: typeof item.id === 'string' ? item.id : uid(),
        text: typeof item.text === 'string' ? item.text : '',
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        source: ['quick-capture', 'voice', 'manual'].includes(item.source) ? item.source : 'quick-capture',
        ...(typeof item.notes === 'string' ? { notes: item.notes } : {}),
        ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
      }))
    : [];

  // TodayExtras normalization
  const todayExtras = Array.isArray(candidate.todayExtras)
    ? candidate.todayExtras.filter(isPlainRecord).map((x: any) => ({
        id: typeof x.id === 'string' ? x.id : uid(),
        date: typeof x.date === 'string' ? x.date : todayISO(),
        text: typeof x.text === 'string' ? x.text : '',
        done: Boolean(x.done),
        priority: ['alta', 'media', 'baja'].includes(x.priority) ? x.priority : 'media',
        effort: typeof x.effort === 'string' ? x.effort : undefined,
        dueDate: typeof x.dueDate === 'string' ? x.dueDate : undefined,
        time: typeof x.time === 'string' ? x.time : undefined,
        durationMinutes: typeof x.durationMinutes === 'number' ? x.durationMinutes : undefined,
        dependsOn: Array.isArray(x.dependsOn) ? x.dependsOn.filter((id: any) => typeof id === 'string') : undefined,
        linkedType: typeof x.linkedType === 'string' ? x.linkedType : undefined,
        linkedId: typeof x.linkedId === 'string' ? x.linkedId : undefined,
        ...(typeof x.sortOrder === 'number' && Number.isFinite(x.sortOrder) ? { sortOrder: x.sortOrder } : {}),
      }))
    : [];

  const rawStudy: any = isPlainRecord(candidate.study) ? candidate.study : {};
  const rawStreaming: any = isPlainRecord(candidate.streaming) ? candidate.streaming : {};
  const rawResale: any = isPlainRecord(candidate.resale) ? candidate.resale : {};

  return {
    ...def,
    ...candidate,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile,
    agenda: (() => {
      const rawAgenda = isPlainRecord(candidate.agenda) ? candidate.agenda : {};
      const normalized: typeof def.agenda = { ...def.agenda };
      for (const day of DAYS) {
        const rawBlocks = rawAgenda[day];
        normalized[day] = Array.isArray(rawBlocks)
          ? rawBlocks.filter(isPlainRecord).map((b: any) => ({
              id: typeof b.id === 'string' ? b.id : uid(),
              time: typeof b.time === 'string' ? b.time : '09:00',
              activity: typeof b.activity === 'string' ? b.activity : '',
              effort: typeof b.effort === 'string' ? b.effort : undefined,
              linkedTaskId: typeof b.linkedTaskId === 'string' ? b.linkedTaskId : undefined,
              ...(typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder) ? { sortOrder: b.sortOrder } : {}),
            }))
          : normalized[day] || [];
      }
      return normalized;
    })(),
    tasksRecurring: Array.isArray(candidate.tasksRecurring) ? sortByOptionalSortOrder<TaskRecurring>(candidate.tasksRecurring.filter(isPlainRecord) as TaskRecurring[]) : def.tasksRecurring,
    taskLog: isPlainRecord(candidate.taskLog) ? candidate.taskLog : {},
    todayExtras,
    dailyPriorities: Array.isArray(candidate.dailyPriorities) ? candidate.dailyPriorities.filter(isPlainRecord) : [],
    dailyContext: Array.isArray(candidate.dailyContext) ? candidate.dailyContext.filter(isPlainRecord) : [],
    finance,
    gym,
    study: {
      ...def.study,
      ...rawStudy,
      ...(Array.isArray(rawStudy.programs)
        ? {
            programs: rawStudy.programs
              .filter((p: any) => isPlainRecord(p) && typeof p.name === 'string' && p.name.trim())
              .map((p: any): StudyProgram => {
                const validKinds: StudyProgramKind[] = ['carrera', 'curso', 'certificacion', 'autoestudio'];
                const kind: StudyProgramKind = validKinds.includes(p.kind) ? p.kind : 'carrera';
                const institution = typeof p.institution === 'string' && p.institution.trim() ? p.institution.trim() : undefined;
                return {
                  id: typeof p.id === 'string' && p.id ? p.id : uid(),
                  name: p.name.trim(),
                  kind,
                  ...(institution ? { institution } : {}),
                  ...(typeof p.createdAt === 'number' ? { createdAt: p.createdAt } : {}),
                  ...(typeof p.updatedAt === 'number' ? { updatedAt: p.updatedAt } : {}),
                };
              }),
          }
        : {}),
      subjects: Array.isArray(rawStudy.subjects)
        ? sortByOptionalSortOrder<Subject>(rawStudy.subjects.filter(isPlainRecord).map((sub: any) => ({
            ...sub,
            ...(typeof sub?.programId === 'string' && sub.programId.trim()
              ? { programId: sub.programId.trim() }
              : sub?.programId === null
              ? { programId: null }
              : {}),
            ...(Array.isArray(sub?.topics)
              ? {
                  topics: sub.topics
                    .filter((t: any) => isPlainRecord(t) && typeof t.title === 'string' && t.title.trim())
                    .map((t: any) => {
                      let practice: StudyTopicPracticeStats | undefined;
                      if (isPlainRecord(t.practice)) {
                        const attempts = typeof t.practice.attempts === 'number' && Number.isFinite(t.practice.attempts)
                          ? Math.max(0, Math.round(t.practice.attempts))
                          : 0;
                        const correct = typeof t.practice.correct === 'number' && Number.isFinite(t.practice.correct)
                          ? Math.max(0, Math.round(t.practice.correct))
                          : 0;
                        const lastPracticedAt = typeof t.practice.lastPracticedAt === 'number' && Number.isFinite(t.practice.lastPracticedAt)
                          ? t.practice.lastPracticedAt
                          : undefined;
                        const bestScore = typeof t.practice.bestScore === 'number' && Number.isFinite(t.practice.bestScore)
                          ? clamp(Math.round(t.practice.bestScore), 0, 100)
                          : undefined;
                        practice = {
                          attempts,
                          correct,
                          ...(lastPracticedAt !== undefined ? { lastPracticedAt } : {}),
                          ...(bestScore !== undefined ? { bestScore } : {}),
                        };
                      }
                      return {
                        id: typeof t.id === 'string' && t.id ? t.id : uid(),
                        title: t.title.trim(),
                        done: Boolean(t.done),
                        ...(typeof t.updatedAt === 'number' ? { updatedAt: t.updatedAt } : {}),
                        ...(practice ? { practice } : {}),
                      };
                    }),
                }
              : {}),
          })))
        : [],
      exams: Array.isArray(rawStudy.exams)
        ? rawStudy.exams.filter(isPlainRecord).map((ex: any) => ({
            ...ex,
            ...(Array.isArray(ex?.topics)
              ? {
                  topics: ex.topics
                    .filter((t: any) => isPlainRecord(t) && typeof t.title === 'string' && t.title.trim())
                    .map((t: any) => ({
                      id: typeof t.id === 'string' && t.id ? t.id : uid(),
                      title: t.title.trim(),
                      done: Boolean(t.done),
                      ...(typeof t.updatedAt === 'number' ? { updatedAt: t.updatedAt } : {}),
                    })),
                }
              : {}),
          }))
        : [],
      studyLog: Array.isArray(rawStudy.studyLog) ? rawStudy.studyLog.filter(isPlainRecord) : [],
      activeSession: isPlainRecord(rawStudy.activeSession) ? rawStudy.activeSession : null,
      questions: Array.isArray(rawStudy.questions)
        ? (rawStudy.questions as unknown[]).reduce<StudyQuestion[]>((acc, q: any) => {
            if (!isPlainRecord(q)) return acc;
            const prompt = typeof q.prompt === 'string' ? q.prompt.trim() : '';
            const subjectId = typeof q.subjectId === 'string' ? q.subjectId.trim() : '';
            if (!prompt || !subjectId || !Array.isArray(q.options)) return acc;
            const options = q.options
              .filter((o: any) => isPlainRecord(o) && typeof o.text === 'string' && o.text.trim())
              .map((o: any) => ({
                id: typeof o.id === 'string' && o.id ? o.id : uid(),
                text: o.text.trim(),
              }));
            if (options.length < 2 || options.length > 6) return acc;
            const correctOptionId =
              typeof q.correctOptionId === 'string' && options.some((o: { id: string }) => o.id === q.correctOptionId)
                ? q.correctOptionId
                : options[0].id;
            acc.push({
              id: typeof q.id === 'string' && q.id ? q.id : uid(),
              subjectId,
              topicId: typeof q.topicId === 'string' && q.topicId ? q.topicId : null,
              kind: 'multiple_choice',
              prompt,
              options,
              correctOptionId,
              ...(typeof q.explanation === 'string' && q.explanation.trim() ? { explanation: q.explanation.trim() } : {}),
              ...(typeof q.updatedAt === 'number' && Number.isFinite(q.updatedAt) ? { updatedAt: q.updatedAt } : {}),
            });
            return acc;
          }, [])
        : [],
      practiceAttempts: Array.isArray(rawStudy.practiceAttempts)
        ? (rawStudy.practiceAttempts as unknown[]).reduce<StudyPracticeAttempt[]>((acc, att: any) => {
            if (!isPlainRecord(att)) return acc;
            const subjectId = typeof att.subjectId === 'string' ? att.subjectId.trim() : '';
            const date = typeof att.date === 'string' ? att.date.trim().slice(0, 10) : '';
            if (!subjectId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return acc;
            const answers = Array.isArray(att.answers)
              ? att.answers
                  .filter((a: any) => isPlainRecord(a) && typeof a.questionId === 'string' && typeof a.optionId === 'string')
                  .map((a: any) => ({
                    questionId: a.questionId,
                    optionId: a.optionId,
                    correct: Boolean(a.correct),
                    elapsedMs: typeof a.elapsedMs === 'number' && Number.isFinite(a.elapsedMs) ? Math.max(0, a.elapsedMs) : 0,
                  }))
              : [];
            acc.push({
              id: typeof att.id === 'string' && att.id ? att.id : uid(),
              date,
              subjectId,
              topicId: typeof att.topicId === 'string' && att.topicId ? att.topicId : null,
              mode: att.mode === 'simulacro' ? 'simulacro' : 'practica',
              penalty: att.penalty === 'medio' || att.penalty === 'total' ? att.penalty : 'ninguno',
              totalQuestions: typeof att.totalQuestions === 'number' && Number.isFinite(att.totalQuestions) ? Math.max(0, Math.round(att.totalQuestions)) : answers.length,
              correctCount: typeof att.correctCount === 'number' && Number.isFinite(att.correctCount) ? Math.max(0, Math.round(att.correctCount)) : 0,
              score: typeof att.score === 'number' && Number.isFinite(att.score) ? clamp(Math.round(att.score), 0, 100) : 0,
              durationSec: typeof att.durationSec === 'number' && Number.isFinite(att.durationSec) ? Math.max(0, Math.round(att.durationSec)) : 0,
              answers,
              studyLogId: typeof att.studyLogId === 'string' ? att.studyLogId : null,
              createdAt: typeof att.createdAt === 'number' && Number.isFinite(att.createdAt) ? att.createdAt : 0,
            });
            return acc;
          }, [])
        : [],
      activePracticeSession: (() => {
        const s = rawStudy.activePracticeSession;
        if (!isPlainRecord(s)) return null;
        if (typeof s.id !== 'string' || !s.id || typeof s.subjectId !== 'string' || !s.subjectId) return null;
        if (!Array.isArray(s.questionIds) || s.questionIds.length === 0) return null;
        const questionIds = s.questionIds.filter((id: any) => typeof id === 'string' && id.length > 0);
        if (questionIds.length === 0) return null;
        const normalized: StudyPracticeSession = {
          id: s.id,
          subjectId: s.subjectId,
          topicId: typeof s.topicId === 'string' && s.topicId ? s.topicId : null,
          mode: s.mode === 'simulacro' ? 'simulacro' : 'practica',
          penalty: s.penalty === 'medio' || s.penalty === 'total' ? s.penalty : 'ninguno',
          questionIds,
          currentIndex: typeof s.currentIndex === 'number' && Number.isFinite(s.currentIndex)
            ? clamp(Math.round(s.currentIndex), 0, questionIds.length - 1)
            : 0,
          answers: Array.isArray(s.answers)
            ? s.answers
                .filter((a: any) => isPlainRecord(a) && typeof a.questionId === 'string' && typeof a.optionId === 'string')
                .map((a: any) => ({
                  questionId: a.questionId,
                  optionId: a.optionId,
                  correct: Boolean(a.correct),
                  elapsedMs: typeof a.elapsedMs === 'number' && Number.isFinite(a.elapsedMs) ? Math.max(0, a.elapsedMs) : 0,
                }))
            : [],
          startedAt: typeof s.startedAt === 'number' && Number.isFinite(s.startedAt) ? s.startedAt : Date.now(),
          endsAt: typeof s.endsAt === 'number' && Number.isFinite(s.endsAt) ? s.endsAt : null,
          immediateFeedback: Boolean(s.immediateFeedback),
        };
        return normalized;
      })(),
    },
    streaming: {
      ...def.streaming,
      ...rawStreaming,
      sessions: Array.isArray(rawStreaming.sessions) ? rawStreaming.sessions.filter(isPlainRecord) : [],
      preStreamChecklist: Array.isArray(rawStreaming.preStreamChecklist) ? rawStreaming.preStreamChecklist.filter(isPlainRecord) : [],
      contentPipeline: Array.isArray(rawStreaming.contentPipeline) ? rawStreaming.contentPipeline.filter(isPlainRecord) : [],
    },
    jobs,
    // Preserve an optional commercial payload verbatim, including malformed data, for recovery.
    resale: {
      ...def.resale,
      ...rawResale,
      opportunities: Array.isArray(rawResale.opportunities) ? rawResale.opportunities.filter(isPlainRecord) : [],
      inventory: Array.isArray(rawResale.inventory) ? rawResale.inventory.filter(isPlainRecord) : [],
    },
    ideas: Array.isArray(candidate.ideas) ? candidate.ideas.filter(isPlainRecord) : [],
    calendarEvents: Array.isArray(candidate.calendarEvents) ? candidate.calendarEvents.filter(isPlainRecord) : [],
    goals: Array.isArray(candidate.goals) ? candidate.goals.filter(isPlainRecord) : [],
    projects,
    inbox,
    notes,
    settings: (() => {
      const rawSettings: any = isPlainRecord(candidate.settings) ? candidate.settings : {};
      let onboardingCompleted: boolean;
      if (typeof rawSettings.onboardingCompleted === 'boolean') {
        onboardingCompleted = rawSettings.onboardingCompleted;
      } else {
        onboardingCompleted = hasMeaningfulData(candidate as LifeOSState);
      }
      let lastWeeklyReviewAt: string | null = null;
      if (typeof rawSettings.lastWeeklyReviewAt === 'string') {
        lastWeeklyReviewAt = rawSettings.lastWeeklyReviewAt.slice(0, 10);
      }
      const rawDismissals: Record<string, AttentionDismissalRecord> = {};
      if (rawSettings.attentionDismissals && typeof rawSettings.attentionDismissals === 'object') {
        for (const [k, v] of Object.entries(rawSettings.attentionDismissals as Record<string, any>)) {
          if (v && typeof v === 'object' && typeof v.updatedAt === 'number') {
            const status: AttentionDismissalStatus = v.status === 'active' ? 'active' : 'dismissed';
            rawDismissals[k] = { status, updatedAt: v.updatedAt };
          }
        }
      }

      if (Array.isArray(rawSettings.dismissedAttentionKeys)) {
        for (const k of rawSettings.dismissedAttentionKeys) {
          if (typeof k === 'string' && k.length > 0 && !rawDismissals[k]) {
            rawDismissals[k] = { status: 'dismissed', updatedAt: 1 };
          }
        }
      }

      const attentionDismissals = pruneAttentionDismissals(rawDismissals, candidate as LifeOSState);
      const dismissedAttentionKeys = Object.entries(attentionDismissals)
        .filter(([_, rec]) => rec.status === 'dismissed')
        .map(([k]) => k)
        .sort();

      return {
        ...def.settings,
        ...rawSettings,
        lastWeeklyReviewAt,
        hiddenTabs: Array.isArray(rawSettings.hiddenTabs) ? rawSettings.hiddenTabs : [...def.settings.hiddenTabs],
        onboardingCompleted,
        dismissedAttentionKeys,
        attentionDismissals,
      };
    })(),
    checkoutLog: (() => {
      const rawLog = candidate.checkoutLog;
      if (!rawLog || typeof rawLog !== 'object' || Array.isArray(rawLog)) return {};
      const out: LifeOSState['checkoutLog'] = {};
      for (const [dateKey, entry] of Object.entries(rawLog)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const { rolledOverAt, ...rest } = entry as Record<string, any>;
        out[dateKey] = {
          ...rest,
          ...(typeof rolledOverAt === 'string' && rolledOverAt.trim() ? { rolledOverAt: rolledOverAt.trim() } : {}),
        };
      }
      return out;
    })(),
  };
}

export type StoredCommercialRead =
  | { status: 'absent'; original: undefined; reconstructed: null; issues: CommercialIssue[] }
  | { status: 'valid'; original: unknown; reconstructed: ReconstructedCommercial | null; issues: CommercialIssue[] }
  | { status: 'blocked'; original: unknown; reconstructed: null; issues: CommercialIssue[] };

/** Read only: keep the exact payload separately from any reconstructed view. */
export function readStoredCommercial(raw: unknown): StoredCommercialRead {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { status: 'absent', original: undefined, reconstructed: null, issues: [] };
  const resale = (raw as { resale?: unknown }).resale;
  if (!resale || typeof resale !== 'object' || Array.isArray(resale) ||
      !Object.prototype.hasOwnProperty.call(resale, 'commercial')) return { status: 'absent', original: undefined, reconstructed: null, issues: [] };
  const commercial = (resale as { commercial: unknown }).commercial;
  const invalid = (): StoredCommercialRead => ({ status: 'blocked', original: commercial, reconstructed: null,
    issues: [{ category: 'structure', code: 'invalid_collection', entity: 'operation', id: 'commercial' }] });
  if (!commercial || typeof commercial !== 'object' || Array.isArray(commercial) ||
      !Array.isArray((commercial as CommercialSet).items) ||
      !Array.isArray((commercial as CommercialSet).operations) ||
      !Array.isArray((commercial as CommercialSet).movements)) return invalid();
  try {
    const result = validateDurableCommercial(commercial as CommercialSet);
    const issues: CommercialIssue[] = result.issues.map((issue) => ({
      category: 'structure', code: issue.code, entity: 'operation', id: issue.id,
      ...(issue.reference ? { reference: issue.reference } : {}),
    }));
    return result.valid
      ? { status: 'valid', original: commercial, reconstructed: reconstructDurableCommercial(commercial as CommercialSet), issues }
      : { status: 'blocked', original: commercial, reconstructed: null, issues };
  } catch {
    return invalid();
  }
}

export function inspectStoredCommercial(raw: unknown): { present: boolean; valid: boolean; issues: CommercialIssue[] } {
  const read = readStoredCommercial(raw);
  return { present: read.status !== 'absent', valid: read.status !== 'blocked', issues: read.issues };
}

/** Never replace a payload already loaded with a different or missing one by an incidental save. */
export function changesStoredCommercial(before: unknown, after: unknown): boolean {
  const left = readStoredCommercial(before);
  if (left.status === 'absent') return false;
  const right = readStoredCommercial(after);
  return right.status === 'absent' || JSON.stringify(left.original) !== JSON.stringify(right.original);
}

export function commercialHydrationBlock(current: unknown, incoming: unknown): string | null {
  const source = readStoredCommercial(current);
  const destination = readStoredCommercial(incoming);
  if (source.status === 'blocked' || destination.status === 'blocked')
    return 'Los datos comerciales no superan la validación y requieren revisión.';
  if (changesStoredCommercial(current, incoming))
    return 'Las versiones comerciales difieren; se conservaron ambas para revisión.';
  return null;
}

function getDefaultRecoveryDescription(action: RecoveryAction): string {
  switch (action) {
    case 'import_backup':
      return 'Copia previa a importar backup';
    case 'reset_data':
      return 'Copia previa a reiniciar datos a valores de fábrica';
    case 'repair_balances':
      return 'Copia previa a reparación de saldos con libro mayor';
    case 'cloud_conflict':
      return 'Copia previa a resolución de conflicto en la nube';
    case 'manual_snapshot':
    default:
      return 'Punto de restauración de seguridad';
  }
}

export function parseBackupJSON(text: string): LifeOSState {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('El archivo está vacío o no parece pertenecer a Celestian LifeOS.');
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('El archivo no tiene un formato JSON válido o no parece pertenecer a Celestian LifeOS.');
  }
  if (!isPlainRecord(parsed)) {
    throw new Error('El archivo no parece pertenecer a Celestian LifeOS.');
  }

  // Support envelope: { meta: ..., state: ... } or { state: ... }
  if ('state' in parsed && parsed.state !== undefined && !isPlainRecord(parsed.state)) {
    throw new Error('El archivo de backup está dañado o tiene una estructura incompatible con Celestian LifeOS.');
  }
  const candidate = isPlainRecord(parsed.state) ? parsed.state : parsed;

  const knownKeys = ['profile', 'agenda', 'finance', 'gym', 'notes', 'tasksRecurring', 'study', 'streaming', 'jobs', 'resale', 'schemaVersion'];
  const hasRecognizedKey = knownKeys.some((k) => k in candidate);
  if (!hasRecognizedKey) {
    throw new Error('El archivo no parece pertenecer a Celestian LifeOS.');
  }

  const objectModuleKeys = ['profile', 'agenda', 'finance', 'gym', 'notes', 'study', 'streaming', 'jobs', 'resale', 'settings', 'taskLog', 'checkoutLog'];
  for (const key of objectModuleKeys) {
    if (key in candidate && candidate[key] !== undefined && candidate[key] !== null && !isPlainRecord(candidate[key])) {
      throw new Error('El archivo de backup está dañado o tiene una estructura incompatible con Celestian LifeOS.');
    }
  }

  const arrayRootKeys = ['tasksRecurring', 'todayExtras', 'dailyPriorities', 'dailyContext', 'ideas', 'calendarEvents', 'goals', 'projects', 'inbox'];
  for (const key of arrayRootKeys) {
    if (key in candidate && candidate[key] !== undefined && candidate[key] !== null) {
      if (!Array.isArray(candidate[key])) {
        throw new Error('El archivo de backup está dañado o tiene una estructura incompatible con Celestian LifeOS.');
      }
      if (candidate[key].some((item: unknown) => !isPlainRecord(item))) {
        throw new Error('El archivo de backup contiene registros dañados o incompletos y no se puede importar.');
      }
    }
  }

  if ('schemaVersion' in candidate && candidate.schemaVersion !== undefined && candidate.schemaVersion !== null) {
    if (typeof candidate.schemaVersion !== 'number' || !Number.isFinite(candidate.schemaVersion) || candidate.schemaVersion < 1) {
      throw new Error('El archivo de backup tiene una versión de esquema inválida.');
    }
  }

  const nestedRecordArrays: Array<[string, string]> = [
    ['finance', 'transactions'],
    ['finance', 'accounts'],
    ['finance', 'transfers'],
    ['finance', 'commitments'],
    ['finance', 'agreements'],
    ['notes', 'postits'],
    ['notes', 'shopping'],
    ['notes', 'links'],
    ['notes', 'possessions'],
    ['gym', 'sessions'],
    ['study', 'subjects'],
    ['study', 'exams'],
    ['jobs', 'applications'],
    ['resale', 'inventory'],
  ];
  for (const [mod, field] of nestedRecordArrays) {
    const modObj = candidate[mod];
    if (isPlainRecord(modObj) && field in modObj && modObj[field] !== undefined && modObj[field] !== null) {
      if (!Array.isArray(modObj[field])) {
        throw new Error('El archivo de backup está dañado o tiene una estructura incompatible con Celestian LifeOS.');
      }
      if (modObj[field].some((item: unknown) => !isPlainRecord(item))) {
        throw new Error('El archivo de backup contiene registros dañados o incompletos y no se puede importar.');
      }
    }
  }

  if (isPlainRecord(candidate.agenda)) {
    for (const day of DAYS) {
      const blocks = candidate.agenda[day];
      if (blocks !== undefined && blocks !== null) {
        if (!Array.isArray(blocks) || blocks.some((item: unknown) => !isPlainRecord(item))) {
          throw new Error('El archivo de backup está dañado o tiene una estructura incompatible con Celestian LifeOS.');
        }
      }
    }
  }

  if (isPlainRecord(candidate.finance)) {
    const rawTx = candidate.finance.transactions;
    if (Array.isArray(rawTx)) {
      for (const tx of rawTx) {
        const amt = typeof tx.amount === 'number' ? tx.amount : Number(tx.amount);
        if (!Number.isFinite(amt)) {
          throw new Error('El archivo de backup contiene registros financieros con importes inválidos y no se puede importar.');
        }
        if (tx.date !== undefined && tx.date !== null && typeof tx.date !== 'string') {
          throw new Error('El archivo de backup contiene registros financieros con fechas inválidas y no se puede importar.');
        }
      }
    }
    const rawTr = candidate.finance.transfers;
    if (Array.isArray(rawTr)) {
      for (const tr of rawTr) {
        const amt = typeof tr.amount === 'number' ? tr.amount : Number(tr.amount);
        if (!Number.isFinite(amt)) {
          throw new Error('El archivo de backup contiene transferencias con importes inválidos y no se puede importar.');
        }
      }
    }
    const rawAccs = candidate.finance.accounts;
    if (Array.isArray(rawAccs)) {
      for (const acc of rawAccs) {
        if (acc.balance !== undefined && acc.balance !== null) {
          const bal = typeof acc.balance === 'number' ? acc.balance : Number(acc.balance);
          if (!Number.isFinite(bal)) {
            throw new Error('El archivo de backup contiene cuentas con saldos inválidos y no se puede importar.');
          }
        }
      }
    }
  }

  const normalized = normalizeStoredState(candidate);
  if (candidate?.settings?.onboardingCompleted === undefined) {
    normalized.settings.onboardingCompleted = true;
  }
  if (normalized.gym && '_sync' in normalized.gym) {
    delete normalized.gym._sync;
  }
  return normalized;
}

export function inspectBackupJSON(text: string): BackupPreviewSummary {
  const normalized = parseBackupJSON(text);
  let rawParsed: any;
  try {
    rawParsed = JSON.parse(text);
  } catch {
    rawParsed = {};
  }
  const rawState = rawParsed?.state && typeof rawParsed.state === 'object' ? rawParsed.state : rawParsed;

  const detectedVersion = Number(rawState?.schemaVersion) || CURRENT_SCHEMA_VERSION;
  const warnings: string[] = [];
  if (detectedVersion < CURRENT_SCHEMA_VERSION) {
    warnings.push(`El archivo usa el esquema v${detectedVersion}. Se normalizará automáticamente a la versión actual v${CURRENT_SCHEMA_VERSION}.`);
  }
  if (!rawState?.finance?.commitments && (normalized.finance?.commitments?.length || 0) === 0) {
    warnings.push('El archivo no contiene compromisos financieros ni cuotas modernas.');
  }
  const commercial = inspectStoredCommercial(rawState);
  if (commercial.present && !commercial.valid) {
    warnings.push(`Mi negocio contiene operaciones comerciales inconsistentes (${commercial.issues.map((issue) => issue.code).join(', ')}). Se conservarán sin modificarlas.`);
  }

  return {
    schemaVersion: detectedVersion,
    profileName: normalized.profile?.name || null,
    transactionsCount: normalized.finance?.transactions?.length || 0,
    accountsCount: normalized.finance?.accounts?.length || 0,
    notesCount: (normalized.notes?.postits?.length || 0) + (normalized.notes?.shopping?.length || 0) + (normalized.notes?.links?.length || 0),
    tasksCount: (normalized.todayExtras?.length || 0) + (normalized.tasksRecurring?.length || 0),
    gymSessionsCount: normalized.gym?.sessions?.length || 0,
    studySubjectsCount: normalized.study?.subjects?.length || 0,
    studyQuestionsCount: normalized.study?.questions?.length || 0,
    studyPracticeAttemptsCount: normalized.study?.practiceAttempts?.length || 0,
    jobApplicationsCount: normalized.jobs?.applications?.length || 0,
    commitmentsCount: normalized.finance?.commitments?.length || 0,
    backupDate: rawState?.settings?.lastBackupAt || null,
    lastBackupAt: rawState?.settings?.lastBackupAt || null,
    warnings,
    state: normalized,
  };
}

export function loadRecoveryState(userId?: string | null): { state: LifeOSState; meta: RecoveryMetadata } | null {
  try {
    const key = getRecoveryKey(userId);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;

    if (parsed.meta && parsed.state && typeof parsed.state === 'object') {
      return {
        state: normalizeStoredState(parsed.state),
        meta: parsed.meta,
      };
    }

    // Older flat LifeOSState recovery format
    const normalized = normalizeStoredState(parsed);
    return {
      state: normalized,
      meta: {
        savedAt: new Date().toISOString(),
        action: 'manual_snapshot',
        description: 'Copia de recuperación previa',
        transactionsCount: normalized.finance?.transactions?.length || 0,
        notesCount: (normalized.notes?.postits?.length || 0) + (normalized.notes?.shopping?.length || 0),
        tasksCount: (normalized.todayExtras?.length || 0) + (normalized.tasksRecurring?.length || 0),
        gymSessionsCount: normalized.gym?.sessions?.length || 0,
        commitmentsCount: normalized.finance?.commitments?.length || 0,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      },
    };
  } catch (e) {
    console.error('Error loading recovery state:', e);
    return null;
  }
}

export function clearRecoveryState(userId?: string | null): void {
  try {
    const key = getRecoveryKey(userId);
    localStorage.removeItem(key);
  } catch (e) {
    console.error('Error clearing recovery state:', e);
  }
}

export function getStorageDiagnostics(userId?: string | null): StorageDiagnostics {
  const pKey = getStorageKey(userId);
  const rKey = getRecoveryKey(userId);
  const pVal = localStorage.getItem(pKey) || '';
  const rVal = localStorage.getItem(rKey) || '';
  const recoveryInfo = loadRecoveryState(userId);
  return {
    backend: 'localStorage',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    primaryBytes: new Blob([pVal]).size,
    recoveryAvailable: Boolean(rVal),
    recoveryBytes: new Blob([rVal]).size,
    recoveryMeta: recoveryInfo?.meta || null,
  };
}

export function saveRecoveryState(
  state: LifeOSState,
  userId?: string | null,
  action: RecoveryAction = 'manual_snapshot',
  description?: string
): boolean {
  try {
    const key = getRecoveryKey(userId);
    const existing = localStorage.getItem(key);
    if (existing) {
      const parsed = JSON.parse(existing);
      if (changesStoredCommercial(parsed?.state ?? parsed, state)) return false;
    }
    const meta: RecoveryMetadata = {
      savedAt: new Date().toISOString(),
      action,
      description: description || getDefaultRecoveryDescription(action),
      transactionsCount: state.finance?.transactions?.length || 0,
      notesCount: (state.notes?.postits?.length || 0) + (state.notes?.shopping?.length || 0),
      tasksCount: (state.todayExtras?.length || 0) + (state.tasksRecurring?.length || 0),
      gymSessionsCount: state.gym?.sessions?.length || 0,
      commitmentsCount: state.finance?.commitments?.length || 0,
      studyQuestionsCount: state.study?.questions?.length || 0,
      studyPracticeAttemptsCount: state.study?.practiceAttempts?.length || 0,
      jobApplicationsCount: state.jobs?.applications?.length || 0,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
    const envelope: RecoveryEnvelope = {
      meta,
      state,
    };
    localStorage.setItem(key, JSON.stringify(envelope));
    return true;
  } catch (e) {
    console.error('Error saving recovery state:', e);
    return false;
  }
}

export function loadStoredState(userId?: string | null): { state: LifeOSState; backend: 'claude' | 'localStorage' | 'ninguno' } {
  const def = defaultState();
  try {
    const key = getStorageKey(userId);
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      const normalized = normalizeStoredState(parsed);
      if (parsed?.settings?.onboardingCompleted === undefined) {
        normalized.settings.onboardingCompleted = true;
      }
      return { state: normalized, backend: 'localStorage' };
    }
  } catch (e) {
    console.error('Error reading localStorage:', e);
  }
  return { state: def, backend: 'ninguno' };
}

export function hasPersistedCommercial(userId?: string | null): boolean {
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    return Boolean(raw && readStoredCommercial(JSON.parse(raw)).status !== 'absent');
  } catch {
    // An unreadable local state cannot be safely replaced by a new full-state write.
    return true;
  }
}

export function saveStoredState(
  state: LifeOSState,
  userId?: string | null,
  commercialBase?: LifeOSState,
  options?: { allowCommercialOverride?: boolean }
): boolean {
  try {
    const key = getStorageKey(userId);
    const previous = localStorage.getItem(key);
    if (!options?.allowCommercialOverride) {
      if (commercialBase) {
        if (previous !== JSON.stringify(commercialBase)) return false;
        assertCommercialTransition(commercialBase, state);
      } else if (previous && changesStoredCommercial(JSON.parse(previous), state)) return false;
    }

    const serialized = JSON.stringify(state);
    try {
      localStorage.setItem(key, serialized);
    } catch (storageError) {
      const errMessage = storageError instanceof Error ? storageError.message : String(storageError);
      const isQuota =
        (storageError instanceof Error &&
          (storageError.name === 'QuotaExceededError' ||
            storageError.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
            (storageError as { code?: number }).code === 22 ||
            (storageError as { code?: number }).code === 1014)) ||
        /quota|cuota|exceeded|storage/i.test(errMessage);
      if (isQuota) {
        const sizeKB = Math.round(serialized.length / 1024);
        throw new Error(`Cuota de localStorage superada al guardar (${sizeKB} KB): ${errMessage}`);
      }
      throw storageError;
    }
    return localStorage.getItem(key) === serialized;
  } catch (e) {
    console.error('Error saving to localStorage:', e);
    if (e instanceof Error && /Cuota de localStorage superada|quota|cuota|exceeded/i.test(e.message)) {
      throw e;
    }
    return false;
  }
}

