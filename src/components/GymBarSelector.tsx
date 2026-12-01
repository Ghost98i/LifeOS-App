import React, { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import type { CustomGymBar } from '../types';
import {
  STANDARD_BAR_SELECT_OPTIONS,
  createCustomBar,
  formatBarWeightKg,
  formatCustomBarOptionLabel,
  sanitizeBarWeight,
} from '../lib/gymPlates';

const CLEAN_FOCUS =
  'outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70';

const ADD_CUSTOM_VALUE = '__add_custom__';

export interface GymBarSelectorProps {
  value: number;
  customBars?: readonly CustomGymBar[];
  onChange: (barWeightKg: number) => void;
  onAddCustomBar?: (input: { weightKg: number; label: string }) => CustomGymBar | void;
  onDeleteCustomBar?: (barId: string) => void;
  ariaLabel?: string;
  selectClassName?: string;
  compact?: boolean;
}

export const GymBarSelector: React.FC<GymBarSelectorProps> = ({
  value,
  customBars = [],
  onChange,
  onAddCustomBar,
  onDeleteCustomBar,
  ariaLabel = 'Peso de la barra',
  selectClassName = 'celestian-clean-field min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-sm font-semibold tabular-nums text-[var(--text)] cursor-pointer',
  compact = false,
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [weightInput, setWeightInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const normalizedValue = sanitizeBarWeight(value) ?? 20;

  const matchedStandard = useMemo(
    () => STANDARD_BAR_SELECT_OPTIONS.find((opt) => Math.abs(opt.weightKg - normalizedValue) < 0.001) ?? null,
    [normalizedValue]
  );

  const matchedCustom = useMemo(
    () => customBars.find((bar) => Math.abs(bar.weightKg - normalizedValue) < 0.001) ?? null,
    [customBars, normalizedValue]
  );

  const selectedOptionValue = matchedStandard
    ? `std:${matchedStandard.weightKg}`
    : matchedCustom
      ? `custom:${matchedCustom.id}`
      : `raw:${normalizedValue}`;

  const handleSelectChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const raw = event.target.value;
    if (raw === ADD_CUSTOM_VALUE) {
      setIsAdding(true);
      setWeightInput('');
      setLabelInput('');
      setError(null);
      return;
    }
    if (raw.startsWith('std:')) {
      const next = Number(raw.slice(4));
      if (Number.isFinite(next)) onChange(next);
      return;
    }
    if (raw.startsWith('custom:')) {
      const id = raw.slice(7);
      const found = customBars.find((bar) => bar.id === id);
      if (found) onChange(found.weightKg);
      return;
    }
    if (raw.startsWith('raw:')) {
      const next = Number(raw.slice(4));
      if (Number.isFinite(next)) onChange(next);
    }
  };

  const handleSaveCustom = () => {
    const created = createCustomBar({
      weightInput,
      label: labelInput,
    });
    if (!created.bar) {
      setError(created.error || 'Peso inválido.');
      return;
    }
    const persisted = onAddCustomBar?.({
      weightKg: created.bar.weightKg,
      label: created.bar.label,
    });
    const finalWeight = persisted?.weightKg ?? created.bar.weightKg;
    onChange(finalWeight);
    setIsAdding(false);
    setWeightInput('');
    setLabelInput('');
    setError(null);
  };

  const handleCancelCustom = () => {
    setIsAdding(false);
    setWeightInput('');
    setLabelInput('');
    setError(null);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleSaveCustom();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      handleCancelCustom();
    }
  };

  return (
    <div className="min-w-0 max-w-full space-y-2" data-gym-bar-selector="true">
      <div className="flex min-w-0 max-w-full items-center gap-1.5">
        <select
          aria-label={ariaLabel}
          value={selectedOptionValue}
          onChange={handleSelectChange}
          className={`${selectClassName} min-w-0 max-w-full flex-1 truncate`}
        >
          {STANDARD_BAR_SELECT_OPTIONS.map((opt) => (
            <option key={opt.weightKg} value={`std:${opt.weightKg}`}>
              {opt.label}
            </option>
          ))}
          {customBars.map((bar) => (
            <option key={bar.id} value={`custom:${bar.id}`}>
              {formatCustomBarOptionLabel(bar)}
            </option>
          ))}
          {!matchedStandard && !matchedCustom && (
            <option value={`raw:${normalizedValue}`}>
              {formatBarWeightKg(normalizedValue)} (Personalizada)
            </option>
          )}
          {onAddCustomBar && (
            <option value={ADD_CUSTOM_VALUE}>+ Personalizada…</option>
          )}
        </select>

        {matchedCustom && onDeleteCustomBar && (
          <button
            type="button"
            onClick={() => onDeleteCustomBar(matchedCustom.id)}
            aria-label={`Eliminar barra ${formatCustomBarOptionLabel(matchedCustom)}`}
            title={`Quitar barra ${formatCustomBarOptionLabel(matchedCustom)}`}
            data-delete-custom-bar={matchedCustom.id}
            className={`${CLEAN_FOCUS} flex shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-soft)] hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300 transition-colors cursor-pointer ${
              compact ? 'h-9 w-9' : 'h-11 w-11'
            }`}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {isAdding && (
        <div
          data-custom-bar-inline-panel="true"
          className="rounded-xl border border-[#4F46E5]/30 bg-[var(--card-subtle)] p-2.5 space-y-2"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]">
            <label className="min-w-0 block text-[11px] font-semibold text-[var(--text-soft)]">
              Peso (kg)
              <input
                type="text"
                inputMode="decimal"
                value={weightInput}
                onChange={(e) => {
                  setWeightInput(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={handleInputKeyDown}
                placeholder="Ej: 7,5"
                aria-label="Peso de barra personalizada en kg"
                autoFocus
                className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-sm font-semibold tabular-nums text-[var(--text)]"
              />
            </label>
            <label className="min-w-0 block text-[11px] font-semibold text-[var(--text-soft)]">
              Nombre (opcional)
              <input
                type="text"
                maxLength={32}
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Ej: Barra casa"
                aria-label="Nombre de barra personalizada"
                className="celestian-clean-field mt-1 min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-sm font-semibold text-[var(--text)]"
              />
            </label>
          </div>

          {error && (
            <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-300">
              {error}
            </p>
          )}

          {customBars.length > 0 && onDeleteCustomBar && (
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 pt-0.5">
              {customBars.map((bar) => (
                <span
                  key={bar.id}
                  title={formatCustomBarOptionLabel(bar)}
                  className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)] pl-2 pr-1 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-soft)]"
                >
                  <span className="min-w-0 truncate">{formatCustomBarOptionLabel(bar)}</span>
                  <button
                    type="button"
                    onClick={() => onDeleteCustomBar(bar.id)}
                    aria-label={`Quitar barra ${formatCustomBarOptionLabel(bar)}`}
                    className={`${CLEAN_FOCUS} flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer`}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={handleCancelCustom}
              className={`${CLEAN_FOCUS} min-h-10 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-semibold text-[var(--text-soft)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] cursor-pointer`}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSaveCustom}
              className={`${CLEAN_FOCUS} inline-flex min-h-10 items-center gap-1 rounded-xl bg-[#4F46E5] hover:bg-[#4338CA] px-3.5 text-xs font-bold text-white shadow-2xs cursor-pointer`}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Guardar</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
