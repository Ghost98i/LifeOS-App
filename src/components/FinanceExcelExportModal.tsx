import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, FileSpreadsheet, Search, ShieldAlert, X } from 'lucide-react';
import type { LifeOSState } from '../types';
import { useDialogFocus } from '../hooks/useDialogFocus';
import {
  buildFinanceExcelExport,
  extractFinanceExportSource,
  formatExportMonthChipLabel,
  getAvailableExportCategories,
  type FinanceExportCurrencySummary,
  type FinanceExportFilters,
  type FinanceExportKind,
  type FinanceExportPeriod,
  type FinanceExportResult,
} from '../lib/financeExcelExport';
import { buildFinanceXlsxBytes, triggerFinanceXlsxDownload } from '../lib/financeXlsxWriter';
import { formatMoney } from '../lib/storage';
import { showToast } from '../lib/toast';
import { triggerHaptic } from '../lib/haptics';
import { usePrivacyMode } from './PrivacyAmount';

export interface FinanceExcelExportModalProps {
  open: boolean;
  onClose: () => void;
  state: LifeOSState;
  initialPeriod?: FinanceExportPeriod;
  activeMonth?: string | null;
  initialKind?: FinanceExportKind;
  initialCategory?: string;
  initialQuery?: string;
  referenceDate?: string;
  privacyMode?: boolean;
  initialPendingPrivacyConfirm?: boolean;
  onDownload?: (bytes: Uint8Array, filename: string, result: FinanceExportResult) => void;
}

const CLEAN_FOCUS_RING =
  'outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70';

const KIND_OPTIONS: ReadonlyArray<{ id: FinanceExportKind; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'expense', label: 'Gastos' },
  { id: 'income', label: 'Ingresos' },
];

function formatSignedBalance(amount: number, currency: string): string {
  const formatted = formatMoney(Math.abs(amount), currency);
  if (amount < 0) return `−${formatted}`;
  if (amount > 0) return `+${formatted}`;
  return formatted;
}

export function formatExportLivePreviewParts(
  count: number,
  summaries: FinanceExportCurrencySummary[],
  privacyActive: boolean
): string[] {
  if (count === 0) {
    return ['Sin movimientos con estos filtros'];
  }
  const countLabel = `${count} ${count === 1 ? 'movimiento' : 'movimientos'}`;
  if (privacyActive) {
    return [countLabel, 'Montos ocultos por Modo Privacidad'];
  }
  if (summaries.length === 1) {
    const only = summaries[0];
    return [countLabel, `Balance: ${formatSignedBalance(only.netBalance, only.currency)}`];
  }
  return [
    countLabel,
    ...summaries.map((s) => `${s.currency} ${formatSignedBalance(s.netBalance, s.currency)}`),
  ];
}

export function formatExportLivePreviewText(
  count: number,
  summaries: FinanceExportCurrencySummary[],
  privacyActive: boolean
): string {
  return formatExportLivePreviewParts(count, summaries, privacyActive).join(' · ');
}

export const FinanceExcelExportModal: React.FC<FinanceExcelExportModalProps> = ({
  open,
  onClose,
  state,
  initialPeriod = 'current_month',
  activeMonth = null,
  initialKind = 'all',
  initialCategory = 'all',
  initialQuery = '',
  referenceDate,
  privacyMode,
  initialPendingPrivacyConfirm = false,
  onDownload,
}) => {
  const contextPrivacy = usePrivacyMode();
  const isPrivacyActive = privacyMode ?? (contextPrivacy || Boolean(state.settings?.privacyMode));

  const [period, setPeriod] = useState<FinanceExportPeriod>(initialPeriod);
  const [kind, setKind] = useState<FinanceExportKind>(initialKind);
  const [category, setCategory] = useState<string>(initialCategory);
  const [query, setQuery] = useState<string>(initialQuery);
  const [pendingPrivacyConfirm, setPendingPrivacyConfirm] = useState<boolean>(initialPendingPrivacyConfirm);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open, dialogRef, onClose);

  // Sync defaults each time the modal opens
  useEffect(() => {
    if (open) {
      setPeriod(initialPeriod);
      setKind(initialKind);
      setCategory(initialCategory);
      setQuery(initialQuery);
      setPendingPrivacyConfirm(initialPendingPrivacyConfirm);
    }
  }, [open, initialPeriod, initialKind, initialCategory, initialQuery, initialPendingPrivacyConfirm]);

  const exportSource = useMemo(() => extractFinanceExportSource(state), [state]);

  const availableCategories = useMemo(
    () => getAvailableExportCategories(exportSource),
    [exportSource]
  );

  const currentMonthChipLabel = useMemo(
    () => formatExportMonthChipLabel(activeMonth, referenceDate),
    [activeMonth, referenceDate]
  );

  const periodOptions = useMemo<ReadonlyArray<{ id: FinanceExportPeriod; label: string }>>(
    () => [
      { id: 'current_month', label: currentMonthChipLabel },
      { id: 'last_3_months', label: '3 meses' },
      { id: 'current_year', label: 'Este año' },
      { id: 'all', label: 'Todo' },
    ],
    [currentMonthChipLabel]
  );

  const activeFilters = useMemo<FinanceExportFilters>(
    () => ({
      period,
      activeMonth,
      kind,
      category,
      query,
      referenceDate,
    }),
    [period, activeMonth, kind, category, query, referenceDate]
  );

  const exportResult = useMemo(
    () => buildFinanceExcelExport(exportSource, activeFilters),
    [exportSource, activeFilters]
  );

  const count = exportResult.rows.length;
  const isEmpty = count === 0;
  const livePreviewParts = useMemo(
    () => formatExportLivePreviewParts(count, exportResult.summariesByCurrency, isPrivacyActive),
    [count, exportResult.summariesByCurrency, isPrivacyActive]
  );

  if (!open) return null;

  const updateFilterAndResetConfirm = (updater: () => void) => {
    updater();
    if (pendingPrivacyConfirm) {
      setPendingPrivacyConfirm(false);
    }
  };

  const executeDownload = () => {
    if (isEmpty) return;
    const xlsxBytes = buildFinanceXlsxBytes(exportResult, activeFilters);
    if (onDownload) {
      onDownload(xlsxBytes, exportResult.filename, exportResult);
    } else {
      triggerFinanceXlsxDownload(xlsxBytes, exportResult.filename);
    }
    triggerHaptic('success');
    showToast(
      `Excel (.xlsx) descargado (${count} ${count === 1 ? 'movimiento' : 'movimientos'}).`,
      'success'
    );
    setPendingPrivacyConfirm(false);
    onClose();
  };

  const handlePrimaryExportClick = () => {
    if (isEmpty) return;
    if (isPrivacyActive) {
      setPendingPrivacyConfirm(true);
      triggerHaptic('warning');
      return;
    }
    executeDownload();
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="finance-excel-export-title"
      data-finance-export-modal="true"
      className="celestian-modal-backdrop fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="celestian-modal-panel relative flex w-full max-w-lg max-h-[90dvh] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl">
        <div
          aria-hidden="true"
          className="mx-auto mt-2.5 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden"
        />

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5 sm:px-6 sm:pt-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-[#4F46E5] dark:bg-indigo-500/15 dark:text-[#818CF8]">
              <FileSpreadsheet className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="finance-excel-export-title" className="text-base font-bold text-[var(--text)]">
                Exportar a Excel (.xlsx)
              </h2>
              <p className="text-xs text-[var(--text-soft)] truncate">
                Listo para Excel · totales por moneda
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className={`flex h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-0 sm:min-w-0 shrink-0 items-center justify-center rounded-lg text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer ${CLEAN_FOCUS_RING}`}
          >
            <X className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        {/* Body: 4 bloques limpios */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 space-y-4">
          {/* Bloque 1: Periodo (chips de 1 toque) */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-soft)]">
              Periodo
            </span>
            <div role="group" aria-label="Periodo a exportar" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {periodOptions.map((opt) => {
                const isSelected = period === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => updateFilterAndResetConfirm(() => setPeriod(opt.id))}
                    className={`min-h-10 rounded-xl border px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap ${CLEAN_FOCUS_RING} ${
                      isSelected
                        ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300 font-semibold'
                        : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-soft)] hover:text-[var(--text)] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bloque 2: Tipo (control segmentado sobrio tintado — un único CTA sólido en el modal) */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-soft)]">
              Tipo
            </span>
            <div
              role="group"
              aria-label="Tipo de movimientos"
              className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1"
            >
              {KIND_OPTIONS.map((opt) => {
                const isSelected = kind === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => updateFilterAndResetConfirm(() => setKind(opt.id))}
                    className={`min-h-10 sm:min-h-9 rounded-lg border px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${CLEAN_FOCUS_RING} ${
                      isSelected
                        ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300 font-semibold'
                        : 'border-transparent text-[var(--text-soft)] hover:text-[var(--text)] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bloque 3: Filtro fino (Categoría + Palabra clave) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1 min-w-0">
              <label htmlFor="finance-export-category" className="block text-xs font-semibold text-[var(--text-soft)]">
                Categoría
              </label>
              <div className="relative">
                <select
                  id="finance-export-category"
                  value={category}
                  onChange={(e) => updateFilterAndResetConfirm(() => setCategory(e.target.value))}
                  className="celestian-clean-field w-full min-h-10 appearance-none rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 pr-9 py-2 text-xs font-medium text-[var(--text)] cursor-pointer"
                >
                  <option value="all">Todas las categorías</option>
                  {availableCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-faint)]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <label htmlFor="finance-export-query" className="block text-xs font-semibold text-[var(--text-soft)]">
                Palabra clave
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-faint)]"
                  strokeWidth={1.85}
                  aria-hidden="true"
                />
                <input
                  id="finance-export-query"
                  type="text"
                  value={query}
                  onChange={(e) => updateFilterAndResetConfirm(() => setQuery(e.target.value))}
                  placeholder="Ej. salario, Google AI Pro"
                  className="celestian-clean-field w-full min-h-10 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] pl-8 pr-8 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-faint)]"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Limpiar palabra clave"
                    onClick={() => updateFilterAndResetConfirm(() => setQuery(''))}
                    className={`absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer ${CLEAN_FOCUS_RING}`}
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Bloque 4: Vista previa viva (1 renglón limpio con espacios claros alrededor de ·) + confirmación inline */}
          <div className="space-y-3">
            <div
              role="status"
              aria-live="polite"
              data-finance-export-preview="true"
              className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs font-medium tabular-nums"
            >
              <p className={`flex flex-wrap items-center ${isEmpty ? 'text-[var(--text-soft)]' : 'text-[var(--text)]'}`}>
                {livePreviewParts.map((part, idx) => (
                  <React.Fragment key={idx}>
                    {idx > 0 && (
                      <span className="mx-1.5 text-[var(--text-faint)]" aria-hidden="true">
                        {' · '}
                      </span>
                    )}
                    <span>{part}</span>
                  </React.Fragment>
                ))}
              </p>
            </div>

            {isPrivacyActive && pendingPrivacyConfirm && !isEmpty && (
              <div
                role="alert"
                data-finance-export-privacy-confirm="true"
                className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-900 dark:text-amber-200 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                    strokeWidth={1.85}
                    aria-hidden="true"
                  />
                  <div className="space-y-1 min-w-0">
                    <p className="font-semibold">
                      Modo Privacidad activo: descarga sin cifrado
                    </p>
                    <p className="leading-relaxed opacity-90">
                      El archivo <strong>.xlsx</strong> se guardará sin cifrar fuera de la bóveda cifrada, incluyendo descripciones y montos reales.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer CTA */}
        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--card)] px-5 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
          {isPrivacyActive && pendingPrivacyConfirm && !isEmpty ? (
            <>
              <button
                type="button"
                onClick={() => setPendingPrivacyConfirm(false)}
                className={`min-h-11 sm:min-h-10 px-4 py-2 text-xs font-semibold rounded-xl border border-[var(--border)] text-[var(--text-soft)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={executeDownload}
                className={`min-h-11 sm:min-h-10 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[#4F46E5] hover:bg-[#4338CA] text-white shadow-xs transition-colors cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                <span>Sí, descargar Excel</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className={`min-h-11 sm:min-h-10 px-4 py-2 text-xs font-semibold rounded-xl border border-[var(--border)] text-[var(--text-soft)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isEmpty}
                onClick={handlePrimaryExportClick}
                className={`min-h-11 sm:min-h-10 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[#4F46E5] hover:bg-[#4338CA] text-white shadow-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                <span>Exportar Excel (.xlsx)</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
