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
}

interface TooltipPayloadItem {
  value?: number;
  payload?: BodyWeightChartDatum;
}

export interface BodyWeightTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadItem[];
}

/** Shared Celestian indigo brand stroke used across all 3 Progreso charts. */
export const CELESTIAN_CHART_STROKE = '#4F46E5';
export const WEIGHT_CHART_STROKE = CELESTIAN_CHART_STROKE;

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
}) => {
  if (!active || !payload || payload.length === 0) return null;
  const datum = payload[0]?.payload;
  if (!datum) return null;

  const dateText = datum.dateLabel || fmtDate(datum.rawDate) || datum.rawDate;
  const hasWaist = datum.waist != null && Number.isFinite(datum.waist);

  return (
    <div
      data-weight-chart-tooltip
      className="z-50 w-max rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 shadow-xl space-y-0.5"
    >
      <p className="text-xs font-semibold text-[var(--text-soft)]">
        {dateText}
      </p>
      <p className="flex items-baseline gap-1.5 tabular-nums">
        <span className="text-sm font-extrabold text-[#4F46E5] dark:text-[#A5A0FF]">
          {datum.kg} kg
        </span>
        {hasWaist && (
          <span className="text-xs font-medium text-[var(--text-faint)]">
            · {datum.waist} cm
          </span>
        )}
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
    const ariaLabel = formatWeightTooltipSummary(payload);

    return (
      <g
        key={`${keyPrefix}-${payload.rawDate}`}
        tabIndex={-1}
        aria-label={ariaLabel}
        data-weight-point={payload.rawDate}
        data-weight-point-kind={isHoverDot ? 'active' : 'base'}
        data-selected={isSelected ? 'true' : 'false'}
        style={{ cursor: 'pointer', outline: 'none' }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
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
            <circle cx={cx} cy={cy} r={8} fill={WEIGHT_CHART_STROKE} fillOpacity={0.18} />
            <circle cx={cx} cy={cy} r={5.5} fill="var(--card)" stroke={WEIGHT_CHART_STROKE} strokeWidth={2.2} />
            <circle cx={cx} cy={cy} r={3} fill={WEIGHT_CHART_STROKE} />
          </>
        ) : isHoverDot ? (
          <circle
            cx={cx}
            cy={cy}
            r={4.5}
            fill={WEIGHT_CHART_STROKE}
            stroke="var(--card)"
            strokeWidth={2}
          />
        ) : (
          <circle
            cx={cx}
            cy={cy}
            r={3}
            fill={WEIGHT_CHART_STROKE}
            stroke="var(--card)"
            strokeWidth={2}
          />
        )}
      </g>
    );
  };

  if (data.length < 2) return null;

  return (
    <div
      data-body-weight-chart
      tabIndex={0}
      role="region"
      aria-label="Evolución de peso"
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onKeyDown={handleChartKeyDown}
      className="celestian-chart-surface body-weight-chart-surface h-40 w-full sm:h-44 rounded-xl outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400/50"
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={{ top: 8, right: 10, left: -18, bottom: 0 }}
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
            <linearGradient id="colorBw" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0.22} />
              <stop offset="95%" stopColor={CELESTIAN_CHART_STROKE} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.45} vertical={false} />
          <XAxis
            dataKey="rawDate"
            interval="preserveStartEnd"
            minTickGap={28}
            padding={{ left: 8, right: 8 }}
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
              stroke={WEIGHT_CHART_STROKE}
              strokeDasharray="3 3"
              strokeWidth={1}
              strokeOpacity={0.35}
            />
          )}
          <Tooltip content={<BodyWeightChartTooltip />} />
          <Area
            type="monotone"
            dataKey="kg"
            stroke={WEIGHT_CHART_STROKE}
            strokeWidth={2.5}
            isAnimationActive={false}
            fillOpacity={1}
            fill="url(#colorBw)"
            dot={(dotProps) => renderDot(dotProps as CustomDotProps, false)}
            activeDot={(dotProps) => renderDot(dotProps as CustomDotProps, true)}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
});
