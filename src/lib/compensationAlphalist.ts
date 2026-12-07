// compensationAlphalist.ts — Philippine BIR 1604-C Monthly Payroll Encoder,
// Automatic Annual Summarizer, BIR Form 2316 Generator, 1604-C .DAT & Excel
// Exporter, and BIR Submission Packet (1604-C Summary, Sworn Declaration
// Annex "F", RDO Transmittal Letter, and Employee 2316 Receiving Log).
//
// Tax rules implemented:
//   - TRAIN Law (RA 10963) 2023+ Graduated Income Tax Table
//   - ₱90,000 Non-Taxable 13th Month Pay & Other Benefits statutory ceiling
//     (automatic spillover of excess into Taxable 13th Month)
//   - BIR Alphalist Data Entry v7.2+ 1604-C .DAT format (H1604C / D1 / C1 / D2 / C2)
//   - RR 2-98 as amended by RR 11-2018 & RMC 18-2021 (Substituted Filing Annex "F")

import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { supabase } from './supabase';
import { MONTHS } from './utils';
import type { Client } from '../types';

export type CompensationSchedule = 'S1' | 'S2'; // S1 = Regular Taxable, S2 = Minimum Wage Earner (MWE)
export type SeparationReason = '' | 'T' | 'TR' | 'R' | 'D';

export interface PreviousEmployerComp {
  tin?: string;
  name?: string;
  address?: string;
  zipCode?: string;
  nonTaxable13th: number;
  deMinimis: number;
  sssGsisPhicPagibig: number;
  salariesOtherNonTax: number;
  taxableBasic: number;
  taxable13th: number;
  taxableOther: number;
  taxWithheld: number;
}

export interface CompensationEmployee {
  id: string;
  tin: string; // 9 digits
  branchCode: string; // 4 digits, default '0000'
  lastName: string;
  firstName: string;
  middleName: string;
  nationality: string;
  region: string; // e.g., NCR, IV-A, III
  address: string;
  zipCode: string;
  dateOfBirth: string; // YYYY-MM-DD
  contactNo: string;
  schedule: CompensationSchedule;
  employmentFrom: string; // YYYY-MM-DD
  employmentTo: string; // YYYY-MM-DD or '' if active
  reasonOfSeparation: SeparationReason;
  substitutedFiling: boolean;
  dailyStatutoryMinWage: number;
  monthlyStatutoryMinWage: number;
  prevEmployer?: PreviousEmployerComp;
}

export interface MonthlyCompensationRecord {
  // Non-Taxable / Exempt Compensation (1604-C columns)
  basicSmw: number;             // Basic Salary / SMW (MWE)
  holidayPay: number;           // MWE Holiday Pay
  overtimePay: number;          // MWE Overtime Pay
  nightShiftDiff: number;       // MWE Night Shift Differential
  hazardPay: number;            // MWE Hazard Pay
  thirteenthMonthNonTax: number;// 13th Month Pay & Other Benefits (capped at ₱90,000/yr)
  deMinimis: number;            // De Minimis Benefits
  sssGsisPhicPagibig: number;   // SSS, GSIS, PHIC, Pag-IBIG & Union Dues (employee share)
  salariesOtherNonTax: number;  // Other Non-Taxable Compensation
  // Taxable Compensation
  taxableBasic: number;         // Basic Salary (Regular)
  taxableRepresentation: number;// Representation / Transportation / COLA / Housing
  taxableCommission: number;    // Commission / Profit Sharing / Fees
  taxableThirteenth: number;    // Manual Taxable 13th Month / Bonuses
  taxableOther: number;         // Other Taxable Compensation (OT/Holiday/ND for non-MWE)
  // Tax Withheld (per 1601-C)
  taxWithheld: number;
}

export interface Monthly1601CRemittance {
  month: number; // 1..12
  dateOfRemittance: string;
  draweeBankOrRco: string;
  traOrRorNo: string;
  taxRemitted: number;
  surcharge: number;
  interest: number;
  compromise: number;
}

export interface AuthorizedSignatory {
  name: string;
  title: string;
  tin: string;
  placeOfNotarization: string;
  filingDate: string;
  submissionMode: 'eAFS' | 'RDO Dropbox / USB';
}

export interface ClientCompensationWorkbook {
  clientId: string;
  taxYear: number;
  employees: CompensationEmployee[];
  /** monthly[employeeId][month 1..12] */
  monthly: Record<string, Record<number, MonthlyCompensationRecord>>;
  remittances: Monthly1601CRemittance[];
  signatory: AuthorizedSignatory;
  updatedAt?: string;
}

export interface EmployeeAnnualSummary {
  employee: CompensationEmployee;
  // Present Employer Non-Taxable
  presentBasicSmw: number;
  presentHolidayPay: number;
  presentOvertimePay: number;
  presentNightShiftDiff: number;
  presentHazardPay: number;
  present13thRaw: number;
  present13thNonTax: number;        // Capped at ₱90,000 (shared with prev employer)
  present13thExcessToTaxable: number;
  presentDeMinimis: number;
  presentSssGsisPhicPagibig: number;
  presentSalariesOtherNonTax: number;
  presentTotalNonTaxable: number;
  // Present Employer Taxable
  presentTaxableBasic: number;
  presentTaxableRepresentation: number;
  presentTaxableCommission: number;
  presentTaxable13th: number;       // Manual taxable 13th + >₱90k spillover
  presentTaxableOther: number;
  presentTotalTaxable: number;
  // Present Gross
  presentGrossCompensation: number;
  // Previous Employer
  prevTotalNonTaxable: number;
  prevTotalTaxable: number;
  prevGrossCompensation: number;
  prevTaxWithheld: number;
  // Combined Totals
  grossCompensationTotal: number;
  totalNonTaxable: number;
  totalTaxableCompensation: number;
  // Tax Computation (2023+ TRAIN Law)
  annualTaxDue: number;
  presentTaxWithheld: number;
  totalTaxWithheld: number;
  taxPayableOrRefund: number; // >0 = still payable; <0 = overwithheld/refundable
  // Monthly breakdown count
  monthsEncoded: number;
}

export const THIRTEENTH_MONTH_CEILING = 90_000;
const VALID_TIN_PREFIX = ['0', '1', '2', '3', '4', '9'];

export function emptyMonthlyRecord(): MonthlyCompensationRecord {
  return {
    basicSmw: 0,
    holidayPay: 0,
    overtimePay: 0,
    nightShiftDiff: 0,
    hazardPay: 0,
    thirteenthMonthNonTax: 0,
    deMinimis: 0,
    sssGsisPhicPagibig: 0,
    salariesOtherNonTax: 0,
    taxableBasic: 0,
    taxableRepresentation: 0,
    taxableCommission: 0,
    taxableThirteenth: 0,
    taxableOther: 0,
    taxWithheld: 0,
  };
}

export function defaultRemittances(): Monthly1601CRemittance[] {
  return Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    dateOfRemittance: '',
    draweeBankOrRco: '',
    traOrRorNo: '',
    taxRemitted: 0,
    surcharge: 0,
    interest: 0,
    compromise: 0,
  }));
}

export function createEmptyWorkbook(clientId: string, taxYear: number): ClientCompensationWorkbook {
  return {
    clientId,
    taxYear,
    employees: [],
    monthly: {},
    remittances: defaultRemittances(),
    signatory: {
      name: '',
      title: 'Authorized Representative / President',
      tin: '',
      placeOfNotarization: '',
      filingDate: new Date().toISOString().slice(0, 10),
      submissionMode: 'eAFS',
    },
  };
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const digitsOnly = (s: string | undefined) => String(s || '').replace(/\D/g, '');
const cleanCsv = (s: string | undefined) =>
  String(s || '').replace(/[\r\n,"]+/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
const fmt2 = (n: number) => r2(n).toFixed(2);
const fmtMoney = (n: number) =>
  `₱${r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtNum = (n: number) =>
  r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * 2023+ TRAIN Law (RA 10963) Annual Graduated Income Tax Table.
 */
export function computeTrainAnnualTax(taxableIncome: number): number {
  const x = r2(Math.max(0, taxableIncome));
  if (x <= 250_000) return 0;
  if (x <= 400_000) return r2((x - 250_000) * 0.15);
  if (x <= 800_000) return r2(22_500 + (x - 400_000) * 0.20);
  if (x <= 2_000_000) return r2(102_500 + (x - 800_000) * 0.25);
  if (x <= 8_000_000) return r2(402_500 + (x - 2_000_000) * 0.30);
  return r2(2_202_500 + (x - 8_000_000) * 0.35);
}

/** Automatically summarizes all 12 months (Jan–Dec) for one employee. */
export function summarizeEmployeeAnnual(
  employee: CompensationEmployee,
  monthlyMap: Record<number, MonthlyCompensationRecord> | undefined,
): EmployeeAnnualSummary {
  let presentBasicSmw = 0;
  let presentHolidayPay = 0;
  let presentOvertimePay = 0;
  let presentNightShiftDiff = 0;
  let presentHazardPay = 0;
  let present13thRaw = 0;
  let presentDeMinimis = 0;
  let presentSssGsisPhicPagibig = 0;
  let presentSalariesOtherNonTax = 0;
  let presentTaxableBasic = 0;
  let presentTaxableRepresentation = 0;
  let presentTaxableCommission = 0;
  let presentTaxable13thManual = 0;
  let presentTaxableOther = 0;
  let presentTaxWithheld = 0;
  let monthsEncoded = 0;

  for (let m = 1; m <= 12; m++) {
    const rec = monthlyMap?.[m];
    if (!rec) continue;
    const rowSum =
      (rec.basicSmw || 0) + (rec.holidayPay || 0) + (rec.overtimePay || 0) +
      (rec.nightShiftDiff || 0) + (rec.hazardPay || 0) + (rec.thirteenthMonthNonTax || 0) +
      (rec.deMinimis || 0) + (rec.sssGsisPhicPagibig || 0) + (rec.salariesOtherNonTax || 0) +
      (rec.taxableBasic || 0) + (rec.taxableRepresentation || 0) + (rec.taxableCommission || 0) +
      (rec.taxableThirteenth || 0) + (rec.taxableOther || 0) + (rec.taxWithheld || 0);
    if (rowSum > 0) monthsEncoded += 1;

    presentBasicSmw += Number(rec.basicSmw || 0);
    presentHolidayPay += Number(rec.holidayPay || 0);
    presentOvertimePay += Number(rec.overtimePay || 0);
    presentNightShiftDiff += Number(rec.nightShiftDiff || 0);
    presentHazardPay += Number(rec.hazardPay || 0);
    present13thRaw += Number(rec.thirteenthMonthNonTax || 0);
    presentDeMinimis += Number(rec.deMinimis || 0);
    presentSssGsisPhicPagibig += Number(rec.sssGsisPhicPagibig || 0);
    presentSalariesOtherNonTax += Number(rec.salariesOtherNonTax || 0);
    presentTaxableBasic += Number(rec.taxableBasic || 0);
    presentTaxableRepresentation += Number(rec.taxableRepresentation || 0);
    presentTaxableCommission += Number(rec.taxableCommission || 0);
    presentTaxable13thManual += Number(rec.taxableThirteenth || 0);
    presentTaxableOther += Number(rec.taxableOther || 0);
    presentTaxWithheld += Number(rec.taxWithheld || 0);
  }

  const prev = employee.prevEmployer;
  const prevNonTax13th = r2(prev?.nonTaxable13th || 0);
  const remaining13thCeiling = Math.max(0, THIRTEENTH_MONTH_CEILING - prevNonTax13th);
  const present13thNonTax = r2(Math.min(present13thRaw, remaining13thCeiling));
  const present13thExcessToTaxable = r2(Math.max(0, present13thRaw - remaining13thCeiling));

  const presentTotalNonTaxable = r2(
    presentBasicSmw + presentHolidayPay + presentOvertimePay + presentNightShiftDiff +
    presentHazardPay + present13thNonTax + presentDeMinimis +
    presentSssGsisPhicPagibig + presentSalariesOtherNonTax
  );

  const presentTaxable13th = r2(presentTaxable13thManual + present13thExcessToTaxable);
  const presentTotalTaxable = r2(
    presentTaxableBasic + presentTaxableRepresentation + presentTaxableCommission +
    presentTaxable13th + presentTaxableOther
  );
  const presentGrossCompensation = r2(presentTotalNonTaxable + presentTotalTaxable);

  const prevTotalNonTaxable = r2(
    (prev?.nonTaxable13th || 0) + (prev?.deMinimis || 0) +
    (prev?.sssGsisPhicPagibig || 0) + (prev?.salariesOtherNonTax || 0)
  );
  const prevTotalTaxable = r2(
    (prev?.taxableBasic || 0) + (prev?.taxable13th || 0) + (prev?.taxableOther || 0)
  );
  const prevGrossCompensation = r2(prevTotalNonTaxable + prevTotalTaxable);
  const prevTaxWithheld = r2(prev?.taxWithheld || 0);

  const totalNonTaxable = r2(presentTotalNonTaxable + prevTotalNonTaxable);
  const totalTaxableCompensation = r2(presentTotalTaxable + prevTotalTaxable);
  const grossCompensationTotal = r2(presentGrossCompensation + prevGrossCompensation);

  // Schedule 2 (MWE) is exempt from income tax on SMW + statutory benefits;
  // any taxable compensation outside MWE rules is still taxed under TRAIN.
  const annualTaxDue = employee.schedule === 'S2' && totalTaxableCompensation <= 0
    ? 0
    : computeTrainAnnualTax(totalTaxableCompensation);

  const totalTaxWithheld = r2(presentTaxWithheld + prevTaxWithheld);
  const taxPayableOrRefund = r2(annualTaxDue - totalTaxWithheld);

  return {
    employee,
    presentBasicSmw: r2(presentBasicSmw),
    presentHolidayPay: r2(presentHolidayPay),
    presentOvertimePay: r2(presentOvertimePay),
    presentNightShiftDiff: r2(presentNightShiftDiff),
    presentHazardPay: r2(presentHazardPay),
    present13thRaw: r2(present13thRaw),
    present13thNonTax,
    present13thExcessToTaxable,
    presentDeMinimis: r2(presentDeMinimis),
    presentSssGsisPhicPagibig: r2(presentSssGsisPhicPagibig),
    presentSalariesOtherNonTax: r2(presentSalariesOtherNonTax),
    presentTotalNonTaxable,
    presentTaxableBasic: r2(presentTaxableBasic),
    presentTaxableRepresentation: r2(presentTaxableRepresentation),
    presentTaxableCommission: r2(presentTaxableCommission),
    presentTaxable13th,
    presentTaxableOther: r2(presentTaxableOther),
    presentTotalTaxable,
    presentGrossCompensation,
    prevTotalNonTaxable,
    prevTotalTaxable,
    prevGrossCompensation,
    prevTaxWithheld,
    grossCompensationTotal,
    totalNonTaxable,
    totalTaxableCompensation,
    annualTaxDue,
    presentTaxWithheld: r2(presentTaxWithheld),
    totalTaxWithheld,
    taxPayableOrRefund,
    monthsEncoded,
  };
}

export function summarizeClientCompensation(workbook: ClientCompensationWorkbook): EmployeeAnnualSummary[] {
  return workbook.employees.map((emp) => summarizeEmployeeAnnual(emp, workbook.monthly[emp.id]));
}

/** Validates employer + employees before generating BIR 1604-C .DAT. */
export function validate1604CWorkbook(
  workbook: ClientCompensationWorkbook,
  client: Partial<Client> | null | undefined,
): string[] {
  const errors: string[] = [];
  const empTin = digitsOnly(client?.tin).slice(0, 9);
  if (empTin.length !== 9) errors.push('Employer TIN in Business Profile must be 9 digits.');
  else if (!VALID_TIN_PREFIX.includes(empTin[0])) errors.push('Employer TIN starts with an invalid BIR digit.');
  if (!String(client?.rdoCode || '').trim()) errors.push('Employer RDO Code is missing in Business Profile.');
  if (workbook.employees.length === 0) errors.push('Add at least one employee before exporting.');

  workbook.employees.forEach((emp, i) => {
    const label = `${emp.lastName || 'Employee'} #${i + 1}`;
    const tin = digitsOnly(emp.tin);
    if (tin.length !== 9) errors.push(`${label}: TIN must be 9 digits.`);
    else if (!VALID_TIN_PREFIX.includes(tin[0])) errors.push(`${label}: TIN must start with 0, 1, 2, 3, 4, or 9.`);
    if (!emp.lastName.trim() || !emp.firstName.trim()) errors.push(`${label}: Last Name and First Name are required.`);
  });
  return errors;
}

const fmtBirDate = (iso: string | undefined, fallback: string) => {
  const raw = String(iso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split('-');
    return `${m}/${d}/${y}`;
  }
  return fallback;
};

/**
 * Generates BIR Alphalist Data Entry v7.2+ 1604-C .DAT file content and filename.
 * Structure:
 *   H1604C,<TIN>,<BRANCH>,12/31/<YYYY>,N,0,<RDO>
 *   D1,1604C,... (Schedule 1 — Regular Taxable Employees)
 *   C1,1604C,... (Schedule 1 Control Totals)
 *   D2,1604C,... (Schedule 2 — Minimum Wage Earners)
 *   C2,1604C,... (Schedule 2 Control Totals)
 */
export function generate1604CDat(
  workbook: ClientCompensationWorkbook,
  client: Partial<Client> | null | undefined,
): { fileName: string; content: string; s1Count: number; s2Count: number } {
  const employerTin = digitsOnly(client?.tin).slice(0, 9).padEnd(9, '0');
  const employerBranch = (digitsOnly(client?.branchCode) || '0000').slice(0, 4).padStart(4, '0');
  const rdo = String(client?.rdoCode || '000').trim().padStart(3, '0');
  const yr = workbook.taxYear;
  const returnDate = `12/31/${yr}`;
  const summaries = summarizeClientCompensation(workbook);

  const lines: string[] = [
    ['H1604C', employerTin, employerBranch, returnDate, 'N', '0', rdo].join(','),
  ];

  // Schedule 1: Regular Taxable Employees
  const s1 = summaries.filter((s) => s.employee.schedule === 'S1');
  s1.forEach((s, idx) => {
    const emp = s.employee;
    const empTin = digitsOnly(emp.tin).slice(0, 9).padEnd(9, '0');
    const empBranch = (digitsOnly(emp.branchCode) || '0000').slice(0, 4).padStart(4, '0');
    const fromDt = fmtBirDate(emp.employmentFrom, `01/01/${yr}`);
    const toDt = fmtBirDate(emp.employmentTo, `12/31/${yr}`);
    const taxAdjDue = Math.max(0, s.taxPayableOrRefund);
    const taxAdjRefund = Math.max(0, -s.taxPayableOrRefund);
    const amountTaxWithheldAdjusted = r2(s.totalTaxWithheld + taxAdjDue - taxAdjRefund);
    lines.push([
      'D1', '1604C', employerTin, employerBranch, returnDate, String(idx + 1),
      empTin, empBranch,
      cleanCsv(emp.lastName), cleanCsv(emp.firstName), cleanCsv(emp.middleName),
      cleanCsv(emp.region || 'NCR'),
      fromDt, toDt,
      fmt2(s.presentGrossCompensation),
      fmt2(s.present13thNonTax),
      fmt2(s.presentDeMinimis),
      fmt2(s.presentSssGsisPhicPagibig),
      fmt2(s.presentSalariesOtherNonTax),
      fmt2(s.presentTotalNonTaxable),
      fmt2(s.presentTaxableBasic),
      fmt2(s.presentTaxable13th),
      fmt2(r2(s.presentTaxableRepresentation + s.presentTaxableCommission + s.presentTaxableOther)),
      fmt2(s.presentTotalTaxable),
      fmt2(s.prevGrossCompensation),
      fmt2(s.prevTotalNonTaxable),
      fmt2(s.prevTotalTaxable),
      fmt2(s.grossCompensationTotal),
      fmt2(s.totalTaxableCompensation),
      fmt2(s.annualTaxDue),
      fmt2(s.prevTaxWithheld),
      fmt2(s.presentTaxWithheld),
      fmt2(taxAdjDue),
      fmt2(taxAdjRefund),
      fmt2(amountTaxWithheldAdjusted),
      cleanCsv(emp.nationality || 'FILIPINO'),
      emp.reasonOfSeparation || '',
      emp.substitutedFiling ? 'Y' : 'N',
    ].join(','));
  });

  if (s1.length > 0) {
    const sum = (fn: (x: EmployeeAnnualSummary) => number) => fmt2(s1.reduce((acc, x) => acc + fn(x), 0));
    lines.push([
      'C1', '1604C', employerTin, employerBranch, returnDate,
      sum((x) => x.presentGrossCompensation),
      sum((x) => x.present13thNonTax),
      sum((x) => x.presentDeMinimis),
      sum((x) => x.presentSssGsisPhicPagibig),
      sum((x) => x.presentSalariesOtherNonTax),
      sum((x) => x.presentTotalNonTaxable),
      sum((x) => x.presentTaxableBasic),
      sum((x) => x.presentTaxable13th),
      sum((x) => r2(x.presentTaxableRepresentation + x.presentTaxableCommission + x.presentTaxableOther)),
      sum((x) => x.presentTotalTaxable),
      sum((x) => x.prevGrossCompensation),
      sum((x) => x.prevTotalNonTaxable),
      sum((x) => x.prevTotalTaxable),
      sum((x) => x.grossCompensationTotal),
      sum((x) => x.totalTaxableCompensation),
      sum((x) => x.annualTaxDue),
      sum((x) => x.prevTaxWithheld),
      sum((x) => x.presentTaxWithheld),
      sum((x) => Math.max(0, x.taxPayableOrRefund)),
      sum((x) => Math.max(0, -x.taxPayableOrRefund)),
      sum((x) => r2(x.totalTaxWithheld + Math.max(0, x.taxPayableOrRefund) - Math.max(0, -x.taxPayableOrRefund))),
    ].join(','));
  }

  // Schedule 2: Minimum Wage Earners (MWE)
  const s2 = summaries.filter((s) => s.employee.schedule === 'S2');
  s2.forEach((s, idx) => {
    const emp = s.employee;
    const empTin = digitsOnly(emp.tin).slice(0, 9).padEnd(9, '0');
    const empBranch = (digitsOnly(emp.branchCode) || '0000').slice(0, 4).padStart(4, '0');
    const fromDt = fmtBirDate(emp.employmentFrom, `01/01/${yr}`);
    const toDt = fmtBirDate(emp.employmentTo, `12/31/${yr}`);
    lines.push([
      'D2', '1604C', employerTin, employerBranch, returnDate, String(idx + 1),
      empTin, empBranch,
      cleanCsv(emp.lastName), cleanCsv(emp.firstName), cleanCsv(emp.middleName),
      cleanCsv(emp.region || 'NCR'),
      fromDt, toDt,
      fmt2(emp.dailyStatutoryMinWage || 0),
      fmt2(emp.monthlyStatutoryMinWage || 0),
      fmt2(s.presentBasicSmw),
      fmt2(s.presentHolidayPay),
      fmt2(s.presentOvertimePay),
      fmt2(s.presentNightShiftDiff),
      fmt2(s.presentHazardPay),
      fmt2(s.present13thNonTax),
      fmt2(s.presentDeMinimis),
      fmt2(s.presentSssGsisPhicPagibig),
      fmt2(s.presentSalariesOtherNonTax),
      fmt2(s.presentTotalNonTaxable),
      fmt2(s.presentTotalTaxable),
      fmt2(s.grossCompensationTotal),
      fmt2(s.annualTaxDue),
      fmt2(s.totalTaxWithheld),
      cleanCsv(emp.nationality || 'FILIPINO'),
      emp.reasonOfSeparation || '',
      emp.substitutedFiling ? 'Y' : 'N',
    ].join(','));
  });

  if (s2.length > 0) {
    const sum = (fn: (x: EmployeeAnnualSummary) => number) => fmt2(s2.reduce((acc, x) => acc + fn(x), 0));
    lines.push([
      'C2', '1604C', employerTin, employerBranch, returnDate,
      sum((x) => x.presentBasicSmw),
      sum((x) => x.presentHolidayPay),
      sum((x) => x.presentOvertimePay),
      sum((x) => x.presentNightShiftDiff),
      sum((x) => x.presentHazardPay),
      sum((x) => x.present13thNonTax),
      sum((x) => x.presentDeMinimis),
      sum((x) => x.presentSssGsisPhicPagibig),
      sum((x) => x.presentSalariesOtherNonTax),
      sum((x) => x.presentTotalNonTaxable),
      sum((x) => x.presentTotalTaxable),
      sum((x) => x.grossCompensationTotal),
      sum((x) => x.annualTaxDue),
      sum((x) => x.totalTaxWithheld),
    ].join(','));
  }

  return {
    fileName: `${employerTin}${employerBranch}1231${yr}1604C.dat`,
    content: lines.join('\r\n') + '\r\n',
    s1Count: s1.length,
    s2Count: s2.length,
  };
}

/** Exports 5-sheet BIR 1604-C Alphalist of Compensation Excel (.xlsx) workbook. */
export function export1604CExcel(
  workbook: ClientCompensationWorkbook,
  client: Partial<Client> | null | undefined,
): void {
  const summaries = summarizeClientCompensation(workbook);
  const wb = XLSX.utils.book_new();
  const employerName = client?.registeredName || client?.name || 'Client Employer';
  const employerTin = client?.tin || '';
  const totalGross = summaries.reduce((s, x) => s + x.grossCompensationTotal, 0);
  const totalNonTax = summaries.reduce((s, x) => s + x.totalNonTaxable, 0);
  const totalTaxable = summaries.reduce((s, x) => s + x.totalTaxableCompensation, 0);
  const totalTaxDue = summaries.reduce((s, x) => s + x.annualTaxDue, 0);
  const totalWithheld = summaries.reduce((s, x) => s + x.totalTaxWithheld, 0);
  const totalRemitted = workbook.remittances.reduce((s, r) => s + (Number(r.taxRemitted) || 0), 0);

  // Sheet 1: 1604-C Summary
  const summaryAoA = [
    ['BIR FORM 1604-C — ALPHALIST OF EMPLOYEES SUMMARY'],
    ['Employer Name', employerName],
    ['Employer TIN', `${employerTin}${client?.branchCode ? '-' + client.branchCode : ''}`],
    ['RDO Code', client?.rdoCode || ''],
    ['Taxable Year', workbook.taxYear],
    [],
    ['Metric', 'Amount / Count'],
    ['Total Employees', summaries.length],
    ['Schedule 1 (Taxable Employees)', summaries.filter((x) => x.employee.schedule === 'S1').length],
    ['Schedule 2 (Minimum Wage Earners)', summaries.filter((x) => x.employee.schedule === 'S2').length],
    ['Qualified for Substituted Filing', summaries.filter((x) => x.employee.substitutedFiling).length],
    ['Gross Compensation Income', r2(totalGross)],
    ['Total Non-Taxable / Exempt Compensation', r2(totalNonTax)],
    ['Total Taxable Compensation', r2(totalTaxable)],
    ['Total Annual Tax Due (TRAIN Law)', r2(totalTaxDue)],
    ['Total Tax Withheld (Jan–Dec)', r2(totalWithheld)],
    ['Total 1601-C Remittances Recorded', r2(totalRemitted)],
    ['Remittance Variance (Withheld - Remitted)', r2(totalWithheld - totalRemitted)],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryAoA), '1604-C Summary');

  // Sheet 2: Schedule 1 (Taxable)
  const s1Rows = summaries.filter((x) => x.employee.schedule === 'S1').map((s, i) => ({
    'Seq': i + 1,
    'TIN': s.employee.tin,
    'Branch': s.employee.branchCode || '0000',
    'Last Name': s.employee.lastName,
    'First Name': s.employee.firstName,
    'Middle Name': s.employee.middleName,
    'From': s.employee.employmentFrom,
    'To': s.employee.employmentTo || `${workbook.taxYear}-12-31`,
    'Present Gross': s.presentGrossCompensation,
    '13th Month (Non-Tax <=90k)': s.present13thNonTax,
    'De Minimis': s.presentDeMinimis,
    'SSS/PHIC/Pag-IBIG': s.presentSssGsisPhicPagibig,
    'Other Non-Tax': s.presentSalariesOtherNonTax,
    'Total Non-Taxable': s.presentTotalNonTaxable,
    'Taxable Basic': s.presentTaxableBasic,
    'Taxable Rep/Transpo': s.presentTaxableRepresentation,
    'Taxable Commission': s.presentTaxableCommission,
    'Taxable 13th (incl. >90k)': s.presentTaxable13th,
    'Taxable Other': s.presentTaxableOther,
    'Present Taxable': s.presentTotalTaxable,
    'Prev Employer Taxable': s.prevTotalTaxable,
    'Total Taxable': s.totalTaxableCompensation,
    'Annual Tax Due': s.annualTaxDue,
    'Present Tax Withheld': s.presentTaxWithheld,
    'Prev Tax Withheld': s.prevTaxWithheld,
    'Total Tax Withheld': s.totalTaxWithheld,
    'Tax Payable / (Refund)': s.taxPayableOrRefund,
    'Substituted Filing': s.employee.substitutedFiling ? 'YES' : 'NO',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s1Rows.length ? s1Rows : [{ Notice: 'No Schedule 1 employees encoded' }]), 'Schedule 1 (Taxable)');

  // Sheet 3: Schedule 2 (MWE)
  const s2Rows = summaries.filter((x) => x.employee.schedule === 'S2').map((s, i) => ({
    'Seq': i + 1,
    'TIN': s.employee.tin,
    'Last Name': s.employee.lastName,
    'First Name': s.employee.firstName,
    'Middle Name': s.employee.middleName,
    'Region': s.employee.region || 'NCR',
    'Daily SMW': s.employee.dailyStatutoryMinWage,
    'Monthly SMW': s.employee.monthlyStatutoryMinWage,
    'Basic SMW': s.presentBasicSmw,
    'Holiday Pay': s.presentHolidayPay,
    'Overtime Pay': s.presentOvertimePay,
    'Night Shift Diff': s.presentNightShiftDiff,
    'Hazard Pay': s.presentHazardPay,
    '13th Month (Non-Tax)': s.present13thNonTax,
    'De Minimis': s.presentDeMinimis,
    'SSS/PHIC/Pag-IBIG': s.presentSssGsisPhicPagibig,
    'Total Non-Taxable': s.presentTotalNonTaxable,
    'Total Taxable': s.presentTotalTaxable,
    'Gross Compensation': s.grossCompensationTotal,
    'Tax Withheld': s.totalTaxWithheld,
    'Substituted Filing': s.employee.substitutedFiling ? 'YES' : 'NO',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s2Rows.length ? s2Rows : [{ Notice: 'No Schedule 2 MWE employees encoded' }]), 'Schedule 2 (MWE)');

  // Sheet 4: Monthly Payroll (Jan-Dec)
  const monthlyRows: Record<string, string | number>[] = [];
  workbook.employees.forEach((emp) => {
    for (let m = 1; m <= 12; m++) {
      const rec = workbook.monthly[emp.id]?.[m];
      if (!rec) continue;
      const tot = r2(
        rec.basicSmw + rec.holidayPay + rec.overtimePay + rec.nightShiftDiff + rec.hazardPay +
        rec.thirteenthMonthNonTax + rec.deMinimis + rec.sssGsisPhicPagibig + rec.salariesOtherNonTax +
        rec.taxableBasic + rec.taxableRepresentation + rec.taxableCommission + rec.taxableThirteenth + rec.taxableOther
      );
      if (tot === 0 && rec.taxWithheld === 0) continue;
      monthlyRows.push({
        'Month': MONTHS[m - 1],
        'TIN': emp.tin,
        'Employee': `${emp.lastName}, ${emp.firstName}`,
        'Schedule': emp.schedule,
        'Basic SMW (MWE)': r2(rec.basicSmw),
        'Holiday/OT/ND/Hazard (MWE)': r2(rec.holidayPay + rec.overtimePay + rec.nightShiftDiff + rec.hazardPay),
        '13th Month Non-Tax': r2(rec.thirteenthMonthNonTax),
        'De Minimis': r2(rec.deMinimis),
        'SSS/PHIC/Pag-IBIG': r2(rec.sssGsisPhicPagibig),
        'Other Non-Tax': r2(rec.salariesOtherNonTax),
        'Taxable Basic': r2(rec.taxableBasic),
        'Taxable Rep/Transpo': r2(rec.taxableRepresentation),
        'Taxable Commission': r2(rec.taxableCommission),
        'Taxable 13th': r2(rec.taxableThirteenth),
        'Taxable Other': r2(rec.taxableOther),
        'Gross Month': tot,
        'Tax Withheld (1601-C)': r2(rec.taxWithheld),
      });
    }
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthlyRows.length ? monthlyRows : [{ Notice: 'No monthly payroll rows encoded yet' }]), 'Monthly Payroll (Jan-Dec)');

  // Sheet 5: 1601-C Remittances
  const remRows = workbook.remittances.map((r) => ({
    'Month': MONTHS[r.month - 1],
    'Date of Remittance': r.dateOfRemittance,
    'Drawee Bank / RCO': r.draweeBankOrRco,
    'TRA / eFPS / ROR No.': r.traOrRorNo,
    'Tax Remitted': r2(r.taxRemitted),
    'Surcharge': r2(r.surcharge),
    'Interest': r2(r.interest),
    'Compromise': r2(r.compromise),
    'Total Paid': r2(r.taxRemitted + r.surcharge + r.interest + r.compromise),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(remRows), '1601-C Remittances');

  const safeClient = cleanCsv(employerName).replace(/\s+/g, '_').slice(0, 32) || 'CLIENT';
  XLSX.writeFile(wb, `1604C_Alphalist_Compensation_${safeClient}_${workbook.taxYear}.xlsx`);
}

// ============================================================================
// BIR FORM 2316 GENERATOR (PRINTABLE HTML + DIRECT PDF)
// ============================================================================

const esc = (s: string | undefined) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function formatTinDashed(tin: string | undefined, branch?: string): string {
  const d = digitsOnly(tin).padEnd(9, '0').slice(0, 9);
  const b = (digitsOnly(branch) || '0000').padStart(4, '0').slice(0, 4);
  return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6, 9)}-${b}`;
}

function bir2316BodyHtml(
  summary: EmployeeAnnualSummary,
  taxYear: number,
  client: Partial<Client> | null | undefined,
  signatory: AuthorizedSignatory,
): string {
  const e = summary.employee;
  const employerName = client?.registeredName || client?.name || 'EMPLOYER NAME';
  const employerAddress = [client?.street, client?.barangay, client?.city, client?.address].filter(Boolean).join(', ');
  const fromDt = fmtBirDate(e.employmentFrom, `01/01/${taxYear}`);
  const toDt = fmtBirDate(e.employmentTo, `12/31/${taxYear}`);

  return `
    <div class="bir-page">
      <div class="bir-hdr">
        <div>
          <div class="bir-sub">REPUBLIC OF THE PHILIPPINES · DEPARTMENT OF FINANCE · BUREAU OF INTERNAL REVENUE</div>
          <div class="bir-title">BIR Form No. 2316 — Certificate of Compensation Payment / Tax Withheld</div>
          <div class="bir-sub">For Compensation Payment With or Without Tax Withheld (September 2021 ENCS)</div>
        </div>
        <div class="bir-year-box">
          <div class="lbl">For the Year</div>
          <div class="val">${taxYear}</div>
          <div class="lbl">Period: ${fromDt} – ${toDt}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="box">
          <div class="sec-hdr">Part I — Employee Information</div>
          <table class="kv">
            <tr><td>1. Employee TIN</td><td class="mono bold">${formatTinDashed(e.tin, e.branchCode)}</td></tr>
            <tr><td>2. Employee Name</td><td class="bold">${esc(e.lastName)}, ${esc(e.firstName)} ${esc(e.middleName)}</td></tr>
            <tr><td>3. Registered Address</td><td>${esc(e.address || '—')} ${e.zipCode ? `(${esc(e.zipCode)})` : ''}</td></tr>
            <tr><td>4. Date of Birth / Contact</td><td>${esc(e.dateOfBirth || '—')} · ${esc(e.contactNo || '—')}</td></tr>
            <tr><td>5. Schedule / Nationality</td><td>${e.schedule === 'S2' ? 'Schedule 2 — Minimum Wage Earner (MWE)' : 'Schedule 1 — Regular Taxable'} · ${esc(e.nationality || 'FILIPINO')}</td></tr>
          </table>
        </div>
        <div class="box">
          <div class="sec-hdr">Part II — Employer Information (Present)</div>
          <table class="kv">
            <tr><td>12. Employer TIN</td><td class="mono bold">${formatTinDashed(client?.tin, client?.branchCode)}</td></tr>
            <tr><td>13. Employer Name</td><td class="bold">${esc(employerName)}</td></tr>
            <tr><td>14. Registered Address</td><td>${esc(employerAddress || '—')} ${client?.zipCode ? `(${esc(client.zipCode)})` : ''}</td></tr>
            <tr><td>15. RDO Code / Category</td><td>RDO ${esc(client?.rdoCode || '—')} · ${esc((client?.category || 'private').toUpperCase())}</td></tr>
            <tr><td>16. Previous Employer</td><td>${e.prevEmployer?.name ? `${esc(e.prevEmployer.name)} (${formatTinDashed(e.prevEmployer.tin)})` : 'None'}</td></tr>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="box">
          <div class="sec-hdr">Part IV-A — Summary</div>
          <table class="amt-tbl">
            <tr><td>19. Gross Compensation Income (Present Employer)</td><td class="num">${fmtNum(summary.presentGrossCompensation)}</td></tr>
            <tr><td>20. Less: Total Non-Taxable / Exempt Compensation</td><td class="num">${fmtNum(summary.presentTotalNonTaxable)}</td></tr>
            <tr class="sub"><td>21. Taxable Compensation Income (Present Employer)</td><td class="num">${fmtNum(summary.presentTotalTaxable)}</td></tr>
            <tr><td>22. Add: Taxable Compensation from Previous Employer</td><td class="num">${fmtNum(summary.prevTotalTaxable)}</td></tr>
            <tr class="sub"><td>23. Gross Taxable Compensation Income (Items 21 + 22)</td><td class="num">${fmtNum(summary.totalTaxableCompensation)}</td></tr>
            <tr><td>24. Tax Due (2023+ TRAIN Graduated Tax Table)</td><td class="num bold">${fmtNum(summary.annualTaxDue)}</td></tr>
            <tr><td>25A. Tax Withheld — Present Employer</td><td class="num">${fmtNum(summary.presentTaxWithheld)}</td></tr>
            <tr><td>25B. Tax Withheld — Previous Employer</td><td class="num">${fmtNum(summary.prevTaxWithheld)}</td></tr>
            <tr class="sub"><td>26. Total Taxes Withheld (Items 25A + 25B)</td><td class="num bold">${fmtNum(summary.totalTaxWithheld)}</td></tr>
            <tr><td>28. Year-End Tax Payable / (Overwithheld Refund)</td><td class="num bold">${fmtNum(summary.taxPayableOrRefund)}</td></tr>
          </table>
        </div>

        <div class="box">
          <div class="sec-hdr">Part IV-B — Details of Compensation Income</div>
          <table class="amt-tbl">
            <tr class="grp"><td colspan="2">A. Non-Taxable / Exempt Compensation</td></tr>
            <tr><td>29. Basic Salary (MWE SMW)</td><td class="num">${fmtNum(summary.presentBasicSmw)}</td></tr>
            <tr><td>30–33. Holiday / OT / Night Shift / Hazard Pay (MWE)</td><td class="num">${fmtNum(summary.presentHolidayPay + summary.presentOvertimePay + summary.presentNightShiftDiff + summary.presentHazardPay)}</td></tr>
            <tr><td>34. 13th Month Pay &amp; Other Benefits (max ₱90,000)</td><td class="num">${fmtNum(summary.present13thNonTax)}</td></tr>
            <tr><td>35. De Minimis Benefits</td><td class="num">${fmtNum(summary.presentDeMinimis)}</td></tr>
            <tr><td>36. SSS, GSIS, PHIC, Pag-IBIG &amp; Union Dues</td><td class="num">${fmtNum(summary.presentSssGsisPhicPagibig)}</td></tr>
            <tr><td>37. Salaries &amp; Other Forms of Non-Taxable Comp.</td><td class="num">${fmtNum(summary.presentSalariesOtherNonTax)}</td></tr>
            <tr class="sub"><td>38. Total Non-Taxable / Exempt Compensation</td><td class="num">${fmtNum(summary.presentTotalNonTaxable)}</td></tr>
            <tr class="grp"><td colspan="2">B. Taxable Compensation (Regular &amp; Supplementary)</td></tr>
            <tr><td>39. Basic Salary (Taxable)</td><td class="num">${fmtNum(summary.presentTaxableBasic)}</td></tr>
            <tr><td>40–43. Representation / Transpo / COLA / Housing</td><td class="num">${fmtNum(summary.presentTaxableRepresentation)}</td></tr>
            <tr><td>44–45. Commission / Profit Sharing / Fees</td><td class="num">${fmtNum(summary.presentTaxableCommission)}</td></tr>
            <tr><td>49. Taxable 13th Month Pay &amp; Other Benefits (&gt;₱90k)</td><td class="num">${fmtNum(summary.presentTaxable13th)}</td></tr>
            <tr><td>50–51. Other Taxable Compensation (OT / Bonus / Misc)</td><td class="num">${fmtNum(summary.presentTaxableOther)}</td></tr>
            <tr class="sub"><td>52. Total Taxable Compensation (Present Employer)</td><td class="num">${fmtNum(summary.presentTotalTaxable)}</td></tr>
          </table>
        </div>
      </div>

      <div class="box sig-box">
        <div class="decl">
          We declare, under the penalties of perjury, that this certificate has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct, pursuant to the provisions of the National Internal Revenue Code, as amended, and the regulations issued under authority thereof.
        </div>
        <div class="sig-grid">
          <div class="sig-col">
            <div class="sig-line">${esc(signatory.name || '____________________________')}</div>
            <div class="sig-lbl">54. Present Employer / Authorized Agent (${esc(signatory.title || 'Authorized Representative')})</div>
            <div class="sig-lbl">Date Signed: ${esc(signatory.filingDate || '____/____/______')}</div>
          </div>
          <div class="sig-col">
            <div class="sig-line">${esc(e.firstName)} ${esc(e.lastName)}</div>
            <div class="sig-lbl">55. Employee Signature Over Printed Name</div>
            <div class="sig-lbl">Date Signed: ____/____/______</div>
          </div>
        </div>
        ${e.substitutedFiling ? `
        <div class="sub-filing">
          <strong>To be accomplished under Substituted Filing (RR 2-98 as amended by RR 11-2018):</strong>
          I declare, under the penalties of perjury, that the information herein stated are reported under BIR Form No. 1604-C and that I am qualified under Substituted Filing of Income Tax Return (single employer for the calendar year, tax correctly withheld).
        </div>` : `
        <div class="sub-filing muted">
          <strong>Non-Substituted Filing:</strong> Employee is required to file an Individual Annual Income Tax Return (BIR Form 1700 / 1701) attaching this Certificate.
        </div>`}
      </div>
    </div>`;
}

const PRINT_STYLES = `
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 10.5px; line-height: 1.38; margin: 0; }
    .bir-page { page-break-after: always; padding-bottom: 6px; }
    .bir-page:last-child { page-break-after: auto; }
    .bir-hdr { display: flex; justify-content: space-between; align-items: center; border: 2px solid #0f172a; padding: 8px 12px; margin-bottom: 8px; background: #f8fafc; }
    .bir-title { font-size: 13.5px; font-weight: 800; letter-spacing: 0.2px; }
    .bir-sub { font-size: 9px; color: #475569; }
    .bir-year-box { text-align: right; border-left: 1px solid #cbd5e1; padding-left: 10px; }
    .bir-year-box .lbl { font-size: 8.5px; color: #475569; text-transform: uppercase; }
    .bir-year-box .val { font-size: 16px; font-weight: 800; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px; }
    .box { border: 1px solid #334155; padding: 6px 8px; background: #fff; }
    .sec-hdr { font-size: 9.5px; font-weight: 800; text-transform: uppercase; background: #e2e8f0; padding: 3px 6px; margin: -6px -8px 6px -8px; border-bottom: 1px solid #334155; }
    table { width: 100%; border-collapse: collapse; }
    .kv td { padding: 2.5px 4px; border-bottom: 1px dotted #cbd5e1; vertical-align: top; }
    .kv td:first-child { width: 42%; color: #475569; font-size: 9.5px; }
    .amt-tbl td { padding: 2.5px 4px; border-bottom: 1px solid #e2e8f0; }
    .amt-tbl tr.grp td { background: #f1f5f9; font-weight: 700; font-size: 9.5px; padding-top: 4px; }
    .amt-tbl tr.sub td { background: #f8fafc; font-weight: 700; border-top: 1px solid #94a3b8; border-bottom: 1px solid #94a3b8; }
    .num { text-align: right; font-family: 'Courier New', monospace; white-space: nowrap; }
    .mono { font-family: 'Courier New', monospace; }
    .bold { font-weight: 700; }
    .sig-box { margin-top: 4px; }
    .decl { font-size: 9px; font-style: italic; color: #334155; margin-bottom: 12px; }
    .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 14px; }
    .sig-col { text-align: center; }
    .sig-line { border-bottom: 1px solid #0f172a; font-weight: 700; padding-bottom: 2px; margin-bottom: 3px; text-transform: uppercase; }
    .sig-lbl { font-size: 8.5px; color: #475569; }
    .sub-filing { margin-top: 10px; padding: 6px 8px; border: 1px dashed #334155; background: #f8fafc; font-size: 9px; }
    .sub-filing.muted { background: #fffbeb; border-color: #d97706; }
    .doc-h1 { font-size: 15px; font-weight: 800; text-align: center; text-transform: uppercase; margin: 0 0 4px 0; }
    .doc-sub { font-size: 10px; text-align: center; color: #475569; margin: 0 0 14px 0; }
    .doc-p { font-size: 11px; line-height: 1.55; margin: 0 0 10px 0; text-align: justify; }
    .data-tbl { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 9.5px; }
    .data-tbl th { background: #1e293b; color: #fff; text-align: left; padding: 5px 6px; border: 1px solid #1e293b; }
    .data-tbl td { padding: 4.5px 6px; border: 1px solid #cbd5e1; }
    .data-tbl tr:nth-child(even) td { background: #f8fafc; }
    .chk-list { list-style: none; padding-left: 0; margin: 8px 0 14px 0; }
    .chk-list li { margin-bottom: 5px; font-size: 10.5px; }
    .jurat { margin-top: 18px; border-top: 1px solid #94a3b8; padding-top: 10px; font-size: 10px; }
  </style>
`;

export function buildBir2316Html(
  summary: EmployeeAnnualSummary,
  taxYear: number,
  client: Partial<Client> | null | undefined,
  signatory: AuthorizedSignatory,
): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR Form 2316 - ${esc(summary.employee.lastName)} (${taxYear})</title>${PRINT_STYLES}</head><body>${bir2316BodyHtml(summary, taxYear, client, signatory)}</body></html>`;
}

export function buildBulkBir2316Html(
  workbook: ClientCompensationWorkbook,
  client: Partial<Client> | null | undefined,
): string {
  const summaries = summarizeClientCompensation(workbook);
  const pages = summaries.map((s) => bir2316BodyHtml(s, workbook.taxYear, client, workbook.signatory)).join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR Form 2316 Bulk Packet (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${pages}</body></html>`;
}

/** Downloads a clean PDF of BIR Form 2316 for one employee via jsPDF. */
export function downloadBir2316Pdf(
  summary: EmployeeAnnualSummary,
  taxYear: number,
  client: Partial<Client> | null | undefined,
  signatory: AuthorizedSignatory,
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const e = summary.employee;
  const employerName = client?.registeredName || client?.name || 'EMPLOYER';
  let y = 14;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('REPUBLIC OF THE PHILIPPINES - BUREAU OF INTERNAL REVENUE', 105, y, { align: 'center' });
  y += 5;
  doc.setFontSize(13);
  doc.text('BIR FORM NO. 2316', 105, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Certificate of Compensation Payment / Tax Withheld — Taxable Year ${taxYear}`, 105, y, { align: 'center' });
  y += 7;
  doc.line(14, y, 196, y);
  y += 6;

  const row = (label: string, val: string, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9);
    doc.text(label, 16, y);
    doc.text(val, 194, y, { align: 'right' });
    y += 5.2;
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('PART I & II — EMPLOYEE AND EMPLOYER INFORMATION', 14, y);
  y += 5.5;
  row('Employee Name:', `${e.lastName}, ${e.firstName} ${e.middleName}`.trim(), true);
  row('Employee TIN:', formatTinDashed(e.tin, e.branchCode));
  row('Schedule / Substituted Filing:', `${e.schedule === 'S2' ? 'Schedule 2 (MWE)' : 'Schedule 1 (Regular Taxable)'} · Substituted Filing: ${e.substitutedFiling ? 'YES' : 'NO'}`);
  row('Employer Name:', employerName, true);
  row('Employer TIN / RDO:', `${formatTinDashed(client?.tin, client?.branchCode)} · RDO ${client?.rdoCode || '—'}`);
  y += 3;
  doc.line(14, y, 196, y);
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('PART IV-A — SUMMARY OF COMPENSATION & TAX WITHHELD', 14, y);
  y += 5.5;
  row('19. Gross Compensation Income (Present Employer)', fmtMoney(summary.presentGrossCompensation));
  row('20. Less: Total Non-Taxable / Exempt Compensation', fmtMoney(summary.presentTotalNonTaxable));
  row('21. Taxable Compensation Income (Present Employer)', fmtMoney(summary.presentTotalTaxable), true);
  row('22. Add: Taxable Compensation (Previous Employer)', fmtMoney(summary.prevTotalTaxable));
  row('23. Gross Taxable Compensation Income', fmtMoney(summary.totalTaxableCompensation), true);
  row('24. Annual Tax Due (TRAIN Law 2023+ Table)', fmtMoney(summary.annualTaxDue), true);
  row('25A. Tax Withheld — Present Employer', fmtMoney(summary.presentTaxWithheld));
  row('25B. Tax Withheld — Previous Employer', fmtMoney(summary.prevTaxWithheld));
  row('26. Total Taxes Withheld', fmtMoney(summary.totalTaxWithheld), true);
  row('28. Year-End Tax Payable / (Overwithheld Refund)', fmtMoney(summary.taxPayableOrRefund), true);
  y += 3;
  doc.line(14, y, 196, y);
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('PART IV-B — BREAKDOWN (PRESENT EMPLOYER)', 14, y);
  y += 5.5;
  row('Basic SMW (MWE)', fmtMoney(summary.presentBasicSmw));
  row('Holiday / Overtime / Night Diff / Hazard Pay (MWE)', fmtMoney(summary.presentHolidayPay + summary.presentOvertimePay + summary.presentNightShiftDiff + summary.presentHazardPay));
  row('13th Month & Other Benefits (Non-Taxable <= ₱90,000)', fmtMoney(summary.present13thNonTax));
  row('De Minimis Benefits', fmtMoney(summary.presentDeMinimis));
  row('SSS, GSIS, PHIC, Pag-IBIG & Union Dues', fmtMoney(summary.presentSssGsisPhicPagibig));
  row('Other Non-Taxable Compensation', fmtMoney(summary.presentSalariesOtherNonTax));
  row('Taxable Basic Salary', fmtMoney(summary.presentTaxableBasic));
  row('Taxable Representation / Transpo / Commission', fmtMoney(summary.presentTaxableRepresentation + summary.presentTaxableCommission));
  row('Taxable 13th Month Pay (incl. excess over ₱90,000)', fmtMoney(summary.presentTaxable13th));
  row('Other Taxable Compensation', fmtMoney(summary.presentTaxableOther));
  y += 8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('We declare under penalties of perjury that this certificate is true, correct, and complete.', 14, y);
  y += 14;
  doc.line(16, y, 92, y);
  doc.line(118, y, 194, y);
  y += 4.5;
  doc.setFont('helvetica', 'bold');
  doc.text(signatory.name || 'Authorized Employer Representative', 54, y, { align: 'center' });
  doc.text(`${e.firstName} ${e.lastName}`.trim(), 156, y, { align: 'center' });
  y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(signatory.title || 'Employer / Authorized Agent', 54, y, { align: 'center' });
  doc.text('Employee Signature Over Printed Name', 156, y, { align: 'center' });

  const safeLast = cleanCsv(e.lastName).replace(/\s+/g, '_') || 'EMPLOYEE';
  doc.save(`BIR_2316_${safeLast}_${taxYear}.pdf`);
}

// ============================================================================
// OTHER BIR SUBMISSION DOCUMENTS (1604-C SUMMARY, ANNEX "F" SWORN DECLARATION,
// RDO TRANSMITTAL LETTER, AND EMPLOYEE 2316 RECEIVING LOG)
// ============================================================================

function section1604CSummaryBody(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  const summaries = summarizeClientCompensation(workbook);
  const employerName = client?.registeredName || client?.name || 'EMPLOYER';
  const totalGross = summaries.reduce((s, x) => s + x.grossCompensationTotal, 0);
  const totalNonTax = summaries.reduce((s, x) => s + x.totalNonTaxable, 0);
  const totalTaxable = summaries.reduce((s, x) => s + x.totalTaxableCompensation, 0);
  const totalWithheld = summaries.reduce((s, x) => s + x.totalTaxWithheld, 0);
  const totalRemitted = workbook.remittances.reduce((s, r) => s + (Number(r.taxRemitted) || 0), 0);
  const totalPenalties = workbook.remittances.reduce((s, r) => s + (Number(r.surcharge) || 0) + (Number(r.interest) || 0) + (Number(r.compromise) || 0), 0);

  const remRows = workbook.remittances.map((r) => `
    <tr>
      <td>${MONTHS[r.month - 1]} ${workbook.taxYear}</td>
      <td>${esc(r.dateOfRemittance || '—')}</td>
      <td>${esc(r.draweeBankOrRco || '—')}</td>
      <td class="mono">${esc(r.traOrRorNo || '—')}</td>
      <td class="num">${fmtNum(r.taxRemitted)}</td>
      <td class="num">${fmtNum(r.surcharge + r.interest + r.compromise)}</td>
      <td class="num bold">${fmtNum(r.taxRemitted + r.surcharge + r.interest + r.compromise)}</td>
    </tr>`).join('');

  return `
    <div class="bir-page">
      <div class="doc-h1">BIR Form No. 1604-C — Annual Summary &amp; Part II Remittance Schedule</div>
      <div class="doc-sub">Annual Information Return of Income Taxes Withheld on Compensation · Taxable Year ${workbook.taxYear}</div>
      <table class="data-tbl">
        <tr><th>Withholding Agent / Employer</th><td class="bold">${esc(employerName)}</td><th>TIN / Branch</th><td class="mono bold">${formatTinDashed(client?.tin, client?.branchCode)}</td></tr>
        <tr><th>RDO Code</th><td>RDO ${esc(client?.rdoCode || '—')}</td><th>Total Employees</th><td>${summaries.length} (S1: ${summaries.filter(x => x.employee.schedule === 'S1').length} · S2 MWE: ${summaries.filter(x => x.employee.schedule === 'S2').length})</td></tr>
        <tr><th>Gross Compensation</th><td class="num bold">${fmtMoney(totalGross)}</td><th>Total Non-Taxable</th><td class="num">${fmtMoney(totalNonTax)}</td></tr>
        <tr><th>Total Taxable Compensation</th><td class="num bold">${fmtMoney(totalTaxable)}</td><th>Total Tax Withheld (Alphalist)</th><td class="num bold">${fmtMoney(totalWithheld)}</td></tr>
      </table>
      <div class="sec-hdr" style="margin:10px 0 4px 0; border:1px solid #334155;">Part II — Summary of Monthly Remittances (BIR Form 1601-C)</div>
      <table class="data-tbl">
        <thead>
          <tr><th>Month</th><th>Date of Remittance</th><th>Drawee Bank / RCO</th><th>TRA / eFPS / ROR No.</th><th class="num">Taxes Withheld</th><th class="num">Penalties</th><th class="num">Total Remitted</th></tr>
        </thead>
        <tbody>${remRows}</tbody>
        <tfoot>
          <tr class="sub">
            <td colspan="4" class="bold">TOTAL REMITTED (JAN–DEC ${workbook.taxYear})</td>
            <td class="num bold">${fmtNum(totalRemitted)}</td>
            <td class="num bold">${fmtNum(totalPenalties)}</td>
            <td class="num bold">${fmtNum(totalRemitted + totalPenalties)}</td>
          </tr>
          <tr>
            <td colspan="4" class="bold">RECONCILIATION VARIANCE (Alphalist Tax Withheld minus 1601-C Remitted)</td>
            <td colspan="3" class="num bold">${fmtMoney(totalWithheld - totalRemitted)}</td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

function sectionSwornDeclarationAnnexFBody(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  const summaries = summarizeClientCompensation(workbook).filter((x) => x.employee.substitutedFiling);
  const employerName = client?.registeredName || client?.name || 'EMPLOYER';
  const employerAddress = [client?.street, client?.barangay, client?.city, client?.address].filter(Boolean).join(', ');
  const sig = workbook.signatory;

  const rows = summaries.map((s, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td class="mono">${formatTinDashed(s.employee.tin, s.employee.branchCode)}</td>
      <td class="bold">${esc(s.employee.lastName)}, ${esc(s.employee.firstName)} ${esc(s.employee.middleName)}</td>
      <td class="num">${fmtNum(s.grossCompensationTotal)}</td>
      <td class="num">${fmtNum(s.totalTaxableCompensation)}</td>
      <td class="num">${fmtNum(s.totalTaxWithheld)}</td>
    </tr>`).join('');

  return `
    <div class="bir-page">
      <div class="doc-h1">Annex "F" — Certified List of Employees Qualified for Substituted Filing of ITR</div>
      <div class="doc-sub">Sworn Declaration / Certification Pursuant to Revenue Regulations No. 2-98, as amended by RR No. 11-2018 &amp; RMC No. 18-2021</div>

      <p class="doc-p">
        I, <strong>${esc(sig.name || '[AUTHORIZED SIGNATORY NAME]')}</strong>, of legal age, with TIN
        <span class="mono"><strong>${sig.tin ? formatTinDashed(sig.tin) : '[SIGNATORY TIN]'}</strong></span>, in my capacity as
        <strong>${esc(sig.title || 'Authorized Representative')}</strong> of <strong>${esc(employerName)}</strong>,
        with Taxpayer Identification Number <span class="mono"><strong>${formatTinDashed(client?.tin, client?.branchCode)}</strong></span>
        and registered business address at <strong>${esc(employerAddress || '[BUSINESS ADDRESS]')}</strong>,
        under RDO Code <strong>${esc(client?.rdoCode || '—')}</strong>, do hereby certify under the penalties of perjury that:
      </p>
      <p class="doc-p">
        1. The <strong>${summaries.length}</strong> employee(s) listed below are qualified for <strong>Substituted Filing</strong> of Income Tax Return for Taxable Year <strong>${workbook.taxYear}</strong>, having derived purely compensation income from our company as their sole employer during the calendar year, and that the correct amount of income tax due has been withheld and remitted to the Bureau of Internal Revenue.
      </p>
      <p class="doc-p">
        2. Copies of their duly accomplished and signed <strong>BIR Form No. 2316</strong> for Taxable Year ${workbook.taxYear} have been furnished to each employee on or before January 31, ${workbook.taxYear + 1}, and soft copies (PDF / USB / eAFS) are submitted herewith in accordance with BIR regulations.
      </p>

      <table class="data-tbl">
        <thead>
          <tr><th>#</th><th>Employee TIN</th><th>Employee Name</th><th class="num">Gross Compensation</th><th class="num">Taxable Comp.</th><th class="num">Tax Withheld</th></tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="6" style="text-align:center;color:#64748b;">No employees marked as qualified for Substituted Filing.</td></tr>'}
        </tbody>
      </table>

      <div class="sig-grid" style="margin-top:26px;">
        <div></div>
        <div class="sig-col">
          <div class="sig-line">${esc(sig.name || '____________________________')}</div>
          <div class="sig-lbl">${esc(sig.title || 'Authorized Representative')}</div>
          <div class="sig-lbl">${esc(employerName)}</div>
          <div class="sig-lbl">Date: ${esc(sig.filingDate || '____/____/______')}</div>
        </div>
      </div>

      <div class="jurat">
        <strong>SUBSCRIBED AND SWORN</strong> to before me this _____ day of ____________, ${workbook.taxYear + 1} at
        <strong>${esc(sig.placeOfNotarization || '_______________________')}</strong>, Philippines, affiant exhibiting to me his/her competent evidence of identity.<br/><br/>
        Doc. No. ______; Page No. ______; Book No. ______; Series of ${workbook.taxYear + 1}.
        <span style="float:right; font-weight:700;">NOTARY PUBLIC</span>
      </div>
    </div>`;
}

function sectionTransmittalLetterBody(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  const summaries = summarizeClientCompensation(workbook);
  const subCount = summaries.filter((x) => x.employee.substitutedFiling).length;
  const totalGross = summaries.reduce((s, x) => s + x.grossCompensationTotal, 0);
  const totalWithheld = summaries.reduce((s, x) => s + x.totalTaxWithheld, 0);
  const employerName = client?.registeredName || client?.name || 'EMPLOYER';
  const employerAddress = [client?.street, client?.barangay, client?.city, client?.address].filter(Boolean).join(', ');
  const sig = workbook.signatory;

  return `
    <div class="bir-page">
      <div class="doc-h1">Transmittal Letter — BIR Form 2316 &amp; 1604-C Alphalist Submission</div>
      <div class="doc-sub">Submission Mode: ${esc(sig.submissionMode || 'eAFS')} · Taxable Year ${workbook.taxYear}</div>

      <p class="doc-p"><strong>Date:</strong> ${esc(sig.filingDate || new Date().toISOString().slice(0, 10))}</p>
      <p class="doc-p">
        <strong>THE REVENUE DISTRICT OFFICER</strong><br/>
        Bureau of Internal Revenue — Revenue District Office No. <strong>${esc(client?.rdoCode || '___')}</strong><br/>
        Philippines
      </p>
      <p class="doc-p"><strong>Subject:</strong> Submission of Signed BIR Form No. 2316 Copies and Supporting Documents for Taxable Year ${workbook.taxYear} — <strong>${esc(employerName)}</strong> (TIN: <span class="mono">${formatTinDashed(client?.tin, client?.branchCode)}</span>)</p>

      <p class="doc-p">Dear Sir / Madam:</p>
      <p class="doc-p">
        In compliance with Revenue Regulations No. 2-98, as amended by RR No. 11-2018 and RMC No. 18-2021, we respectfully submit herewith the signed copies of <strong>BIR Form No. 2316</strong> (Certificate of Compensation Payment / Tax Withheld) and the required supporting documents for our employees for Taxable Year <strong>${workbook.taxYear}</strong>:
      </p>

      <table class="data-tbl">
        <tr><th>Employer Registered Name</th><td class="bold">${esc(employerName)}</td></tr>
        <tr><th>TIN &amp; Branch Code</th><td class="mono bold">${formatTinDashed(client?.tin, client?.branchCode)}</td></tr>
        <tr><th>Registered Address</th><td>${esc(employerAddress || '—')}</td></tr>
        <tr><th>Total Employees Reported (1604-C)</th><td>${summaries.length} (Substituted Filing: ${subCount} · Non-Substituted: ${summaries.length - subCount})</td></tr>
        <tr><th>Total Gross Compensation</th><td class="num bold">${fmtMoney(totalGross)}</td></tr>
        <tr><th>Total Income Tax Withheld</th><td class="num bold">${fmtMoney(totalWithheld)}</td></tr>
      </table>

      <div class="sec-hdr" style="margin:12px 0 6px 0; border:1px solid #334155;">Checklist of Attached BIR Submission Documents</div>
      <ul class="chk-list">
        <li>&#9744; 1. Filed <strong>BIR Form No. 1604-C</strong> (eBIRForms / eFPS Confirmation &amp; Filing Reference Number)</li>
        <li>&#9744; 2. <strong>Alphalist of Employees (.DAT file)</strong> + BIR <strong>eSubmission Validation Confirmation Email</strong></li>
        <li>&#9744; 3. Notarized <strong>Sworn Declaration / Certified List of Employees Qualified for Substituted Filing (Annex "F")</strong></li>
        <li>&#9744; 4. Scanned / Signed PDF Copies of <strong>BIR Form No. 2316</strong> for all ${summaries.length} employee(s) (uploaded via eAFS or saved on labeled USB/DVD-R)</li>
        <li>&#9744; 5. Copy of <strong>Monthly 1601-C Filing &amp; Payment Proofs</strong> (Jan–Dec ${workbook.taxYear}) for reconciliation</li>
      </ul>

      <p class="doc-p">We trust you will find everything in order. Thank you for your kind assistance.</p>

      <div class="sig-grid" style="margin-top:24px;">
        <div class="sig-col">
          <div class="sig-line">${esc(sig.name || '____________________________')}</div>
          <div class="sig-lbl">${esc(sig.title || 'Authorized Representative')}</div>
          <div class="sig-lbl">${esc(employerName)}</div>
        </div>
        <div class="sig-col">
          <div class="sig-line">&nbsp;</div>
          <div class="sig-lbl">Received by (BIR RDO / eAFS Transaction Ref No.)</div>
          <div class="sig-lbl">Date &amp; Stamp: _______________________</div>
        </div>
      </div>
    </div>`;
}

function section2316ReceivingLogBody(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  const summaries = summarizeClientCompensation(workbook);
  const employerName = client?.registeredName || client?.name || 'EMPLOYER';
  const rows = summaries.map((s, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td class="mono">${formatTinDashed(s.employee.tin, s.employee.branchCode)}</td>
      <td class="bold">${esc(s.employee.lastName)}, ${esc(s.employee.firstName)} ${esc(s.employee.middleName)}</td>
      <td>${s.employee.substitutedFiling ? 'Substituted' : 'Non-Sub'}</td>
      <td class="num">${fmtNum(s.totalTaxWithheld)}</td>
      <td style="width:24%;">&nbsp;</td>
      <td style="width:14%;">&nbsp;</td>
    </tr>`).join('');

  return `
    <div class="bir-page">
      <div class="doc-h1">Employee BIR Form 2316 Receiving &amp; Acknowledgement Log</div>
      <div class="doc-sub">${esc(employerName)} · TIN: ${formatTinDashed(client?.tin, client?.branchCode)} · Taxable Year ${workbook.taxYear} (Statutory Release Deadline: Jan 31, ${workbook.taxYear + 1})</div>
      <p class="doc-p">By signing below, each employee acknowledges receipt of his/her duly accomplished <strong>BIR Form No. 2316</strong> for Taxable Year ${workbook.taxYear} and confirms that the personal details and compensation summary shown thereon have been reviewed.</p>
      <table class="data-tbl">
        <thead>
          <tr><th>#</th><th>TIN</th><th>Employee Name</th><th>Filing Type</th><th class="num">Tax Withheld</th><th>Employee Signature</th><th>Date Received</th></tr>
        </thead>
        <tbody>
          ${rows || '<tr><td colspan="7" style="text-align:center;color:#64748b;">No employees encoded yet.</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

export function build1604CSummaryHtml(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR Form 1604-C Summary (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${section1604CSummaryBody(workbook, client)}</body></html>`;
}

export function buildSwornDeclarationAnnexFHtml(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sworn Declaration Annex F (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${sectionSwornDeclarationAnnexFBody(workbook, client)}</body></html>`;
}

export function buildBirTransmittalLetterHtml(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR RDO Transmittal Letter (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${sectionTransmittalLetterBody(workbook, client)}</body></html>`;
}

export function build2316ReceivingLogHtml(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR 2316 Receiving Log (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${section2316ReceivingLogBody(workbook, client)}</body></html>`;
}

export function buildCompleteBirSubmissionPacketHtml(workbook: ClientCompensationWorkbook, client: Partial<Client> | null | undefined): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Complete BIR 1604-C &amp; 2316 Submission Packet (${workbook.taxYear})</title>${PRINT_STYLES}</head><body>${sectionTransmittalLetterBody(workbook, client)}${sectionSwornDeclarationAnnexFBody(workbook, client)}${section1604CSummaryBody(workbook, client)}${section2316ReceivingLogBody(workbook, client)}</body></html>`;
}

// ============================================================================
// PERSISTENCE (Supabase `client_compensation_alphalist` + localStorage fallback)
// ============================================================================

const localKey = (clientId: string, taxYear: number) => `capot.comp_alphalist.${clientId}.${taxYear}`;

export async function loadClientCompensationWorkbook(
  clientId: string,
  taxYear: number,
): Promise<{ workbook: ClientCompensationWorkbook; source: 'supabase' | 'local' }> {
  let localFallback: ClientCompensationWorkbook | null = null;
  try {
    const raw = localStorage.getItem(localKey(clientId, taxYear));
    if (raw) localFallback = JSON.parse(raw) as ClientCompensationWorkbook;
  } catch { /* ignore */ }

  try {
    const { data, error } = await supabase
      .from('client_compensation_alphalist')
      .select('payload, updated_at')
      .eq('client_id', clientId)
      .eq('tax_year', taxYear)
      .maybeSingle();

    if (!error && data?.payload && typeof data.payload === 'object') {
      const p = data.payload as Partial<ClientCompensationWorkbook>;
      const merged: ClientCompensationWorkbook = {
        ...createEmptyWorkbook(clientId, taxYear),
        ...p,
        clientId,
        taxYear,
        employees: Array.isArray(p.employees) ? p.employees : [],
        monthly: p.monthly && typeof p.monthly === 'object' ? p.monthly : {},
        remittances: Array.isArray(p.remittances) && p.remittances.length === 12 ? p.remittances : defaultRemittances(),
        updatedAt: data.updated_at || p.updatedAt,
      };
      try { localStorage.setItem(localKey(clientId, taxYear), JSON.stringify(merged)); } catch { /* ignore */ }
      return { workbook: merged, source: 'supabase' };
    }
  } catch {
    // Table may not be migrated yet — gracefully fall back to localStorage
  }

  return {
    workbook: localFallback || createEmptyWorkbook(clientId, taxYear),
    source: 'local',
  };
}

export async function saveClientCompensationWorkbook(
  workbook: ClientCompensationWorkbook,
  userId?: string | null,
): Promise<{ savedTo: 'supabase' | 'local'; error?: string }> {
  const stamped: ClientCompensationWorkbook = {
    ...workbook,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(localKey(workbook.clientId, workbook.taxYear), JSON.stringify(stamped));
  } catch { /* ignore */ }

  try {
    const { error } = await supabase
      .from('client_compensation_alphalist')
      .upsert(
        {
          client_id: workbook.clientId,
          tax_year: workbook.taxYear,
          payload: stamped,
          updated_by: userId || null,
          updated_at: stamped.updatedAt,
        },
        { onConflict: 'client_id,tax_year' },
      );
    if (!error) return { savedTo: 'supabase' };
    return { savedTo: 'local', error: error.message };
  } catch (err: any) {
    return { savedTo: 'local', error: err?.message || 'Saved locally' };
  }
}
