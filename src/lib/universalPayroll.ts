// universalPayroll.ts — Universal Philippine Payroll Engine for all business types
// (Retail, Services, Clinics, Restaurants, Contractors, Manufacturing, Agencies).
// Supports Monthly, Semi-Monthly, Daily, Hourly, and Project/Commission pay,
// 2025/2026 PH statutory deductions (SSS, PhilHealth, Pag-IBIG, TRAIN tax),
// and balanced Journal Voucher generation for CAPOTBOOKS General Ledger.

import type { Client, JournalVoucher } from '../types';
import { getCoaAccounts } from './accountingBalances';

export type PayBasis = 'monthly' | 'semi_monthly' | 'daily' | 'hourly' | 'project';
export type PayFrequency = 'semi_monthly' | 'monthly' | 'weekly';
export type PayoutMethod = 'Bank Transfer' | 'GCash / Maya' | 'Cash' | 'Check';

export interface UniversalEmployee {
  id: string;
  employeeCode: string;
  fullName: string;
  role: string;
  department: string;
  payBasis: PayBasis;
  /** Peso rate matching payBasis (Monthly salary, Semi-Monthly rate, Daily rate, Hourly rate, or Fixed Project fee). */
  baseRate: number;
  defaultAllowance: number;
  payoutMethod: PayoutMethod;
  payoutAccount: string;
  tin: string;
  sssNo: string;
  philHealthNo: string;
  pagIbigNo: string;
  /** Toggle statutory deductions per worker (e.g. OFF for contractors/consultants). */
  applySss: boolean;
  applyPhilHealth: boolean;
  applyPagIbig: boolean;
  applyWithholdingTax: boolean;
  status: 'active' | 'inactive';
}

export interface PayRunLineInput {
  employeeId: string;
  /** Units worked: days (for Daily), hours (for Hourly), 1 (for Monthly/Semi-Monthly/Project). */
  unitsWorked: number;
  overtimeHours: number;
  allowance: number;
  bonusOrCommission: number;
  otherDeductions: number;
  notes?: string;
}

export interface ComputedPayLine extends PayRunLineInput {
  employeeName: string;
  employeeCode: string;
  role: string;
  department: string;
  payBasis: PayBasis;
  baseRate: number;
  payoutMethod: PayoutMethod;
  payoutAccount: string;
  basicPay: number;
  overtimePay: number;
  grossPay: number;
  sssEmployee: number;
  sssEmployer: number;
  philHealthEmployee: number;
  philHealthEmployer: number;
  pagIbigEmployee: number;
  pagIbigEmployer: number;
  withholdingTax: number;
  totalDeductions: number;
  netPay: number;
}

export interface UniversalPayRun {
  id: string;
  reference: string;
  frequency: PayFrequency;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: 'draft' | 'finalized';
  postedJvId?: string;
  lines: ComputedPayLine[];
  totals: {
    grossPay: number;
    sssEmployee: number;
    sssEmployer: number;
    philHealthEmployee: number;
    philHealthEmployer: number;
    pagIbigEmployee: number;
    pagIbigEmployer: number;
    withholdingTax: number;
    otherDeductions: number;
    totalDeductions: number;
    netPay: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface UniversalPayrollSettings {
  defaultFrequency: PayFrequency;
  workingDaysPerMonth: number;
  workingHoursPerDay: number;
  overtimeMultiplier: number;
  /** Split monthly statutory deductions in half on semi-monthly runs. */
  splitStatutorySemiMonthly: boolean;
  glSalariesExpenseId: string;
  glEmployerContribExpenseId: string;
  glCashBankId: string;
  glStatutoryPayableId: string;
  glWithholdingTaxPayableId: string;
}

export interface UniversalPayrollStore {
  employees: UniversalEmployee[];
  runs: UniversalPayRun[];
  settings: UniversalPayrollSettings;
}

export const DEFAULT_PAYROLL_SETTINGS: UniversalPayrollSettings = {
  defaultFrequency: 'semi_monthly',
  workingDaysPerMonth: 22,
  workingHoursPerDay: 8,
  overtimeMultiplier: 1.25,
  splitStatutorySemiMonthly: true,
  glSalariesExpenseId: '',
  glEmployerContribExpenseId: '',
  glCashBankId: '',
  glStatutoryPayableId: '',
  glWithholdingTaxPayableId: '',
};

const round2 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

const storageKey = (clientId: string) => `capotbooks_universal_payroll_v1_${clientId}`;

export function loadUniversalPayroll(clientId: string): UniversalPayrollStore {
  try {
    const raw = localStorage.getItem(storageKey(clientId));
    if (!raw) return { employees: [], runs: [], settings: { ...DEFAULT_PAYROLL_SETTINGS } };
    const parsed = JSON.parse(raw);
    return {
      employees: Array.isArray(parsed.employees) ? parsed.employees : [],
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      settings: { ...DEFAULT_PAYROLL_SETTINGS, ...(parsed.settings || {}) },
    };
  } catch {
    return { employees: [], runs: [], settings: { ...DEFAULT_PAYROLL_SETTINGS } };
  }
}

export function saveUniversalPayroll(clientId: string, store: UniversalPayrollStore): void {
  try {
    localStorage.setItem(storageKey(clientId), JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

// ---------------------------------------------------------------------------
// Philippine 2025/2026 Statutory Deductions (Monthly equivalents)
// ---------------------------------------------------------------------------
/** 2025/2026 SSS Contribution (15% total: 5% EE, 10% ER; MSC ₱5,000 – ₱35,000). */
export function computeMonthlySss(monthlyBasic: number): { employee: number; employer: number } {
  if (monthlyBasic <= 0) return { employee: 0, employer: 0 };
  const msc = Math.min(35000, Math.max(5000, Math.round(monthlyBasic / 500) * 500));
  return {
    employee: round2(msc * 0.05),
    employer: round2(msc * 0.10 + (msc >= 15000 ? 30 : 10)), // includes EC ₱10/₱30
  };
}

/** 2025/2026 PhilHealth Contribution (5% total: 2.5% EE, 2.5% ER; floor ₱10,000, ceiling ₱100,000). */
export function computeMonthlyPhilHealth(monthlyBasic: number): { employee: number; employer: number } {
  if (monthlyBasic <= 0) return { employee: 0, employer: 0 };
  const basis = Math.min(100000, Math.max(10000, monthlyBasic));
  const half = round2(basis * 0.025);
  return { employee: half, employer: half };
}

/** 2025/2026 Pag-IBIG HDMF Contribution (2% EE / 2% ER capped at ₱10,000 compensation = ₱200 max). */
export function computeMonthlyPagIbig(monthlyBasic: number): { employee: number; employer: number } {
  if (monthlyBasic <= 0) return { employee: 0, employer: 0 };
  const basis = Math.min(10000, monthlyBasic);
  const eeRate = monthlyBasic <= 1500 ? 0.01 : 0.02;
  return {
    employee: round2(basis * eeRate),
    employer: round2(basis * 0.02),
  };
}

/** TRAIN Law (2023+ Revised) Monthly Withholding Tax on Compensation. */
export function computeMonthlyTrainTax(taxableMonthlyIncome: number): number {
  if (taxableMonthlyIncome < 20833) return 0;
  if (taxableMonthlyIncome < 33333) return round2((taxableMonthlyIncome - 20833) * 0.15);
  if (taxableMonthlyIncome < 66667) return round2(1875 + (taxableMonthlyIncome - 33333) * 0.20);
  if (taxableMonthlyIncome < 166667) return round2(8541.80 + (taxableMonthlyIncome - 66667) * 0.25);
  if (taxableMonthlyIncome < 666667) return round2(33541.80 + (taxableMonthlyIncome - 166667) * 0.30);
  return round2(183541.80 + (taxableMonthlyIncome - 666667) * 0.35);
}

export function computePayRunLine(
  emp: UniversalEmployee,
  input: PayRunLineInput,
  frequency: PayFrequency,
  settings: UniversalPayrollSettings
): ComputedPayLine {
  const workDays = Math.max(1, settings.workingDaysPerMonth || 22);
  const workHours = Math.max(1, settings.workingHoursPerDay || 8);
  const otMult = Math.max(1, settings.overtimeMultiplier || 1.25);

  // 1. Basic Pay + Hourly Rate for OT
  let basicPay = 0;
  let hourlyRate = 0;
  let monthlyEquivalent = 0;

  switch (emp.payBasis) {
    case 'monthly':
      basicPay =
        frequency === 'semi_monthly'
          ? round2(emp.baseRate / 2)
          : frequency === 'weekly'
          ? round2(emp.baseRate / 4)
          : round2(emp.baseRate);
      hourlyRate = emp.baseRate / (workDays * workHours);
      monthlyEquivalent = emp.baseRate;
      break;
    case 'semi_monthly':
      basicPay =
        frequency === 'monthly'
          ? round2(emp.baseRate * 2)
          : frequency === 'weekly'
          ? round2(emp.baseRate / 2)
          : round2(emp.baseRate);
      monthlyEquivalent = emp.baseRate * 2;
      hourlyRate = monthlyEquivalent / (workDays * workHours);
      break;
    case 'daily':
      basicPay = round2(emp.baseRate * Math.max(0, input.unitsWorked));
      hourlyRate = emp.baseRate / workHours;
      monthlyEquivalent = emp.baseRate * workDays;
      break;
    case 'hourly':
      basicPay = round2(emp.baseRate * Math.max(0, input.unitsWorked));
      hourlyRate = emp.baseRate;
      monthlyEquivalent = emp.baseRate * workHours * workDays;
      break;
    case 'project':
    default:
      basicPay = round2(emp.baseRate * Math.max(0, input.unitsWorked));
      hourlyRate = 0;
      monthlyEquivalent = basicPay;
      break;
  }

  const overtimePay = round2(Math.max(0, input.overtimeHours) * hourlyRate * otMult);
  const allowance = round2(Math.max(0, input.allowance));
  const bonus = round2(Math.max(0, input.bonusOrCommission));
  const grossPay = round2(basicPay + overtimePay + allowance + bonus);

  // 2. Period divisor for statutory contributions
  const periodDivisor =
    frequency === 'semi_monthly' && settings.splitStatutorySemiMonthly
      ? 2
      : frequency === 'weekly'
      ? 4
      : 1;

  const sssM = emp.applySss ? computeMonthlySss(monthlyEquivalent) : { employee: 0, employer: 0 };
  const phM = emp.applyPhilHealth ? computeMonthlyPhilHealth(monthlyEquivalent) : { employee: 0, employer: 0 };
  const piM = emp.applyPagIbig ? computeMonthlyPagIbig(monthlyEquivalent) : { employee: 0, employer: 0 };

  const sssEmployee = round2(sssM.employee / periodDivisor);
  const sssEmployer = round2(sssM.employer / periodDivisor);
  const philHealthEmployee = round2(phM.employee / periodDivisor);
  const philHealthEmployer = round2(phM.employer / periodDivisor);
  const pagIbigEmployee = round2(piM.employee / periodDivisor);
  const pagIbigEmployer = round2(piM.employer / periodDivisor);

  // 3. TRAIN Withholding Tax — decouple tax annualization factor from statutory split flag
  const taxAnnualizationFactor =
    frequency === 'semi_monthly' ? 2 : frequency === 'weekly' ? 52 / 12 : 1;
  const taxablePeriodIncome = Math.max(
    0,
    basicPay + overtimePay + bonus - sssEmployee - philHealthEmployee - pagIbigEmployee
  );
  const annualizedMonthlyTaxable = taxablePeriodIncome * taxAnnualizationFactor;
  const withholdingTax = emp.applyWithholdingTax
    ? round2(computeMonthlyTrainTax(annualizedMonthlyTaxable) / taxAnnualizationFactor)
    : 0;

  const otherDeductions = round2(Math.max(0, input.otherDeductions));
  const totalDeductions = round2(
    sssEmployee + philHealthEmployee + pagIbigEmployee + withholdingTax + otherDeductions
  );
  const netPay = round2(Math.max(0, grossPay - totalDeductions));

  return {
    ...input,
    employeeName: emp.fullName,
    employeeCode: emp.employeeCode,
    role: emp.role,
    department: emp.department,
    payBasis: emp.payBasis,
    baseRate: emp.baseRate,
    payoutMethod: emp.payoutMethod,
    payoutAccount: emp.payoutAccount,
    basicPay,
    overtimePay,
    grossPay,
    sssEmployee,
    sssEmployer,
    philHealthEmployee,
    philHealthEmployer,
    pagIbigEmployee,
    pagIbigEmployer,
    withholdingTax,
    totalDeductions,
    netPay,
  };
}

export function summarizePayRunLines(lines: ComputedPayLine[]): UniversalPayRun['totals'] {
  const sum = (fn: (l: ComputedPayLine) => number) => round2(lines.reduce((s, l) => s + fn(l), 0));
  return {
    grossPay: sum(l => l.grossPay),
    sssEmployee: sum(l => l.sssEmployee),
    sssEmployer: sum(l => l.sssEmployer),
    philHealthEmployee: sum(l => l.philHealthEmployee),
    philHealthEmployer: sum(l => l.philHealthEmployer),
    pagIbigEmployee: sum(l => l.pagIbigEmployee),
    pagIbigEmployer: sum(l => l.pagIbigEmployer),
    withholdingTax: sum(l => l.withholdingTax),
    otherDeductions: sum(l => l.otherDeductions),
    totalDeductions: sum(l => l.totalDeductions),
    netPay: sum(l => l.netPay),
  };
}

/** Build a balanced Journal Voucher for posting a finalized pay run to CAPOTBOOKS GL. */
export function buildPayrollJournalVoucher(
  client: Client,
  run: UniversalPayRun,
  settings: UniversalPayrollSettings
): JournalVoucher {
  const coa = getCoaAccounts(client);
  const pickAcct = (explicitId: string, patterns: RegExp[], fallbackId: string, fallbackName: string) => {
    if (explicitId) {
      const exact = coa.find(a => String(a.id) === String(explicitId));
      if (exact) return { id: String(exact.id), name: exact.name };
    }
    for (const pat of patterns) {
      const hit = coa.find(a => pat.test(String(a.name || '')));
      if (hit) return { id: String(hit.id), name: hit.name };
    }
    return { id: fallbackId, name: fallbackName };
  };

  const salariesAcct = pickAcct(
    settings.glSalariesExpenseId,
    [/salaries.*wages/i, /payroll.*expense/i, /salaries/i],
    '611100',
    'Salaries and Wages'
  );
  const erContribAcct = pickAcct(
    settings.glEmployerContribExpenseId,
    [/sss.*philhealth.*pag-?ibig.*expense/i, /employee.*benefit/i, /statutory/i, /salaries/i],
    salariesAcct.id,
    salariesAcct.name
  );
  const cashAcct = pickAcct(
    settings.glCashBankId,
    [/cash in bank/i, /cash on hand/i, /cash/i],
    '111200',
    'Cash in Bank'
  );
  const statPayAcct = pickAcct(
    settings.glStatutoryPayableId,
    [/sss.*philhealth.*pag-?ibig.*payable/i, /statutory.*payable/i, /accrued/i],
    '211200',
    'SSS, PhilHealth and Pag-IBIG Payable'
  );
  const whtPayAcct = pickAcct(
    settings.glWithholdingTaxPayableId,
    [/compensation.*withholding/i, /withholding tax.*payable/i],
    '211500',
    'Compensation Withholding Tax Payable'
  );

  const otherDedAcct = pickAcct(
    undefined,
    [/advances to employees/i, /other payroll deductions/i, /employee loan/i, /other payables/i],
    '112700',
    'Advances to Employees / Other Payroll Deductions'
  );

  const t = run.totals;
  const totalEmployerStatutory = round2(t.sssEmployer + t.philHealthEmployer + t.pagIbigEmployer);
  const totalStatutoryPayable = round2(
    t.sssEmployee + t.philHealthEmployee + t.pagIbigEmployee + totalEmployerStatutory
  );
  const rawDeductions = round2(t.sssEmployee + t.philHealthEmployee + t.pagIbigEmployee + t.withholdingTax + t.otherDeductions);
  if (rawDeductions > t.grossPay + 0.005) {
    throw new Error(`Cannot post Payroll JV: total deductions (₱${rawDeductions.toFixed(2)}) exceed gross pay (₱${t.grossPay.toFixed(2)}).`);
  }
  const cashCredit = round2(t.netPay);
  const otherDedCredit = round2(t.otherDeductions);

  const lines: JournalVoucher['lines'] = [];
  if (t.grossPay > 0) {
    lines.push({
      id: `jv-sal-${Date.now()}`,
      accountId: salariesAcct.id,
      accountName: salariesAcct.name,
      debit: t.grossPay,
      credit: 0,
    });
  }
  if (totalEmployerStatutory > 0) {
    lines.push({
      id: `jv-er-${Date.now() + 1}`,
      accountId: erContribAcct.id,
      accountName: erContribAcct.name,
      debit: totalEmployerStatutory,
      credit: 0,
    });
  }
  if (totalStatutoryPayable > 0) {
    lines.push({
      id: `jv-stat-${Date.now() + 2}`,
      accountId: statPayAcct.id,
      accountName: statPayAcct.name,
      debit: 0,
      credit: totalStatutoryPayable,
    });
  }
  if (t.withholdingTax > 0) {
    lines.push({
      id: `jv-wht-${Date.now() + 3}`,
      accountId: whtPayAcct.id,
      accountName: whtPayAcct.name,
      debit: 0,
      credit: t.withholdingTax,
    });
  }
  if (otherDedCredit > 0) {
    lines.push({
      id: `jv-otherded-${Date.now() + 4}`,
      accountId: otherDedAcct.id,
      accountName: otherDedAcct.name,
      debit: 0,
      credit: otherDedCredit,
    });
  }
  if (cashCredit > 0) {
    lines.push({
      id: `jv-cash-${Date.now() + 5}`,
      accountId: cashAcct.id,
      accountName: cashAcct.name,
      debit: 0,
      credit: cashCredit,
    });
  }
  const totalDebit = round2(lines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = round2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(totalDebit - totalCredit) >= 0.005) {
    throw new Error(`Payroll JV is unbalanced (DR ${totalDebit.toFixed(2)} vs CR ${totalCredit.toFixed(2)}).`);
  }

  return {
    id: `jv-payroll-${run.id}`,
    date: run.payDate,
    reference: run.reference,
    memo: `Payroll Run ${run.reference} (${run.periodStart} to ${run.periodEnd}) — ${run.lines.length} employee(s)`,
    lines,
  };
}
