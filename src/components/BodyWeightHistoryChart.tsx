import React, { useMemo, useRef } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { resolveNeighborMeasurementDate } from '../lib/bodyComposition';
import { triggerHaptic } from '../lib/haptics';
import { fmtDate } from '../lib/storage';
import { PrivacyAmount } from './PrivacyAmount';

export interface BodyWeightChartDatum {
  rawDate: string;
  dateLabel: string;
  kg: number;
  waist: number | null;
}

export interface BodyWeightHistoryChartProps {
  data: BodyWeightChartDatum[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  variationFromStart: number | null;
  darkMode?: boolean;
}

interface TooltipPayloadItem {
  value?: number;
  payload?: BodyWeightChartDatum;
}

export interface BodyWeightTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  selectedDate: string | null;
  latestDate: string | null;
}

export function formatWeightTooltipSummary(datum: Pick<BodyWeightChartDatum, 'dateLabel' | 'rawDate' | 'kg' | 'waist'>): string {
  const dateText = datum.dateLabel || fmtDate(datum.rawDate) || datum.rawDate;
  const parts = [dateText, `${datum.kg} kg`];
  if (datum.waist != null && Number.isFinite(datum.waist)) {
    parts.push(`${datum.waist} cm`);
  }
  return parts.join(' · ');
}

export const BodyWeightChartTooltip: React.FC<BodyWeightTooltipProps> = ({
  active,
  payload,
  selectedDate,
  latestDate,
}) => {
  if (!active || !payload || payload.length === 0) return null;
  const datum = payload[0]?.payload;
  if (!datum) return null;

  const isSelected = Boolean(selectedDate && datum.rawDate === selectedDate);
  const isLatest = Boolean(latestDate && datum.rawDate === latestDate);

  return (
    <div
      data-weight-chart-tooltip
      className="z-50 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs shadow-xl"
    >
      <p className="font-bold tabular-nums text-[var(--text)]">
        {formatWeightTooltipSummary(datum)}
      </p>
      <p className="mt-0.5 text-[10px] font-medium text-[#4F46E5] dark:text-[#818CF8]">
        {isSelected
          ? 'Seleccionada · Tocá de nuevo para volver al actual'
          : isLatest && !selectedDate
            ? 'Medición actual'
            : 'Tocá el punto para ver composición'}
      </p>
    </div>
  );
};

interface CustomDotProps {
  cx?: number;
  cy?: number;
  index?: number;
  payload?: BodyWeightChartDatum;
}

export const BodyWeightHistoryChart: React.FC<BodyWeightHistoryChartProps> = React.memo(({
  data,
  selectedDate,
  onSelectDate,
  variationFromStart,
  darkMode = false,
}) => {
  const lastHandledEventRef = useRef<Event | null>(null);

  const timeline = useMemo(
    () => data.map((d) => ({ date: d.rawDate, kg: d.kg, waist: d.waist })),
    [data]
  );

  const latestPoint = data.length > 0 ? data[data.length - 1] : null;
  const latestDate = latestPoint?.rawDate ?? null;

  const selectedPoint = useMemo(() => {
    if (!selectedDate || selectedDate === latestDate) return null;
    return data.find((d) => d.rawDate === selectedDate) ?? null;
  }, [data, selectedDate, latestDate]);

  const activeSelectedDate = selectedPoint?.rawDate ?? null;

  const { bwMin, bwMax } = useMemo(() => {
    const vals = data.map((d) => d.kg);
    if (vals.length === 0) return { bwMin: 50, bwMax: 100 };
    return {
      bwMin: Math.max(0, Math.floor(Math.min(...vals) - 2)),
      bwMax: Math.ceil(Math.max(...vals) + 2),
    };
  }, [data]);

  const diffToLatest = useMemo(() => {
    if (!selectedPoint || !latestPoint) return null;
    return +(latestPoint.kg - selectedPoint.kg).toFixed(1);
  }, [selectedPoint, latestPoint]);

  const accent = darkMode ? '#818CF8' : '#4F46E5';

  const handleTogglePoint = (rawDate: string | null | undefined) => {
    if (!rawDate) return;
    if (rawDate === latestDate) {
      if (activeSelectedDate !== null) {
        triggerHaptic('light');
        onSelectDate(null);
      }
      return;
    }
    if (rawDate === activeSelectedDate) {
      triggerHaptic('light');
      onSelectDate(null);
      return;
    }
    triggerHaptic('light');
    onSelectDate(rawDate);
  };

  const handleChartKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (timeline.length < 2) return;
    if (event.key === 'ArrowLeft') {
      const next = resolveNeighborMeasurementDate(timeline, activeSelectedDate, 'prev');
      if (next !== undefined) {
        event.preventDefault();
        triggerHaptic('light');
        onSelectDate(next);
      }
    } else if (event.key === 'ArrowRight') {
      const next = resolveNeighborMeasurementDate(timeline, activeSelectedDate, 'next');
      if (next !== undefined) {
        event.preventDefault();
        triggerHaptic('light');
        onSelectDate(next);
      }
    } else if (event.key === 'Escape' && activeSelectedDate !== null) {
      event.preventDefault();
      triggerHaptic('light');
      onSelectDate(null);
    } else if (event.key === 'Home' && timeline.length > 1) {
      const firstDate = timeline[0].date;
      if (activeSelectedDate !== firstDate) {
        event.preventDefault();
        triggerHaptic('light');
        onSelectDate(firstDate);
      }
    } else if (event.key === 'End' && activeSelectedDate !== null) {
      event.preventDefault();
      triggerHaptic('light');
      onSelectDate(null);
    }
  };

  const renderDot = (dotProps: CustomDotProps, isHoverDot: boolean): React.ReactElement<SVGElement> => {
    const { cx, cy, payload, index } = dotProps;
    const keyPrefix = isHoverDot ? 'active-dot' : 'dot';
    if (typeof cx !== 'number' || typeof cy !== 'number' || !Number.isFinite(cx) || !Number.isFinite(cy) || !payload?.rawDate) {
      return <g key={`${keyPrefix}-empty-${index ?? 0}`} />;
    }

    const isSelected = activeSelectedDate === payload.rawDate;
    const isLatest = latestDate === payload.rawDate;
    const labelSummary = formatWeightTooltipSummary(payload);
    const ariaLabel = isSelected
      ? `${labelSummary} (seleccionada, tocá para volver al actual)`
      : isLatest && !activeSelectedDate
        ? `${labelSummary} (actual)`
        : `${labelSummary}, tocá para ver composición`;

    return (
      <g
        key={`${keyPrefix}-${payload.rawDate}`}
        role="button"
        aria-label={ariaLabel}
        data-weight-point={payload.rawDate}
        data-weight-point-kind={isHoverDot ? 'active' : 'base'}
        data-selected={isSelected ? 'true' : 'false'}
        style={{ cursor: 'pointer' }}
        onClick={(event) => {
          event.stopPropagation();
          lastHandledEventRef.current = event.nativeEvent;
          handleTogglePoint(payload.rawDate);
        }}
      >
        {/* Generous 44px diameter touch hit target for mobile ergonomics */}
        <circle cx={cx} cy={cy} r={22} fill="transparent" />

        {isSelected ? (
          <>
            <circle cx={cx} cy={cy} r={10} fill={accent} fillOpacity={0.22} />
            <circle cx={cx} cy={cy} r={6} fill="var(--card)" stroke={accent} strokeWidth={2.5} />
            <circle cx={cx} cy={cy} r={3.5} fill={accent} />
          </>
        ) : isHoverDot ? (
          <>
            <circle cx={cx} cy={cy} r={8} fill={accent} fillOpacity={0.16} />
            <circle cx={cx} cy={cy} r={4.5} fill={accent} stroke="var(--card)" strokeWidth={2} />
          </>
        ) : (
          <circle
            cx={cx}
            cy={cy}
            r={isLatest && !activeSelectedDate ? 4 : 3.25}
            fill={accent}
            stroke="var(--card)"
            strokeWidth={2}
          />
        )}
      </g>
    );
  };

  if (data.length < 2) return null;

  return (
    <div className="border-t border-[var(--border)]/60 pt-3.5" data-body-weight-chart>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-[var(--text-soft)]">Evolución de peso</h3>
        {activeSelectedDate && diffToLatest !== null ? (
          <>
            <span
              data-weight-chart-vs-today
              className="sm:hidden text-[11px] font-semibold tabular-nums text-[#4F46E5] dark:text-[#818CF8]"
            >
              {diffToLatest === 0 ? (
                'vs. hoy: 0.0 kg'
              ) : (
                <>
                  vs. hoy:{' '}
                  <PrivacyAmount>
                    {`${diffToLatest > 0 ? '+' : ''}${diffToLatest.toFixed(1)} kg`}
                  </PrivacyAmount>
                </>
              )}
            </span>
            {variationFromStart != null && (
              <PrivacyAmount as="span" className="hidden sm:inline text-[11px] font-semibold tabular-nums text-[var(--text-faint)]">
                {`${variationFromStart > 0 ? '+' : ''}${variationFromStart.toFixed(1)} kg desde el inicio`}
              </PrivacyAmount>
            )}
          </>
        ) : (
          variationFromStart != null && (
            <PrivacyAmount as="span" className="text-[11px] font-semibold tabular-nums text-[var(--text-faint)]">
              {`${variationFromStart > 0 ? '+' : ''}${variationFromStart.toFixed(1)} kg desde el inicio`}
            </PrivacyAmount>
          )
        )}
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-label="Gráfico de evolución de peso. Tocá un punto o usá flecha izquierda y derecha para recorrer mediciones, y Escape para volver al actual."
        onKeyDown={handleChartKeyDown}
        className="h-40 w-full sm:h-44 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70"
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 12, right: 14, left: -12, bottom: 2 }}
            onClick={(chartState, event) => {
              if (event && lastHandledEventRef.current === event.nativeEvent) {
                return;
              }
              const rawLabel = typeof chartState?.activeLabel === 'string' ? chartState.activeLabel : null;
              if (rawLabel && data.some((d) => d.rawDate === rawLabel)) {
                handleTogglePoint(rawLabel);
                return;
              }
              const idx = typeof chartState?.activeTooltipIndex === 'number'
                ? chartState.activeTooltipIndex
                : Number(chartState?.activeTooltipIndex);
              if (Number.isInteger(idx) && idx >= 0 && idx < data.length) {
                handleTogglePoint(data[idx].rawDate);
              }
            }}
          >
            <defs>
              <linearGradient id="colorBwCelestian" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={accent} stopOpacity={0.24} />
                <stop offset="95%" stopColor={accent} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.45} vertical={false} />
            <XAxis
              dataKey="rawDate"
              padding={{ left: 10, right: 10 }}
              tickFormatter={(value) => fmtDate(String(value))}
              tick={{ fill: 'var(--text-faint)', fontSize: 10 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              domain={[bwMin, bwMax]}
              tick={{ fill: 'var(--text-faint)', fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => `${v} kg`}
            />
            {activeSelectedDate && (
              <ReferenceLine
                x={activeSelectedDate}
                stroke={accent}
                strokeDasharray="3 3"
                strokeWidth={1.5}
                strokeOpacity={0.65}
              />
            )}
            <Tooltip
              content={
                <BodyWeightChartTooltip
                  selectedDate={activeSelectedDate}
                  latestDate={latestDate}
                />
              }
            />
            <Area
              type="monotone"
              dataKey="kg"
              stroke={accent}
              strokeWidth={2.5}
              isAnimationActive={false}
              fillOpacity={1}
              fill="url(#colorBwCelestian)"
              dot={(dotProps) => renderDot(dotProps as CustomDotProps, false)}
              activeDot={(dotProps) => renderDot(dotProps as CustomDotProps, true)}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
});
