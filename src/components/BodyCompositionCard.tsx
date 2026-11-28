import React, { useMemo, useState } from 'react';
import type { LifeOSState } from '../types';
import {
  applyBodyMeasurementSnapshot,
  parseBodyMeasurementInput,
  resolveBodyCompositionSnapshot,
  resolveNeighborMeasurementDate,
} from '../lib/bodyComposition';
import { triggerHaptic } from '../lib/haptics';
import { fmtDate, todayISO } from '../lib/storage';
import { AppIcon } from './AppIcon';
import { ContextualHelp } from './ContextualHelp';
import { PrivacyAmount, PrivacyInput, usePrivacyMode } from './PrivacyAmount';

interface BodyCompositionCardProps {
  state: LifeOSState;
  onUpdateState: (updater: (draft: LifeOSState) => void) => boolean | void;
  selectedDate?: string | null;
  onSelectDate?: (date: string | null) => void;
  children?: React.ReactNode;
}

const FOCUS_INDIGO =
  'outline-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-indigo-400/70';

const FIELD_INDIGO =
  'w-full rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[#4F46E5] dark:focus:border-[#818CF8] focus-visible:ring-2 focus-visible:ring-indigo-400/35 transition-colors motion-reduce:transition-none';

export const BodyCompositionCard: React.FC<BodyCompositionCardProps> = React.memo(({
  state,
  onUpdateState,
  selectedDate,
  onSelectDate,
  children,
}) => {
  const privacy = usePrivacyMode();
  const [showForm, setShowForm] = useState(false);
  const [date, setDate] = useState(todayISO());
  const [weight, setWeight] = useState('');
  const [waist, setWaist] = useState('');
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [internalSelectedDate, setInternalSelectedDate] = useState<string | null>(null);

  const isControlled = selectedDate !== undefined;
  const activeSelectedDate = isControlled ? selectedDate : internalSelectedDate;

  const commitSelectedDate = (nextDate: string | null) => {
    if (isControlled) {
      onSelectDate?.(nextDate);
    } else {
      setInternalSelectedDate(nextDate);
      onSelectDate?.(nextDate);
    }
  };

  const snapshot = useMemo(
    () => resolveBodyCompositionSnapshot(state, activeSelectedDate),
    [state, activeSelectedDate]
  );

  const existingForFormDate = useMemo(() => {
    const matchedWeight = (state.gym.weight || []).find((item) => item.date === date) || null;
    const matchedWaist = (state.gym.measurements || []).find((item) => item.date === date) || null;
    return { weight: matchedWeight, waist: matchedWaist };
  }, [state.gym.weight, state.gym.measurements, date]);

  const handleStep = (direction: 'prev' | 'next') => {
    const nextDate = resolveNeighborMeasurementDate(
      snapshot.timeline,
      snapshot.selectedDate,
      direction
    );
    if (nextDate === undefined) return;
    triggerHaptic('light');
    commitSelectedDate(nextDate);
  };

  const handleReturnToCurrent = () => {
    if (!snapshot.isHistorical) return;
    triggerHaptic('light');
    commitSelectedDate(null);
  };

  const handleNavigatorKeyDown = (event: React.KeyboardEvent) => {
    if (snapshot.timeline.length < 2) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      handleStep('prev');
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      handleStep('next');
    } else if (event.key === 'Escape' && snapshot.isHistorical) {
      event.preventDefault();
      handleReturnToCurrent();
    } else if (event.key === 'Home' && snapshot.timeline.length > 1) {
      const firstDate = snapshot.timeline[0].date;
      if (snapshot.selectedDate !== firstDate) {
        event.preventDefault();
        triggerHaptic('light');
        commitSelectedDate(firstDate);
      }
    } else if (event.key === 'End' && snapshot.isHistorical) {
      event.preventDefault();
      handleReturnToCurrent();
    }
  };

  const saveSnapshot = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseBodyMeasurementInput({
      date,
      weightInput: weight,
      waistInput: waist,
    });
    if (!parsed.valid) {
      setSaveError(parsed.error || 'Revisá los valores ingresados.');
      triggerHaptic('warning');
      return;
    }

    const result = onUpdateState((draft) => {
      applyBodyMeasurementSnapshot(draft, parsed);
    });
    if (result === false) {
      setSaveError('No se guardó la medición. Revisá el almacenamiento e intentá de nuevo.');
      triggerHaptic('warning');
      return;
    }
    setSaveError(null);
    setWeight('');
    setWaist('');
    setSaved(true);
    setShowForm(false);
    commitSelectedDate(null);
    triggerHaptic('success');
    window.setTimeout(() => setSaved(false), 2000);
  };

  const missing = [
    !state.profile.bodyCompositionSex && 'sexo corporal en Configuración',
    (!state.profile.height || state.profile.height < 100) && 'altura',
    !snapshot.latestWeight && 'peso',
    !snapshot.latestWaist && 'cintura',
  ].filter(Boolean) as string[];

  const showHistoryBar = !privacy && snapshot.timeline.length >= 2;

  return (
    <section
      data-gym-body-composition
      data-body-composition-mode={snapshot.isHistorical ? 'historical' : 'current'}
      data-selected-date={snapshot.selectedDate ?? ''}
      className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5 shadow-[var(--card-shadow)] space-y-3.5 transition-colors motion-reduce:transition-none"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 basis-full items-center gap-2.5 sm:basis-auto">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-500/20 bg-indigo-50/90 text-[#4F46E5] dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-[#818CF8]">
            <AppIcon name="scale" className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <h2 className="text-sm font-bold text-[var(--text)]">Composición corporal</h2>
              <ContextualHelp label="Cómo se calcula la composición corporal">
                Usa tu altura, sexo y cintura para estimar grasa corporal (fórmula RFM), masa magra libre de grasa, FFMI (desarrollo muscular relativo a tu estatura) e IMC orientativo. Medí la cintura a la altura del ombligo en ayunas para comparar con consistencia.
              </ContextualHelp>
            </div>
            <div
              data-body-composition-summary
              className="flex min-h-[36px] sm:min-h-[18px] content-start flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--text-soft)] tabular-nums"
            >
              <PrivacyAmount>{snapshot.activeWeight ? `${snapshot.activeWeight.kg} kg` : 'Sin peso'}</PrivacyAmount>
              {snapshot.weightDelta !== null && snapshot.weightDelta !== 0 && (
                <span className="text-[10px] text-[var(--text-faint)]">
                  (
                  <PrivacyAmount>
                    {snapshot.weightDelta > 0 ? `+${snapshot.weightDelta}` : String(snapshot.weightDelta)} kg
                  </PrivacyAmount>
                  )
                </span>
              )}
              <span>·</span>
              <PrivacyAmount>
                {snapshot.activeWaist ? `${snapshot.activeWaist.waist} cm cintura` : 'Sin cintura'}
              </PrivacyAmount>
              {snapshot.waistDelta !== null && snapshot.waistDelta !== 0 && (
                <span className="text-[10px] text-[var(--text-faint)]">
                  (
                  <PrivacyAmount>
                    {snapshot.waistDelta > 0 ? `+${snapshot.waistDelta}` : String(snapshot.waistDelta)} cm
                  </PrivacyAmount>
                  )
                </span>
              )}
              {snapshot.imc != null && (
                <>
                  <span>·</span>
                  <span className="text-[var(--text-faint)]">
                    IMC <PrivacyAmount>{snapshot.imc.toFixed(1)}</PrivacyAmount> ({snapshot.imcCat.label})
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {saved && (
            <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400">
              <AppIcon name="check" className="h-3.5 w-3.5" />
              Guardado
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setSaveError(null);
              setShowForm((prev) => !prev);
            }}
            className={`min-h-11 shrink-0 rounded-xl px-3 text-xs font-bold text-[#4F46E5] hover:bg-indigo-50/80 dark:text-[#818CF8] dark:hover:bg-indigo-500/15 cursor-pointer transition-colors motion-reduce:transition-none ${FOCUS_INDIGO}`}
          >
            {showForm ? 'Cerrar' : '+ Registrar medición'}
          </button>
        </div>
      </div>

      {saveError && (
        <p role="alert" className="text-xs font-medium text-rose-700 dark:text-rose-300">
          {saveError}
        </p>
      )}

      {/* Expandable Measurement Form */}
      {showForm && (
        <form
          onSubmit={saveSnapshot}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 space-y-2.5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Fecha
              </span>
              <input
                type="date"
                max={todayISO()}
                value={date}
                onChange={(e) => {
                  setSaveError(null);
                  setDate(e.target.value || todayISO());
                }}
                className={FIELD_INDIGO}
              />
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Peso (kg)
              </span>
              <PrivacyInput
                type="number"
                min="30"
                max="400"
                step="0.1"
                inputMode="decimal"
                value={weight}
                onChange={(e) => {
                  setSaveError(null);
                  setWeight(e.target.value);
                }}
                placeholder={
                  existingForFormDate.weight
                    ? String(existingForFormDate.weight.kg)
                    : snapshot.latestWeight
                      ? String(snapshot.latestWeight.kg)
                      : '80.0'
                }
                className={`${FIELD_INDIGO} tabular-nums`}
              />
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Cintura (cm · opcional)
              </span>
              <PrivacyInput
                type="number"
                min="40"
                max="250"
                step="0.1"
                inputMode="decimal"
                value={waist}
                onChange={(e) => {
                  setSaveError(null);
                  setWaist(e.target.value);
                }}
                placeholder={
                  existingForFormDate.waist
                    ? String(existingForFormDate.waist.waist)
                    : snapshot.latestWaist
                      ? String(snapshot.latestWaist.waist)
                      : '85.0'
                }
                className={`${FIELD_INDIGO} tabular-nums`}
              />
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setSaveError(null);
                setShowForm(false);
              }}
              className={`min-h-10 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-soft)] hover:text-[var(--text)] cursor-pointer ${FOCUS_INDIGO}`}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className={`min-h-10 rounded-lg bg-[#4F46E5] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#4338CA] dark:hover:bg-[#6366F1] cursor-pointer transition-colors motion-reduce:transition-none ${FOCUS_INDIGO}`}
            >
              Guardar medición
            </button>
          </div>
        </form>
      )}

      {/* Persistent Time-Travel Bar (fixed single-row height -> CLS = 0) */}
      {showHistoryBar && (
        <div
          role="group"
          aria-label="Navegación por historial de composición corporal"
          onKeyDown={handleNavigatorKeyDown}
          className="flex h-11 sm:h-9 flex-nowrap items-center justify-between gap-1.5"
        >
          <div className="flex min-w-0 items-center gap-2 overflow-hidden">
            {snapshot.isHistorical && snapshot.selectedDate ? (
              <>
                <span
                  data-body-composition-viewing-chip
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-indigo-500/25 bg-indigo-50 px-2 py-1 text-[11px] font-semibold leading-none whitespace-nowrap text-[#4F46E5] dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                >
                  <AppIcon name="history" className="hidden sm:block h-3 w-3 shrink-0" />
                  <span>Viendo: {fmtDate(snapshot.selectedDate)}</span>
                </span>
                {snapshot.weightDiffToLatest !== null && (
                  <span
                    data-body-composition-vs-today
                    className="hidden sm:inline-flex truncate text-[11px] font-semibold tabular-nums text-[var(--text-soft)]"
                  >
                    {snapshot.weightDiffToLatest === 0
                      ? 'vs. hoy: 0.0 kg'
                      : `vs. hoy: ${snapshot.weightDiffToLatest > 0 ? '+' : ''}${snapshot.weightDiffToLatest.toFixed(1)} kg`}
                  </span>
                )}
              </>
            ) : (
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium text-[var(--text-faint)]">
                <AppIcon name="calendar" className="h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]" />
                <span className="truncate">
                  Última · {snapshot.latestWeight ? fmtDate(snapshot.latestWeight.date) : ''}
                </span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {snapshot.isHistorical && (
              <button
                type="button"
                data-body-composition-reset
                onClick={handleReturnToCurrent}
                className={`inline-flex h-11 sm:h-9 shrink-0 items-center gap-1 rounded-xl bg-[#4F46E5] px-2 sm:px-2.5 text-[11px] sm:text-xs font-semibold whitespace-nowrap text-white hover:bg-[#4338CA] dark:bg-[#4F46E5] dark:hover:bg-[#6366F1] cursor-pointer transition-colors motion-reduce:transition-none ${FOCUS_INDIGO}`}
              >
                <AppIcon name="rotateCcw" className="h-3.5 w-3.5 shrink-0" />
                <span>Volver al actual</span>
              </button>
            )}
            <button
              type="button"
              data-body-composition-prev
              onClick={() => handleStep('prev')}
              disabled={!snapshot.canStepPrev}
              aria-label="Medición anterior"
              title="Medición anterior"
              className={`inline-flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-soft)] hover:border-[#4F46E5]/50 hover:text-[#4F46E5] dark:hover:border-[#818CF8]/50 dark:hover:text-[#818CF8] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors motion-reduce:transition-none ${FOCUS_INDIGO}`}
            >
              <AppIcon name="chevronLeft" className="h-4 w-4" />
            </button>
            <button
              type="button"
              data-body-composition-next
              onClick={() => handleStep('next')}
              disabled={!snapshot.canStepNext}
              aria-label="Medición siguiente"
              title="Medición siguiente"
              className={`inline-flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-soft)] hover:border-[#4F46E5]/50 hover:text-[#4F46E5] dark:hover:border-[#818CF8]/50 dark:hover:text-[#818CF8] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors motion-reduce:transition-none ${FOCUS_INDIGO}`}
            >
              <AppIcon name="chevronRight" className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Metrics Summary */}
      {snapshot.estimate ? (
        <div className="space-y-2.5 pt-1">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-body-composition-kpis>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="rfm">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Grasa · RFM
              </span>
              <PrivacyAmount as="strong" className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                {`${snapshot.estimate.rfmPercent.toFixed(1)}%`}
              </PrivacyAmount>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Cintura / altura</span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="fatMass">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Masa Grasa
              </span>
              <PrivacyAmount as="strong" className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                {`${snapshot.estimate.fatMassKg.toFixed(1)} kg`}
              </PrivacyAmount>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Tejido adiposo est.</span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="leanMass">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Masa Magra
              </span>
              <PrivacyAmount as="strong" className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                {`${snapshot.estimate.leanMassKg.toFixed(1)} kg`}
              </PrivacyAmount>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">
                {`${(100 - snapshot.estimate.rfmPercent).toFixed(0)}% libre de grasa`}
              </span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="ffmi">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                FFMI
              </span>
              <PrivacyAmount as="strong" className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text)]">
                {snapshot.estimate.ffmi.toFixed(1)}
              </PrivacyAmount>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Masa magra / m²</span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-faint)]" data-body-composition-footnote>
            <span>
              Estimaciones orientativas (no mediciones clínicas)
              {snapshot.displayDate ? ` · ${fmtDate(snapshot.displayDate)}` : ''}
            </span>
          </div>
        </div>
      ) : snapshot.missingWaistForSelectedDate ? (
        <div className="space-y-2.5 pt-1" data-missing-waist-fallback="true">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-body-composition-kpis>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="rfm">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Grasa · RFM
              </span>
              <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text-faint)]">—</strong>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Sin cintura registrada</span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="fatMass">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Masa Grasa
              </span>
              <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text-faint)]">—</strong>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Sin cintura registrada</span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="leanMass">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Masa Magra
              </span>
              <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text-faint)]">—</strong>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Sin cintura registrada</span>
            </div>
            <div className="rounded-xl bg-[var(--surface-muted)] p-2.5 border border-[var(--border)]/60" data-kpi="ffmi">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                FFMI
              </span>
              <strong className="mt-0.5 block text-lg tabular-nums font-extrabold text-[var(--text-faint)]">—</strong>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">Sin cintura registrada</span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-faint)]" data-body-composition-footnote>
            <span>
              Estimaciones orientativas (no mediciones clínicas)
              {snapshot.displayDate ? ` · ${fmtDate(snapshot.displayDate)}` : ''}
            </span>
          </div>
        </div>
      ) : (
        <p className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs font-medium text-[var(--text-soft)]">
          {missing.length
            ? `Para calcular composición falta registrar: ${missing.join(', ')}.`
            : 'Revisá que la altura, el peso y la cintura sean válidos.'}
        </p>
      )}

      {children}
    </section>
  );
});
