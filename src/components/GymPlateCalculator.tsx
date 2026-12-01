import React, { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { CustomGymBar } from '../types';
import { AppIcon } from './AppIcon';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { triggerHaptic } from '../lib/haptics';
import {
  BAR_WEIGHT_PRESETS,
  DEFAULT_AVAILABLE_PLATES,
  PLATE_SPECS,
  calculatePlatesForWeight,
  createCustomBar,
  formatBarWeightKg,
  formatPlateWeight,
  getPlateSpec,
  normalizeAvailablePlates,
  sanitizeBarWeight,
  sanitizeCustomBarLabel,
  toggleAvailablePlate,
} from '../lib/gymPlates';

export { calculatePlatesForWeight };

export interface GymPlateCalculatorProps {
  initialWeight?: number;
  initialBarWeight?: number;
  initialTab?: 'calc' | 'manual';
  availablePlates?: readonly number[];
  onChangeAvailablePlates?: (plates: number[]) => void;
  customBars?: readonly CustomGymBar[];
  onAddCustomBar?: (input: { weightKg: number; label: string }) => CustomGymBar | void;
  onDeleteCustomBar?: (barId: string) => void;
  isOpen: boolean;
  onClose: () => void;
  onApplyWeight?: (totalWeight: number, barWeight: number) => void;
}

const CLEAN_FOCUS =
  'outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70';

const Middot: React.FC = () => (
  <>
    {' '}
    <span aria-hidden="true" className="inline-block px-0.5 text-[var(--text-faint)] font-normal">
      ·
    </span>{' '}
  </>
);

const BarbellSleeveDiagram: React.FC<{ platesKg: number[]; barWeight: number }> = ({
  platesKg,
  barWeight,
}) => {
  const renderedPlates = platesKg.slice(0, 10);
  const overflowCount = Math.max(0, platesKg.length - renderedPlates.length);

  return (
    <div
      aria-hidden="true"
      data-barbell-diagram="true"
      className="flex h-16 sm:h-20 w-full items-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card-subtle)] px-3"
    >
      {/* Shaft */}
      <div className="h-2.5 w-7 shrink-0 rounded-l-full bg-slate-400 dark:bg-slate-500" />
      {/* Collar */}
      <div className="h-6 w-2 shrink-0 rounded-xs bg-slate-500 dark:bg-slate-400" />
      {/* Sleeve + Stacked Plates */}
      <div className="relative flex min-w-0 flex-1 items-center overflow-hidden pl-1.5">
        <div className="pointer-events-none absolute inset-x-0 h-3 rounded-r-full bg-slate-300 dark:bg-slate-600" />
        <div className="relative z-10 flex min-w-0 items-center gap-0.5 overflow-hidden">
          {renderedPlates.map((kg, index) => {
            const spec = getPlateSpec(kg);
            return (
              <span
                key={`${kg}-${index}`}
                className={`${spec.heightClass} shrink-0 rounded-[3px] border ${spec.barColorClass} shadow-2xs transition-all`}
              />
            );
          })}
          {overflowCount > 0 && (
            <span className="ml-1 shrink-0 rounded-md bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--text-soft)] border border-[var(--border)]">
              +{overflowCount}
            </span>
          )}
          {platesKg.length === 0 && (
            <span className="ml-2 truncate rounded-md bg-[var(--card)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-soft)] border border-[var(--border)]">
              {barWeight > 0 ? `Barra de ${formatPlateWeight(barWeight)} kg sin discos` : 'Sin carga'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export const GymPlateCalculator: React.FC<GymPlateCalculatorProps> = ({
  initialWeight = 60,
  initialBarWeight = 20,
  initialTab = 'calc',
  availablePlates,
  onChangeAvailablePlates,
  customBars = [],
  onAddCustomBar,
  onDeleteCustomBar,
  isOpen,
  onClose,
  onApplyWeight,
}) => {
  const dialogRef = React.useRef<HTMLDivElement>(null);
  useDialogFocus(isOpen, dialogRef, onClose);

  const [barWeight, setBarWeight] = useState(() => sanitizeBarWeight(initialBarWeight) ?? 20);
  const [totalWeight, setTotalWeight] = useState(initialWeight);
  const [activeTab, setActiveTab] = useState<'calc' | 'manual'>(initialTab);
  const [manualPlatesPerSide, setManualPlatesPerSide] = useState<number[]>([]);
  const [isInventoryOpen, setIsInventoryOpen] = useState(false);
  const [isCustomBarOpen, setIsCustomBarOpen] = useState(false);
  const [customBarWeightInput, setCustomBarWeightInput] = useState('');
  const [customBarLabelInput, setCustomBarLabelInput] = useState('');
  const [customBarError, setCustomBarError] = useState<string | null>(null);
  const [localPlates, setLocalPlates] = useState<number[]>(() =>
    normalizeAvailablePlates(availablePlates ?? DEFAULT_AVAILABLE_PLATES)
  );

  useEffect(() => {
    if (!isOpen) return;
    setBarWeight(sanitizeBarWeight(initialBarWeight) ?? 20);
    setTotalWeight(initialWeight);
    setActiveTab(initialTab);
    setManualPlatesPerSide([]);
    setIsInventoryOpen(false);
    setIsCustomBarOpen(false);
    setCustomBarWeightInput('');
    setCustomBarLabelInput('');
    setCustomBarError(null);
  }, [isOpen, initialWeight, initialBarWeight, initialTab]);

  useEffect(() => {
    if (availablePlates) {
      setLocalPlates(normalizeAvailablePlates(availablePlates));
    }
  }, [availablePlates]);

  const effectivePlates = useMemo(
    () => normalizeAvailablePlates(availablePlates ?? localPlates),
    [availablePlates, localPlates]
  );

  const result = useMemo(
    () => calculatePlatesForWeight(totalWeight, barWeight, effectivePlates),
    [totalWeight, barWeight, effectivePlates]
  );

  const enabledSpecs = useMemo(
    () => PLATE_SPECS.filter((spec) => effectivePlates.some((kg) => Math.abs(kg - spec.kg) < 0.001)),
    [effectivePlates]
  );

  const disabledLabels = useMemo(
    () =>
      PLATE_SPECS
        .filter((spec) => !effectivePlates.some((kg) => Math.abs(kg - spec.kg) < 0.001))
        .map((spec) => spec.label),
    [effectivePlates]
  );

  if (!isOpen) return null;

  const manualSideSum = Math.round(manualPlatesPerSide.reduce((a, b) => a + b, 0) * 1000) / 1000;
  const manualTotalWeight = Math.round((barWeight + manualSideSum * 2) * 1000) / 1000;
  const activeTotalWeight = activeTab === 'manual' ? manualTotalWeight : totalWeight;

  const isPresetMatch = BAR_WEIGHT_PRESETS.some((p) => Math.abs(p.weight - barWeight) < 0.001);
  const isCustomBarMatch = customBars.some((b) => Math.abs(b.weightKg - barWeight) < 0.001);
  const hasTransientCustomBar = !isPresetMatch && !isCustomBarMatch;

  const handleToggleGymPlate = (plateKg: number) => {
    const next = toggleAvailablePlate(effectivePlates, plateKg);
    if (next.length === effectivePlates.length) {
      triggerHaptic('warning');
      return;
    }
    triggerHaptic('light');
    setLocalPlates(next);
    onChangeAvailablePlates?.(next);
  };

  const handleSelectBar = (nextBarWeight: number) => {
    triggerHaptic('light');
    setBarWeight(sanitizeBarWeight(nextBarWeight) ?? 0);
  };

  const handleSaveCustomBar = () => {
    const created = createCustomBar({
      weightInput: customBarWeightInput,
      label: customBarLabelInput,
    });
    if (!created.bar) {
      setCustomBarError(created.error || 'Peso inválido.');
      return;
    }
    const explicitLabel = sanitizeCustomBarLabel(customBarLabelInput);
    const matchesStandard = BAR_WEIGHT_PRESETS.some((p) => Math.abs(p.weight - created.bar!.weightKg) < 0.001);
    if (onAddCustomBar && (!matchesStandard || explicitLabel.length > 0)) {
      const persisted = onAddCustomBar({
        weightKg: created.bar.weightKg,
        label: created.bar.label,
      });
      setBarWeight(persisted?.weightKg ?? created.bar.weightKg);
    } else {
      setBarWeight(created.bar.weightKg);
    }
    triggerHaptic('light');
    setIsCustomBarOpen(false);
    setCustomBarWeightInput('');
    setCustomBarLabelInput('');
    setCustomBarError(null);
  };

  const handleAddPlateManual = (plateKg: number) => {
    triggerHaptic('light');
    const updated = [...manualPlatesPerSide, plateKg].sort((a, b) => b - a);
    setManualPlatesPerSide(updated);
  };

  const handleRemovePlateManual = (index: number) => {
    triggerHaptic('light');
    const updated = manualPlatesPerSide.filter((_, idx) => idx !== index);
    setManualPlatesPerSide(updated);
  };

  const handleClearManual = () => {
    triggerHaptic('light');
    setManualPlatesPerSide([]);
  };

  const handleApply = () => {
    triggerHaptic('success');
    onApplyWeight?.(activeTotalWeight, barWeight);
    onClose();
  };

  return (
    <div
      className="celestian-modal-backdrop fixed inset-0 z-[130] flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="plate-calculator-title"
        data-plate-calculator-modal="true"
        className="celestian-modal-panel w-full max-w-md bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          aria-hidden="true"
          className="mx-auto mt-2 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden"
        />

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-4 py-2 sm:py-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#4F46E5]/12 text-[#4F46E5] dark:bg-[#4F46E5]/20 dark:text-[#818CF8] border border-[#4F46E5]/20">
              <AppIcon name="dumbbell" className="h-4 w-4" />
            </span>
            <h2 id="plate-calculator-title" className="text-sm font-bold text-[var(--text)] truncate">
              Discos en barra
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar calculadora"
            className={`${CLEAN_FOCUS} flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text-soft)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] active:scale-95 transition cursor-pointer`}
          >
            <AppIcon name="x" className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 px-4 py-2.5 sm:py-3 space-y-2.5 sm:space-y-3 overflow-y-auto overscroll-contain">
          {/* Tabs — sober tinted active state so only primary CTA wears solid fill */}
          <div
            role="tablist"
            aria-label="Modo de cálculo"
            className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--surface-muted)] p-1 border border-[var(--border)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'calc'}
              onClick={() => setActiveTab('calc')}
              className={`${CLEAN_FOCUS} min-h-10 px-2 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                activeTab === 'calc'
                  ? 'bg-indigo-500/15 text-[#3730A3] dark:text-indigo-200 border-indigo-500/40 shadow-2xs'
                  : 'border-transparent text-[var(--text-soft)] hover:text-[var(--text)]'
              }`}
            >
              Por peso
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'manual'}
              onClick={() => setActiveTab('manual')}
              className={`${CLEAN_FOCUS} min-h-10 px-2 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                activeTab === 'manual'
                  ? 'bg-indigo-500/15 text-[#3730A3] dark:text-indigo-200 border-indigo-500/40 shadow-2xs'
                  : 'border-transparent text-[var(--text-soft)] hover:text-[var(--text)]'
              }`}
            >
              Manual
            </button>
          </div>

          {/* 1-tap Bar Selector Chips — balanced 3-col grid with safe truncation */}
          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold text-[var(--text-soft)]">
              Barra
            </span>
            <div
              className="grid grid-cols-3 gap-2"
              role="group"
              aria-label="Peso de la barra"
              data-plate-bar-grid="true"
            >
              {BAR_WEIGHT_PRESETS.map((preset) => {
                const isSelected = Math.abs(barWeight - preset.weight) < 0.001;
                return (
                  <button
                    key={preset.weight}
                    type="button"
                    aria-pressed={isSelected}
                    data-plate-bar-chip="standard"
                    onClick={() => handleSelectBar(preset.weight)}
                    className={`${CLEAN_FOCUS} relative min-w-0 overflow-hidden min-h-11 rounded-xl border px-2 py-1.5 text-center transition-colors cursor-pointer flex flex-col items-center justify-center ${
                      isSelected
                        ? 'border-indigo-500/45 bg-indigo-500/15 text-[#3730A3] dark:text-indigo-200 shadow-2xs'
                        : 'border-[var(--border)] bg-[var(--card-subtle)] text-[var(--text)] hover:border-indigo-500/40'
                    }`}
                  >
                    <span className="block w-full truncate text-xs font-bold tabular-nums leading-tight">
                      {preset.label}
                    </span>
                    <span
                      title={preset.subtitle}
                      className={`block w-full truncate text-[10px] font-medium leading-tight mt-0.5 ${
                        isSelected ? 'text-[#4F46E5] dark:text-indigo-300' : 'text-[var(--text-soft)]'
                      }`}
                    >
                      {preset.subtitle}
                    </span>
                  </button>
                );
              })}

              {customBars.map((bar) => {
                const isSelected = Math.abs(barWeight - bar.weightKg) < 0.001;
                return (
                  <div
                    key={bar.id}
                    data-plate-custom-bar-chip={bar.id}
                    className={`relative min-w-0 overflow-hidden flex min-h-11 rounded-xl border transition-colors ${
                      isSelected
                        ? 'border-indigo-500/45 bg-indigo-500/15 text-[#3730A3] dark:text-indigo-200 shadow-2xs'
                        : 'border-[var(--border)] bg-[var(--card-subtle)] text-[var(--text)] hover:border-indigo-500/40'
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectBar(bar.weightKg)}
                      className={`${CLEAN_FOCUS} flex min-w-0 w-full flex-col items-center justify-center rounded-xl px-2 py-1.5 text-center cursor-pointer`}
                    >
                      <span
                        className={`block w-full truncate text-xs font-bold tabular-nums leading-tight ${
                          onDeleteCustomBar ? 'px-4' : ''
                        }`}
                      >
                        {formatBarWeightKg(bar.weightKg)}
                      </span>
                      <span
                        title={bar.label}
                        data-plate-custom-bar-label="true"
                        className={`block w-full truncate text-[10px] font-medium leading-tight mt-0.5 ${
                          isSelected ? 'text-[#4F46E5] dark:text-indigo-300' : 'text-[var(--text-soft)]'
                        }`}
                      >
                        {bar.label}
                      </span>
                    </button>
                    {onDeleteCustomBar && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          onDeleteCustomBar(bar.id);
                        }}
                        aria-label={`Quitar barra ${formatBarWeightKg(bar.weightKg)} ${bar.label}`}
                        title="Quitar barra personalizada"
                        className={`${CLEAN_FOCUS} absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer`}
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}

              {hasTransientCustomBar && (
                <button
                  type="button"
                  aria-pressed={true}
                  data-plate-transient-bar-chip="true"
                  onClick={() => handleSelectBar(barWeight)}
                  className={`${CLEAN_FOCUS} relative min-w-0 overflow-hidden min-h-11 rounded-xl border border-indigo-500/45 bg-indigo-500/15 px-2 py-1.5 text-center text-[#3730A3] dark:text-indigo-200 shadow-2xs flex flex-col items-center justify-center cursor-pointer`}
                >
                  <span className="block w-full truncate text-xs font-bold tabular-nums leading-tight">
                    {formatBarWeightKg(barWeight)}
                  </span>
                  <span title="Actual" className="block w-full truncate text-[10px] font-medium leading-tight mt-0.5 text-[#4F46E5] dark:text-indigo-300">
                    Actual
                  </span>
                </button>
              )}

              <button
                type="button"
                aria-expanded={isCustomBarOpen}
                data-plate-custom-bar-toggle="true"
                onClick={() => {
                  triggerHaptic('light');
                  setIsCustomBarOpen((prev) => !prev);
                  setCustomBarError(null);
                }}
                className={`${CLEAN_FOCUS} relative min-w-0 overflow-hidden min-h-11 rounded-xl border border-dashed px-2 py-1.5 text-center transition-colors cursor-pointer flex flex-col items-center justify-center ${
                  isCustomBarOpen
                    ? 'border-indigo-500/60 bg-indigo-500/12 text-[#3730A3] dark:text-indigo-200'
                    : 'border-[var(--border-strong)] bg-[var(--card-subtle)] text-[var(--text-soft)] hover:border-indigo-500/45 hover:text-[var(--text)]'
                }`}
              >
                <span className="inline-flex max-w-full items-center justify-center gap-0.5 text-xs font-bold leading-tight truncate">
                  <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Otra</span>
                </span>
                <span title="Propia" className="block w-full truncate text-[10px] font-medium leading-tight mt-0.5 opacity-80">
                  Propia
                </span>
              </button>
            </div>

            {isCustomBarOpen && (
              <div
                data-plate-custom-bar-panel="true"
                className="rounded-xl border border-indigo-500/35 bg-[var(--card-subtle)] p-2 space-y-1.5"
              >
                <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.35fr)] gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={customBarWeightInput}
                    onChange={(e) => {
                      setCustomBarWeightInput(e.target.value);
                      if (customBarError) setCustomBarError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveCustomBar();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setIsCustomBarOpen(false);
                      }
                    }}
                    placeholder="Peso kg (ej: 7,5)"
                    aria-label="Peso de barra personalizada en kg"
                    autoFocus
                    className="celestian-clean-field min-h-9 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-xs font-bold tabular-nums text-[var(--text)]"
                  />
                  <input
                    type="text"
                    maxLength={32}
                    value={customBarLabelInput}
                    onChange={(e) => setCustomBarLabelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveCustomBar();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setIsCustomBarOpen(false);
                      }
                    }}
                    placeholder="Nombre opcional (ej: Casa)"
                    aria-label="Nombre de barra personalizada"
                    className="celestian-clean-field min-h-9 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 text-xs font-semibold text-[var(--text)]"
                  />
                </div>
                {customBarError && (
                  <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-300">
                    {customBarError}
                  </p>
                )}
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomBarOpen(false);
                      setCustomBarError(null);
                    }}
                    className={`${CLEAN_FOCUS} min-h-9 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-semibold text-[var(--text-soft)] hover:text-[var(--text)] cursor-pointer`}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveCustomBar}
                    data-plate-custom-bar-save="true"
                    className={`${CLEAN_FOCUS} min-h-9 rounded-lg border border-indigo-500/45 bg-indigo-500/15 px-3 text-xs font-bold text-[#3730A3] dark:text-indigo-200 hover:bg-indigo-500/25 cursor-pointer`}
                  >
                    Usar barra
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Gym Plate Inventory (collapsed by default to avoid clutter in Manual) */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card-subtle)]/70">
            <button
              type="button"
              aria-expanded={isInventoryOpen}
              data-gym-plate-inventory-toggle="true"
              onClick={() => setIsInventoryOpen((prev) => !prev)}
              className={`${CLEAN_FOCUS} flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs cursor-pointer rounded-xl hover:bg-[var(--surface-muted)]/60 transition-colors`}
            >
              <span className="min-w-0 truncate">
                <span className="font-semibold text-[var(--text)]">Discos de tu gym</span>
                <Middot />
                <span className="font-semibold tabular-nums text-[var(--text-soft)]">
                  {effectivePlates.length}/{PLATE_SPECS.length} activos
                </span>
                {disabledLabels.length > 0 && (
                  <span className="ml-1.5 text-[11px] font-medium tabular-nums text-[var(--text-faint)]">
                    (sin {disabledLabels.join(', ')})
                  </span>
                )}
              </span>
              <AppIcon
                name="chevronDown"
                className={`h-4 w-4 shrink-0 text-[var(--text-soft)] transition-transform ${isInventoryOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {isInventoryOpen && (
              <div className="px-2.5 pb-2.5 pt-1 border-t border-[var(--border)]/70">
                <div
                  className="grid grid-cols-7 gap-1"
                  role="group"
                  aria-label="Discos disponibles en tu gimnasio"
                  data-gym-plate-inventory="true"
                >
                  {PLATE_SPECS.map((spec) => {
                    const isEnabled = effectivePlates.some((kg) => Math.abs(kg - spec.kg) < 0.001);
                    const isLastRemaining = isEnabled && effectivePlates.length <= 1;
                    return (
                      <button
                        key={spec.kg}
                        type="button"
                        aria-pressed={isEnabled}
                        aria-label={`Disco de ${spec.label} kg${isEnabled ? ' activo' : ' desactivado'}`}
                        title={isLastRemaining ? 'Debe quedar al menos un disco activo' : `Activar o desactivar disco de ${spec.label} kg`}
                        onClick={() => handleToggleGymPlate(spec.kg)}
                        className={`${CLEAN_FOCUS} min-h-11 rounded-lg border px-0.5 text-[11px] tabular-nums font-bold transition-colors cursor-pointer flex flex-col items-center justify-center gap-1 ${
                          isEnabled
                            ? 'border-indigo-500/45 bg-indigo-500/12 text-[var(--text)] dark:bg-indigo-500/18'
                            : 'border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-faint)] opacity-55 hover:opacity-80'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${isEnabled ? spec.dotClass : 'bg-slate-400/60'}`}
                        />
                        <span className={isEnabled ? '' : 'line-through'}>{spec.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Tab 1: By Target Weight */}
          {activeTab === 'calc' && (
            <div className="space-y-2 sm:space-y-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="plate-calc-weight-input" className="text-[11px] font-semibold text-[var(--text-soft)]">
                    Peso objetivo (kg)
                  </label>
                  <input
                    id="plate-calc-weight-input"
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    min={0}
                    value={totalWeight}
                    onChange={(e) => setTotalWeight(Math.max(0, Number(e.target.value) || 0))}
                    className="celestian-clean-field min-h-11 w-28 px-2.5 text-lg tabular-nums font-extrabold text-center rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {[-5, -2.5, +2.5, +5, +10].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setTotalWeight((prev) => Math.max(0, Math.round((prev + delta) * 100) / 100));
                      }}
                      className={`${CLEAN_FOCUS} min-h-10 px-1 text-xs tabular-nums font-bold rounded-lg border border-[var(--border)] bg-[var(--card-subtle)] hover:bg-[var(--surface-muted)] text-[var(--text)] cursor-pointer transition-colors`}
                    >
                      {delta > 0 ? `+${delta}` : delta}
                    </button>
                  ))}
                </div>
              </div>

              <BarbellSleeveDiagram platesKg={result.expandedPlates} barWeight={barWeight} />

              {/* Compact Summary */}
              <div className="p-2.5 sm:p-3 rounded-xl bg-[var(--card-subtle)] border border-[var(--border)] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold tabular-nums text-[var(--text)]">
                    <span className="text-[#4F46E5] dark:text-[#818CF8]">
                      {formatPlateWeight(result.perSideKg)} kg / lado
                    </span>
                    <Middot />
                    <span className="text-[var(--text-soft)] font-semibold">
                      {formatPlateWeight(result.platesTotalKg)} kg en discos
                    </span>
                  </span>
                </div>

                {result.barTooHeavy ? (
                  <p className="text-xs text-amber-700 dark:text-amber-300 font-medium">
                    El peso objetivo es menor a la barra ({formatPlateWeight(barWeight)} kg).
                  </p>
                ) : result.plates.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5" data-plate-breakdown-chips="true">
                    {result.plates.map((p) => (
                      <span
                        key={p.kg}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-xs tabular-nums font-bold text-[var(--text)]"
                      >
                        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${p.dotClass}`} />
                        <span>{p.count > 1 ? `${p.count}×` : ''}{formatPlateWeight(p.kg)} kg</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--text-soft)]">
                    {barWeight > 0
                      ? `Solo barra (${formatPlateWeight(barWeight)} kg). No requiere discos adicionales.`
                      : 'Sin carga (0 kg).'}
                  </p>
                )}

                {result.remainder > 0 && (
                  <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300 font-medium">
                    <AppIcon name="alertCircle" className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Faltan {formatPlateWeight(result.remainder)} kg/lado no cubribles con los discos activos.
                    </span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Tab 2: Manual Plate Tapping — Total ALWAYS equals barWeight + 2 * sum(platesPerSide) */}
          {activeTab === 'manual' && (
            <div className="space-y-2.5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-semibold text-[var(--text-soft)]">
                    Agregar por lado
                  </span>
                  {manualPlatesPerSide.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearManual}
                      className={`${CLEAN_FOCUS} min-h-8 px-2.5 rounded-lg text-xs font-semibold text-[var(--text-soft)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] cursor-pointer transition-colors`}
                    >
                      Limpiar
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {enabledSpecs.map((spec) => (
                    <button
                      key={spec.kg}
                      type="button"
                      onClick={() => handleAddPlateManual(spec.kg)}
                      className={`${CLEAN_FOCUS} min-h-11 px-2 py-1.5 rounded-xl text-xs tabular-nums font-bold border border-[var(--border)] bg-[var(--card-subtle)] hover:border-indigo-500/45 hover:bg-[var(--surface-muted)] text-[var(--text)] transition-all active:scale-95 cursor-pointer flex items-center justify-center gap-1.5`}
                    >
                      <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${spec.dotClass}`} />
                      <span>+{spec.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <BarbellSleeveDiagram platesKg={manualPlatesPerSide} barWeight={barWeight} />

              <div className="p-3 rounded-xl bg-[var(--card-subtle)] border border-[var(--border)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold tabular-nums text-[var(--text)]" data-manual-total-summary="true">
                    <span className="text-[#4F46E5] dark:text-[#818CF8]">
                      {formatPlateWeight(manualSideSum)} kg / lado
                    </span>
                    <Middot />
                    <span className="text-[var(--text-soft)] font-semibold">
                      Total {formatPlateWeight(manualTotalWeight)} kg
                    </span>
                  </span>
                </div>

                {manualPlatesPerSide.length === 0 ? (
                  <p className="text-xs text-[var(--text-soft)]">
                    Tocá los discos arriba para cargar cada lado.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {manualPlatesPerSide.map((kg, idx) => {
                      const spec = getPlateSpec(kg);
                      return (
                        <button
                          key={`${kg}-${idx}`}
                          type="button"
                          onClick={() => handleRemovePlateManual(idx)}
                          title="Quitar este disco"
                          className={`${CLEAN_FOCUS} min-h-9 px-2.5 py-1 rounded-lg text-xs tabular-nums font-bold bg-[var(--card)] border border-[var(--border)] text-[var(--text)] hover:border-rose-500/60 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer flex items-center gap-1.5`}
                        >
                          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${spec.dotClass}`} />
                          <span>{formatPlateWeight(kg)} kg</span>
                          <AppIcon name="x" className="h-3 w-3 text-[var(--text-faint)]" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer — ONLY primary CTA uses solid Celestian indigo fill */}
        <div className="flex shrink-0 items-center justify-end gap-2 px-4 py-2.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:py-3 border-t border-[var(--border)] bg-[var(--card-subtle)]">
          <button
            type="button"
            onClick={onClose}
            className={`${CLEAN_FOCUS} min-h-11 px-4 text-xs font-bold rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--text-soft)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)] cursor-pointer`}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleApply}
            data-plate-apply-cta="true"
            className={`${CLEAN_FOCUS} min-h-11 px-5 text-xs font-bold rounded-xl bg-[#4F46E5] hover:bg-[#4338CA] text-white shadow-xs cursor-pointer transition-all active:scale-[0.98]`}
          >
            Aplicar {formatPlateWeight(activeTotalWeight)} kg
          </button>
        </div>
      </div>
    </div>
  );
};
