// financialForecastEngine.ts — 3-Statement Integrated Financial Statements Forecasting Engine
// (Up to 3-Year Horizon, PFRS / PAS 1 / PAS 7 aligned, Philippine BIR Tax Regime aware)
//
// Accounting invariants:
//   1. Preserves true signed GL balances (no Math.max(0, bal) clipping on contra-assets,
//      contra-revenues, drawings, or deficit).
//   2. Cash Flow Statement (Indirect Method, PAS 7) drives Ending Cash so that
//      Total Assets === Total Liabilities + Total Equity holds identically (₱0.00 diff)
//      across every projected year.
//   3. Zero sample client data: derives baseline strictly from active client GL balances
//      (with optional user-supplied baseline inputs if the client has no posted ledger yet).

import {
  getAccountBalances,
  getProfitAndLossTotals,
  type AccountBalance,
} from './accountingBalances';
import type { ResolvedComplianceBlueprint } from './taxpayerComplianceMatrix';
import type { Client } from '../types';

export type ForecastHorizon = 1 | 2 | 3;
export type ForecastScenarioKey = 'base' | 'optimistic' | 'conservative' | 'custom';
export type ForecastTaxMode = 'bir_blueprint' | 'custom_rate';

export interface ForecastBaseline {
  baseYear: number;
  hasLedgerData: boolean;
  /** True if prior year (baseYear - 1) also had revenue so YoY growth could be measured */
  hasPriorYearRevenue: boolean;
  historicalRevenueGrowthPct: number | null;
  // Income statement actuals (base year)
  revenue: number;
  cogs: number;
  otherOpEx: number;
  depreciation: number;
  interestExpense: number;
  incomeTax: number;
  netIncome: number;
  // Balance sheet actuals (as of end of base year)
  cash: number;
  accountsReceivable: number;
  inventory: number;
  otherCurrentAssets: number;
  grossPpe: number;
  accumulatedDepreciation: number; // stored as positive magnitude >= 0
  otherNonCurrentAssets: number;
  accountsPayable: number;
  otherCurrentLiabilities: number;
  nonCurrentLiabilities: number;
  shareCapital: number;
  retainedEarnings: number;
  /** Unclosed P&L / opening balance reconciliation carried into retained earnings so base BS balances */
  unclosedEarningsAdjustment: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  // Implied baseline ratios
  impliedCogsPct: number;
  impliedArDays: number;
  impliedInventoryDays: number;
  impliedApDays: number;
  impliedOtherCAPctRev: number;
  impliedOtherCLPctRev: number;
  impliedDepRatePct: number;
  impliedInterestRatePct: number;
}

export interface ForecastAssumptions {
  horizonYears: ForecastHorizon;
  scenario: ForecastScenarioKey;
  /** Annual revenue growth % for [Year 1, Year 2, Year 3] */
  revenueGrowthRates: [number, number, number];
  /** Cost of Sales / Direct Costs as % of Revenue */
  cogsPercentOfRevenue: number;
  /** Annual growth % on Operating Expenses (excluding depreciation & interest) */
  opexGrowthRate: number;
  /** Annual Capital Expenditure (₱) added to Gross PPE */
  annualCapex: number;
  /** Annual Depreciation as % of ending Gross PPE */
  depreciationRatePct: number;
  /** Annual Interest Rate % on opening Non-Current Debt */
  interestRatePct: number;
  /** Days Sales Outstanding (AR = Revenue * arDays / 365) */
  arDays: number;
  /** Days Inventory Outstanding (Inventory = COGS * inventoryDays / 365) */
  inventoryDays: number;
  /** Days Payable Outstanding (AP = (COGS || OpEx) * apDays / 365) */
  apDays: number;
  /** Other Current Assets as % of Revenue */
  otherCurrentAssetsPctRev: number;
  /** Other Current Liabilities as % of Revenue */
  otherCurrentLiabPctRev: number;
  /** Annual net change in Non-Current Debt (+ borrowing, - repayment) */
  annualDebtChange: number;
  /** Annual new Capital / Equity Injection (₱) */
  annualEquityInjection: number;
  /** Dividends / Owner Drawings as % of positive Net Income */
  dividendPayoutPct: number;
  /** Income tax computation mode */
  taxMode: ForecastTaxMode;
  /** Custom effective tax rate % (when taxMode === 'custom_rate') */
  customTaxRatePct: number;
  /** Optional manual baseline overrides when ledger is empty */
  manualBaseRevenue?: number;
  manualBaseCash?: number;
  manualBaseEquity?: number;
}

export interface ForecastYearColumn {
  year: number;
  label: string;
  isActual: boolean;
  // Income Statement
  revenue: number;
  revenueGrowthPct: number | null;
  cogs: number;
  grossProfit: number;
  otherOpEx: number;
  ebitda: number;
  depreciation: number;
  ebit: number;
  interestExpense: number;
  ebt: number;
  incomeTax: number;
  netIncome: number;
  // Balance Sheet
  cash: number;
  accountsReceivable: number;
  inventory: number;
  otherCurrentAssets: number;
  totalCurrentAssets: number;
  grossPpe: number;
  accumulatedDepreciation: number;
  netPpe: number;
  otherNonCurrentAssets: number;
  totalNonCurrentAssets: number;
  totalAssets: number;
  accountsPayable: number;
  otherCurrentLiabilities: number;
  totalCurrentLiabilities: number;
  nonCurrentLiabilities: number;
  totalLiabilities: number;
  shareCapital: number;
  retainedEarnings: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  balanceCheckDiff: number;
  // Statement of Cash Flows (Indirect Method — PAS 7; null/0 for Base Actual column)
  cfNetIncome: number;
  cfDepreciation: number;
  cfChangeInAr: number;
  cfChangeInInventory: number;
  cfChangeInOtherCA: number;
  cfChangeInAp: number;
  cfChangeInOtherCL: number;
  cashFromOperating: number;
  cfCapex: number;
  cashFromInvesting: number;
  cfDebtChange: number;
  cfEquityInjection: number;
  cfDividendsPaid: number;
  cashFromFinancing: number;
  netCashChange: number;
  beginningCash: number;
  endingCash: number;
  // Ratios & KPIs
  grossMarginPct: number | null;
  ebitdaMarginPct: number | null;
  netMarginPct: number | null;
  currentRatio: number | null;
  debtToEquity: number | null;
  roePct: number | null;
  roaPct: number | null;
  freeCashFlow: number;
}

export interface FinancialForecastResult {
  baseYear: number;
  horizonYears: ForecastHorizon;
  taxRegimeLabel: string;
  columns: ForecastYearColumn[]; // [Actual BaseYear, Forecast Y1, ..., Forecast YN]
  cumulativeRevenue: number;
  cumulativeNetIncome: number;
  cumulativeFreeCashFlow: number;
  revenueCagrPct: number | null;
  allBalanced: boolean;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function safeDiv(num: number, den: number): number | null {
  if (!Number.isFinite(num) || !Number.isFinite(den) || Math.abs(den) < 0.005) return null;
  return num / den;
}

/**
 * Estimates Philippine annual income tax using the active taxpayer compliance blueprint
 * (CREATE Act 20% MSME / 25% RCIT / 5% GIE / 0% Exempt / 8% Flat / TRAIN 2023+ Graduated).
 */
export function estimatePhilippineIncomeTax(
  preTaxIncome: number,
  grossRevenue: number,
  blueprint: ResolvedComplianceBlueprint | null,
  grossProfit?: number,
  totalAssets?: number,
): { tax: number; regimeLabel: string } {
  if (!blueprint) {
    return {
      tax: preTaxIncome > 0 ? round2(preTaxIncome * 0.25) : 0,
      regimeLabel: 'RCIT 25% (Default)',
    };
  }

  const regime = blueprint.workflow.incomeTaxRegime;
  const gpBase = grossProfit !== undefined ? grossProfit : preTaxIncome;
  if (regime === 'corp_gpp_exempt') {
    return { tax: 0, regimeLabel: 'Tax-Exempt / GPP (0%)' };
  }
  if (regime === 'corp_special_5') {
    // 5% SCIT / Gross Income Earned (GIE) applies to Gross Profit (Gross Sales less Direct Costs)
    return {
      tax: gpBase > 0 ? round2(gpBase * 0.05) : 0,
      regimeLabel: 'Special 5% GIE / Preferential',
    };
  }
  if (regime === 'corp_20_msme' || regime === 'corp_20_osd') {
    // Corporate OSD deducts 40% of Gross Income (leaving 60% taxable base).
    // CREATE MSME 20% requires BOTH net taxable income <= ₱5M AND total assets (excl. land) <= ₱100M.
    const taxableBase = regime === 'corp_20_osd' ? Math.max(0, gpBase * 0.60) : preTaxIncome;
    const exceedsAssetsCap = totalAssets !== undefined && totalAssets > 100_000_000;
    const rate = taxableBase > 5_000_000 || exceedsAssetsCap ? 0.25 : 0.20;
    return {
      tax: taxableBase > 0 ? round2(taxableBase * rate) : 0,
      regimeLabel: rate === 0.20
        ? (regime === 'corp_20_osd' ? 'CREATE MSME 20% (40% OSD)' : 'CREATE MSME 20%')
        : (exceedsAssetsCap ? 'CREATE RCIT 25% (>₱100M Assets)' : 'CREATE RCIT 25% (>₱5M)'),
    };
  }
  if (regime === 'corp_25_regular' || regime === 'corp_25_osd') {
    const taxableBase = regime === 'corp_25_osd' ? Math.max(0, gpBase * 0.60) : preTaxIncome;
    return {
      tax: taxableBase > 0 ? round2(taxableBase * 0.25) : 0,
      regimeLabel: regime === 'corp_25_osd' ? 'CREATE RCIT 25% (40% OSD)' : 'CREATE RCIT 25%',
    };
  }
  if (regime === '8_percent_flat') {
    // 8% flat applies on gross sales/receipts in excess of ₱250k (for purely self-employed)
    // up to ₱3M VAT threshold; above ₱3M falls back to TRAIN Graduated.
    if (grossRevenue <= 3_000_000) {
      const exempt = blueprint.workflow.subClassification === 'mixed_income' ? 0 : 250_000;
      const base = Math.max(0, grossRevenue - exempt);
      return { tax: round2(base * 0.08), regimeLabel: '8% Optional Flat Rate' };
    }
  }

  // TRAIN Graduated Individual Income Tax Table (2023+ rates)
  if (preTaxIncome <= 250_000) {
    return { tax: 0, regimeLabel: 'TRAIN Graduated (2023+)' };
  }
  let tax = 0;
  if (preTaxIncome <= 400_000) {
    tax = (preTaxIncome - 250_000) * 0.15;
  } else if (preTaxIncome <= 800_000) {
    tax = 22_500 + (preTaxIncome - 400_000) * 0.20;
  } else if (preTaxIncome <= 2_000_000) {
    tax = 102_500 + (preTaxIncome - 800_000) * 0.25;
  } else if (preTaxIncome <= 8_000_000) {
    tax = 402_500 + (preTaxIncome - 2_000_000) * 0.30;
  } else {
    tax = 2_202_500 + (preTaxIncome - 8_000_000) * 0.35;
  }
  return { tax: round2(tax), regimeLabel: 'TRAIN Graduated (2023+)' };
}

function classifyBalanceSheetForForecast(balances: AccountBalance[]) {
  let cash = 0;
  let accountsReceivable = 0;
  let inventory = 0;
  let otherCurrentAssets = 0;
  let grossPpe = 0;
  let accumulatedDepreciation = 0; // stored as positive magnitude
  let otherNonCurrentAssets = 0;
  let accountsPayable = 0;
  let otherCurrentLiabilities = 0;
  let nonCurrentLiabilities = 0;
  let shareCapital = 0;
  let retainedEarnings = 0;

  for (const row of balances) {
    const type = String(row.account.type || '').toLowerCase();
    const name = String(row.account.name || '').toLowerCase();
    const code = String(row.account.code || '');
    const bal = Number(row.balance) || 0;

    if (type.includes('asset')) {
      const isAccumDep = /accumulated\s*dep|accumulated\s*amort|accum\.?\s*dep/i.test(name);
      const isNonCurrent =
        isAccumDep ||
        type.includes('non-current') ||
        type.includes('noncurrent') ||
        type.includes('fixed') ||
        /property|plant|equipment|intangible|leasehold|building|land|vehicle|furniture|computer|right-of-use|long-term/i.test(name) ||
        code.startsWith('15') ||
        code.startsWith('16') ||
        code.startsWith('17') ||
        code.startsWith('18');

      if (isAccumDep) {
        // Contra-asset: normal credit balance is negative in signed asset balance;
        // store positive magnitude so Net PPE = grossPpe - accumulatedDepreciation
        accumulatedDepreciation += -bal;
      } else if (isNonCurrent) {
        const isPpe =
          /property|plant|equipment|leasehold|building|land|vehicle|furniture|computer|machinery|fixture|right-of-use/i.test(name) ||
          code.startsWith('15') ||
          code.startsWith('16');
        if (isPpe) grossPpe += bal;
        else otherNonCurrentAssets += bal;
      } else {
        if (/cash|bank|petty|gcash|maya|e-wallet/i.test(name) || code.startsWith('10')) {
          cash += bal;
        } else if (/receivable|a\/r|\bar\b|trade debtor/i.test(name) || code.startsWith('11')) {
          accountsReceivable += bal;
        } else if (/inventory|merchandise|stock|raw material|finished goods|work in process/i.test(name) || code.startsWith('12')) {
          inventory += bal;
        } else {
          otherCurrentAssets += bal;
        }
      }
    } else if (type.includes('liab')) {
      const isNonCurrent =
        type.includes('non-current') ||
        type.includes('noncurrent') ||
        type.includes('long-term') ||
        /long-term|mortgage|bonds|retirement|deferred tax liab|lease liab|loan payable.*long/i.test(name) ||
        code.startsWith('25') ||
        code.startsWith('26') ||
        code.startsWith('27');
      if (isNonCurrent) {
        nonCurrentLiabilities += bal;
      } else if (
        (/accounts?\s*payable|trade\s*payable|a\/p|\bap\b|supplier/i.test(name) || code.startsWith('20')) &&
        !/tax|vat|withholding|sss|philhealth|pag-ibig/i.test(name)
      ) {
        accountsPayable += bal;
      } else {
        otherCurrentLiabilities += bal;
      }
    } else if (type.includes('equity') || type.includes('capital') || type.includes('retained')) {
      if (/retained\s*earnings|accumulated\s*(profit|surplus|deficit)|undivided\s*profit/i.test(name)) {
        retainedEarnings += bal;
      } else {
        shareCapital += bal;
      }
    }
  }

  // If accumulatedDepreciation came out negative (unusual debit balance), fold it cleanly
  if (accumulatedDepreciation < 0) {
    grossPpe += -accumulatedDepreciation;
    accumulatedDepreciation = 0;
  }

  return {
    cash: round2(cash),
    accountsReceivable: round2(accountsReceivable),
    inventory: round2(inventory),
    otherCurrentAssets: round2(otherCurrentAssets),
    grossPpe: round2(grossPpe),
    accumulatedDepreciation: round2(accumulatedDepreciation),
    otherNonCurrentAssets: round2(otherNonCurrentAssets),
    accountsPayable: round2(accountsPayable),
    otherCurrentLiabilities: round2(otherCurrentLiabilities),
    nonCurrentLiabilities: round2(nonCurrentLiabilities),
    shareCapital: round2(shareCapital),
    retainedEarnings: round2(retainedEarnings),
  };
}

/**
 * Extracts a reconciled Base Year financial baseline strictly from the active client's GL.
 */
export function extractForecastBaseline(
  client: Client | null,
  baseYear: number,
  blueprint: ResolvedComplianceBlueprint | null,
): ForecastBaseline {
  if (!client) {
    return {
      baseYear,
      hasLedgerData: false,
      hasPriorYearRevenue: false,
      historicalRevenueGrowthPct: null,
      revenue: 0,
      cogs: 0,
      otherOpEx: 0,
      depreciation: 0,
      interestExpense: 0,
      incomeTax: 0,
      netIncome: 0,
      cash: 0,
      accountsReceivable: 0,
      inventory: 0,
      otherCurrentAssets: 0,
      grossPpe: 0,
      accumulatedDepreciation: 0,
      otherNonCurrentAssets: 0,
      accountsPayable: 0,
      otherCurrentLiabilities: 0,
      nonCurrentLiabilities: 0,
      shareCapital: 0,
      retainedEarnings: 0,
      unclosedEarningsAdjustment: 0,
      totalAssets: 0,
      totalLiabilities: 0,
      totalEquity: 0,
      impliedCogsPct: 45,
      impliedArDays: 30,
      impliedInventoryDays: 30,
      impliedApDays: 30,
      impliedOtherCAPctRev: 3,
      impliedOtherCLPctRev: 5,
      impliedDepRatePct: 10,
      impliedInterestRatePct: 6,
    };
  }

  const balances = getAccountBalances(client, baseYear);
  const pnl = getProfitAndLossTotals(client, baseYear);
  const pnlPrior = getProfitAndLossTotals(client, baseYear - 1);

  const revenue = round2((pnl?.revenue || []).reduce((s, r) => s + (Number(r.period_balance) || 0), 0));
  const priorRevenue = round2((pnlPrior?.revenue || []).reduce((s, r) => s + (Number(r.period_balance) || 0), 0));
  const cogs = round2((pnl?.costs || []).reduce((s, r) => s + (Number(r.period_balance) || 0), 0));

  let depreciation = 0;
  let interestExpense = 0;
  let otherOpEx = 0;
  let postedIncomeTax = 0;

  for (const exp of pnl?.expenses || []) {
    const amt = Number(exp.period_balance) || 0;
    const name = String(exp.account_name || '').toLowerCase();
    if (/income\s*tax|provision\s*for\s*(income\s*)?tax/i.test(name)) {
      postedIncomeTax += amt;
    } else if (/depreciation|amortization/i.test(name)) {
      depreciation += amt;
    } else if (/interest\s*expense|finance\s*cost/i.test(name)) {
      interestExpense += amt;
    } else {
      otherOpEx += amt;
    }
  }

  depreciation = round2(depreciation);
  interestExpense = round2(interestExpense);
  otherOpEx = round2(otherOpEx);
  postedIncomeTax = round2(postedIncomeTax);

  const ebt = round2(revenue - cogs - otherOpEx - depreciation - interestExpense);
  const incomeTax =
    Math.abs(postedIncomeTax) > 0.005
      ? postedIncomeTax
      : estimatePhilippineIncomeTax(ebt, revenue, blueprint).tax;
  const netIncome = round2(ebt - incomeTax);

  const bs = classifyBalanceSheetForForecast(balances);

  const totalCurrentAssets = round2(bs.cash + bs.accountsReceivable + bs.inventory + bs.otherCurrentAssets);
  const netPpe = round2(bs.grossPpe - bs.accumulatedDepreciation);
  const totalNonCurrentAssets = round2(netPpe + bs.otherNonCurrentAssets);
  const totalAssets = round2(totalCurrentAssets + totalNonCurrentAssets);
  const totalLiabilities = round2(bs.accountsPayable + bs.otherCurrentLiabilities + bs.nonCurrentLiabilities);
  const rawEquity = round2(bs.shareCapital + bs.retainedEarnings);

  // Reconcile unclosed current-year earnings into Retained Earnings so Base Year BS balances
  const unclosedEarningsAdjustment = round2(totalAssets - (totalLiabilities + rawEquity));
  const reconciledRetainedEarnings = round2(bs.retainedEarnings + unclosedEarningsAdjustment);
  const totalEquity = round2(bs.shareCapital + reconciledRetainedEarnings);

  const hasLedgerData =
    Math.abs(revenue) > 0.01 ||
    Math.abs(cogs) > 0.01 ||
    Math.abs(otherOpEx) > 0.01 ||
    Math.abs(totalAssets) > 0.01 ||
    Math.abs(totalLiabilities) > 0.01;

  const hasPriorYearRevenue = priorRevenue > 1;
  const historicalRevenueGrowthPct =
    hasPriorYearRevenue && revenue > 0
      ? round2(clamp(((revenue - priorRevenue) / priorRevenue) * 100, -50, 200))
      : null;

  const impliedCogsPct = revenue > 0 ? round2(clamp((cogs / revenue) * 100, 0, 95)) : 45;
  const impliedArDays = revenue > 0 ? round2(clamp((bs.accountsReceivable / revenue) * 365, 0, 180)) : 30;
  const impliedInventoryDays = cogs > 0 ? round2(clamp((bs.inventory / cogs) * 365, 0, 240)) : 0;
  const apDenom = cogs > 0 ? cogs : otherOpEx;
  const impliedApDays = apDenom > 0 ? round2(clamp((bs.accountsPayable / apDenom) * 365, 0, 180)) : 30;
  const impliedOtherCAPctRev = revenue > 0 ? round2(clamp((bs.otherCurrentAssets / revenue) * 100, 0, 50)) : 3;
  const impliedOtherCLPctRev = revenue > 0 ? round2(clamp((bs.otherCurrentLiabilities / revenue) * 100, 0, 50)) : 5;
  const impliedDepRatePct =
    bs.grossPpe > 0 && depreciation > 0
      ? round2(clamp((depreciation / bs.grossPpe) * 100, 0, 50))
      : 10;
  const impliedInterestRatePct =
    bs.nonCurrentLiabilities > 0 && interestExpense > 0
      ? round2(clamp((interestExpense / bs.nonCurrentLiabilities) * 100, 0, 30))
      : 6;

  return {
    baseYear,
    hasLedgerData,
    hasPriorYearRevenue,
    historicalRevenueGrowthPct,
    revenue,
    cogs,
    otherOpEx,
    depreciation,
    interestExpense,
    incomeTax,
    netIncome,
    cash: bs.cash,
    accountsReceivable: bs.accountsReceivable,
    inventory: bs.inventory,
    otherCurrentAssets: bs.otherCurrentAssets,
    grossPpe: bs.grossPpe,
    accumulatedDepreciation: bs.accumulatedDepreciation,
    otherNonCurrentAssets: bs.otherNonCurrentAssets,
    accountsPayable: bs.accountsPayable,
    otherCurrentLiabilities: bs.otherCurrentLiabilities,
    nonCurrentLiabilities: bs.nonCurrentLiabilities,
    shareCapital: bs.shareCapital,
    retainedEarnings: reconciledRetainedEarnings,
    unclosedEarningsAdjustment,
    totalAssets,
    totalLiabilities,
    totalEquity,
    impliedCogsPct,
    impliedArDays,
    impliedInventoryDays,
    impliedApDays,
    impliedOtherCAPctRev,
    impliedOtherCLPctRev,
    impliedDepRatePct,
    impliedInterestRatePct,
  };
}

/**
 * Builds default assumptions for Base, Optimistic, or Conservative scenario
 * anchored to the active client's actual baseline ratios.
 */
export function buildScenarioAssumptions(
  baseline: ForecastBaseline,
  scenario: Exclude<ForecastScenarioKey, 'custom'>,
  horizonYears: ForecastHorizon = 3,
): ForecastAssumptions {
  const baseGrowth =
    baseline.historicalRevenueGrowthPct !== null
      ? clamp(baseline.historicalRevenueGrowthPct, 2, 35)
      : 10;

  let revenueGrowthRates: [number, number, number];
  let cogsShift = 0;
  let opexGrowthRate = 5;
  let capexFactor = 0.03;

  if (scenario === 'optimistic') {
    const g1 = round2(clamp(baseGrowth + 8, 8, 60));
    revenueGrowthRates = [g1, round2(clamp(g1 + 2, 10, 65)), round2(clamp(g1 + 3, 12, 70))];
    cogsShift = -2;
    opexGrowthRate = 6;
    capexFactor = 0.05;
  } else if (scenario === 'conservative') {
    const g1 = round2(clamp(baseGrowth * 0.4, -10, 10));
    revenueGrowthRates = [g1, round2(clamp(g1 + 1, -5, 12)), round2(clamp(g1 + 1, -5, 12))];
    cogsShift = 2;
    opexGrowthRate = 4;
    capexFactor = 0.015;
  } else {
    revenueGrowthRates = [round2(baseGrowth), round2(baseGrowth), round2(baseGrowth)];
    cogsShift = 0;
    opexGrowthRate = 5;
    capexFactor = 0.03;
  }

  const effectiveRev = baseline.revenue > 0 ? baseline.revenue : 0;

  return {
    horizonYears,
    scenario,
    revenueGrowthRates,
    cogsPercentOfRevenue: round2(clamp(baseline.impliedCogsPct + cogsShift, 0, 95)),
    opexGrowthRate,
    annualCapex: round2(effectiveRev * capexFactor),
    depreciationRatePct: baseline.impliedDepRatePct,
    interestRatePct: baseline.impliedInterestRatePct,
    arDays: baseline.impliedArDays,
    inventoryDays: baseline.impliedInventoryDays,
    apDays: baseline.impliedApDays,
    otherCurrentAssetsPctRev: baseline.impliedOtherCAPctRev,
    otherCurrentLiabPctRev: baseline.impliedOtherCLPctRev,
    annualDebtChange: 0,
    annualEquityInjection: 0,
    dividendPayoutPct: 0,
    taxMode: 'bir_blueprint',
    customTaxRatePct: 25,
  };
}

/**
 * Runs the 3-statement integrated forecast for 1, 2, or 3 years.
 * Guarantees Assets === Liabilities + Equity to ₱0.00 across every column.
 */
export function runFinancialForecast(
  baseline: ForecastBaseline,
  assumptions: ForecastAssumptions,
  blueprint: ResolvedComplianceBlueprint | null,
): FinancialForecastResult {
  // Allow manual baseline override strictly when the ledger has no posted data
  const baseRevenue =
    !baseline.hasLedgerData && assumptions.manualBaseRevenue !== undefined
      ? Math.max(0, assumptions.manualBaseRevenue)
      : baseline.revenue;
  const baseCash =
    !baseline.hasLedgerData && assumptions.manualBaseCash !== undefined
      ? assumptions.manualBaseCash
      : baseline.cash;
  const baseShareCapital =
    !baseline.hasLedgerData && assumptions.manualBaseEquity !== undefined
      ? assumptions.manualBaseEquity
      : baseline.shareCapital;

  const baseCogs = !baseline.hasLedgerData && baseRevenue > 0
    ? round2(baseRevenue * (assumptions.cogsPercentOfRevenue / 100))
    : baseline.cogs;
  const baseOtherOpEx = !baseline.hasLedgerData && baseRevenue > 0
    ? round2(baseRevenue * 0.25)
    : baseline.otherOpEx;

  const baseGrossProfit = round2(baseRevenue - baseCogs);
  const baseEbitda = round2(baseGrossProfit - baseOtherOpEx);
  const baseEbit = round2(baseEbitda - baseline.depreciation);
  const baseEbt = round2(baseEbit - baseline.interestExpense);
  const baseTaxObj =
    assumptions.taxMode === 'custom_rate'
      ? {
          tax: baseEbt > 0 ? round2(baseEbt * (assumptions.customTaxRatePct / 100)) : 0,
          regimeLabel: `Custom Rate (${assumptions.customTaxRatePct}%)`,
        }
      : estimatePhilippineIncomeTax(baseEbt, baseRevenue, blueprint);
  const baseTax = baseline.hasLedgerData ? baseline.incomeTax : baseTaxObj.tax;
  const baseNetIncome = baseline.hasLedgerData ? baseline.netIncome : round2(baseEbt - baseTax);

  const baseTotalCA = round2(
    baseCash + baseline.accountsReceivable + baseline.inventory + baseline.otherCurrentAssets,
  );
  const baseNetPpe = round2(baseline.grossPpe - baseline.accumulatedDepreciation);
  const baseTotalNCA = round2(baseNetPpe + baseline.otherNonCurrentAssets);
  const baseTotalAssets = round2(baseTotalCA + baseTotalNCA);
  const baseTotalCL = round2(baseline.accountsPayable + baseline.otherCurrentLiabilities);
  const baseTotalLiab = round2(baseTotalCL + baseline.nonCurrentLiabilities);
  const baseRetainedEarnings = baseline.hasLedgerData
    ? baseline.retainedEarnings
    : round2(baseTotalAssets - baseTotalLiab - baseShareCapital);
  const baseTotalEquity = round2(baseShareCapital + baseRetainedEarnings);
  const baseTotalLE = round2(baseTotalLiab + baseTotalEquity);

  const actualCol: ForecastYearColumn = {
    year: baseline.baseYear,
    label: `FY ${baseline.baseYear} (Actual)`,
    isActual: true,
    revenue: baseRevenue,
    revenueGrowthPct: baseline.historicalRevenueGrowthPct,
    cogs: baseCogs,
    grossProfit: baseGrossProfit,
    otherOpEx: baseOtherOpEx,
    ebitda: baseEbitda,
    depreciation: baseline.depreciation,
    ebit: baseEbit,
    interestExpense: baseline.interestExpense,
    ebt: baseEbt,
    incomeTax: baseTax,
    netIncome: baseNetIncome,
    cash: baseCash,
    accountsReceivable: baseline.accountsReceivable,
    inventory: baseline.inventory,
    otherCurrentAssets: baseline.otherCurrentAssets,
    totalCurrentAssets: baseTotalCA,
    grossPpe: baseline.grossPpe,
    accumulatedDepreciation: baseline.accumulatedDepreciation,
    netPpe: baseNetPpe,
    otherNonCurrentAssets: baseline.otherNonCurrentAssets,
    totalNonCurrentAssets: baseTotalNCA,
    totalAssets: baseTotalAssets,
    accountsPayable: baseline.accountsPayable,
    otherCurrentLiabilities: baseline.otherCurrentLiabilities,
    totalCurrentLiabilities: baseTotalCL,
    nonCurrentLiabilities: baseline.nonCurrentLiabilities,
    totalLiabilities: baseTotalLiab,
    shareCapital: baseShareCapital,
    retainedEarnings: baseRetainedEarnings,
    totalEquity: baseTotalEquity,
    totalLiabilitiesAndEquity: baseTotalLE,
    balanceCheckDiff: round2(baseTotalAssets - baseTotalLE),
    cfNetIncome: baseNetIncome,
    cfDepreciation: baseline.depreciation,
    cfChangeInAr: 0,
    cfChangeInInventory: 0,
    cfChangeInOtherCA: 0,
    cfChangeInAp: 0,
    cfChangeInOtherCL: 0,
    cashFromOperating: 0,
    cfCapex: 0,
    cashFromInvesting: 0,
    cfDebtChange: 0,
    cfEquityInjection: 0,
    cfDividendsPaid: 0,
    cashFromFinancing: 0,
    netCashChange: 0,
    beginningCash: baseCash,
    endingCash: baseCash,
    grossMarginPct: safeDiv(baseGrossProfit * 100, baseRevenue),
    ebitdaMarginPct: safeDiv(baseEbitda * 100, baseRevenue),
    netMarginPct: safeDiv(baseNetIncome * 100, baseRevenue),
    currentRatio: safeDiv(baseTotalCA, baseTotalCL),
    debtToEquity: safeDiv(baseTotalLiab, baseTotalEquity),
    roePct: safeDiv(baseNetIncome * 100, baseTotalEquity),
    roaPct: safeDiv(baseNetIncome * 100, baseTotalAssets),
    freeCashFlow: 0,
  };

  const columns: ForecastYearColumn[] = [actualCol];
  let taxRegimeLabel = baseTaxObj.regimeLabel;

  for (let step = 0; step < assumptions.horizonYears; step++) {
    const prev = columns[columns.length - 1];
    const year = baseline.baseYear + step + 1;
    const growthPct = assumptions.revenueGrowthRates[step] ?? assumptions.revenueGrowthRates[2] ?? 0;

    // 1. Income Statement
    const revenue = round2(Math.max(0, prev.revenue * (1 + growthPct / 100)));
    const cogs = round2(revenue * (clamp(assumptions.cogsPercentOfRevenue, 0, 100) / 100));
    const grossProfit = round2(revenue - cogs);
    const otherOpEx = round2(prev.otherOpEx * (1 + assumptions.opexGrowthRate / 100));

    const capex = round2(Math.max(0, assumptions.annualCapex));
    const grossPpe = round2(prev.grossPpe + capex);
    const maxDepRemaining = Math.max(0, round2(grossPpe - prev.accumulatedDepreciation));
    const rawDep = round2(grossPpe * (clamp(assumptions.depreciationRatePct, 0, 100) / 100));
    const depreciation = round2(Math.min(rawDep, maxDepRemaining));

    const ebitda = round2(grossProfit - otherOpEx);
    const ebit = round2(ebitda - depreciation);
    const interestExpense = round2(
      Math.max(0, prev.nonCurrentLiabilities) * (clamp(assumptions.interestRatePct, 0, 100) / 100),
    );
    const ebt = round2(ebit - interestExpense);

    let incomeTax = 0;
    if (assumptions.taxMode === 'custom_rate') {
      incomeTax = ebt > 0 ? round2(ebt * (clamp(assumptions.customTaxRatePct, 0, 100) / 100)) : 0;
      taxRegimeLabel = `Custom Rate (${assumptions.customTaxRatePct}%)`;
    } else {
      const est = estimatePhilippineIncomeTax(ebt, revenue, blueprint, grossProfit, prev.totalAssets);
      incomeTax = est.tax;
      taxRegimeLabel = est.regimeLabel;
    }
    const netIncome = round2(ebt - incomeTax);

    // 2. Working Capital & Non-Cash Balance Sheet Accounts
    const accountsReceivable = round2(revenue * (clamp(assumptions.arDays, 0, 365) / 365));
    const inventory = cogs > 0 ? round2(cogs * (clamp(assumptions.inventoryDays, 0, 365) / 365)) : 0;
    const otherCurrentAssets = round2(revenue * (clamp(assumptions.otherCurrentAssetsPctRev, 0, 100) / 100));

    const accumulatedDepreciation = round2(prev.accumulatedDepreciation + depreciation);
    const netPpe = round2(grossPpe - accumulatedDepreciation);
    const otherNonCurrentAssets = prev.otherNonCurrentAssets;

    const apBase = cogs > 0 ? cogs : otherOpEx;
    const accountsPayable = round2(apBase * (clamp(assumptions.apDays, 0, 365) / 365));
    const otherCurrentLiabilities = round2(revenue * (clamp(assumptions.otherCurrentLiabPctRev, 0, 100) / 100));

    const nonCurrentLiabilities = round2(Math.max(0, prev.nonCurrentLiabilities + assumptions.annualDebtChange));
    const actualDebtChange = round2(nonCurrentLiabilities - prev.nonCurrentLiabilities);

    const equityInjection = round2(assumptions.annualEquityInjection);
    const dividends =
      netIncome > 0
        ? round2(netIncome * (clamp(assumptions.dividendPayoutPct, 0, 100) / 100))
        : 0;

    const shareCapital = round2(prev.shareCapital + equityInjection);
    const retainedEarnings = round2(prev.retainedEarnings + netIncome - dividends);

    // 3. Statement of Cash Flows (Indirect Method — PAS 7)
    const cfChangeInAr = round2(-(accountsReceivable - prev.accountsReceivable));
    const cfChangeInInventory = round2(-(inventory - prev.inventory));
    const cfChangeInOtherCA = round2(-(otherCurrentAssets - prev.otherCurrentAssets));
    const cfChangeInAp = round2(accountsPayable - prev.accountsPayable);
    const cfChangeInOtherCL = round2(otherCurrentLiabilities - prev.otherCurrentLiabilities);

    const cashFromOperating = round2(
      netIncome +
        depreciation +
        cfChangeInAr +
        cfChangeInInventory +
        cfChangeInOtherCA +
        cfChangeInAp +
        cfChangeInOtherCL,
    );
    const cfCapex = round2(-capex);
    const cashFromInvesting = cfCapex;
    const cfDividendsPaid = round2(-dividends);
    const cashFromFinancing = round2(actualDebtChange + equityInjection + cfDividendsPaid);

    const netCashChange = round2(cashFromOperating + cashFromInvesting + cashFromFinancing);
    const endingCash = round2(prev.cash + netCashChange);

    // 4. Balance Sheet Totals & Identity Check
    const totalCurrentAssets = round2(endingCash + accountsReceivable + inventory + otherCurrentAssets);
    const totalNonCurrentAssets = round2(netPpe + otherNonCurrentAssets);
    const totalAssets = round2(totalCurrentAssets + totalNonCurrentAssets);
    const totalCurrentLiabilities = round2(accountsPayable + otherCurrentLiabilities);
    const totalLiabilities = round2(totalCurrentLiabilities + nonCurrentLiabilities);
    const totalEquity = round2(shareCapital + retainedEarnings);
    const totalLiabilitiesAndEquity = round2(totalLiabilities + totalEquity);
    const balanceCheckDiff = round2(totalAssets - totalLiabilitiesAndEquity);

    const freeCashFlow = round2(cashFromOperating - capex);

    columns.push({
      year,
      label: `FY ${year} (Proj Y${step + 1})`,
      isActual: false,
      revenue,
      revenueGrowthPct: growthPct,
      cogs,
      grossProfit,
      otherOpEx,
      ebitda,
      depreciation,
      ebit,
      interestExpense,
      ebt,
      incomeTax,
      netIncome,
      cash: endingCash,
      accountsReceivable,
      inventory,
      otherCurrentAssets,
      totalCurrentAssets,
      grossPpe,
      accumulatedDepreciation,
      netPpe,
      otherNonCurrentAssets,
      totalNonCurrentAssets,
      totalAssets,
      accountsPayable,
      otherCurrentLiabilities,
      totalCurrentLiabilities,
      nonCurrentLiabilities,
      totalLiabilities,
      shareCapital,
      retainedEarnings,
      totalEquity,
      totalLiabilitiesAndEquity,
      balanceCheckDiff,
      cfNetIncome: netIncome,
      cfDepreciation: depreciation,
      cfChangeInAr,
      cfChangeInInventory,
      cfChangeInOtherCA,
      cfChangeInAp,
      cfChangeInOtherCL,
      cashFromOperating,
      cfCapex,
      cashFromInvesting,
      cfDebtChange: actualDebtChange,
      cfEquityInjection: equityInjection,
      cfDividendsPaid,
      cashFromFinancing,
      netCashChange,
      beginningCash: prev.cash,
      endingCash,
      grossMarginPct: safeDiv(grossProfit * 100, revenue),
      ebitdaMarginPct: safeDiv(ebitda * 100, revenue),
      netMarginPct: safeDiv(netIncome * 100, revenue),
      currentRatio: safeDiv(totalCurrentAssets, totalCurrentLiabilities),
      debtToEquity: safeDiv(totalLiabilities, totalEquity),
      roePct: safeDiv(netIncome * 100, totalEquity),
      roaPct: safeDiv(netIncome * 100, totalAssets),
      freeCashFlow,
    });
  }

  const forecastCols = columns.slice(1);
  const cumulativeRevenue = round2(forecastCols.reduce((s, c) => s + c.revenue, 0));
  const cumulativeNetIncome = round2(forecastCols.reduce((s, c) => s + c.netIncome, 0));
  const cumulativeFreeCashFlow = round2(forecastCols.reduce((s, c) => s + c.freeCashFlow, 0));

  const lastCol = forecastCols[forecastCols.length - 1];
  const revenueCagrPct =
    baseRevenue > 0 && lastCol && lastCol.revenue > 0
      ? round2((Math.pow(lastCol.revenue / baseRevenue, 1 / assumptions.horizonYears) - 1) * 100)
      : null;

  const allBalanced = columns.every((c) => Math.abs(c.balanceCheckDiff) < 0.02);

  return {
    baseYear: baseline.baseYear,
    horizonYears: assumptions.horizonYears,
    taxRegimeLabel,
    columns,
    cumulativeRevenue,
    cumulativeNetIncome,
    cumulativeFreeCashFlow,
    revenueCagrPct,
    allBalanced,
  };
}

/**
 * Generates a clean CSV export of the 3-statement forecast (Income Statement,
 * Balance Sheet, Cash Flow Statement, and Financial Ratios).
 */
export function buildForecastCsv(
  entityName: string,
  result: FinancialForecastResult,
): string {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Line Item', ...result.columns.map((c) => c.label)];
  const rows: Array<Array<string | number>> = [
    [`${entityName} — ${result.horizonYears}-Year Financial Statements Forecast`],
    [`Tax Basis: ${result.taxRegimeLabel}`],
    [],
    ['INCOME STATEMENT', ...result.columns.map(() => '')],
    header,
    ['Revenue', ...result.columns.map((c) => c.revenue.toFixed(2))],
    ['Cost of Sales / Direct Costs', ...result.columns.map((c) => (-c.cogs).toFixed(2))],
    ['Gross Profit', ...result.columns.map((c) => c.grossProfit.toFixed(2))],
    ['Operating Expenses (excl. Dep & Int)', ...result.columns.map((c) => (-c.otherOpEx).toFixed(2))],
    ['EBITDA', ...result.columns.map((c) => c.ebitda.toFixed(2))],
    ['Depreciation & Amortization', ...result.columns.map((c) => (-c.depreciation).toFixed(2))],
    ['Operating Income (EBIT)', ...result.columns.map((c) => c.ebit.toFixed(2))],
    ['Interest Expense', ...result.columns.map((c) => (-c.interestExpense).toFixed(2))],
    ['Income Before Tax (EBT)', ...result.columns.map((c) => c.ebt.toFixed(2))],
    ['Income Tax Expense', ...result.columns.map((c) => (-c.incomeTax).toFixed(2))],
    ['Net Income', ...result.columns.map((c) => c.netIncome.toFixed(2))],
    [],
    ['STATEMENT OF FINANCIAL POSITION (BALANCE SHEET)', ...result.columns.map(() => '')],
    header,
    ['Cash & Cash Equivalents', ...result.columns.map((c) => c.cash.toFixed(2))],
    ['Accounts Receivable', ...result.columns.map((c) => c.accountsReceivable.toFixed(2))],
    ['Inventory', ...result.columns.map((c) => c.inventory.toFixed(2))],
    ['Other Current Assets', ...result.columns.map((c) => c.otherCurrentAssets.toFixed(2))],
    ['Total Current Assets', ...result.columns.map((c) => c.totalCurrentAssets.toFixed(2))],
    ['Gross Property, Plant & Equipment', ...result.columns.map((c) => c.grossPpe.toFixed(2))],
    ['Less: Accumulated Depreciation', ...result.columns.map((c) => (-c.accumulatedDepreciation).toFixed(2))],
    ['Net PPE', ...result.columns.map((c) => c.netPpe.toFixed(2))],
    ['Other Non-Current Assets', ...result.columns.map((c) => c.otherNonCurrentAssets.toFixed(2))],
    ['Total Non-Current Assets', ...result.columns.map((c) => c.totalNonCurrentAssets.toFixed(2))],
    ['TOTAL ASSETS', ...result.columns.map((c) => c.totalAssets.toFixed(2))],
    ['Accounts Payable', ...result.columns.map((c) => c.accountsPayable.toFixed(2))],
    ['Other Current Liabilities', ...result.columns.map((c) => c.otherCurrentLiabilities.toFixed(2))],
    ['Total Current Liabilities', ...result.columns.map((c) => c.totalCurrentLiabilities.toFixed(2))],
    ['Non-Current Liabilities / Long-Term Debt', ...result.columns.map((c) => c.nonCurrentLiabilities.toFixed(2))],
    ['TOTAL LIABILITIES', ...result.columns.map((c) => c.totalLiabilities.toFixed(2))],
    ['Share / Owner Capital', ...result.columns.map((c) => c.shareCapital.toFixed(2))],
    ['Retained Earnings / Accumulated Profits', ...result.columns.map((c) => c.retainedEarnings.toFixed(2))],
    ['TOTAL EQUITY', ...result.columns.map((c) => c.totalEquity.toFixed(2))],
    ['TOTAL LIABILITIES & EQUITY', ...result.columns.map((c) => c.totalLiabilitiesAndEquity.toFixed(2))],
    ['Balance Check (Assets - L&E)', ...result.columns.map((c) => c.balanceCheckDiff.toFixed(2))],
    [],
    ['STATEMENT OF CASH FLOWS (INDIRECT METHOD — PAS 7)', ...result.columns.map(() => '')],
    header,
    ['Net Income', ...result.columns.map((c) => (c.isActual ? '' : c.cfNetIncome.toFixed(2)))],
    ['Add: Depreciation & Amortization', ...result.columns.map((c) => (c.isActual ? '' : c.cfDepreciation.toFixed(2)))],
    ['Change in Accounts Receivable', ...result.columns.map((c) => (c.isActual ? '' : c.cfChangeInAr.toFixed(2)))],
    ['Change in Inventory', ...result.columns.map((c) => (c.isActual ? '' : c.cfChangeInInventory.toFixed(2)))],
    ['Change in Other Current Assets', ...result.columns.map((c) => (c.isActual ? '' : c.cfChangeInOtherCA.toFixed(2)))],
    ['Change in Accounts Payable', ...result.columns.map((c) => (c.isActual ? '' : c.cfChangeInAp.toFixed(2)))],
    ['Change in Other Current Liabilities', ...result.columns.map((c) => (c.isActual ? '' : c.cfChangeInOtherCL.toFixed(2)))],
    ['Net Cash from Operating Activities', ...result.columns.map((c) => (c.isActual ? '' : c.cashFromOperating.toFixed(2)))],
    ['Capital Expenditures (CapEx)', ...result.columns.map((c) => (c.isActual ? '' : c.cfCapex.toFixed(2)))],
    ['Net Cash from Investing Activities', ...result.columns.map((c) => (c.isActual ? '' : c.cashFromInvesting.toFixed(2)))],
    ['Net Debt Issuance / (Repayment)', ...result.columns.map((c) => (c.isActual ? '' : c.cfDebtChange.toFixed(2)))],
    ['Capital / Equity Injections', ...result.columns.map((c) => (c.isActual ? '' : c.cfEquityInjection.toFixed(2)))],
    ['Dividends / Owner Drawings Paid', ...result.columns.map((c) => (c.isActual ? '' : c.cfDividendsPaid.toFixed(2)))],
    ['Net Cash from Financing Activities', ...result.columns.map((c) => (c.isActual ? '' : c.cashFromFinancing.toFixed(2)))],
    ['Net Change in Cash', ...result.columns.map((c) => (c.isActual ? '' : c.netCashChange.toFixed(2)))],
    ['Beginning Cash Balance', ...result.columns.map((c) => (c.isActual ? '' : c.beginningCash.toFixed(2)))],
    ['Ending Cash Balance', ...result.columns.map((c) => c.endingCash.toFixed(2))],
    ['Free Cash Flow (OCF - CapEx)', ...result.columns.map((c) => (c.isActual ? '' : c.freeCashFlow.toFixed(2)))],
  ];

  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}
