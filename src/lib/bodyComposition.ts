import type { LifeOSState, MeasurementPoint, WeightPoint } from '../types';
import { calcIMC, imcCategory } from './calculations';

export type BodyCompositionSex = NonNullable<LifeOSState['profile']['bodyCompositionSex']>;

export interface BodyCompositionEstimate {
  weight: WeightPoint;
  waist: MeasurementPoint;
  rfmPercent: number;
  fatMassKg: number;
  leanMassKg: number;
  ffmi: number;
}

export interface BodyMeasurementHistoryPoint {
  date: string;
  kg: number;
  waist: number | null;
}

export interface BodyCompositionSnapshotView {
  timeline: BodyMeasurementHistoryPoint[];
  selectedDate: string | null;
  isHistorical: boolean;
  activeIndex: number;
  canStepPrev: boolean;
  canStepNext: boolean;
  activeWeight: WeightPoint | null;
  activeWaist: MeasurementPoint | null;
  latestWeight: WeightPoint | null;
  latestWaist: MeasurementPoint | null;
  weightDelta: number | null;
  waistDelta: number | null;
  /** Latest weight minus inspected historical weight (e.g. -7.0 kg when 7 kg were lost since that date). */
  weightDiffToLatest: number | null;
  /** Latest date's waist minus inspected historical waist when BOTH dates have waist recorded. */
  waistDiffToLatest: number | null;
  imc: number | null;
  imcCat: ReturnType<typeof imcCategory>;
  estimate: BodyCompositionEstimate | null;
  missingWaistForSelectedDate: boolean;
  displayDate: string | null;
}

export interface SaveBodyMeasurementInput {
  date: string;
  weightInput: string;
  waistInput: string;
}

export interface ParsedBodyMeasurementInput {
  valid: boolean;
  date: string;
  kg: number | null;
  waist: number | null;
  error?: string;
}

export function estimateRelativeFatMass(
  heightCm: number,
  waistCm: number,
  sex: BodyCompositionSex
): number | null {
  if (!Number.isFinite(heightCm) || !Number.isFinite(waistCm)) return null;
  if (heightCm < 100 || heightCm > 250 || waistCm < 40 || waistCm > 250) return null;
  const sexConstant = sex === 'female' ? 12 : 0;
  const estimate = 64 - (20 * heightCm / waistCm) + sexConstant;
  return estimate > 0 && estimate < 75 ? estimate : null;
}

export function calculateFFMI(weightKg: number, heightCm: number, bodyFatPercent: number): number | null {
  if (!Number.isFinite(weightKg) || weightKg < 30 || weightKg > 400) return null;
  if (!Number.isFinite(heightCm) || heightCm < 100 || heightCm > 250) return null;
  if (!Number.isFinite(bodyFatPercent) || bodyFatPercent <= 0 || bodyFatPercent >= 75) return null;
  const heightM = heightCm / 100;
  const leanMassKg = weightKg * (1 - bodyFatPercent / 100);
  return leanMassKg / (heightM * heightM);
}

function latestByDate<T extends { date: string }>(items: T[]): T | null {
  return items.length ? [...items].sort((a, b) => b.date.localeCompare(a.date))[0] : null;
}

function computeBodyCompositionEstimateForPair(
  weight: WeightPoint | null,
  waist: MeasurementPoint | null,
  heightCm: number,
  sex: LifeOSState['profile']['bodyCompositionSex']
): BodyCompositionEstimate | null {
  if (!weight || !waist || !sex) return null;
  const rfmPercent = estimateRelativeFatMass(heightCm, Number(waist.waist), sex);
  if (rfmPercent == null) return null;
  const ffmi = calculateFFMI(Number(weight.kg), heightCm, rfmPercent);
  if (ffmi == null) return null;
  const fatMassKg = Number(weight.kg) * rfmPercent / 100;

  return {
    weight,
    waist,
    rfmPercent,
    fatMassKg,
    leanMassKg: Number(weight.kg) - fatMassKg,
    ffmi,
  };
}

export function bodyCompositionEstimate(state: LifeOSState): BodyCompositionEstimate | null {
  const weight = latestByDate(state.gym.weight);
  const waist = latestByDate(state.gym.measurements);
  const heightCm = Number(state.profile.height || 0);
  const sex = state.profile.bodyCompositionSex;
  return computeBodyCompositionEstimateForPair(weight, waist, heightCm, sex);
}

function normalizeWaistByDate(measurements: MeasurementPoint[]): Map<string, MeasurementPoint> {
  const map = new Map<string, MeasurementPoint>();
  for (const item of measurements || []) {
    if (!item || typeof item.date !== 'string' || !item.date) continue;
    const cm = Number(item.waist);
    if (!Number.isFinite(cm) || cm <= 0) continue;
    map.set(item.date, { date: item.date, waist: cm });
  }
  return map;
}

function normalizeWeightsAsc(weights: WeightPoint[]): WeightPoint[] {
  const byDate = new Map<string, WeightPoint>();
  for (const item of weights || []) {
    if (!item || typeof item.date !== 'string' || !item.date) continue;
    const kg = Number(item.kg);
    if (!Number.isFinite(kg) || kg <= 0) continue;
    byDate.set(item.date, { date: item.date, kg });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Builds the chronological (oldest -> newest) weight history enriched with exact-date waist
 * measurements when recorded for that date.
 */
export function buildBodyMeasurementHistory(state: LifeOSState): BodyMeasurementHistoryPoint[] {
  const weightsAsc = normalizeWeightsAsc(state.gym?.weight || []);
  const waistByDate = normalizeWaistByDate(state.gym?.measurements || []);
  return weightsAsc.map((w) => ({
    date: w.date,
    kg: w.kg,
    waist: waistByDate.get(w.date)?.waist ?? null,
  }));
}

/**
 * Steps chronologically backward ('prev') or forward ('next') from the currently selected date.
 * - Returns `undefined` if already at the boundary and no movement is possible.
 * - Returns `null` when stepping forward onto the latest (current) measurement.
 * - Returns the ISO date string for any earlier historical measurement.
 */
export function resolveNeighborMeasurementDate(
  timeline: BodyMeasurementHistoryPoint[],
  currentSelectedDate: string | null,
  direction: 'prev' | 'next'
): string | null | undefined {
  if (timeline.length < 2) return undefined;
  const lastIndex = timeline.length - 1;
  const foundIndex = currentSelectedDate
    ? timeline.findIndex((point) => point.date === currentSelectedDate)
    : lastIndex;
  const currentIndex = foundIndex >= 0 ? foundIndex : lastIndex;

  if (direction === 'prev') {
    if (currentIndex <= 0) return undefined;
    return timeline[currentIndex - 1].date;
  }

  if (currentIndex >= lastIndex) return undefined;
  const nextIndex = currentIndex + 1;
  return nextIndex >= lastIndex ? null : timeline[nextIndex].date;
}

/**
 * Resolves the exact Body Composition snapshot for either default mode (latest measurement)
 * or historical mode (selected earlier date on the weight chart).
 *
 * In historical mode, waist is resolved STRICTLY for that exact date — never leaking today's waist
 * into older records that did not register a waist measurement.
 */
export function resolveBodyCompositionSnapshot(
  state: LifeOSState,
  selectedDate: string | null = null
): BodyCompositionSnapshotView {
  const timeline = buildBodyMeasurementHistory(state);
  const waistByDate = normalizeWaistByDate(state.gym?.measurements || []);
  const waistsAsc = [...waistByDate.values()].sort((a, b) => a.date.localeCompare(b.date));

  const latestTimelinePoint = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  const latestWeight: WeightPoint | null = latestTimelinePoint
    ? { date: latestTimelinePoint.date, kg: latestTimelinePoint.kg }
    : null;
  const latestWaist: MeasurementPoint | null = waistsAsc.length > 0
    ? waistsAsc[waistsAsc.length - 1]
    : null;

  const matchedIndex = selectedDate
    ? timeline.findIndex((point) => point.date === selectedDate)
    : -1;
  const isHistorical = matchedIndex >= 0 && matchedIndex < timeline.length - 1;
  const normalizedSelectedDate = isHistorical ? timeline[matchedIndex].date : null;
  const activeIndex = timeline.length === 0
    ? -1
    : (isHistorical ? matchedIndex : timeline.length - 1);

  const canStepPrev = activeIndex > 0;
  const canStepNext = isHistorical && activeIndex >= 0 && activeIndex < timeline.length - 1;

  const heightCm = Number(state.profile?.height || 0);
  const sex = state.profile?.bodyCompositionSex;
  const hasValidProfileForRfm = Boolean(sex && Number.isFinite(heightCm) && heightCm >= 100 && heightCm <= 250);

  if (!isHistorical) {
    const prevWeight = timeline.length >= 2 ? timeline[timeline.length - 2] : null;
    const prevWaist = waistsAsc.length >= 2 ? waistsAsc[waistsAsc.length - 2] : null;
    const weightDelta = latestWeight && prevWeight ? +(latestWeight.kg - prevWeight.kg).toFixed(1) : null;
    const waistDelta = latestWaist && prevWaist ? +(latestWaist.waist - prevWaist.waist).toFixed(1) : null;
    const imc = calcIMC(state);
    const imcCat = imcCategory(imc);
    const estimate = bodyCompositionEstimate(state);

    return {
      timeline,
      selectedDate: null,
      isHistorical: false,
      activeIndex,
      canStepPrev,
      canStepNext,
      activeWeight: latestWeight,
      activeWaist: latestWaist,
      latestWeight,
      latestWaist,
      weightDelta,
      waistDelta,
      weightDiffToLatest: null,
      waistDiffToLatest: null,
      imc,
      imcCat,
      estimate,
      missingWaistForSelectedDate: false,
      displayDate: estimate?.weight.date ?? latestWeight?.date ?? null,
    };
  }

  const historicalPoint = timeline[matchedIndex];
  const activeWeight: WeightPoint = { date: historicalPoint.date, kg: historicalPoint.kg };
  const activeWaist: MeasurementPoint | null = waistByDate.get(historicalPoint.date) ?? null;

  const prevWeight = matchedIndex > 0 ? timeline[matchedIndex - 1] : null;
  const weightDelta = prevWeight ? +(activeWeight.kg - prevWeight.kg).toFixed(1) : null;

  let waistDelta: number | null = null;
  if (activeWaist) {
    const waistIdx = waistsAsc.findIndex((m) => m.date === activeWaist.date);
    if (waistIdx > 0) {
      waistDelta = +(activeWaist.waist - waistsAsc[waistIdx - 1].waist).toFixed(1);
    }
  }

  const weightDiffToLatest = latestWeight
    ? +(latestWeight.kg - activeWeight.kg).toFixed(1)
    : null;
  const latestDateWaist = latestWeight ? (waistByDate.get(latestWeight.date) ?? null) : null;
  const waistDiffToLatest = activeWaist && latestDateWaist
    ? +(latestDateWaist.waist - activeWaist.waist).toFixed(1)
    : null;

  const imc = calcIMC({
    ...state,
    gym: {
      ...state.gym,
      weight: [activeWeight],
    },
  });
  const imcCat = imcCategory(imc);

  const estimate = computeBodyCompositionEstimateForPair(activeWeight, activeWaist, heightCm, sex);
  const missingWaistForSelectedDate = Boolean(hasValidProfileForRfm && !activeWaist);

  return {
    timeline,
    selectedDate: normalizedSelectedDate,
    isHistorical: true,
    activeIndex,
    canStepPrev,
    canStepNext,
    activeWeight,
    activeWaist,
    latestWeight,
    latestWaist,
    weightDelta,
    waistDelta,
    weightDiffToLatest,
    waistDiffToLatest,
    imc,
    imcCat,
    estimate,
    missingWaistForSelectedDate,
    displayDate: activeWeight.date,
  };
}

/**
 * Formats compact comparison against the current measurement (e.g. "vs. hoy: -4.7 kg · -11 cm").
 */
export function formatVsTodayDelta(
  weightDiffToLatest: number | null,
  waistDiffToLatest: number | null
): string | null {
  if (weightDiffToLatest === null) return null;
  const fmtSigned = (val: number, unit: string, forceDecimal = false) => {
    if (val === 0) return forceDecimal ? `0.0 ${unit}` : `0 ${unit}`;
    const numStr = forceDecimal || !Number.isInteger(val) ? val.toFixed(1) : String(val);
    return `${val > 0 ? '+' : ''}${numStr} ${unit}`;
  };
  const parts = [fmtSigned(weightDiffToLatest, 'kg', true)];
  if (waistDiffToLatest !== null) {
    parts.push(fmtSigned(waistDiffToLatest, 'cm', false));
  }
  return `vs. hoy: ${parts.join(' · ')}`;
}

export function parseBodyMeasurementInput(input: SaveBodyMeasurementInput): ParsedBodyMeasurementInput {
  const date = (input.date || '').trim();
  const weightRaw = (input.weightInput || '').trim().replace(',', '.');
  const waistRaw = (input.waistInput || '').trim().replace(',', '.');
  const hasWeight = weightRaw.length > 0;
  const hasWaist = waistRaw.length > 0;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { valid: false, date, kg: null, waist: null, error: 'Elegí una fecha válida.' };
  }

  if (!hasWeight && !hasWaist) {
    return { valid: false, date, kg: null, waist: null, error: 'Ingresá al menos el peso o la cintura.' };
  }

  const kg = hasWeight ? Number(weightRaw) : null;
  const waist = hasWaist ? Number(waistRaw) : null;

  if (hasWeight && (kg == null || !Number.isFinite(kg) || kg < 30 || kg > 400)) {
    return { valid: false, date, kg: null, waist: null, error: 'El peso debe estar entre 30 y 400 kg.' };
  }

  if (hasWaist && (waist == null || !Number.isFinite(waist) || waist < 40 || waist > 250)) {
    return { valid: false, date, kg: null, waist: null, error: 'La cintura debe estar entre 40 y 250 cm.' };
  }

  return { valid: true, date, kg, waist };
}

/**
 * Persists a body measurement snapshot into draft.gym.weight and/or draft.gym.measurements
 * keyed by exact date without clobbering untouched dimensions on that date.
 */
export function applyBodyMeasurementSnapshot(
  draft: LifeOSState,
  parsed: ParsedBodyMeasurementInput
): boolean {
  if (!parsed.valid) return false;
  if (parsed.kg !== null) {
    draft.gym.weight = (draft.gym.weight || []).filter((item) => item.date !== parsed.date);
    draft.gym.weight.push({ date: parsed.date, kg: parsed.kg });
  }
  if (parsed.waist !== null) {
    draft.gym.measurements = (draft.gym.measurements || []).filter((item) => item.date !== parsed.date);
    draft.gym.measurements.push({ date: parsed.date, waist: parsed.waist });
  }
  return parsed.kg !== null || parsed.waist !== null;
}
