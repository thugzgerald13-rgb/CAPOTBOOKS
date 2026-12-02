// Fixed-asset depreciation helpers (Run 018 / T018): three depreciation methods,
// disposal gain/loss, lapsing schedule row math, and auto-JE builder for depreciation expense.
// Compliant with PAS 16 / PFRS for SMEs Sec. 17:
// - Timezone-safe calendar-day math (UTC-based so Manila UTC+8 and US timezones match identically)
// - Day-accurate pro-rata monthly proration (no +1 full-month overstatement)
// - DDB with automatic switch to straight-line so assets depreciate cleanly to salvage value
// - Stops depreciation at disposalDate and derecognizes NBV on or after disposalDate

export type DepreciationMethod = 'straight-line' | 'declining-balance' | 'sum-of-years';

export interface DepreciableAsset {
  id: string;
  cost: number;
  salvageValue?: number;
  usefulLifeYears: number;
  datePurchased: string;
  method?: DepreciationMethod;
  disposed?: boolean;
  disposalDate?: string;
  disposalProceeds?: number;
}

interface Ymd {
  y: number;
  m: number; // 1-12
  d: number; // 1-31
}

function parseIsoYmd(iso?: string): Ymd | null {
  const m = String(iso || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}

function toUtcMs(ymd: Ymd): number {
  return Date.UTC(ymd.y, ymd.m - 1, ymd.d);
}

function daysInMonthUtc(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

/** Returns local calendar YYYY-MM-DD without UTC date-shift. */
export function getLocalTodayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Returns December 31 of the year preceding `asOfISO` (e.g., 2026-06-30 -> 2025-12-31). */
export function priorYearEndISO(asOfISO: string): string {
  const parsed = parseIsoYmd(asOfISO);
  const year = parsed ? parsed.y : new Date().getFullYear();
  return `${year - 1}-12-31`;
}

/** Exact pro-rata months elapsed between two calendar dates (fractional for partial months). */
function exactMonthsBetween(start: Ymd, end: Ymd): number {
  if (toUtcMs(end) <= toUtcMs(start)) return 0;
  let months = (end.y - start.y) * 12 + (end.m - start.m);
  const startDim = daysInMonthUtc(start.y, start.m);
  const endDim = daysInMonthUtc(end.y, end.m);
  const startFrac = (start.d - 1) / startDim;
  const endFrac = end.d / endDim;
  months += endFrac - startFrac;
  return Math.max(0, months);
}

/**
 * Annual depreciation for a given year index (0 = first 12 months of service), by method.
 * Declining balance uses 2× straight-line rate (DDB) with automatic switch to straight-line
 * when straight-line over remaining useful life yields higher depreciation, ensuring the
 * asset reaches salvage value by the end of its useful life.
 */
export function annualDepreciation(asset: DepreciableAsset, yearIndex: number): number {
  const cost = Math.max(0, Number(asset.cost) || 0);
  const salvage = Math.min(cost, Math.max(0, Number(asset.salvageValue) || 0));
  const life = Number(asset.usefulLifeYears) || 0;
  if (life <= 0 || yearIndex < 0 || yearIndex >= life) return 0;
  const base = Math.max(0, cost - salvage);
  if (base <= 0) return 0;

  const method = asset.method || 'straight-line';
  if (method === 'straight-line') return base / life;

  if (method === 'declining-balance') {
    const rate = 2 / life;
    let nbv = cost;
    for (let y = 0; y <= yearIndex; y++) {
      const remainingYears = life - y;
      const ddb = nbv * rate;
      const slRemaining = remainingYears > 0 ? (nbv - salvage) / remainingYears : 0;
      const charge = Math.max(0, Math.min(nbv - salvage, Math.max(ddb, slRemaining)));
      if (y === yearIndex) return charge;
      nbv = Math.max(salvage, nbv - charge);
    }
    return 0;
  }

  // sum-of-years digits
  const soy = (life * (life + 1)) / 2;
  return base * ((life - yearIndex) / soy);
}

/** Accumulated depreciation as of a date (pro-rata by exact days/months, capped at depreciable base and disposal date). */
export function accumulatedDepreciation(asset: DepreciableAsset, asOfISO: string): number {
  const cost = Math.max(0, Number(asset.cost) || 0);
  const salvage = Math.min(cost, Math.max(0, Number(asset.salvageValue) || 0));
  const life = Number(asset.usefulLifeYears) || 0;
  if (life <= 0 || !asset.datePurchased) return 0;

  const purchase = parseIsoYmd(asset.datePurchased);
  let effectiveEnd = parseIsoYmd(asOfISO);
  if (!purchase || !effectiveEnd) return 0;

  if (asset.disposed && asset.disposalDate) {
    const disp = parseIsoYmd(asset.disposalDate);
    if (disp && toUtcMs(disp) < toUtcMs(effectiveEnd)) {
      effectiveEnd = disp;
    }
  }
  if (toUtcMs(effectiveEnd) <= toUtcMs(purchase)) return 0;

  const totalMonths = Math.min(exactMonthsBetween(purchase, effectiveEnd), life * 12);
  const fullMonths = Math.floor(totalMonths);
  const fractionalMonth = totalMonths - fullMonths;

  let acc = 0;
  for (let m = 0; m < fullMonths; m++) {
    const yearIndex = Math.floor(m / 12);
    acc += annualDepreciation(asset, yearIndex) / 12;
  }
  if (fractionalMonth > 0 && fullMonths < life * 12) {
    const yearIndex = Math.floor(fullMonths / 12);
    acc += (annualDepreciation(asset, yearIndex) / 12) * fractionalMonth;
  }
  return Math.min(Math.round(acc * 100) / 100, Math.max(0, cost - salvage));
}

/** Net book value as of a date (before derecognition on disposal). */
export function netBookValue(asset: DepreciableAsset, asOfISO: string): number {
  const cost = Math.max(0, Number(asset.cost) || 0);
  return Math.round((cost - accumulatedDepreciation(asset, asOfISO)) * 100) / 100;
}

/** Gain (positive) or loss (negative) on disposal: proceeds − net book value at disposal date. */
export function disposalGainLoss(asset: DepreciableAsset, disposalDateISO: string, proceeds: number): number {
  return Math.round(((Number(proceeds) || 0) - netBookValue(asset, disposalDateISO)) * 100) / 100;
}

export interface AssetLapsingRowSummary {
  priorAccumulated: number;
  currentYearDepreciation: number;
  endingAccumulated: number;
  /** Carrying value on the Balance Sheet as of `asOfISO` (0 if derecognized/disposed on or before `asOfISO`). */
  netCarryingValue: number;
  /** Net book value immediately prior to disposal (useful for gain/loss reporting). */
  nbvAtDisposal: number;
  disposalGain: number;
  isDisposedAsOf: boolean;
  isFullyDepreciated: boolean;
}

/**
 * Computes full PAS 16 / BIR Lapsing Schedule figures for a single asset as of `asOfISO`.
 * Guarantees `endingAccumulated = priorAccumulated + currentYearDepreciation` and matches
 * `buildDepreciationJE` to the exact centavo (including mid-year disposals).
 */
export function computeAssetLapsingRow(asset: DepreciableAsset, asOfISO: string): AssetLapsingRowSummary {
  const cost = Math.max(0, Number(asset.cost) || 0);
  const salvage = Math.min(cost, Math.max(0, Number(asset.salvageValue) || 0));
  const priorEnd = priorYearEndISO(asOfISO);

  const asOfParsed = parseIsoYmd(asOfISO);
  const dispParsed = asset.disposed && asset.disposalDate ? parseIsoYmd(asset.disposalDate) : null;
  const isDisposedAsOf = Boolean(
    asset.disposed && (!dispParsed || !asOfParsed || toUtcMs(dispParsed) <= toUtcMs(asOfParsed))
  );
  const disposedBeforeYear = Boolean(
    asset.disposed && asset.disposalDate && asset.disposalDate <= priorEnd
  );

  const priorAccumulated = accumulatedDepreciation(asset, priorEnd);
  const accAsOf = accumulatedDepreciation(asset, asOfISO);
  const currentYearDepreciation = disposedBeforeYear
    ? 0
    : Math.max(0, Math.round((accAsOf - priorAccumulated) * 100) / 100);
  const endingAccumulated = Math.round((priorAccumulated + currentYearDepreciation) * 100) / 100;

  const nbvAtDisposal = isDisposedAsOf
    ? netBookValue(asset, asset.disposalDate || asOfISO)
    : Math.round((cost - endingAccumulated) * 100) / 100;
  const netCarryingValue = isDisposedAsOf ? 0 : Math.max(0, Math.round((cost - endingAccumulated) * 100) / 100);
  const disposalGain = isDisposedAsOf
    ? disposalGainLoss(asset, asset.disposalDate || asOfISO, Number(asset.disposalProceeds) || 0)
    : 0;
  const depreciableBase = Math.max(0, cost - salvage);
  const isFullyDepreciated = !isDisposedAsOf && depreciableBase > 0 && endingAccumulated >= depreciableBase - 0.005;

  return {
    priorAccumulated,
    currentYearDepreciation,
    endingAccumulated,
    netCarryingValue,
    nbvAtDisposal,
    disposalGain,
    isDisposedAsOf,
    isFullyDepreciated,
  };
}

export interface JournalLine { accountName: string; debit: number; credit: number; }

/** Build the auto-JE for period depreciation: Dr Depreciation Expense / Cr Accumulated Depreciation. */
export function buildDepreciationJE(assets: DepreciableAsset[], asOfISO: string): JournalLine[] {
  let total = 0;
  for (const a of assets) {
    total += computeAssetLapsingRow(a, asOfISO).currentYearDepreciation;
  }
  total = Math.round(total * 100) / 100;
  if (total <= 0) return [];
  return [
    { accountName: 'Depreciation Expense', debit: total, credit: 0 },
    { accountName: 'Accumulated Depreciation', debit: 0, credit: total },
  ];
}

export const DEPRECIATION_METHODS: { value: DepreciationMethod; label: string }[] = [
  { value: 'straight-line', label: 'Straight-Line' },
  { value: 'declining-balance', label: 'Declining Balance (2×)' },
  { value: 'sum-of-years', label: 'Sum-of-Years Digits' },
];
