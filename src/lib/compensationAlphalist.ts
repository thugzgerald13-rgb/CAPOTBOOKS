// compensationAlphalist.ts — Philippine BIR 1604-C Monthly Payroll Encoder,
// Monthly Payroll Excel Importer, Automatic Annual Summarizer (Official BIR
// Schedule 1 41-Col & Schedule 2 MWE 53-Col), BIR Form 2316 Generator,
// 1604-C .DAT & Official BIR Excel Exporter, and BIR Submission Packet.
//
// Tax & BIR rules implemented:
//   - TRAIN Law (RA 10963) 2023+ Graduated Income Tax Table
//   - Official BIR 1604-C Schedule 1 (41 cols A-AO):
//       (7g) Basic Salary = Gross Basic Salary NET of SSS, GSIS, PHIC, HDMF & Union Dues
//       (7b) 13th Month Pay & Other Benefits = min(₱90,000 - prev13th, 13thMonth + OtherBenefits)
//       (7h) Excess over ₱90,000 automatically spills into Taxable Compensation (never negative)
//       (7i) Salaries & Other Taxable = OT + Holiday + Night Diff + Hazard + Other Taxable
//       (15b) Tax Withheld Jan-Nov vs (17a) Dec/Last Salary Payable / (17b) Refund / (18) Adjusted
//   - Official BIR 1604-C Schedule 2 MWE (53 cols A-BA):
//       (7b)-(7e) Daily/Monthly/Annual SMW & Factor Used (default 313 days)
//       (7f) Basic/SMW (Net of SSS/PHIC/HDMF), (7g) Holiday, (7h) OT, (7i) Night Diff, (7j) Hazard
//   - BIR Alphalist Data Entry v7.2+ 1604-C .DAT format (H1604C / D1 / C1 / D2 / C2)
//   - RR 2-98 as amended by RR 11-2018 & RMC 18-2021 (Substituted Filing Annex "F")

import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { supabase } from './supabase';
import { MONTHS } from './utils';
import type { Client } from '../types';

export type CompensationSchedule = 'S1' | 'S2'; // S1 = Regular Taxable, S2 = Minimum Wage Earner (MWE)
export type EmploymentStatusCode = 'R' | 'P' | 'C' | 'S' | 'E'; // Regular, Probationary, Contractual, Seasonal, Casual
export type SeparationReason = '' | 'NA' | 'T' | 'TR' | 'R' | 'D';

export interface PreviousEmployerComp {
  tin?: string;
  name?: string;
  address?: string;
  zipCode?: string;
  employmentStatus?: EmploymentStatusCode;
  employmentFrom?: string;
  employmentTo?: string;
  reasonOfSeparation?: SeparationReason;
  // Non-taxable
  basicSmw?: number;
  holidayPay?: number;
  overtimePay?: number;
  nightShiftDiff?: number;
  hazardPay?: number;
  nonTaxable13th: number;
  deMinimis: number;
  sssGsisPhicPagibig: number;
  salariesOtherNonTax: number;
  // Taxable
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
  employmentStatus: EmploymentStatusCode; // BIR Col (4) / (3)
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
  // Schedule 2 (MWE) statutory rates (BIR Cols 7b-7e)
  dailyStatutoryMinWage: number;
  factorUsedDays: number; // default 313
  monthlyStatutoryMinWage: number;
  annualStatutoryMinWage?: number;
  // Optional 5% PERA Act of 2008 Tax Credit (BIR Col 16)
  peraTaxCredit?: number;
  prevEmployer?: PreviousEmployerComp;
}

/**
 * Monthly payroll record aligned directly with real client monthly payroll sheets
 * (Basic Salary, OT, Holiday, Night Diff, Hazard, De Minimis, Other Benefits,
 * 13th Month, SSS, PHIC, HDMF, Tax Withheld) and automatically mapped to BIR
 * Form 1604-C Schedule 1 (Net-of-SSS/PHIC/HDMF Basic) & Schedule 2 (MWE).
 */
export interface MonthlyCompensationRecord {
  // Earnings (per monthly payroll sheet)
  basicSalary: number;          // Gross Basic Salary (after SL/VL & Tardiness)
  overtimePay: number;          // Overtime Pay (Taxable for S1, Non-Taxable for S2 MWE)
  holidayPay: number;           // Holiday Pay (Taxable for S1, Non-Taxable for S2 MWE)
  nightShiftDiff: number;       // Night Shift Differential (Taxable for S1, Non-Taxable for S2 MWE)
  hazardPay: number;            // Hazard Pay (Taxable for S1, Non-Taxable for S2 MWE)
  deMinimis: number;            // De Minimis Benefits (Non-Taxable within BIR ceilings)
  otherBenefits: number;        // Other Benefits / Allowances (pooled with 13th Month under ₱90k cap)
  thirteenthMonth: number;      // 13th Month Pay (pooled with Other Benefits under ₱90k cap)
  otherNonTaxable: number;      // Other Non-Taxable Compensation (BIR 7e / 7n)
  otherTaxable: number;         // Representation, Commission, Bonuses not in 90k pool
  // Mandatory Employee Contributions (Employee Share Only — deducted from Gross Basic for BIR 7g / 7f)
  sss: number;                  // SSS Employee Share
  phic: number;                 // PhilHealth (PHIC) Employee Share
  hdmf: number;                 // Pag-IBIG (HDMF) Employee Share + Union Dues
  // Tax Withheld (per monthly 1601-C)
  taxWithheld: number;

  // Legacy v1 optional fields kept for seamless backward compatibility with existing saved records
  basicSmw?: number;
  thirteenthMonthNonTax?: number;
  sssGsisPhicPagibig?: number;
  salariesOtherNonTax?: number;
  taxableBasic?: number;
  taxableRepresentation?: number;
  taxableCommission?: number;
  taxableThirteenth?: number;
  taxableOther?: number;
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
  // Raw Annual Payroll Totals (for audit & monthly tie-out)
  annualGrossBasic: number;
  annualSss: number;
  annualPhic: number;
  annualHdmf: number;
  annualOtherBenefits: number;
  annual13thMonthOnly: number;
  // Present Employer Non-Taxable (BIR 1604-C)
  presentBasicSmw: number;           // S2 (7f): Basic SMW Net of SSS/PHIC/HDMF
  presentHolidayPay: number;         // S2 (7g)
  presentOvertimePay: number;        // S2 (7h)
  presentNightShiftDiff: number;     // S2 (7i)
  presentHazardPay: number;          // S2 (7j)
  present13thRaw: number;            // 13th Month + Other Benefits combined
  present13thNonTax: number;         // (7b / 7k) Capped at ₱90,000 (shared with prev employer)
  present13thExcessToTaxable: number;// (7h / 7p) Excess over ₱90,000 (always >= 0)
  presentDeMinimis: number;          // (7c / 7l)
  presentSssGsisPhicPagibig: number; // (7d / 7m) SSS + PHIC + HDMF employee share
  presentSalariesOtherNonTax: number;// (7e / 7n)
  presentTotalNonTaxable: number;    // (7f / 7o)
  // Present Employer Taxable (BIR 1604-C)
  presentTaxableBasic: number;       // S1 (7g): Basic Salary NET of SSS/PHIC/HDMF
  presentTaxableRepresentation: number;
  presentTaxableCommission: number;
  presentTaxable13th: number;        // (7h / 7p) Excess > ₱90k + manual taxable 13th
  presentTaxableOther: number;       // (7i / 7q) S1: OT + Hol + ND + Hazard + Other Taxable
  presentTotalTaxable: number;       // (7j / 7r)
  // Present Gross
  presentGrossCompensation: number;  // (7a) = NonTaxable + Taxable
  // Previous Employer
  prevTotalNonTaxable: number;       // (12f / 12k)
  prevTotalTaxable: number;          // (12j / 12n)
  prevGrossCompensation: number;     // (12a)
  prevTaxWithheld: number;           // (15a)
  // Combined Totals
  grossCompensationTotal: number;
  totalNonTaxable: number;
  totalTaxableCompensation: number;  // (13) = 7j + 12j
  // Tax Computation (2023+ TRAIN Law) & BIR Year-End Adjustment (Cols 14-18)
  annualTaxDue: number;              // (14)
  presentTaxWithheldJanNov: number;  // (15b) Jan-Nov present employer withheld
  presentTaxWithheldDec: number;     // Dec present employer withheld
  presentTaxWithheld: number;        // Total Jan-Dec present employer withheld
  peraTaxCredit: number;             // (16) 5% PERA Tax Credit
  yearEndTaxPayableDec: number;      // (17a) = max(0, 14 - (15a + 15b) - 16)
  yearEndOverwithheldRefund: number; // (17b) = max(0, (15a + 15b) - 14)
  taxWithheldAsAdjusted: number;     // (18) = 15a + 15b + 16 + 17a - 17b
  totalTaxWithheld: number;          // Actual Jan-Dec withheld (present + prev)
  taxPayableOrRefund: number;        // annualTaxDue - totalTaxWithheld - peraTaxCredit (>0 = unwithheld tax due!)
  // Audit flags & counts
  monthsEncoded: number;
  auditFlags: string[];
}

export const THIRTEENTH_MONTH_CEILING = 90_000;
const VALID_TIN_PREFIX = ['0', '1', '2', '3', '4', '9'];

export function emptyMonthlyRecord(): MonthlyCompensationRecord {
  return {
    basicSalary: 0,
    overtimePay: 0,
    holidayPay: 0,
    nightShiftDiff: 0,
    hazardPay: 0,
    deMinimis: 0,
    otherBenefits: 0,
    thirteenthMonth: 0,
    otherNonTaxable: 0,
    otherTaxable: 0,
    sss: 0,
    phic: 0,
    hdmf: 0,
    taxWithheld: 0,
  };
}

/** Normalizes legacy v1 monthly records into the unified v2 monthly payroll schema. */
export function normalizeMonthlyRecord(rec: Partial<MonthlyCompensationRecord> | undefined): MonthlyCompensationRecord {
  if (!rec) return emptyMonthlyRecord();
  const hasNewBasic = typeof rec.basicSalary === 'number' && rec.basicSalary > 0;
  const legacyBasic = Number(rec.taxableBasic || 0) + Number(rec.basicSmw || 0);
  const hasNewContri =
    (typeof rec.sss === 'number' && rec.sss > 0) ||
    (typeof rec.phic === 'number' && rec.phic > 0) ||
    (typeof rec.hdmf === 'number' && rec.hdmf > 0);
  const legacyContri = Number(rec.sssGsisPhicPagibig || 0);

  return {
    basicSalary: hasNewBasic ? Number(rec.basicSalary || 0) : legacyBasic,
    overtimePay: Number(rec.overtimePay || 0),
    holidayPay: Number(rec.holidayPay || 0),
    nightShiftDiff: Number(rec.nightShiftDiff || 0),
    hazardPay: Number(rec.hazardPay || 0),
    deMinimis: Number(rec.deMinimis || 0),
    otherBenefits: Number(rec.otherBenefits || 0),
    thirteenthMonth:
      typeof rec.thirteenthMonth === 'number' && rec.thirteenthMonth > 0
        ? rec.thirteenthMonth
        : Number(rec.thirteenthMonthNonTax || 0),
    otherNonTaxable:
      typeof rec.otherNonTaxable === 'number' && rec.otherNonTaxable > 0
        ? rec.otherNonTaxable
        : Number(rec.salariesOtherNonTax || 0),
    otherTaxable:
      typeof rec.otherTaxable === 'number' && rec.otherTaxable > 0
        ? rec.otherTaxable
        : Number(rec.taxableRepresentation || 0) +
          Number(rec.taxableCommission || 0) +
          Number(rec.taxableOther || 0),
    sss: hasNewContri ? Number(rec.sss || 0) : legacyContri,
    phic: hasNewContri ? Number(rec.phic || 0) : 0,
    hdmf: hasNewContri ? Number(rec.hdmf || 0) : 0,
    taxWithheld: Number(rec.taxWithheld || 0),
    taxableThirteenth: Number(rec.taxableThirteenth || 0),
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
 * Computes live monthly payroll totals for a single employee-month row
 * matching the client monthly payroll register (Total Salaries, Mandatory Contri, Taxable).
 */
export function computeMonthlyRowTotals(
  rawRec: Partial<MonthlyCompensationRecord> | undefined,
  schedule: CompensationSchedule,
): { totalSalaries: number; mandatoryContri: number; taxableSalaries: number } {
  const rec = normalizeMonthlyRecord(rawRec);
  const mandatoryContri = r2(rec.sss + rec.phic + rec.hdmf);
  const totalSalaries = r2(
    rec.basicSalary +
    rec.overtimePay +
    rec.holidayPay +
    rec.nightShiftDiff +
    rec.hazardPay +
    rec.deMinimis +
    rec.otherBenefits +
    rec.thirteenthMonth +
    rec.otherNonTaxable +
    rec.otherTaxable
  );
  const taxableSalaries =
    schedule === 'S2'
      ? r2(rec.otherTaxable)
      : r2(
          Math.max(0, rec.basicSalary - mandatoryContri) +
          rec.overtimePay +
          rec.holidayPay +
          rec.nightShiftDiff +
          rec.hazardPay +
          rec.otherTaxable
        );
  return { totalSalaries, mandatoryContri, taxableSalaries };
}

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

/**
 * Automatically summarizes all 12 months (Jan–Dec) for one employee according to
 * official BIR Form 1604-C Schedule 1 (41-col) & Schedule 2 MWE (53-col) rules.
 */
export function summarizeEmployeeAnnual(
  employee: CompensationEmployee,
  monthlyMap: Record<number, MonthlyCompensationRecord> | undefined,
): EmployeeAnnualSummary {
  let annualGrossBasic = 0;
  let annualOt = 0;
  let annualHol = 0;
  let annualNd = 0;
  let annualHaz = 0;
  let annualDeMinimis = 0;
  let annualOtherBenefits = 0;
  let annual13thMonthOnly = 0;
  let annualOtherNonTax = 0;
  let annualOtherTaxable = 0;
  let annualManualTaxable13th = 0;
  let annualSss = 0;
  let annualPhic = 0;
  let annualHdmf = 0;
  let presentTaxWithheldJanNov = 0;
  let presentTaxWithheldDec = 0;
  let monthsEncoded = 0;

  for (let m = 1; m <= 12; m++) {
    const raw = monthlyMap?.[m];
    if (!raw) continue;
    const rec = normalizeMonthlyRecord(raw);
    const rowSum =
      rec.basicSalary + rec.overtimePay + rec.holidayPay + rec.nightShiftDiff +
      rec.hazardPay + rec.deMinimis + rec.otherBenefits + rec.thirteenthMonth +
      rec.otherNonTaxable + rec.otherTaxable + rec.sss + rec.phic + rec.hdmf + rec.taxWithheld;
    if (rowSum > 0) monthsEncoded += 1;

    annualGrossBasic += rec.basicSalary;
    annualOt += rec.overtimePay;
    annualHol += rec.holidayPay;
    annualNd += rec.nightShiftDiff;
    annualHaz += rec.hazardPay;
    annualDeMinimis += rec.deMinimis;
    annualOtherBenefits += rec.otherBenefits;
    annual13thMonthOnly += rec.thirteenthMonth;
    annualOtherNonTax += rec.otherNonTaxable;
    annualOtherTaxable += rec.otherTaxable;
    annualManualTaxable13th += Number(rec.taxableThirteenth || 0);
    annualSss += rec.sss;
    annualPhic += rec.phic;
    annualHdmf += rec.hdmf;
    if (m <= 11) presentTaxWithheldJanNov += rec.taxWithheld;
    else presentTaxWithheldDec += rec.taxWithheld;
  }

  const presentSssGsisPhicPagibig = r2(annualSss + annualPhic + annualHdmf);
  const netBasicAfterContri = r2(Math.max(0, annualGrossBasic - presentSssGsisPhicPagibig));

  // ₱90,000 statutory ceiling applies to combined 13th Month Pay + Other Benefits
  const prev = employee.prevEmployer;
  const prevNonTax13th = r2(prev?.nonTaxable13th || 0);
  const remaining13thCeiling = Math.max(0, THIRTEENTH_MONTH_CEILING - prevNonTax13th);
  const present13thRaw = r2(annual13thMonthOnly + annualOtherBenefits);
  const present13thNonTax = r2(Math.min(present13thRaw, remaining13thCeiling));
  const present13thExcessToTaxable = r2(Math.max(0, present13thRaw - remaining13thCeiling));

  const isMwe = employee.schedule === 'S2';

  // Schedule 2 (MWE): Basic/SMW (net of SSS/PHIC/HDMF), Holiday, OT, Night Diff, Hazard are NON-TAXABLE
  const presentBasicSmw = isMwe ? netBasicAfterContri : 0;
  const presentHolidayPay = isMwe ? r2(annualHol) : 0;
  const presentOvertimePay = isMwe ? r2(annualOt) : 0;
  const presentNightShiftDiff = isMwe ? r2(annualNd) : 0;
  const presentHazardPay = isMwe ? r2(annualHaz) : 0;

  const presentDeMinimis = r2(annualDeMinimis);
  const presentSalariesOtherNonTax = r2(annualOtherNonTax);

  const presentTotalNonTaxable = r2(
    presentBasicSmw + presentHolidayPay + presentOvertimePay + presentNightShiftDiff +
    presentHazardPay + present13thNonTax + presentDeMinimis +
    presentSssGsisPhicPagibig + presentSalariesOtherNonTax
  );

  // Schedule 1 (Taxable): Basic Salary (7g) = NET of SSS/PHIC/HDMF; OT/Hol/ND/Hazard flow into (7i) Taxable Other
  const presentTaxableBasic = isMwe ? 0 : netBasicAfterContri;
  const presentTaxable13th = r2(annualManualTaxable13th + present13thExcessToTaxable);
  const presentTaxableOther = isMwe
    ? r2(annualOtherTaxable)
    : r2(annualOt + annualHol + annualNd + annualHaz + annualOtherTaxable);

  const presentTotalTaxable = r2(
    presentTaxableBasic + presentTaxable13th + presentTaxableOther
  );

  // Official BIR Identity: Gross (7a) = Total Non-Taxable (7f/7o) + Total Taxable (7j/7r)
  const presentGrossCompensation = r2(presentTotalNonTaxable + presentTotalTaxable);

  const prevTotalNonTaxable = r2(
    (prev?.basicSmw || 0) + (prev?.holidayPay || 0) + (prev?.overtimePay || 0) +
    (prev?.nightShiftDiff || 0) + (prev?.hazardPay || 0) +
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

  // 2023+ TRAIN Law Graduated Tax
  const annualTaxDue = isMwe && totalTaxableCompensation <= 0
    ? 0
    : computeTrainAnnualTax(totalTaxableCompensation);

  const peraTaxCredit = r2(employee.peraTaxCredit || 0);
  const presentTaxWithheld = r2(presentTaxWithheldJanNov + presentTaxWithheldDec);
  const totalTaxWithheld = r2(presentTaxWithheld + prevTaxWithheld);

  // BIR 1604-C Year-End Adjustment Columns (17a, 17b, 18)
  const janNovCombined = r2(prevTaxWithheld + presentTaxWithheldJanNov);
  const yearEndTaxPayableDec = r2(Math.max(0, annualTaxDue - janNovCombined - peraTaxCredit));
  const yearEndOverwithheldRefund = r2(Math.max(0, janNovCombined - annualTaxDue));
  const taxWithheldAsAdjusted = r2(janNovCombined + peraTaxCredit + yearEndTaxPayableDec - yearEndOverwithheldRefund);

  // Actual unwithheld balance vs total Jan-Dec withheld encoded
  const taxPayableOrRefund = r2(annualTaxDue - totalTaxWithheld - peraTaxCredit);

  // Automated BIR Compliance Audit Flags
  const auditFlags: string[] = [];
  if (taxPayableOrRefund > 0.5) {
    auditFlags.push(`Unwithheld annual tax due of ${fmtMoney(taxPayableOrRefund)} (Tax Due ${fmtMoney(annualTaxDue)} vs Withheld ${fmtMoney(totalTaxWithheld)}).`);
  }
  if (present13thExcessToTaxable > 0) {
    auditFlags.push(`13th Month + Other Benefits (${fmtMoney(present13thRaw)}) exceeded ₱90,000 cap by ${fmtMoney(present13thExcessToTaxable)} (added to Taxable).`);
  }
  if (annualGrossBasic > 0 && presentSssGsisPhicPagibig === 0) {
    auditFlags.push('₱0.00 SSS/PHIC/HDMF contributions recorded despite positive Basic Salary.');
  }

  return {
    employee,
    annualGrossBasic: r2(annualGrossBasic),
    annualSss: r2(annualSss),
    annualPhic: r2(annualPhic),
    annualHdmf: r2(annualHdmf),
    annualOtherBenefits: r2(annualOtherBenefits),
    annual13thMonthOnly: r2(annual13thMonthOnly),
    presentBasicSmw,
    presentHolidayPay,
    presentOvertimePay,
    presentNightShiftDiff,
    presentHazardPay,
    present13thRaw,
    present13thNonTax,
    present13thExcessToTaxable,
    presentDeMinimis,
    presentSssGsisPhicPagibig,
    presentSalariesOtherNonTax,
    presentTotalNonTaxable,
    presentTaxableBasic,
    presentTaxableRepresentation: 0,
    presentTaxableCommission: 0,
    presentTaxable13th,
    presentTaxableOther,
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
    presentTaxWithheldJanNov: r2(presentTaxWithheldJanNov),
    presentTaxWithheldDec: r2(presentTaxWithheldDec),
    presentTaxWithheld,
    peraTaxCredit,
    yearEndTaxPayableDec,
    yearEndOverwithheldRefund,
    taxWithheldAsAdjusted,
    totalTaxWithheld,
    taxPayableOrRefund,
    monthsEncoded,
    auditFlags,
  };
}

export function summarizeClientCompensation(workbook: ClientCompensationWorkbook): EmployeeAnnualSummary[] {
  return workbook.employees.map((emp) => summarizeEmployeeAnnual(emp, workbook.monthly[emp.id]));
}

// ============================================================================
// 1-CLICK MONTHLY PAYROLL EXCEL IMPORTER (Client Monthly Payroll Layout)
// ============================================================================

const MONTH_NAME_MAP: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function parseEmployeeFullName(raw: string): { lastName: string; firstName: string; middleName: string } {
  const cleaned = String(raw || '').trim();
  if (cleaned.includes(',')) {
    const [last, rest] = cleaned.split(',', 2);
    const parts = (rest || '').trim().split(/\s+/).filter(Boolean);
    const middleName = parts.length > 1 ? parts[parts.length - 1] : '';
    const firstName = parts.length > 1 ? parts.slice(0, -1).join(' ') : (parts[0] || '');
    return {
      lastName: last.trim().toUpperCase(),
      firstName: firstName.trim().toUpperCase(),
      middleName: middleName.trim().toUpperCase(),
    };
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { lastName: cleaned.toUpperCase(), firstName: '', middleName: '' };
  return {
    lastName: parts[parts.length - 1].toUpperCase(),
    firstName: parts.slice(0, -1).join(' ').toUpperCase(),
    middleName: '',
  };
}

/**
 * Imports a client's multi-month payroll Excel workbook (such as the standard
 * "For the Month of <Month> <Year>" monthly payroll sheet with TIN, Name,
 * Basic Salary, OT, Holiday, Hazard Pay, De Minimis, Other Benefits, SSS,
 * PHIC, HDMF, and Tax Due) directly into the CAPOTBOOKS 1604-C workbook.
 */
export function importMonthlyPayrollExcel(
  arrayBuffer: ArrayBuffer,
  existingWorkbook: ClientCompensationWorkbook,
): { workbook: ClientCompensationWorkbook; importedEmployees: number; importedRows: number; monthsFound: number[] } {
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });

  const empByKey = new Map<string, CompensationEmployee>();
  existingWorkbook.employees.forEach((e) => {
    empByKey.set(digitsOnly(e.tin) || `${e.lastName}|${e.firstName}`, e);
  });

  const nextMonthly: Record<string, Record<number, MonthlyCompensationRecord>> = {};
  Object.keys(existingWorkbook.monthly).forEach((k) => {
    nextMonthly[k] = { ...existingWorkbook.monthly[k] };
  });

  let currentMonth = 0;
  let currentSchedule: CompensationSchedule = 'S1';
  let colMap = {
    tin: 1, name: 2, basic: 8, ot: 11, hol: 12, haz: 13,
    dm: 14, ob: 15, sss: 19, phic: 22, hdmf: 25, wtx: 27,
  };

  let importedRows = 0;
  const monthsSet = new Set<number>();

  const toNum = (v: any) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v || '').replace(/[,₱\s]/g, ''));
    return Number.isFinite(n) && n > 0 ? r2(n) : 0;
  };

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const colA = String(row[0] ?? '').trim();
    const colC = String(row[2] ?? '').trim();

    // Detect "For the Month of January 2025"
    const mMatch = colA.match(/for the month of\s+([a-z]+)/i);
    if (mMatch) {
      const mNum = MONTH_NAME_MAP[mMatch[1].toLowerCase()];
      if (mNum) {
        currentMonth = mNum;
        monthsSet.add(mNum);
      }
      continue;
    }

    // Detect header row to dynamically map columns if column indices shift
    const joined = row.map((c) => String(c ?? '').toUpperCase().trim());
    if (joined.some((c) => c.includes('NAME OF EMPLOYEES')) && joined.some((c) => c.includes('T I N') || c === 'TIN')) {
      const nextRow = (rows[r + 1] || []).map((c) => String(c ?? '').toUpperCase().trim());
      for (let c = 0; c < Math.max(joined.length, nextRow.length); c++) {
        const h = `${joined[c] || ''} ${nextRow[c] || ''}`.trim();
        if (h.includes('T I N') || h === 'TIN') colMap.tin = c;
        else if (h.includes('NAME OF EMPLOYEES')) colMap.name = c;
        else if (h.includes('BASIC') && h.includes('SALARY')) colMap.basic = c;
        else if (h === 'OT') colMap.ot = c;
        else if (h.includes('HOLIDAY')) colMap.hol = c;
        else if (h.includes('HAZARD')) colMap.haz = c;
        else if (h.includes('MINIMIS')) colMap.dm = c;
        else if (h.includes('OTHER') && h.includes('BENEFITS')) colMap.ob = c;
        else if (nextRow[c] === 'SSS' || h === 'SSS') colMap.sss = c;
        else if (nextRow[c] === 'PHIC' || h === 'PHIC') colMap.phic = c;
        else if (nextRow[c] === 'HDMF' || h === 'HDMF') colMap.hdmf = c;
        else if (h.includes('TAX DUE') || h.includes('WITHHELD')) colMap.wtx = c;
      }
      continue;
    }

    // Detect MWE vs N-MWE section marker in Col C
    if (!colA && colC) {
      if (/\bMWE\b/i.test(colC) && !/N-?MWE/i.test(colC)) currentSchedule = 'S2';
      else if (/N-?MWE|TAXABLE|SCHEDULE\s*1/i.test(colC)) currentSchedule = 'S1';
      continue;
    }

    // Data row: numeric sequence in Col A and non-empty Employee Name
    const seqNum = Number(colA);
    const empNameRaw = String(row[colMap.name] ?? '').trim();
    if (!currentMonth || !Number.isInteger(seqNum) || seqNum <= 0 || !empNameRaw) continue;
    if (/^total/i.test(empNameRaw)) continue;

    const rawTin = digitsOnly(String(row[colMap.tin] ?? ''));
    const tin9 = rawTin.slice(0, 9);
    const branch4 = rawTin.length >= 12 ? rawTin.slice(9, 13).padStart(4, '0') : '0000';
    const parsedName = parseEmployeeFullName(empNameRaw);
    const key = tin9.length === 9 ? tin9 : `${parsedName.lastName}|${parsedName.firstName}`;

    let emp = empByKey.get(key);
    if (!emp) {
      emp = {
        id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${empByKey.size}`,
        tin: tin9,
        branchCode: branch4,
        lastName: parsedName.lastName,
        firstName: parsedName.firstName,
        middleName: parsedName.middleName,
        nationality: 'FILIPINO',
        employmentStatus: 'R',
        region: 'NCR',
        address: '',
        zipCode: '',
        dateOfBirth: '',
        contactNo: '',
        schedule: currentSchedule,
        employmentFrom: `${existingWorkbook.taxYear}-01-01`,
        employmentTo: '',
        reasonOfSeparation: 'NA',
        substitutedFiling: true,
        dailyStatutoryMinWage: 645,
        factorUsedDays: 313,
        monthlyStatutoryMinWage: r2((645 * 313) / 12),
      };
      empByKey.set(key, emp);
    }

    const existingRec = normalizeMonthlyRecord(nextMonthly[emp.id]?.[currentMonth]);
    nextMonthly[emp.id] = {
      ...(nextMonthly[emp.id] || {}),
      [currentMonth]: {
        ...existingRec,
        basicSalary: toNum(row[colMap.basic]),
        overtimePay: toNum(row[colMap.ot]),
        holidayPay: toNum(row[colMap.hol]),
        hazardPay: toNum(row[colMap.haz]),
        deMinimis: toNum(row[colMap.dm]),
        otherBenefits: toNum(row[colMap.ob]),
        sss: toNum(row[colMap.sss]),
        phic: toNum(row[colMap.phic]),
        hdmf: toNum(row[colMap.hdmf]),
        taxWithheld: toNum(row[colMap.wtx]),
      },
    };
    importedRows += 1;
  }

  const nextEmployees = Array.from(empByKey.values());
  return {
    workbook: {
      ...existingWorkbook,
      employees: nextEmployees,
      monthly: nextMonthly,
    },
    importedEmployees: nextEmployees.length - existingWorkbook.employees.length,
    importedRows,
    monthsFound: Array.from(monthsSet).sort((a, b) => a - b),
  };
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
      fmt2(s.presentTaxableOther),
      fmt2(s.presentTotalTaxable),
      fmt2(s.prevGrossCompensation),
      fmt2(s.prevTotalNonTaxable),
      fmt2(s.prevTotalTaxable),
      fmt2(s.grossCompensationTotal),
      fmt2(s.totalTaxableCompensation),
      fmt2(s.annualTaxDue),
      fmt2(s.prevTaxWithheld),
      fmt2(s.presentTaxWithheldJanNov),
      fmt2(s.peraTaxCredit),
      fmt2(s.yearEndTaxPayableDec),
      fmt2(s.yearEndOverwithheldRefund),
      fmt2(s.taxWithheldAsAdjusted),
      cleanCsv(emp.nationality || 'FILIPINO'),
      emp.employmentStatus || 'R',
      emp.reasonOfSeparation || 'NA',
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
      sum((x) => x.presentTaxableOther),
      sum((x) => x.presentTotalTaxable),
      sum((x) => x.prevGrossCompensation),
      sum((x) => x.prevTotalNonTaxable),
      sum((x) => x.prevTotalTaxable),
      sum((x) => x.grossCompensationTotal),
      sum((x) => x.totalTaxableCompensation),
      sum((x) => x.annualTaxDue),
      sum((x) => x.prevTaxWithheld),
      sum((x) => x.presentTaxWithheldJanNov),
      sum((x) => x.peraTaxCredit),
      sum((x) => x.yearEndTaxPayableDec),
      sum((x) => x.yearEndOverwithheldRefund),
      sum((x) => x.taxWithheldAsAdjusted),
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
    const factor = emp.factorUsedDays || 313;
    const smwAnnual = r2((emp.dailyStatutoryMinWage || 0) * factor);
    const smwMonthly = emp.monthlyStatutoryMinWage || r2(smwAnnual / 12);
    lines.push([
      'D2', '1604C', employerTin, employerBranch, returnDate, String(idx + 1),
      empTin, empBranch,
      cleanCsv(emp.lastName), cleanCsv(emp.firstName), cleanCsv(emp.middleName),
      cleanCsv(emp.region || 'NCR'),
      fromDt, toDt,
      fmt2(emp.dailyStatutoryMinWage || 0),
      fmt2(smwMonthly),
      fmt2(smwAnnual),
      String(factor),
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
      fmt2(s.presentTaxable13th),
      fmt2(s.presentTaxableOther),
      fmt2(s.presentTotalTaxable),
      fmt2(s.grossCompensationTotal),
      fmt2(s.annualTaxDue),
      fmt2(s.prevTaxWithheld),
      fmt2(s.presentTaxWithheldJanNov),
      fmt2(s.peraTaxCredit),
      fmt2(s.yearEndTaxPayableDec),
      fmt2(s.yearEndOverwithheldRefund),
      fmt2(s.taxWithheldAsAdjusted),
      emp.employmentStatus || 'R',
      emp.reasonOfSeparation || 'NA',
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
      sum((x) => x.taxWithheldAsAdjusted),
    ].join(','));
  }

  return {
    fileName: `${employerTin}${employerBranch}1231${yr}1604C.dat`,
    content: lines.join('\r\n') + '\r\n',
    s1Count: s1.length,
    s2Count: s2.length,
  };
}

/**
 * Exports 5-sheet Official BIR Form 1604-C Alphalist of Compensation Excel (.xlsx) workbook:
 *   1. 1604-C Summary & Audit Alerts
 *   2. 1604C - SCHEDULE 1 (Exact 41-column BIR Format A–AO)
 *   3. 1604C - SCHEDULE 2 (Exact 53-column BIR MWE Format A–BA)
 *   4. Monthly Payroll Register (Jan–Dec matching client payroll columns)
 *   5. 1601-C Remittances
 */
export function export1604CExcel(
  workbook: ClientCompensationWorkbook,
  client: Partial<Client> | null | undefined,
): void {
  const summaries = summarizeClientCompensation(workbook);
  const wb = XLSX.utils.book_new();
  const employerName = client?.registeredName || client?.name || 'Client Employer';
  const employerTin = formatTinDashed(client?.tin, client?.branchCode);
  const yr = workbook.taxYear;

  const totalGross = summaries.reduce((s, x) => s + x.grossCompensationTotal, 0);
  const totalNonTax = summaries.reduce((s, x) => s + x.totalNonTaxable, 0);
  const totalTaxable = summaries.reduce((s, x) => s + x.totalTaxableCompensation, 0);
  const totalTaxDue = summaries.reduce((s, x) => s + x.annualTaxDue, 0);
  const totalWithheld = summaries.reduce((s, x) => s + x.totalTaxWithheld, 0);
  const totalRemitted = workbook.remittances.reduce((s, r) => s + (Number(r.taxRemitted) || 0), 0);

  // Sheet 1: 1604-C Summary & Audit Checks
  const auditRows: any[][] = [];
  summaries.forEach((s) => {
    s.auditFlags.forEach((f) => {
      auditRows.push([`${s.employee.lastName}, ${s.employee.firstName}`, s.employee.tin, f]);
    });
  });

  const summaryAoA: any[][] = [
    ['BIR FORM 1604-C — ALPHALIST OF EMPLOYEES SUMMARY'],
    ['Employer Name', employerName],
    ['Employer TIN', employerTin],
    ['RDO Code', client?.rdoCode || ''],
    ['Taxable Year', yr],
    [],
    ['Metric', 'Amount / Count'],
    ['Total Employees', summaries.length],
    ['Schedule 1 (Non-MWE / Regular Taxable)', summaries.filter((x) => x.employee.schedule === 'S1').length],
    ['Schedule 2 (Minimum Wage Earners - MWE)', summaries.filter((x) => x.employee.schedule === 'S2').length],
    ['Qualified for Substituted Filing', summaries.filter((x) => x.employee.substitutedFiling).length],
    ['Gross Compensation Income (7a + 12a)', r2(totalGross)],
    ['Total Non-Taxable / Exempt Compensation', r2(totalNonTax)],
    ['Total Taxable Compensation (13)', r2(totalTaxable)],
    ['Total Annual Tax Due — TRAIN 2023+ (14)', r2(totalTaxDue)],
    ['Total Tax Withheld Encoded (Jan–Dec)', r2(totalWithheld)],
    ['Unwithheld Tax Due / (Overwithheld)', r2(totalTaxDue - totalWithheld)],
    ['Total 1601-C Remittances Recorded', r2(totalRemitted)],
    ['Remittance Variance (Withheld - Remitted)', r2(totalWithheld - totalRemitted)],
    [],
    ['BIR COMPLIANCE & PAYROLL AUDIT ALERTS'],
    ['Employee', 'TIN', 'Finding / Action Needed'],
    ...(auditRows.length > 0 ? auditRows : [['All clear', '', 'No unwithheld tax or contribution alerts detected.']]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryAoA), '1604-C Summary');

  // Sheet 2: Official BIR 1604-C SCHEDULE 1 (Exact 41 Columns A–AO matching sched 1.xlsx)
  const s1List = summaries.filter((x) => x.employee.schedule === 'S1');
  const s1Headers = [
    'SEQ NO (1)',
    'NAME OF EMPLOYEES (Last, First, Middle) (2a)(2b)(2c)',
    'NATIONALITY / RESIDENT (3)',
    'CURRENT EMPLOYMENT STATUS (4)',
    'EMPLOYMENT FROM (5a)',
    'EMPLOYMENT TO (5b)',
    'REASON OF SEPARATION (6)',
    'GROSS COMPENSATION PRESENT 7a=(7f+7j)',
    'NON-TAXABLE: 13th MONTH & OTHER BENEFITS (7b)',
    'NON-TAXABLE: DE MINIMIS BENEFITS (7c)',
    'NON-TAXABLE: SSS, GSIS, PHIC, PAG-IBIG & UNION DUES (7d)',
    'NON-TAXABLE: SALARIES (P250K & BELOW) & OTHER (7e)',
    'TOTAL NON-TAXABLE PRESENT 7f=(7b+7c+7d+7e)',
    'TAXABLE: BASIC SALARY (Net of SSS/PHIC/HDMF) (7g)',
    'TAXABLE: 13th MONTH & OTHER (Excess of 90K) (7h)',
    'TAXABLE: SALARIES & OTHER FORMS OF COMP (7i)',
    'TOTAL TAXABLE PRESENT 7j=(7g+7h+7i)',
    'PREV EMPLOYER TIN (8)',
    'PREV EMPLOYMENT STATUS (9)',
    'PREV PERIOD FROM (10a)',
    'PREV PERIOD TO (10b)',
    'PREV REASON OF SEPARATION (11)',
    'GROSS COMP PREV EMPLOYER 12a=(12f+12j)',
    'PREV NON-TAX: 13th MONTH & OTHER (12b)',
    'PREV NON-TAX: DE MINIMIS (12c)',
    'PREV NON-TAX: SSS/PHIC/HDMF (12d)',
    'PREV NON-TAX: SALARIES & OTHER (12e)',
    'TOTAL NON-TAXABLE PREV 12f',
    'PREV TAXABLE: BASIC SALARY (Net) (12g)',
    'PREV TAXABLE: 13th MONTH EXCESS (12h)',
    'PREV TAXABLE: SALARIES & OTHER (12i)',
    'TOTAL TAXABLE PREV 12j',
    'TOTAL TAXABLE COMP (Present + Prev) 13=(7j+12j)',
    'TAX DUE (Jan.-Dec.) (14)',
    'TAX WITHHELD (Jan.-Nov.) PREV EMPLOYER (15a)',
    'TAX WITHHELD (Jan.-Nov.) PRESENT EMPLOYER (15b)',
    '5% TAX CREDIT (PERA Act of 2008) (16)',
    'YEAR-END ADJ: AMT WITHHELD & PAID IN DEC / LAST SALARY 17a',
    'YEAR-END ADJ: OVERWITHHELD TAX REFUNDED 17b',
    'AMOUNT OF TAX WITHHELD AS ADJUSTED (18)',
    'SUBSTITUTED FILING YES/NO (19)',
  ];

  const s1AoA: any[][] = [
    ['BIR FORM 1604C - SCHEDULE 1'],
    ['ALPHALIST OF EMPLOYEES (NON-MWE / REGULAR TAXABLE)'],
    [`FOR THE YEAR ENDED DECEMBER 31, ${yr}`],
    [`TIN: ${employerTin}`, `EMPLOYER: ${employerName}`, `RDO: ${client?.rdoCode || ''}`],
    [],
    s1Headers,
  ];

  s1List.forEach((s, idx) => {
    const e = s.employee;
    const p = e.prevEmployer;
    s1AoA.push([
      idx + 1,
      `${e.lastName}, ${e.firstName} ${e.middleName}`.trim(),
      e.nationality || 'FILIPINO',
      e.employmentStatus || 'R',
      fmtBirDate(e.employmentFrom, `01/01/${yr}`),
      fmtBirDate(e.employmentTo, `12/31/${yr}`),
      e.reasonOfSeparation || 'NA',
      s.presentGrossCompensation,
      s.present13thNonTax,
      s.presentDeMinimis,
      s.presentSssGsisPhicPagibig,
      s.presentSalariesOtherNonTax,
      s.presentTotalNonTaxable,
      s.presentTaxableBasic,
      s.presentTaxable13th,
      s.presentTaxableOther,
      s.presentTotalTaxable,
      p?.tin ? formatTinDashed(p.tin) : '',
      p?.employmentStatus || (p?.tin ? 'R' : ''),
      p?.employmentFrom ? fmtBirDate(p.employmentFrom, '') : '',
      p?.employmentTo ? fmtBirDate(p.employmentTo, '') : '',
      p?.reasonOfSeparation || (p?.tin ? 'NA' : ''),
      s.prevGrossCompensation,
      r2(p?.nonTaxable13th || 0),
      r2(p?.deMinimis || 0),
      r2(p?.sssGsisPhicPagibig || 0),
      r2(p?.salariesOtherNonTax || 0),
      s.prevTotalNonTaxable,
      r2(p?.taxableBasic || 0),
      r2(p?.taxable13th || 0),
      r2(p?.taxableOther || 0),
      s.prevTotalTaxable,
      s.totalTaxableCompensation,
      s.annualTaxDue,
      s.prevTaxWithheld,
      s.presentTaxWithheldJanNov,
      s.peraTaxCredit,
      s.yearEndTaxPayableDec,
      s.yearEndOverwithheldRefund,
      s.taxWithheldAsAdjusted,
      e.substitutedFiling ? 'Y' : 'N',
    ]);
  });

  if (s1List.length > 0) {
    const sumS1 = (fn: (x: EmployeeAnnualSummary) => number) => r2(s1List.reduce((acc, x) => acc + fn(x), 0));
    s1AoA.push([
      '', 'GRAND TOTAL (SCHEDULE 1)', '', '', '', '', '',
      sumS1((x) => x.presentGrossCompensation),
      sumS1((x) => x.present13thNonTax),
      sumS1((x) => x.presentDeMinimis),
      sumS1((x) => x.presentSssGsisPhicPagibig),
      sumS1((x) => x.presentSalariesOtherNonTax),
      sumS1((x) => x.presentTotalNonTaxable),
      sumS1((x) => x.presentTaxableBasic),
      sumS1((x) => x.presentTaxable13th),
      sumS1((x) => x.presentTaxableOther),
      sumS1((x) => x.presentTotalTaxable),
      '', '', '', '', '',
      sumS1((x) => x.prevGrossCompensation),
      sumS1((x) => x.employee.prevEmployer?.nonTaxable13th || 0),
      sumS1((x) => x.employee.prevEmployer?.deMinimis || 0),
      sumS1((x) => x.employee.prevEmployer?.sssGsisPhicPagibig || 0),
      sumS1((x) => x.employee.prevEmployer?.salariesOtherNonTax || 0),
      sumS1((x) => x.prevTotalNonTaxable),
      sumS1((x) => x.employee.prevEmployer?.taxableBasic || 0),
      sumS1((x) => x.employee.prevEmployer?.taxable13th || 0),
      sumS1((x) => x.employee.prevEmployer?.taxableOther || 0),
      sumS1((x) => x.prevTotalTaxable),
      sumS1((x) => x.totalTaxableCompensation),
      sumS1((x) => x.annualTaxDue),
      sumS1((x) => x.prevTaxWithheld),
      sumS1((x) => x.presentTaxWithheldJanNov),
      sumS1((x) => x.peraTaxCredit),
      sumS1((x) => x.yearEndTaxPayableDec),
      sumS1((x) => x.yearEndOverwithheldRefund),
      sumS1((x) => x.taxWithheldAsAdjusted),
      '',
    ]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s1AoA), '1604C - SCHEDULE 1');

  // Sheet 3: Official BIR 1604-C SCHEDULE 2 MWE (Exact 53 Columns A–BA matching sched 2.xlsx)
  const s2List = summaries.filter((x) => x.employee.schedule === 'S2');
  const s2Headers = [
    'SEQ NO (1)',
    'NAME OF EMPLOYEES (Last, First, Middle) (2a)(2b)(2c)',
    'CURRENT EMPLOYMENT STATUS (3)',
    'REGION WHERE ASSIGNED (4)',
    'EMPLOYMENT FROM (5a)',
    'EMPLOYMENT TO (5b)',
    'REASON OF SEPARATION (6)',
    'GROSS COMPENSATION PRESENT 7a=(7o+7r)',
    'NON-TAX: BASIC SMW PER DAY (7b)',
    'NON-TAX: BASIC SMW PER MONTH (7c)',
    'NON-TAX: BASIC SMW PER YEAR (7d)',
    'NON-TAX: FACTOR USED (DAYS/YEAR) (7e)',
    'NON-TAX: BASIC / SMW (Net of SSS/PHIC/HDMF) (7f)',
    'NON-TAX: HOLIDAY PAY (7g)',
    'NON-TAX: OVERTIME PAY (7h)',
    'NON-TAX: NIGHT SHIFT DIFFERENTIAL (7i)',
    'NON-TAX: HAZARD PAY (7j)',
    'NON-TAX: 13th MONTH & OTHER BENEFITS (7k)',
    'NON-TAX: DE MINIMIS BENEFITS (7l)',
    'NON-TAX: SSS, GSIS, PHIC, PAG-IBIG & UNION DUES (7m)',
    'NON-TAX: SALARIES & OTHER FORMS OF COMP (7n)',
    'TOTAL NON-TAXABLE PRESENT (7o)',
    'TAXABLE: 13th MONTH & OTHER (Excess of 90K) (7p)',
    'TAXABLE: SALARIES & OTHER FORMS OF COMP (7q)',
    'TOTAL TAXABLE PRESENT 7r=(7p+7q)',
    'PREV EMPLOYER TIN (8)',
    'PREV EMPLOYMENT STATUS (9)',
    'PREV PERIOD FROM (10a)',
    'PREV PERIOD TO (10b)',
    'PREV REASON OF SEPARATION (11)',
    'GROSS COMP PREV EMPLOYER 12a=(12k+12n)',
    'PREV NON-TAX: BASIC/SMW (Net) (12b)',
    'PREV NON-TAX: HOLIDAY PAY (12c)',
    'PREV NON-TAX: OVERTIME PAY (12d)',
    'PREV NON-TAX: NIGHT SHIFT DIFF (12e)',
    'PREV NON-TAX: HAZARD PAY (12f)',
    'PREV NON-TAX: 13th MONTH & OTHER (12g)',
    'PREV NON-TAX: DE MINIMIS (12h)',
    'PREV NON-TAX: SSS/PHIC/HDMF (12i)',
    'PREV NON-TAX: SALARIES & OTHER (12j)',
    'TOTAL NON-TAXABLE PREV 12k',
    'PREV TAXABLE: 13th MONTH EXCESS (12l)',
    'PREV TAXABLE: SALARIES & OTHER (12m)',
    'TOTAL TAXABLE PREV 12n',
    'TOTAL TAXABLE COMP (Present + Prev) (13)',
    'TAX DUE (Jan.-Dec.) (14)',
    'TAX WITHHELD (Jan.-Nov.) PREV EMPLOYER (15a)',
    'TAX WITHHELD (Jan.-Nov.) PRESENT EMPLOYER (15b)',
    '5% TAX CREDIT (PERA Act of 2008) (16)',
    'YEAR-END ADJ: AMT WITHHELD & PAID IN DEC 17a',
    'YEAR-END ADJ: OVERWITHHELD TAX REFUNDED 17b',
    'AMOUNT OF TAX WITHHELD AS ADJUSTED (18)',
    'SUBSTITUTED FILING YES/NO (19)',
  ];

  const s2AoA: any[][] = [
    ['BIR FORM 1604C - SCHEDULE 2'],
    ['ALPHALIST OF MINIMUM WAGE EARNERS (MWE)'],
    [`FOR THE YEAR ENDED DECEMBER 31, ${yr}`],
    [`TIN: ${employerTin}`, `EMPLOYER: ${employerName}`, `RDO: ${client?.rdoCode || ''}`],
    [],
    s2Headers,
  ];

  s2List.forEach((s, idx) => {
    const e = s.employee;
    const p = e.prevEmployer;
    const factor = e.factorUsedDays || 313;
    const smwYear = r2((e.dailyStatutoryMinWage || 0) * factor);
    const smwMonth = e.monthlyStatutoryMinWage || r2(smwYear / 12);
    s2AoA.push([
      idx + 1,
      `${e.lastName}, ${e.firstName} ${e.middleName}`.trim(),
      e.employmentStatus || 'R',
      e.region || 'NCR',
      fmtBirDate(e.employmentFrom, `01/01/${yr}`),
      fmtBirDate(e.employmentTo, `12/31/${yr}`),
      e.reasonOfSeparation || 'NA',
      s.presentGrossCompensation,
      r2(e.dailyStatutoryMinWage || 0),
      r2(smwMonth),
      r2(smwYear),
      factor,
      s.presentBasicSmw,
      s.presentHolidayPay,
      s.presentOvertimePay,
      s.presentNightShiftDiff,
      s.presentHazardPay,
      s.present13thNonTax,
      s.presentDeMinimis,
      s.presentSssGsisPhicPagibig,
      s.presentSalariesOtherNonTax,
      s.presentTotalNonTaxable,
      s.presentTaxable13th,
      s.presentTaxableOther,
      s.presentTotalTaxable,
      p?.tin ? formatTinDashed(p.tin) : '',
      p?.employmentStatus || (p?.tin ? 'R' : ''),
      p?.employmentFrom ? fmtBirDate(p.employmentFrom, '') : '',
      p?.employmentTo ? fmtBirDate(p.employmentTo, '') : '',
      p?.reasonOfSeparation || (p?.tin ? 'NA' : ''),
      s.prevGrossCompensation,
      r2(p?.basicSmw || 0),
      r2(p?.holidayPay || 0),
      r2(p?.overtimePay || 0),
      r2(p?.nightShiftDiff || 0),
      r2(p?.hazardPay || 0),
      r2(p?.nonTaxable13th || 0),
      r2(p?.deMinimis || 0),
      r2(p?.sssGsisPhicPagibig || 0),
      r2(p?.salariesOtherNonTax || 0),
      s.prevTotalNonTaxable,
      r2(p?.taxable13th || 0),
      r2(p?.taxableOther || 0),
      s.prevTotalTaxable,
      s.totalTaxableCompensation,
      s.annualTaxDue,
      s.prevTaxWithheld,
      s.presentTaxWithheldJanNov,
      s.peraTaxCredit,
      s.yearEndTaxPayableDec,
      s.yearEndOverwithheldRefund,
      s.taxWithheldAsAdjusted,
      e.substitutedFiling ? 'Y' : 'N',
    ]);
  });

  if (s2List.length > 0) {
    const sumS2 = (fn: (x: EmployeeAnnualSummary) => number) => r2(s2List.reduce((acc, x) => acc + fn(x), 0));
    s2AoA.push([
      '', 'GRAND TOTAL (SCHEDULE 2 MWE)', '', '', '', '', '',
      sumS2((x) => x.presentGrossCompensation),
      '', '', '', '',
      sumS2((x) => x.presentBasicSmw),
      sumS2((x) => x.presentHolidayPay),
      sumS2((x) => x.presentOvertimePay),
      sumS2((x) => x.presentNightShiftDiff),
      sumS2((x) => x.presentHazardPay),
      sumS2((x) => x.present13thNonTax),
      sumS2((x) => x.presentDeMinimis),
      sumS2((x) => x.presentSssGsisPhicPagibig),
      sumS2((x) => x.presentSalariesOtherNonTax),
      sumS2((x) => x.presentTotalNonTaxable),
      sumS2((x) => x.presentTaxable13th),
      sumS2((x) => x.presentTaxableOther),
      sumS2((x) => x.presentTotalTaxable),
      '', '', '', '', '',
      sumS2((x) => x.prevGrossCompensation),
      '', '', '', '', '', '', '', '', '',
      sumS2((x) => x.prevTotalNonTaxable),
      '', '',
      sumS2((x) => x.prevTotalTaxable),
      sumS2((x) => x.totalTaxableCompensation),
      sumS2((x) => x.annualTaxDue),
      sumS2((x) => x.prevTaxWithheld),
      sumS2((x) => x.presentTaxWithheldJanNov),
      sumS2((x) => x.peraTaxCredit),
      sumS2((x) => x.yearEndTaxPayableDec),
      sumS2((x) => x.yearEndOverwithheldRefund),
      sumS2((x) => x.taxWithheldAsAdjusted),
      '',
    ]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s2AoA), '1604C - SCHEDULE 2');

  // Sheet 4: Monthly Payroll Register (Jan-Dec)
  const monthlyRows: Record<string, string | number>[] = [];
  workbook.employees.forEach((emp) => {
    for (let m = 1; m <= 12; m++) {
      const raw = workbook.monthly[emp.id]?.[m];
      if (!raw) continue;
      const rec = normalizeMonthlyRecord(raw);
      const { totalSalaries, mandatoryContri, taxableSalaries } = computeMonthlyRowTotals(rec, emp.schedule);
      if (totalSalaries === 0 && mandatoryContri === 0 && rec.taxWithheld === 0) continue;
      monthlyRows.push({
        'Month': MONTHS[m - 1],
        'TIN': formatTinDashed(emp.tin, emp.branchCode),
        'Employee': `${emp.lastName}, ${emp.firstName} ${emp.middleName}`.trim(),
        'Schedule': emp.schedule,
        'Basic Salary': r2(rec.basicSalary),
        'OT': r2(rec.overtimePay),
        'Holiday': r2(rec.holidayPay),
        'Night Diff': r2(rec.nightShiftDiff),
        'Hazard Pay': r2(rec.hazardPay),
        'De Minimis': r2(rec.deMinimis),
        'Other Benefits': r2(rec.otherBenefits),
        '13th Month': r2(rec.thirteenthMonth),
        'Total Salaries': totalSalaries,
        'SSS (EE)': r2(rec.sss),
        'PHIC (EE)': r2(rec.phic),
        'HDMF (EE)': r2(rec.hdmf),
        'Total Contri': mandatoryContri,
        'Taxable Salaries': taxableSalaries,
        'Tax Withheld (1601-C)': r2(rec.taxWithheld),
      });
    }
  });
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(monthlyRows.length ? monthlyRows : [{ Notice: 'No monthly payroll rows encoded yet' }]),
    'Monthly Payroll Register',
  );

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
  XLSX.writeFile(wb, `1604C_Alphalist_Compensation_${safeClient}_${yr}.xlsx`);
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
            <tr><td>5. Schedule / Status</td><td>${e.schedule === 'S2' ? 'Schedule 2 — Minimum Wage Earner (MWE)' : 'Schedule 1 — Regular Taxable'} · Status: ${esc(e.employmentStatus || 'R')}</td></tr>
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
            <tr><td>25A. Tax Withheld — Present Employer (Jan–Dec)</td><td class="num">${fmtNum(summary.presentTaxWithheld)}</td></tr>
            <tr><td>25B. Tax Withheld — Previous Employer</td><td class="num">${fmtNum(summary.prevTaxWithheld)}</td></tr>
            <tr class="sub"><td>26. Total Taxes Withheld (Items 25A + 25B)</td><td class="num bold">${fmtNum(summary.totalTaxWithheld)}</td></tr>
            <tr><td>27. 5% Tax Credit (PERA Act of 2008)</td><td class="num">${fmtNum(summary.peraTaxCredit)}</td></tr>
            <tr><td>28. Year-End Tax Payable / (Overwithheld Refund)</td><td class="num bold">${fmtNum(summary.taxPayableOrRefund)}</td></tr>
          </table>
        </div>

        <div class="box">
          <div class="sec-hdr">Part IV-B — Details of Compensation Income</div>
          <table class="amt-tbl">
            <tr class="grp"><td colspan="2">A. Non-Taxable / Exempt Compensation</td></tr>
            <tr><td>29. Basic Salary (MWE SMW Net of Contri)</td><td class="num">${fmtNum(summary.presentBasicSmw)}</td></tr>
            <tr><td>30–33. Holiday / OT / Night Shift / Hazard Pay (MWE)</td><td class="num">${fmtNum(summary.presentHolidayPay + summary.presentOvertimePay + summary.presentNightShiftDiff + summary.presentHazardPay)}</td></tr>
            <tr><td>34. 13th Month Pay &amp; Other Benefits (max ₱90,000)</td><td class="num">${fmtNum(summary.present13thNonTax)}</td></tr>
            <tr><td>35. De Minimis Benefits</td><td class="num">${fmtNum(summary.presentDeMinimis)}</td></tr>
            <tr><td>36. SSS, GSIS, PHIC, Pag-IBIG &amp; Union Dues</td><td class="num">${fmtNum(summary.presentSssGsisPhicPagibig)}</td></tr>
            <tr><td>37. Salaries &amp; Other Forms of Non-Taxable Comp.</td><td class="num">${fmtNum(summary.presentSalariesOtherNonTax)}</td></tr>
            <tr class="sub"><td>38. Total Non-Taxable / Exempt Compensation</td><td class="num">${fmtNum(summary.presentTotalNonTaxable)}</td></tr>
            <tr class="grp"><td colspan="2">B. Taxable Compensation (Regular &amp; Supplementary)</td></tr>
            <tr><td>39. Basic Salary (Net of SSS/PHIC/HDMF)</td><td class="num">${fmtNum(summary.presentTaxableBasic)}</td></tr>
            <tr><td>49. Taxable 13th Month Pay &amp; Other Benefits (&gt;₱90k)</td><td class="num">${fmtNum(summary.presentTaxable13th)}</td></tr>
            <tr><td>50–51. Salaries &amp; Other Taxable (OT/Hol/ND/Hazard/Other)</td><td class="num">${fmtNum(summary.presentTaxableOther)}</td></tr>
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
  row('Basic SMW (MWE Net of Contri)', fmtMoney(summary.presentBasicSmw));
  row('Holiday / Overtime / Night Diff / Hazard Pay (MWE)', fmtMoney(summary.presentHolidayPay + summary.presentOvertimePay + summary.presentNightShiftDiff + summary.presentHazardPay));
  row('13th Month & Other Benefits (Non-Taxable <= ₱90,000)', fmtMoney(summary.present13thNonTax));
  row('De Minimis Benefits', fmtMoney(summary.presentDeMinimis));
  row('SSS, GSIS, PHIC, Pag-IBIG & Union Dues', fmtMoney(summary.presentSssGsisPhicPagibig));
  row('Other Non-Taxable Compensation', fmtMoney(summary.presentSalariesOtherNonTax));
  row('Taxable Basic Salary (Net of SSS/PHIC/HDMF)', fmtMoney(summary.presentTaxableBasic));
  row('Taxable 13th Month & Other Benefits (> ₱90,000)', fmtMoney(summary.presentTaxable13th));
  row('Other Taxable Compensation (OT/Hol/ND/Hazard/Other)', fmtMoney(summary.presentTaxableOther));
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
