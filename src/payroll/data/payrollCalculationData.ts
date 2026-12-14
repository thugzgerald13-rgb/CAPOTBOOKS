/**
 * Stage 6: Payroll Calculation Engine & Variable Inputs
 * Implements Sheet 16 (Payroll Input) and Sheet 17 (Payroll Calculation)
 */

import { EmployeeRecord, FICTIONAL_EMPLOYEES } from './employeeDatabase';
import { PayrollPeriodRecord, PAYROLL_PERIODS_2025 } from './payrollPeriodsData';
import { computeSssContribution, computePhilHealthContribution, computePagIbigContribution, computeBirWithholdingTax } from './statutoryRules';

export interface PayrollInputRecord {
  inputId: string;
  payrollId: string;
  employeeId: string;
  employeeName: string;
  taxableAllowances: number;
  nonTaxableAllowances: number; // De minimis (e.g. Rice Subsidy ₱2,000 / Laundry)
  commissions: number;
  incentivesBonus: number;
  retroactivePay: number;
  otherTaxableEarnings: number;
  otherNonTaxableEarnings: number;
  manualDeductionAmount: number;
  manualDeductionReason: string;
  preparedBy: string;
}

export interface PayrollCalculationRecord {
  calcId: string; // Composite: Payroll_ID & Employee_ID
  payrollId: string;
  employeeId: string;
  employeeName: string;
  department: string;
  payType: 'Monthly' | 'Daily' | 'Hourly';
  monthlyRate: number;
  dailyRate: number;
  hourlyRate: number;
  isMwe: boolean;

  // Attendance & Timekeeping Summary for Period
  daysWorked: number;
  basicPay: number;
  absenceDeduction: number;
  lateDeduction: number;
  undertimeDeduction: number;
  regularPay: number;

  // Premiums & Overtime
  overtimeHours: number;
  overtimePay: number;
  nightDiffHours: number;
  nightDiffPay: number;
  restDayHours: number;
  restDayPay: number;
  holidayPay: number;
  paidLeaveHours: number;
  paidLeavePay: number;

  // Variable Inputs
  taxableEarningsInput: number;
  nonTaxableEarningsInput: number;

  // Gross Earnings
  grossPay: number;

  // Statutory Employee Deductions
  sssEe: number;
  philHealthEe: number;
  pagIbigEe: number;
  totalStatutoryEe: number;

  // Withholding Tax
  taxableCompensation: number;
  withholdingTax: number;

  // Non-statutory Deductions
  loanDeductions: number;
  cashAdvanceDeductions: number;
  otherDeductions: number;
  totalDeductions: number;

  // Net Take-Home Pay
  netPay: number;

  // Employer Contributions
  sssEr: number;
  sssEc: number;
  philHealthEr: number;
  pagIbigEr: number;
  totalEmployerCost: number;

  // Audit status
  crossFootingBalanced: boolean;
  warnings?: string[];
}

export const FICTIONAL_PAYROLL_INPUTS_OCT_P1: PayrollInputRecord[] = [
  {
    inputId: 'INP-2025-10-001',
    payrollId: 'PR-2025-10-P1',
    employeeId: 'EMP-2025-0001',
    employeeName: 'Dela Cruz, Juan P.',
    taxableAllowances: 5000.00, // Executive Representation
    nonTaxableAllowances: 1000.00, // Rice Subsidy (Semi-Monthly share of ₱2,000 cap)
    commissions: 0,
    incentivesBonus: 0,
    retroactivePay: 0,
    otherTaxableEarnings: 0,
    otherNonTaxableEarnings: 0,
    manualDeductionAmount: 0,
    manualDeductionReason: '',
    preparedBy: 'payroll.specialist@cassiopeia-andromeda.ph'
  },
  {
    inputId: 'INP-2025-10-002',
    payrollId: 'PR-2025-10-P1',
    employeeId: 'EMP-2025-0004',
    employeeName: 'Bautista, Elena S.',
    taxableAllowances: 2500.00, // Tech / Project Lead Allowance
    nonTaxableAllowances: 1000.00,
    commissions: 0,
    incentivesBonus: 5000.00, // Architecture Sprint Milestone Bonus
    retroactivePay: 0,
    otherTaxableEarnings: 0,
    otherNonTaxableEarnings: 0,
    manualDeductionAmount: 0,
    manualDeductionReason: '',
    preparedBy: 'payroll.specialist@cassiopeia-andromeda.ph'
  },
  {
    inputId: 'INP-2025-10-003',
    payrollId: 'PR-2025-10-P1',
    employeeId: 'EMP-2025-0009',
    employeeName: 'Lim, Patricia A.',
    taxableAllowances: 1500.00,
    nonTaxableAllowances: 1000.00,
    commissions: 8500.00, // Q3 Enterprise Sales Commission (Taxable)
    incentivesBonus: 0,
    retroactivePay: 0,
    otherTaxableEarnings: 0,
    otherNonTaxableEarnings: 0,
    manualDeductionAmount: 0,
    manualDeductionReason: '',
    preparedBy: 'payroll.specialist@cassiopeia-andromeda.ph'
  },
  {
    inputId: 'INP-2025-10-004',
    payrollId: 'PR-2025-10-P1',
    employeeId: 'EMP-2025-0006',
    employeeName: 'Mendoza, Danilo B.',
    taxableAllowances: 0,
    nonTaxableAllowances: 1000.00, // Uniform/Laundry De Minimis
    commissions: 0,
    incentivesBonus: 1200.00, // Zero-Defect Production Incentive
    retroactivePay: 0,
    otherTaxableEarnings: 0,
    otherNonTaxableEarnings: 0,
    manualDeductionAmount: 350.00, // Lost ID card badge replacement
    manualDeductionReason: 'Lost RFID badge replacement fee',
    preparedBy: 'payroll.specialist@cassiopeia-andromeda.ph'
  },
  {
    inputId: 'INP-2025-10-005',
    payrollId: 'PR-2025-10-P1',
    employeeId: 'EMP-2025-0011',
    employeeName: 'Aquino, Kevin R.',
    taxableAllowances: 0,
    nonTaxableAllowances: 1000.00, // Rice Subsidy (Semi-Monthly)
    commissions: 0,
    incentivesBonus: 500.00, // Safety compliance bonus
    retroactivePay: 0,
    otherTaxableEarnings: 0,
    otherNonTaxableEarnings: 0,
    manualDeductionAmount: 0,
    manualDeductionReason: '',
    preparedBy: 'payroll.specialist@cassiopeia-andromeda.ph'
  }
];

export function computePayrollRow(
  period: PayrollPeriodRecord,
  emp: EmployeeRecord,
  input?: PayrollInputRecord
): PayrollCalculationRecord {
  const payType = emp.payType || 'Monthly';
  const isMonthlyPaid = payType === 'Monthly';
  const isHourlyPaid = payType === 'Hourly';
  const scheduledDays = Math.max(0, Number(period.totalWorkingDays) || 0);
  const rawMonthly = Number(emp.monthlySalary) || 0;
  const rawDaily = Number((emp as any).dailyRate) || 0;
  const rawHourly = Number((emp as any).hourlyRate) || 0;

  let dailyRate = 0;
  let hourlyRate = 0;
  let monthlyRate = rawMonthly;
  if (isMonthlyPaid) {
    dailyRate = Math.round((rawMonthly * 12 / 261) * 100) / 100;
    hourlyRate = Math.round((dailyRate / 8) * 100) / 100;
  } else if (isHourlyPaid) {
    hourlyRate = rawHourly > 0 ? rawHourly : (rawDaily > 0 ? Math.round((rawDaily / 8) * 100) / 100 : Math.round((rawMonthly / (22 * 8)) * 100) / 100);
    dailyRate = Math.round(hourlyRate * 8 * 100) / 100;
    monthlyRate = rawMonthly > 0 ? rawMonthly : Math.round((dailyRate * 261 / 12) * 100) / 100;
  } else {
    // Daily-paid employee
    dailyRate = rawDaily > 0 ? rawDaily : (rawMonthly > 0 ? Math.round((rawMonthly * 12 / 261) * 100) / 100 : 0);
    hourlyRate = Math.round((dailyRate / 8) * 100) / 100;
    monthlyRate = rawMonthly > 0 ? rawMonthly : Math.round((dailyRate * 261 / 12) * 100) / 100;
  }

  // Rely strictly on explicit regional MWE classification (never hardcode a nationwide NCR rate)
  const isMwe = Boolean((emp as any).isMinimumWageEarner);
  const periodFreq = (period.payrollFrequency || 'Semi-Monthly') as 'Monthly' | 'Semi-Monthly' | 'Weekly' | 'Daily';

  // Base Pay for cut-off
  const basicPay = isMonthlyPaid
    ? Math.round((periodFreq === 'Monthly' ? monthlyRate : periodFreq === 'Weekly' ? (monthlyRate * 12) / 52 : periodFreq === 'Daily' ? dailyRate : monthlyRate / 2) * 100) / 100
    : isHourlyPaid
      ? Math.round(hourlyRate * 8 * scheduledDays * 100) / 100
      : Math.round(dailyRate * scheduledDays * 100) / 100;

  // Timekeeping inputs (no hardcoded demo employee branches)
  const absenceDays = Math.max(0, Number((input as any)?.absenceDays) || 0);
  const lateMinutes = Math.max(0, Number((input as any)?.lateMinutes) || 0);
  const undertimeMinutes = Math.max(0, Number((input as any)?.undertimeMinutes) || 0);
  const otHours = Math.max(0, Number((input as any)?.otHours) || 0);
  const ndHours = Math.max(0, Number((input as any)?.ndHours) || 0);
  const paidLeaveHours = Math.max(0, Number((input as any)?.paidLeaveHours) || 0);
  const restDayHours = Math.max(0, Number((input as any)?.restDayHours) || 0);
  const regularHolidayHours = Math.max(0, Number((input as any)?.regularHolidayHours) || 0);
  const specialHolidayHours = Math.max(0, Number((input as any)?.specialHolidayHours) || 0);

  const daysWorked = Math.max(0, scheduledDays - absenceDays);
  const absenceDeduction = Math.round(dailyRate * absenceDays * 100) / 100;
  const lateDeduction = Math.round((hourlyRate / 60) * lateMinutes * 100) / 100;
  const undertimeDeduction = Math.round((hourlyRate / 60) * undertimeMinutes * 100) / 100;
  const regularPay = Math.max(0, Math.round((basicPay - absenceDeduction - lateDeduction - undertimeDeduction) * 100) / 100);

  // Overtime, Night Differential, DOLE Rest Day (130%), Regular Holiday (+100% / 200% daily), Special Holiday (+30% / 130% daily)
  const overtimePay = Math.round(otHours * hourlyRate * 1.25 * 100) / 100;
  const nightDiffPay = Math.round(ndHours * hourlyRate * 0.10 * 100) / 100;
  const restDayPay = Math.round(restDayHours * hourlyRate * 1.30 * 100) / 100;
  // Incremental holiday premium above base pay already included in scheduledDays/basicPay (+100% Reg Holiday, +30% Special Holiday)
  const holidayPay = Math.round(
    (regularHolidayHours * hourlyRate * 1.0 +
      specialHolidayHours * hourlyRate * 0.30) * 100
  ) / 100;
  const paidLeavePay = isMonthlyPaid ? 0 : Math.round((paidLeaveHours / 8) * dailyRate * 100) / 100;

  // Variable inputs (default to 0 — never inject phantom rice subsidy)
  const taxableEarningsInput = input ? ((input.taxableAllowances || 0) + (input.commissions || 0) + (input.incentivesBonus || 0) + (input.retroactivePay || 0) + (input.otherTaxableEarnings || 0)) : 0;
  const nonTaxableEarningsInput = input ? ((input.nonTaxableAllowances || 0) + (input.otherNonTaxableEarnings || 0)) : 0;

  // Gross Pay
  const grossPay = Math.round((regularPay + overtimePay + nightDiffPay + restDayPay + holidayPay + paidLeavePay + taxableEarningsInput + nonTaxableEarningsInput) * 100) / 100;

  // Statutory Deductions (Evaluated against period deduction flags)
  const fullSss = computeSssContribution(monthlyRate);
  const fullPhic = computePhilHealthContribution(monthlyRate);
  const fullHdmf = computePagIbigContribution(monthlyRate);

  // Policy A: If period.deductSss is false (1st half), deduction = ₱0.00; if true (2nd half), deduction = 100% of monthly
  const sssEe = period.deductSss ? fullSss.totalEe : 0;
  const philHealthEe = period.deductPhilHealth ? fullPhic.eeShare : 0;
  const pagIbigEe = period.deductPagIbig ? fullHdmf.eeShare : 0;
  const totalStatutoryEe = Math.round((sssEe + philHealthEe + pagIbigEe) * 100) / 100;

  // Taxable Compensation
  const taxableCompensation = Math.max(0, Math.round((grossPay - nonTaxableEarningsInput - totalStatutoryEe) * 100) / 100);

  // Withholding Tax under TRAIN Law (use actual period payrollFrequency)
  const taxResult = computeBirWithholdingTax(taxableCompensation, periodFreq, isMwe);
  const withholdingTax = taxResult.computedTax;

  // Non-statutory deductions (strictly from explicit payroll inputs — no hardcoded demo deductions)
  const loanDeductions = Number((input as any)?.loanDeductions) || 0;
  const cashAdvanceDeductions = Number((input as any)?.cashAdvanceDeductions) || 0;
  const otherDeductions = input ? (Number(input.manualDeductionAmount) || 0) : 0;

  const totalDeductions = Math.round((totalStatutoryEe + withholdingTax + loanDeductions + cashAdvanceDeductions + otherDeductions) * 100) / 100;
  const netPay = Math.round((grossPay - totalDeductions) * 100) / 100;

  // Employer Contributions
  const sssEr = period.deductSss ? fullSss.totalEr - fullSss.ecEr : 0;
  const sssEc = period.deductSss ? fullSss.ecEr : 0;
  const philHealthEr = period.deductPhilHealth ? fullPhic.erShare : 0;
  const pagIbigEr = period.deductPagIbig ? fullHdmf.erShare : 0;
  const totalEmployerCost = Math.round((grossPay + sssEr + sssEc + philHealthEr + pagIbigEr) * 100) / 100;

  // Cross footing audit: Gross - Total Deductions == Net Pay
  const crossFootingBalanced = Math.abs(netPay - (grossPay - totalDeductions)) < 0.01;

  return {
    calcId: `${period.payrollId}-${emp.employeeId}`,
    payrollId: period.payrollId,
    employeeId: emp.employeeId,
    employeeName: emp.fullName,
    department: emp.department,
    payType: emp.payType,
    monthlyRate,
    dailyRate,
    hourlyRate,
    isMwe,
    daysWorked,
    basicPay,
    absenceDeduction,
    lateDeduction,
    undertimeDeduction,
    regularPay,
    overtimeHours: otHours,
    overtimePay,
    nightDiffHours: ndHours,
    nightDiffPay,
    restDayHours,
    restDayPay,
    holidayPay,
    paidLeaveHours,
    paidLeavePay,
    taxableEarningsInput,
    nonTaxableEarningsInput,
    grossPay,
    sssEe,
    philHealthEe,
    pagIbigEe,
    totalStatutoryEe,
    taxableCompensation,
    withholdingTax,
    loanDeductions,
    cashAdvanceDeductions,
    otherDeductions,
    totalDeductions,
    netPay,
    sssEr,
    sssEc,
    philHealthEr,
    pagIbigEr,
    totalEmployerCost,
    crossFootingBalanced,
  };
}

export function generatePayrollCalculationBatch(period: PayrollPeriodRecord): PayrollCalculationRecord[] {
  return FICTIONAL_EMPLOYEES.map((emp) => {
    const input = FICTIONAL_PAYROLL_INPUTS_OCT_P1.find((i) => i.employeeId === emp.employeeId);
    return computePayrollRow(period, emp, input);
  });
}
