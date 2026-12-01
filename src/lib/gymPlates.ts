import type { CustomGymBar } from '../types';

export const STANDARD_PLATE_WEIGHTS = [25, 20, 15, 10, 5, 2.5, 1.25] as const;

export const DEFAULT_AVAILABLE_PLATES: readonly number[] = [...STANDARD_PLATE_WEIGHTS];

export interface PlateSpec {
  kg: number;
  label: string;
  dotClass: string;
  barColorClass: string;
  heightClass: string;
}

export const PLATE_SPECS: readonly PlateSpec[] = [
  {
    kg: 25,
    label: '25',
    dotClass: 'bg-rose-500',
    barColorClass: 'bg-rose-500/85 border-rose-600/80 dark:bg-rose-500/80 dark:border-rose-400/50',
    heightClass: 'h-14 w-3.5',
  },
  {
    kg: 20,
    label: '20',
    dotClass: 'bg-indigo-500',
    barColorClass: 'bg-indigo-500/85 border-indigo-600/80 dark:bg-indigo-400/85 dark:border-indigo-300/60',
    heightClass: 'h-14 w-3',
  },
  {
    kg: 15,
    label: '15',
    dotClass: 'bg-amber-500',
    barColorClass: 'bg-amber-500/85 border-amber-600/80 dark:bg-amber-400/85 dark:border-amber-300/60',
    heightClass: 'h-12 w-3',
  },
  {
    kg: 10,
    label: '10',
    dotClass: 'bg-emerald-500',
    barColorClass: 'bg-emerald-500/85 border-emerald-600/80 dark:bg-emerald-400/85 dark:border-emerald-300/60',
    heightClass: 'h-11 w-2.5',
  },
  {
    kg: 5,
    label: '5',
    dotClass: 'bg-slate-400 dark:bg-slate-300',
    barColorClass: 'bg-slate-300 border-slate-400 dark:bg-slate-500 dark:border-slate-400',
    heightClass: 'h-9 w-2',
  },
  {
    kg: 2.5,
    label: '2.5',
    dotClass: 'bg-slate-700 dark:bg-slate-400',
    barColorClass: 'bg-slate-700 border-slate-800 dark:bg-slate-300 dark:border-slate-400',
    heightClass: 'h-7 w-2',
  },
  {
    kg: 1.25,
    label: '1.25',
    dotClass: 'bg-zinc-400 dark:bg-zinc-500',
    barColorClass: 'bg-zinc-400 border-zinc-500 dark:bg-zinc-400/80 dark:border-zinc-300/50',
    heightClass: 'h-6 w-1.5',
  },
];

export const BAR_WEIGHT_PRESETS = [
  { weight: 20, label: '20 kg', subtitle: 'Olímpica' },
  { weight: 15, label: '15 kg', subtitle: 'Técnica' },
  { weight: 10, label: '10 kg', subtitle: 'EZ' },
  { weight: 0, label: '0 kg', subtitle: 'Libre' },
] as const;

export const STANDARD_BAR_SELECT_OPTIONS = [
  { weightKg: 20, label: '20 kg (Olímpica)' },
  { weightKg: 15, label: '15 kg (Técnica)' },
  { weightKg: 10, label: '10 kg (W / EZ)' },
] as const;

export const MAX_CUSTOM_BAR_WEIGHT_KG = 100;
export const MAX_CUSTOM_BAR_LABEL_LENGTH = 32;
export const MAX_CUSTOM_BARS_COUNT = 20;

export function sanitizeBarWeight(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > MAX_CUSTOM_BAR_WEIGHT_KG) return null;
    const rounded = Math.round(raw * 100) / 100;
    return rounded === 0 ? 0 : rounded;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\s+/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_CUSTOM_BAR_WEIGHT_KG) return null;
  const rounded = Math.round(parsed * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function formatBarWeightKg(weightKg: number): string {
  const safe = sanitizeBarWeight(weightKg) ?? 0;
  const text = Number.isInteger(safe) ? String(safe) : String(safe).replace('.', ',');
  return `${text} kg`;
}

export function sanitizeCustomBarLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM_BAR_LABEL_LENGTH);
}

export function formatCustomBarOptionLabel(bar: Pick<CustomGymBar, 'weightKg' | 'label'>): string {
  const cleanLabel = sanitizeCustomBarLabel(bar.label);
  const weightText = formatBarWeightKg(bar.weightKg);
  if (!cleanLabel || cleanLabel.toLowerCase() === 'personalizada') {
    return `${weightText} (Personalizada)`;
  }
  return `${weightText} (${cleanLabel})`;
}

export function normalizeCustomBars(value: unknown): CustomGymBar[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  const result: CustomGymBar[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const weightKg = sanitizeBarWeight(record.weightKg);
    if (weightKg === null) continue;
    const rawId = typeof record.id === 'string' ? record.id.trim() : '';
    const id = rawId || `custom-bar-${weightKg}-${i}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const cleanLabel = sanitizeCustomBarLabel(record.label) || 'Personalizada';
    result.push({ id, label: cleanLabel, weightKg });
    if (result.length >= MAX_CUSTOM_BARS_COUNT) break;
  }
  return result;
}

export function createCustomBar(input: {
  weightInput: string | number;
  label?: string;
  id?: string;
}): { bar: CustomGymBar | null; error?: string } {
  const weightKg = sanitizeBarWeight(input.weightInput);
  if (weightKg === null) {
    return {
      bar: null,
      error: `Ingresá un peso válido entre 0 y ${MAX_CUSTOM_BAR_WEIGHT_KG} kg.`,
    };
  }
  const cleanLabel = sanitizeCustomBarLabel(input.label) || 'Personalizada';
  const id = (input.id || '').trim() || `bar-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36)}`;
  return {
    bar: {
      id,
      label: cleanLabel,
      weightKg,
    },
  };
}

export function getPlateSpec(kg: number): PlateSpec {
  return (
    PLATE_SPECS.find((spec) => Math.abs(spec.kg - kg) < 0.001) ?? {
      kg,
      label: formatPlateWeight(kg),
      dotClass: 'bg-slate-400',
      barColorClass: 'bg-slate-400 border-slate-500',
      heightClass: 'h-7 w-2',
    }
  );
}

export function formatPlateWeight(kg: number): string {
  if (!Number.isFinite(kg)) return '0';
  const rounded = Math.round(kg * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function normalizeAvailablePlates(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_AVAILABLE_PLATES];
  const unique = new Set<number>();
  for (const item of value) {
    const parsed = Number(item);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 100) {
      unique.add(Math.round(parsed * 100) / 100);
    }
  }
  if (unique.size === 0) return [...DEFAULT_AVAILABLE_PLATES];
  return [...unique].sort((a, b) => b - a);
}

export function toggleAvailablePlate(current: readonly number[] | undefined, plateKg: number): number[] {
  const normalized = normalizeAvailablePlates(current);
  const exists = normalized.some((kg) => Math.abs(kg - plateKg) < 0.001);
  if (exists) {
    if (normalized.length <= 1) return normalized;
    return normalized.filter((kg) => Math.abs(kg - plateKg) >= 0.001);
  }
  return normalizeAvailablePlates([...normalized, plateKg]);
}

export interface PlateCalculationEntry {
  kg: number;
  count: number;
  dotClass: string;
  barColorClass: string;
}

export interface PlateCalculationResult {
  perSideKg: number;
  platesTotalKg: number;
  loadedPerSideKg: number;
  plates: PlateCalculationEntry[];
  expandedPlates: number[];
  remainder: number;
  smallestPlateKg: number;
  barTooHeavy: boolean;
}

export function calculatePlatesForWeight(
  totalKg: number,
  barKg: number,
  availablePlates?: readonly number[]
): PlateCalculationResult {
  const enabled = normalizeAvailablePlates(availablePlates);
  const safeTotal = Number.isFinite(totalKg) ? Math.max(0, totalKg) : 0;
  const safeBar = Number.isFinite(barKg) ? Math.max(0, barKg) : 0;
  const barTooHeavy = safeTotal > 0 && safeTotal < safeBar;
  const platesTotalKg = Math.round(Math.max(0, safeTotal - safeBar) * 1000) / 1000;
  const perSideKg = Math.round((platesTotalKg / 2) * 1000) / 1000;

  // Use integer thousandths to eliminate IEEE-754 rounding errors on 2.5 and 1.25 kg plates.
  let remainingUnits = Math.round(perSideKg * 1000);
  const plates: PlateCalculationEntry[] = [];
  const expandedPlates: number[] = [];
  let loadedUnits = 0;

  for (const plateKg of enabled) {
    if (remainingUnits <= 0) break;
    const plateUnits = Math.round(plateKg * 1000);
    if (plateUnits <= 0) continue;
    const count = Math.floor(remainingUnits / plateUnits);
    if (count > 0) {
      const spec = getPlateSpec(plateKg);
      plates.push({
        kg: plateKg,
        count,
        dotClass: spec.dotClass,
        barColorClass: spec.barColorClass,
      });
      for (let i = 0; i < count; i += 1) {
        expandedPlates.push(plateKg);
      }
      loadedUnits += count * plateUnits;
      remainingUnits -= count * plateUnits;
    }
  }

  return {
    perSideKg,
    platesTotalKg,
    loadedPerSideKg: Math.round(loadedUnits) / 1000,
    plates,
    expandedPlates,
    remainder: Math.round(remainingUnits) / 1000,
    smallestPlateKg: enabled[enabled.length - 1],
    barTooHeavy,
  };
}
