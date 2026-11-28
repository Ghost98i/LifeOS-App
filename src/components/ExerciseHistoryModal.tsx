import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import type { GymSession } from '../types';
import { getExerciseHistory } from '../lib/gymMetrics';
import { AppIcon } from './AppIcon';
import { fmtDate } from '../lib/storage';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { CELESTIAN_CHART_STROKE } from './BodyWeightHistoryChart';

interface ExerciseHistoryModalProps {
  exerciseId?: string;
  exerciseName: string;
  sessions: GymSession[];
  onClose: () => void;
}

export interface ExerciseTrendChartDatum {
  pointKey: string;
  date: string;
  dateLabel: string;
  e1rm: number;
  maxWeight: number;
}

/**
 * Formats exercise trend points with unified DD-mes. dates and deduplicates
 * same-day sessions (keeping the peak e1RM and peak weight per date) so X-axis
 * labels never collide. If all sessions fall on one single date, disambiguates
 * them cleanly as #1, #2, etc.
 */
export function buildExerciseTrendChartData(
  chartPoints: ReturnType<typeof getExerciseHistory>['chartPoints']
): ExerciseTrendChartDatum[] {
  if (!chartPoints || chartPoints.length === 0) return [];
  const distinctDates = new Set(chartPoints.map((p) => p.date));

  if (distinctDates.size >= 2) {
    const byDate = new Map<string, ExerciseTrendChartDatum>();
    for (const point of chartPoints) {
      const existing = byDate.get(point.date);
      if (!existing) {
        byDate.set(point.date, {
          pointKey: point.date,
          date: point.date,
          dateLabel: fmtDate(point.date) || point.shortDate,
          e1rm: point.e1rm,
          maxWeight: point.maxWeight,
        });
      } else {
        existing.e1rm = Math.max(existing.e1rm, point.e1rm);
        existing.maxWeight = Math.max(existing.maxWeight, point.maxWeight);
      }
    }
    return [...byDate.values()];
  }

  return chartPoints.map((point, idx) => {
    const baseDate = fmtDate(point.date) || point.shortDate;
    return {
      pointKey: `${point.sessionId}-${idx}`,
      date: point.date,
      dateLabel: chartPoints.length > 1 ? `${baseDate} #${idx + 1}` : baseDate,
      e1rm: point.e1rm,
      maxWeight: point.maxWeight,
    };
  });
}

const CHART_MARGIN = { top: 8, right: 10, left: -18, bottom: 0 };
const E1RM_DOT = { r: 3, fill: CELESTIAN_CHART_STROKE, stroke: 'var(--card)', strokeWidth: 2 };
const E1RM_ACTIVE_DOT = { r: 4.5, fill: CELESTIAN_CHART_STROKE, stroke: 'var(--card)', strokeWidth: 2 };

interface ExerciseTrendTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: ExerciseTrendChartDatum }>;
}

export const ExerciseTrendTooltip: React.FC<ExerciseTrendTooltipProps> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const datum = payload[0]?.payload;
  if (!datum) return null;

  return (
    <div
      data-exercise-trend-tooltip
      className="z-50 w-max rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 shadow-xl space-y-0.5"
    >
      <p className="text-xs font-semibold text-[var(--text-soft)]">
        {datum.dateLabel}
      </p>
      <p className="flex items-baseline gap-1.5 tabular-nums">
        {datum.e1rm > 0 && (
          <span className="text-sm font-extrabold text-[#4F46E5] dark:text-[#A5A0FF]">
            ~{datum.e1rm} kg
          </span>
        )}
        {datum.maxWeight > 0 && (
          <span className={datum.e1rm > 0 ? 'text-xs font-medium text-[var(--text-faint)]' : 'text-sm font-extrabold text-[#4F46E5] dark:text-[#A5A0FF]'}>
            {datum.e1rm > 0 ? `· Máx. ${datum.maxWeight} kg` : `${datum.maxWeight} kg`}
          </span>
        )}
      </p>
    </div>
  );
};

const ExerciseTrendChart: React.FC<{
  data: ExerciseTrendChartDatum[];
}> = React.memo(({ data }) => {
  const tickByKey = useMemo(
    () => new Map(data.map((d) => [d.pointKey, d.dateLabel])),
    [data]
  );

  const { yMin, yMax } = useMemo(() => {
    const vals = data.flatMap((d) => [d.e1rm, d.maxWeight]).filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return { yMin: 0, yMax: 100 };
    return {
      yMin: Math.max(0, Math.floor(Math.min(...vals) - 5)),
      yMax: Math.ceil(Math.max(...vals) + 5),
    };
  }, [data]);

  return (
    <div className="rounded-2xl border border-[var(--border)]/60 bg-[var(--surface-muted)] p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
          Tendencia de fuerza
        </span>
        <div className="flex items-center gap-3 text-[10px] font-semibold">
          <span className="flex items-center gap-1.5 text-[#4F46E5] dark:text-[#A5A0FF]">
            <span className="h-2 w-2 rounded-full bg-[#4F46E5]" />
            e1RM
          </span>
          <span className="flex items-center gap-1.5 text-[var(--text-faint)]">
            <span className="h-0.5 w-3 border-t border-dashed border-[var(--text-faint)]" />
            Peso máx.
          </span>
        </div>
      </div>

      <div
        data-exercise-trend-chart
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        className="celestian-chart-surface h-36 w-full rounded-xl outline-none"
      >
        <ResponsiveContainer width="100%" height="100%" debounce={60}>
          <ComposedChart data={data} margin={CHART_MARGIN}>
            <defs>
              <linearGradient id="colorExerciseTrend" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0.22} />
                <stop offset="95%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.45} vertical={false} />
            <XAxis
              dataKey="pointKey"
              interval="preserveStartEnd"
              minTickGap={28}
              padding={{ left: 8, right: 8 }}
              tickFormatter={(key) => tickByKey.get(String(key)) || ''}
              tick={{ fill: 'var(--text-faint)', fontSize: 10 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              domain={[yMin, yMax]}
              tick={{ fill: 'var(--text-faint)', fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => `${v} kg`}
            />
            <Tooltip
              isAnimationActive={false}
              content={<ExerciseTrendTooltip />}
            />
            <Area
              type="monotone"
              dataKey="e1rm"
              stroke={CELESTIAN_CHART_STROKE}
              strokeWidth={2.5}
              fillOpacity={1}
              fill="url(#colorExerciseTrend)"
              dot={E1RM_DOT}
              activeDot={E1RM_ACTIVE_DOT}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="maxWeight"
              stroke="var(--text-faint)"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
});
ExerciseTrendChart.displayName = 'ExerciseTrendChart';

export const ExerciseHistoryModal: React.FC<ExerciseHistoryModalProps> = React.memo(({
  exerciseId,
  exerciseName,
  sessions,
  onClose,
}) => {
  const dialogRef = React.useRef<HTMLDivElement>(null);
  useDialogFocus(true, dialogRef, onClose);

  const history = useMemo(
    () => getExerciseHistory(sessions, { exerciseId, exerciseName }),
    [sessions, exerciseId, exerciseName]
  );

  const trendData = useMemo(
    () => buildExerciseTrendChartData(history.chartPoints),
    [history.chartPoints]
  );

  const hasChartData = trendData.length >= 2;

  return (
    <div
      className="fixed inset-0 z-[130] flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/65 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="exercise-history-title"
        className="flex w-full max-w-lg max-h-[90dvh] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div aria-hidden="true" className="mx-auto mt-2.5 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden" />

        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border)] px-4 py-3.5 sm:px-6 sm:pt-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="exercise-history-title" className="min-w-0 break-words text-lg sm:text-xl font-black text-[var(--text)] tracking-tight">
                {history.exerciseName}
              </h2>
              {history.muscleGroup && (
                <span className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-soft)]">
                  {history.muscleGroup}
                </span>
              )}
              {history.equipment && (
                <span className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-soft)] capitalize">
                  {history.equipment}
                </span>
              )}
            </div>
            <p className="text-xs text-[var(--text-faint)] mt-1">
              {history.sessions.length} {history.sessions.length === 1 ? 'sesión registrada' : 'sesiones registradas'} con este ejercicio
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card-subtle)] text-[var(--text-soft)] hover:border-[#4F46E5] hover:text-[#4F46E5] dark:hover:text-[#A5A0FF] active:scale-95 transition cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60"
            title="Cerrar"
          >
            <AppIcon name="x" className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain space-y-4 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6">
          {/* 4 Sober PR Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-exercise-modal-kpis>
            <div className="rounded-xl border border-[var(--border)]/60 bg-[var(--surface-muted)] p-2.5">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Peso máx.
              </span>
              <strong className="mt-0.5 block text-base font-extrabold text-[var(--text)] tabular-nums">
                {history.prs.maxWeight ? `${history.prs.maxWeight.value} kg` : '—'}
              </strong>
              {history.prs.maxWeight?.reps ? (
                <span className="mt-0.5 block text-[10px] text-[var(--text-faint)] tabular-nums">
                  × {history.prs.maxWeight.reps} reps
                </span>
              ) : null}
            </div>

            <div className="rounded-xl border border-[var(--border)]/60 bg-[var(--surface-muted)] p-2.5">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                1RM estimado
              </span>
              <strong className="mt-0.5 block text-base font-extrabold text-[var(--text)] tabular-nums">
                {history.prs.maxE1RM ? `~${history.prs.maxE1RM.value} kg` : '—'}
              </strong>
              {history.prs.maxE1RM?.weight ? (
                <span className="mt-0.5 block text-[10px] text-[var(--text-faint)] tabular-nums">
                  {history.prs.maxE1RM.weight} kg × {history.prs.maxE1RM.reps}
                </span>
              ) : null}
            </div>

            <div className="rounded-xl border border-[var(--border)]/60 bg-[var(--surface-muted)] p-2.5">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Máx. reps
              </span>
              <strong className="mt-0.5 block text-base font-extrabold text-[var(--text)] tabular-nums">
                {history.prs.maxReps ? `${history.prs.maxReps.value} reps` : '—'}
              </strong>
              {history.prs.maxReps?.weight ? (
                <span className="mt-0.5 block text-[10px] text-[var(--text-faint)] tabular-nums">
                  con {history.prs.maxReps.weight} kg
                </span>
              ) : null}
            </div>

            <div className="rounded-xl border border-[var(--border)]/60 bg-[var(--surface-muted)] p-2.5">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)]">
                Volumen máx.
              </span>
              <strong className="mt-0.5 block text-base font-extrabold text-[var(--text)] tabular-nums">
                {history.prs.maxVolume ? `${history.prs.maxVolume.value.toLocaleString('es-UY')} kg` : '—'}
              </strong>
              <span className="mt-0.5 block text-[10px] text-[var(--text-faint)]">en 1 sesión</span>
            </div>
          </div>

          {/* Trend Chart (rendered when at least 2 points exist) */}
          {hasChartData && <ExerciseTrendChart data={trendData} />}

          {/* Recent 5 Sessions List */}
          <div className="space-y-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block">
              Últimas {history.recent5.length} sesiones
            </span>

            {history.recent5.length === 0 ? (
              <p className="text-xs text-[var(--text-faint)] text-center py-4">
                Sin entrenamientos previos registrados para este ejercicio.
              </p>
            ) : (
              <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)]/60 bg-[var(--surface-muted)] overflow-hidden">
                {history.recent5.map((sess) => (
                  <div key={sess.sessionId} className="p-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0 flex-1 space-y-1">
                      <span className="font-bold text-[var(--text)] tabular-nums block">
                        {fmtDate(sess.date)}
                      </span>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--text-soft)] tabular-nums">
                        {sess.sets.map((s, idx) => (
                          <React.Fragment key={s.id || `${sess.sessionId}-set-${idx}`}>
                            {idx > 0 && (
                              <span aria-hidden="true" className="text-[var(--text-faint)]">·</span>
                            )}
                            <span className="whitespace-nowrap">{`${s.weight} kg × ${s.reps}`}</span>
                          </React.Fragment>
                        ))}
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular-nums space-y-0.5">
                      <strong className="block text-xs font-semibold text-[var(--text)]">
                        {sess.volume.toLocaleString('es-UY')} kg
                      </strong>
                      {sess.e1rm > 0 && (
                        <span className="text-[11px] text-[#4F46E5] dark:text-[#A5A0FF] font-semibold block">
                          ~{sess.e1rm} kg 1RM
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
ExerciseHistoryModal.displayName = 'ExerciseHistoryModal';
