import type {
  Account,
  FinanceCategoryInput,
  FinanceTransfer,
  LifeOSState,
  Transaction,
} from '../types';
import type { CommercialSet } from './commercialContract';
import { resolveCommercialTransactionPresentation } from './commercialFinanceBridge';
import { resolveTransactionCurrency } from './calculations';
import { getCategoryName } from './financeCategories';
import { compareTransactionsChronologically } from './financeTransactionChronology';
import { diffMoney, roundMoney, sumMoney, todayISO } from './storage';

export type FinanceExportPeriod = 'current_month' | 'last_3_months' | 'current_year' | 'all';
export type FinanceExportKind = 'all' | 'expense' | 'income';

export interface FinanceExportFilters {
  period: FinanceExportPeriod;
  /** Mes activo en formato YYYY-MM cuando el usuario estaba mirando un mes puntual en Finanzas. */
  activeMonth?: string | null;
  kind: FinanceExportKind;
  /** 'all' o ID/nombre de categoría. */
  category: string;
  /** Búsqueda libre case-insensitive y sin depender de tildes. */
  query: string;
  /** Fecha de referencia YYYY-MM-DD (default: todayISO()). */
  referenceDate?: string;
}

/**
 * Fuente de datos para la exportación a Excel (.csv).
 *
 * Nota sobre transferencias internas:
 * En Celestian LifeOS las transferencias entre cuentas propias viven en `finance.transfers`
 * separadas de `finance.transactions` (`'gasto' | 'ingreso'`). Nunca se suman como gastos ni
 * ingresos para evitar inflar falsamente los totales ni distorsionar el balance neto.
 */
export interface FinanceExportSource {
  transactions: Transaction[];
  accounts: Account[];
  categories: FinanceCategoryInput[];
  transfers?: FinanceTransfer[];
  commercial?: CommercialSet | null;
}

export interface FinanceExportRow {
  id: string;
  date: string;
  typeLabel: 'Gasto' | 'Ingreso';
  category: string;
  description: string;
  account: string;
  currency: string;
  signedAmount: number;
  notes: string;
}

export interface FinanceExportCurrencySummary {
  currency: string;
  count: number;
  incomeCount: number;
  expenseCount: number;
  totalIncome: number;
  totalExpense: number;
  netBalance: number;
}

export interface FinanceExportCategoryBreakdown {
  currency: string;
  category: string;
  typeLabel: 'Gasto' | 'Ingreso';
  count: number;
  /** Total con signo: positivo en ingresos, negativo en gastos. */
  signedTotal: number;
  /** Proporción dentro de la misma moneda y tipo (0..1). */
  share: number;
}

export interface FinanceExportResult {
  rows: FinanceExportRow[];
  transactions: Transaction[];
  summariesByCurrency: FinanceExportCurrencySummary[];
  categoryBreakdown: FinanceExportCategoryBreakdown[];
  /** Cantidad de transferencias internas en el estado que se mantienen fuera de gastos/ingresos. */
  excludedTransfersCount: number;
  filename: string;
  csv: string;
}

export const CSV_UTF8_BOM = '\uFEFF';
export const CSV_DELIMITER = ';';
export const CSV_LINE_ENDING = '\r\n';
export const CSV_HEADERS = [
  'Fecha',
  'Tipo',
  'Categoría',
  'Descripción',
  'Cuenta',
  'Moneda',
  'Monto',
  'Notas',
] as const;

const VALID_ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALID_ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const FORMULA_INJECTION_PATTERN = /^[\t\r]|^[ ]*[=+\-@]/;

export function extractFinanceExportSource(state: LifeOSState): FinanceExportSource {
  return {
    transactions: state.finance?.transactions || [],
    accounts: state.finance?.accounts || [],
    categories: state.finance?.categories || [],
    transfers: state.finance?.transfers || [],
    commercial: state.resale?.commercial ?? null,
  };
}

export function normalizeSearchText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Neutraliza ataques de CSV / Formula Injection en celdas de texto libre
 * anteponiendo una comilla simple cuando comienzan con =, +, -, @, \t o \r
 * (o espacios seguidos de un carácter de fórmula).
 *
 * IMPORTANTE: Nunca aplicar sobre celdas numéricas (`Monto` ni totales numéricos).
 */
export function sanitizeCsvTextCell(value: string): string {
  const raw = value ?? '';
  if (!raw) return '';
  if (FORMULA_INJECTION_PATTERN.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

export function escapeCsvField(value: string): string {
  const raw = value ?? '';
  if (
    raw.includes(CSV_DELIMITER) ||
    raw.includes('"') ||
    raw.includes('\n') ||
    raw.includes('\r')
  ) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function encodeTextCell(value: string): string {
  return escapeCsvField(sanitizeCsvTextCell(value));
}

/**
 * Formatea un número limpio para Excel en LatAm (coma decimal, sin símbolos de moneda
 * ni separadores de miles) para permitir `=SUMA(...)` directo sin corromper negativos.
 */
export function formatLatAmCsvNumber(value: number): string {
  const rounded = roundMoney(value);
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  return normalized.toFixed(2).replace('.', ',');
}

function resolveReferenceDate(referenceDate?: string): string {
  if (referenceDate && VALID_ISO_DATE.test(referenceDate)) {
    return referenceDate;
  }
  return todayISO();
}

function shiftIsoMonth(monthIso: string, deltaMonths: number): string {
  const [year, month] = monthIso.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function resolveExportTargetMonth(filters: Pick<FinanceExportFilters, 'activeMonth' | 'referenceDate'>): string {
  if (filters.activeMonth && VALID_ISO_MONTH.test(filters.activeMonth)) {
    return filters.activeMonth;
  }
  return resolveReferenceDate(filters.referenceDate).slice(0, 7);
}

export function formatExportMonthChipLabel(activeMonth?: string | null, referenceDate?: string): string {
  const currentMonth = resolveReferenceDate(referenceDate).slice(0, 7);
  const targetMonth = activeMonth && VALID_ISO_MONTH.test(activeMonth) ? activeMonth : currentMonth;
  if (targetMonth === currentMonth) {
    return 'Este mes';
  }
  const [year, month] = targetMonth.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, 15));
  const shortMonth = d
    .toLocaleDateString('es-UY', { month: 'short', timeZone: 'UTC' })
    .replace(/\.$/, '');
  const capitalized = shortMonth.charAt(0).toUpperCase() + shortMonth.slice(1);
  return `${capitalized} ${year}`;
}

export function getAvailableExportCategories(source: FinanceExportSource): Array<{ id: string; name: string }> {
  const seen = new Map<string, string>();
  for (const tx of source.transactions || []) {
    const rawCat = (tx.category || '').trim();
    if (!rawCat) continue;
    const displayName = getCategoryName(source.categories, rawCat).trim() || rawCat;
    const normKey = normalizeSearchText(displayName);
    if (!seen.has(normKey)) {
      seen.set(normKey, displayName);
    }
  }
  return Array.from(seen.values())
    .sort((a, b) => a.localeCompare(b, 'es-UY', { sensitivity: 'base' }))
    .map((name) => ({ id: name, name }));
}

function buildTransactionNotes(tx: Transaction, isCommercial: boolean): string {
  const parts: string[] = [];
  if (tx.fixed === 'fijo') {
    parts.push('Fijo');
  }
  if (tx.operationTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(tx.operationTime)) {
    parts.push(`Hora ${tx.operationTime}`);
  }
  if (isCommercial) {
    parts.push('Mi negocio');
  }
  if (tx.origin === 'adjustment') {
    parts.push('Ajuste de saldo');
  }
  return parts.join(' · ');
}

function matchesPeriod(txDate: string, filters: FinanceExportFilters): boolean {
  if (filters.period === 'all') return true;
  if (!txDate || txDate.length < 7) return false;

  const refDate = resolveReferenceDate(filters.referenceDate);
  const refMonth = refDate.slice(0, 7);
  const txMonth = txDate.slice(0, 7);

  if (filters.period === 'current_month') {
    const targetMonth = resolveExportTargetMonth(filters);
    return txMonth === targetMonth;
  }

  if (filters.period === 'last_3_months') {
    const startMonth = shiftIsoMonth(refMonth, -2);
    return txMonth >= startMonth && txMonth <= refMonth;
  }

  if (filters.period === 'current_year') {
    return txDate.slice(0, 4) === refDate.slice(0, 4);
  }

  return true;
}

export function filterTransactionsForExport(
  source: FinanceExportSource,
  filters: FinanceExportFilters
): Transaction[] {
  const accounts = source.accounts || [];
  const categories = source.categories || [];
  const normalizedQuery = normalizeSearchText(filters.query || '');
  const selectedCategoryNorm =
    filters.category && filters.category !== 'all'
      ? normalizeSearchText(getCategoryName(categories, filters.category))
      : '';

  const filtered = (source.transactions || []).filter((tx) => {
    if (!matchesPeriod(tx.date, filters)) return false;

    if (filters.kind === 'expense' && tx.type !== 'gasto') return false;
    if (filters.kind === 'income' && tx.type !== 'ingreso') return false;

    const categoryName = getCategoryName(categories, tx.category);
    if (selectedCategoryNorm) {
      const txCategoryNorm = normalizeSearchText(categoryName);
      if (tx.category !== filters.category && txCategoryNorm !== selectedCategoryNorm) {
        return false;
      }
    }

    if (normalizedQuery) {
      const accountName = accounts.find((a) => a.id === tx.accountId)?.name || '';
      const commercialMeta = resolveCommercialTransactionPresentation(tx, source.commercial);
      const currency = resolveTransactionCurrency(tx, accounts);
      const notes = buildTransactionNotes(tx, commercialMeta.isCommercial);
      const haystack = normalizeSearchText(
        [
          commercialMeta.displayNote,
          tx.note || '',
          categoryName,
          tx.category || '',
          accountName,
          notes,
          currency,
          tx.type === 'gasto' ? 'gasto' : 'ingreso',
        ].join(' ')
      );
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });

  return filtered.sort((a, b) => compareTransactionsChronologically(b, a));
}

function currencySortRank(currency: string): number {
  if (currency === 'UYU') return 0;
  if (currency === 'USD') return 1;
  return 2;
}

export function summarizeExportByCurrency(
  transactions: Transaction[],
  accounts: Account[]
): FinanceExportCurrencySummary[] {
  const map = new Map<string, FinanceExportCurrencySummary>();

  for (const tx of transactions) {
    const currency = resolveTransactionCurrency(tx, accounts);
    let entry = map.get(currency);
    if (!entry) {
      entry = {
        currency,
        count: 0,
        incomeCount: 0,
        expenseCount: 0,
        totalIncome: 0,
        totalExpense: 0,
        netBalance: 0,
      };
      map.set(currency, entry);
    }

    const amount = Math.abs(Number(tx.amount || 0));
    entry.count += 1;
    if (tx.type === 'ingreso') {
      entry.incomeCount += 1;
      entry.totalIncome = sumMoney(entry.totalIncome, amount);
    } else {
      entry.expenseCount += 1;
      entry.totalExpense = sumMoney(entry.totalExpense, amount);
    }
  }

  for (const entry of map.values()) {
    entry.netBalance = diffMoney(entry.totalIncome, entry.totalExpense);
  }

  return Array.from(map.values()).sort((a, b) => {
    const rankDiff = currencySortRank(a.currency) - currencySortRank(b.currency);
    if (rankDiff !== 0) return rankDiff;
    return a.currency.localeCompare(b.currency);
  });
}

export function summarizeExportByCategory(
  rows: FinanceExportRow[],
  summariesByCurrency: FinanceExportCurrencySummary[]
): FinanceExportCategoryBreakdown[] {
  const summaryMap = new Map(summariesByCurrency.map((s) => [s.currency, s]));
  const map = new Map<string, FinanceExportCategoryBreakdown>();

  for (const row of rows) {
    const key = `${row.currency}::${row.typeLabel}::${row.category}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        currency: row.currency,
        category: row.category,
        typeLabel: row.typeLabel,
        count: 0,
        signedTotal: 0,
        share: 0,
      };
      map.set(key, entry);
    }
    entry.count += 1;
    entry.signedTotal = sumMoney(entry.signedTotal, row.signedAmount);
  }

  for (const entry of map.values()) {
    const currencySummary = summaryMap.get(entry.currency);
    const denom =
      entry.typeLabel === 'Ingreso'
        ? currencySummary?.totalIncome ?? 0
        : currencySummary?.totalExpense ?? 0;
    entry.share = denom > 0 ? Math.abs(entry.signedTotal) / denom : 0;
  }

  return Array.from(map.values()).sort((a, b) => {
    const rankDiff = currencySortRank(a.currency) - currencySortRank(b.currency);
    if (rankDiff !== 0) return rankDiff;
    const curCmp = a.currency.localeCompare(b.currency);
    if (curCmp !== 0) return curCmp;
    const absDiff = Math.abs(b.signedTotal) - Math.abs(a.signedTotal);
    if (absDiff !== 0) return absDiff;
    return a.category.localeCompare(b.category, 'es-UY', { sensitivity: 'base' });
  });
}

function slugifySegment(raw: string, maxLen = 24): string {
  const slug = normalizeSearchText(raw)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  return slug;
}

export function buildFinanceExportFilename(
  filters: FinanceExportFilters,
  extension: 'xlsx' | 'csv' = 'xlsx'
): string {
  const refDate = resolveReferenceDate(filters.referenceDate);
  const parts: string[] = ['celestian-finanzas'];

  if (filters.period === 'current_month') {
    parts.push(resolveExportTargetMonth(filters));
  } else if (filters.period === 'last_3_months') {
    parts.push('3-meses', refDate.slice(0, 7));
  } else if (filters.period === 'current_year') {
    parts.push(refDate.slice(0, 4));
  } else {
    parts.push('todo');
  }

  if (filters.kind === 'expense') {
    parts.push('gastos');
  } else if (filters.kind === 'income') {
    parts.push('ingresos');
  }

  if (filters.category && filters.category !== 'all') {
    const catSlug = slugifySegment(filters.category, 18);
    if (catSlug) parts.push(catSlug);
  }

  if (filters.query && filters.query.trim()) {
    const querySlug = slugifySegment(filters.query, 24);
    if (querySlug) parts.push(querySlug);
  }

  return `${parts.join('-')}.${extension}`;
}

export function buildFinanceExcelExport(
  source: FinanceExportSource,
  filters: FinanceExportFilters
): FinanceExportResult {
  const accounts = source.accounts || [];
  const categories = source.categories || [];
  const filteredTransactions = filterTransactionsForExport(source, filters);
  const summariesByCurrency = summarizeExportByCurrency(filteredTransactions, accounts);

  const rows: FinanceExportRow[] = filteredTransactions.map((tx) => {
    const account = accounts.find((a) => a.id === tx.accountId);
    const currency = resolveTransactionCurrency(tx, accounts);
    const categoryName = getCategoryName(categories, tx.category);
    const commercialMeta = resolveCommercialTransactionPresentation(tx, source.commercial);
    const description = commercialMeta.displayNote || tx.note?.trim() || categoryName || 'Movimiento';
    const rawAmount = Math.abs(Number(tx.amount || 0));
    const signedAmount = tx.type === 'gasto' ? -rawAmount : rawAmount;
    const notes = buildTransactionNotes(tx, commercialMeta.isCommercial);

    return {
      id: tx.id,
      date: tx.date,
      typeLabel: tx.type === 'gasto' ? 'Gasto' : 'Ingreso',
      category: categoryName,
      description,
      account: account?.name || 'Sin cuenta',
      currency,
      signedAmount,
      notes,
    };
  });

  const categoryBreakdown = summarizeExportByCategory(rows, summariesByCurrency);

  const csvLines: string[] = [];
  csvLines.push(CSV_HEADERS.map((h) => encodeTextCell(h)).join(CSV_DELIMITER));

  for (const row of rows) {
    csvLines.push(
      [
        encodeTextCell(row.date),
        encodeTextCell(row.typeLabel),
        encodeTextCell(row.category),
        encodeTextCell(row.description),
        encodeTextCell(row.account),
        encodeTextCell(row.currency),
        formatLatAmCsvNumber(row.signedAmount),
        encodeTextCell(row.notes),
      ].join(CSV_DELIMITER)
    );
  }

  if (summariesByCurrency.length > 0) {
    csvLines.push('');
    csvLines.push(encodeTextCell('Resumen por moneda'));
    csvLines.push(
      ['Moneda', 'Movimientos', 'Total ingresos', 'Total gastos', 'Balance neto']
        .map((h) => encodeTextCell(h))
        .join(CSV_DELIMITER)
    );
    for (const summary of summariesByCurrency) {
      const signedExpenses = summary.totalExpense > 0 ? -summary.totalExpense : 0;
      csvLines.push(
        [
          encodeTextCell(summary.currency),
          String(summary.count),
          formatLatAmCsvNumber(summary.totalIncome),
          formatLatAmCsvNumber(signedExpenses),
          formatLatAmCsvNumber(summary.netBalance),
        ].join(CSV_DELIMITER)
      );
    }
  }

  const csv = CSV_UTF8_BOM + csvLines.join(CSV_LINE_ENDING) + CSV_LINE_ENDING;
  const filename = buildFinanceExportFilename(filters, 'xlsx');

  return {
    rows,
    transactions: filteredTransactions,
    summariesByCurrency,
    categoryBreakdown,
    excludedTransfersCount: (source.transfers || []).length,
    filename,
    csv,
  };
}

export function triggerFinanceCsvDownload(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.setAttribute('href', url);
  anchor.setAttribute('download', filename);
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
