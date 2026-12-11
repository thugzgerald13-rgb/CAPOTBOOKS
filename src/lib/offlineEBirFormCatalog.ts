// offlineEBirFormCatalog.ts — Official BIR form metadata, statutory ATC tables,
// line-item computation, validation, and printable official form HTML renderer
// modelled directly on how the BIR Offline eBIRForms Package (v7.9.6.x)
// recreates paper BIR returns as interactive multi-page HTML forms.

import { RDO_CODES } from './utils';
import { EW_ATC_CODES, EBIR_FORM_VERSIONS } from './eBirForms';
import { resolveBusinessWorkflow, computeIncomeTaxByRegime, computeBusinessTax } from './taxEngine';
import type { Client, BusinessProfile } from '../types';

export interface PtAtcEntry {
  code: string;
  displayCode: string;
  description: string;
  rate: number; // percentage, e.g. 3 for 3%
  sectionGroup?: 'general' | 'sec121' | 'sec122' | 'sec123' | 'sec124';
  indent?: boolean;
}

/**
 * Official Table 1 — Alphanumeric Tax Code (ATC) for BIR Form 2551Q (January 2018 ENCS),
 * matching the original BIR Form 2551Q Page 2 and Offline eBIRForms 2551Qv2018.
 */
export const PT_ATC_TABLE_2551Q: PtAtcEntry[] = [
  { code: 'PT010', displayCode: 'PT 010', description: 'Persons exempt from VAT under Sec. 109(BB) (Sec. 116)', rate: 3, sectionGroup: 'general' },
  { code: 'PT040', displayCode: 'PT 040', description: 'Domestic carriers and keepers of garages (Sec. 117)', rate: 3, sectionGroup: 'general' },
  { code: 'PT041', displayCode: 'PT 041', description: 'International Carriers (Sec. 118)', rate: 3, sectionGroup: 'general' },
  { code: 'PT060', displayCode: 'PT 060', description: 'Franchises on gas and water utilities (Sec. 119)', rate: 2, sectionGroup: 'general' },
  { code: 'PT070', displayCode: 'PT 070', description: 'Franchises on radio/TV broadcasting companies whose annual gross receipts do not exceed P10 M (Sec. 119)', rate: 3, sectionGroup: 'general' },
  { code: 'PT090', displayCode: 'PT 090', description: 'Overseas dispatch, message or conversation originating from the Philippines (Sec. 120)', rate: 10, sectionGroup: 'general' },
  { code: 'PT140', displayCode: 'PT 140', description: 'Cockpits (Sec. 125)', rate: 18, sectionGroup: 'general' },
  { code: 'PT150', displayCode: 'PT 150', description: 'Tax on amusement places, such as cabarets, night and day clubs, videoke bars, karaoke bars, karaoke television, karaoke boxes, music lounges and other similar establishments (Sec. 125)', rate: 18, sectionGroup: 'general' },
  { code: 'PT160', displayCode: 'PT 160', description: 'Boxing Exhibition (Sec. 125)', rate: 10, sectionGroup: 'general' },
  { code: 'PT170', displayCode: 'PT 170', description: 'Professional Basketball Games (Sec. 125)', rate: 15, sectionGroup: 'general' },
  { code: 'PT180', displayCode: 'PT 180', description: 'Jai-alai and Race Tracks (Sec. 125)', rate: 30, sectionGroup: 'general' },
  // Sec. 121 — Banks and Non-Bank Financial Intermediaries Performing Quasi-Banking Functions
  { code: 'PT105', displayCode: 'PT 105', description: '- Maturity period is five (5) years or less', rate: 5, sectionGroup: 'sec121', indent: true },
  { code: 'PT101', displayCode: 'PT 101', description: '- Maturity period is more than five (5) years', rate: 1, sectionGroup: 'sec121', indent: true },
  { code: 'PT102', displayCode: 'PT 102', description: '2) On dividends and equity shares and net income of subsidiaries', rate: 0, sectionGroup: 'sec121' },
  { code: 'PT103', displayCode: 'PT 103', description: '3) On royalties, rentals of property, real or personal, profits from exchange and all other gross income', rate: 7, sectionGroup: 'sec121' },
  { code: 'PT104', displayCode: 'PT 104', description: '4) On net trading gains within the taxable year on foreign currency, debt securities, derivatives and other financial instruments', rate: 7, sectionGroup: 'sec121' },
  // Sec. 122 — Other Non-Bank Financial Intermediaries not Performing Quasi-Banking Functions
  { code: 'PT113', displayCode: 'PT 113', description: '- Maturity period is five (5) years or less', rate: 5, sectionGroup: 'sec122', indent: true },
  { code: 'PT114', displayCode: 'PT 114', description: '- Maturity period is more than five (5) years', rate: 1, sectionGroup: 'sec122', indent: true },
  { code: 'PT115', displayCode: 'PT 115', description: '2) From all other items treated as gross income under the code', rate: 5, sectionGroup: 'sec122' },
  // Sec. 123 — Life Insurance Premiums
  { code: 'PT120', displayCode: 'PT 120', description: 'Life Insurance Premiums (Sec. 123)', rate: 2, sectionGroup: 'sec123' },
  // Sec. 124 — Agents of Foreign Insurance Companies
  { code: 'PT130', displayCode: 'PT 130', description: '1) Insurance Agents', rate: 4, sectionGroup: 'sec124' },
  { code: 'PT132', displayCode: 'PT 132', description: '2) Owners of property obtaining insurance directly with foreign insurance companies', rate: 5, sectionGroup: 'sec124' },
];

export const GMP_1600VT_ATCS: Array<{ code: string; description: string; rate: number }> = [
  { code: 'WV010', description: 'VAT Withholding on Purchase of Goods (Government Money Payments)', rate: 5 },
  { code: 'WV020', description: 'VAT Withholding on Purchase of Services (Government Money Payments)', rate: 5 },
  { code: 'WV030', description: 'VAT Withholding on Government Public Work Contracts', rate: 5 },
  { code: 'WB080', description: 'Percentage Tax Withheld on Government Money Payments (Sec. 116)', rate: 3 },
  { code: 'WB030', description: 'Tax on Carriers and Keepers of Garages', rate: 3 },
  { code: 'WB040', description: 'Franchise Tax on Gas and Water Utilities', rate: 2 },
];

export const FWT_1601FQ_ATCS: Array<{ code: string; description: string; rate: number }> = [
  { code: 'WI158', description: 'Cash/Property Dividends paid by Domestic Corp to Citizens/Resident Aliens (10%)', rate: 10 },
  { code: 'WI240', description: 'Royalties (general) paid to Citizens/Resident Aliens (20%)', rate: 20 },
  { code: 'WI250', description: 'Royalties on books, literary works & musical compositions (10%)', rate: 10 },
  { code: 'WI260', description: 'Prizes exceeding P10,000 & Other Winnings (20%)', rate: 20 },
  { code: 'WC180', description: 'Interest on foreign loans payable to NRFCs (20%)', rate: 20 },
  { code: 'WC212', description: 'Cash/Property Dividends paid to NRFCs (Regular 25%)', rate: 25 },
  { code: 'WC213', description: 'Cash/Property Dividends paid to NRFCs with tax sparing (15%)', rate: 15 },
  { code: 'WC330', description: 'Interest/Yield on Deposit Substitutes & Trust Funds (20%)', rate: 20 },
];

export const PAYMENT_0605_ATCS: Array<{ code: string; description: string; taxType: string }> = [
  { code: 'MC200', description: 'Payment of Taxes / Voluntary Assessment / Other Miscellaneous Taxes', taxType: 'MC' },
  { code: 'MC180', description: 'Loose Documentary Stamp Tax / Registration Certificates', taxType: 'MC' },
  { code: 'FP010', description: 'Fines and Penalties — On Tax on Income', taxType: 'IT' },
  { code: 'FP030', description: 'Fines and Penalties — On Value-Added Tax', taxType: 'VT' },
  { code: 'FP040', description: 'Fines and Penalties — On Other Percentage Taxes', taxType: 'PT' },
  { code: 'FP050', description: 'Fines and Penalties — On Withholding Tax at Source', taxType: 'WE' },
  { code: 'FP190', description: 'Compromise Penalty / Late Registration / Books of Accounts', taxType: 'MC' },
  { code: 'PT010', description: 'Persons Exempt from VAT under Sec. 109(BB) (Sec. 116)', taxType: 'PT' },
];

export const SPECIAL_LAW_TREATY_OPTIONS: string[] = [
  'RA 7916 (PEZA)',
  'RA 9178 (BMBE)',
  'EO 226 / CREATE (BOI)',
  'RA 9520 (CDA Cooperative)',
  'RA 7227 (SBMA / Clark)',
  'PH-US Tax Treaty',
  'PH-Japan Tax Treaty',
  'PH-Singapore Tax Treaty',
  'Other Special Law / International Tax Treaty',
];

export const MONTH_OPTIONS: Array<{ value: number; short: string; label: string }> = [
  { value: 1, short: '01', label: '01 - January' },
  { value: 2, short: '02', label: '02 - February' },
  { value: 3, short: '03', label: '03 - March' },
  { value: 4, short: '04', label: '04 - April' },
  { value: 5, short: '05', label: '05 - May' },
  { value: 6, short: '06', label: '06 - June' },
  { value: 7, short: '07', label: '07 - July' },
  { value: 8, short: '08', label: '08 - August' },
  { value: 9, short: '09', label: '09 - September' },
  { value: 10, short: '10', label: '10 - October' },
  { value: 11, short: '11', label: '11 - November' },
  { value: 12, short: '12', label: '12 - December' },
];

/** Normalize an RDO code to eBIRForms' 3-character display (e.g. '043B' -> '43B', '57' -> '057'). */
export function normalizeEBirRdoCode(raw?: string): string {
  const cleaned = String(raw || '').trim().toUpperCase().split(/\s*-\s*/)[0].replace(/[^0-9A-Z]/g, '');
  if (!cleaned) return '';
  if (/^0\d{2}[A-Z]$/.test(cleaned)) return cleaned.slice(1); // 043B -> 43B
  if (/^\d{1,2}$/.test(cleaned)) return cleaned.padStart(3, '0'); // 57 -> 057
  return cleaned.slice(0, 4);
}

export const EBIR_RDO_OPTIONS: Array<{ code: string; label: string }> = RDO_CODES.map(entry => {
  const [rawCode, ...rest] = entry.split(' - ');
  const code = normalizeEBirRdoCode(rawCode);
  return { code, label: `${code} - ${rest.join(' - ')}` };
});

export interface OfficialBirFormMeta {
  id: string;
  displayFormNo: string;
  edition: string;
  barcodeCode: string;
  windowTitle: string;
  title: string;
  subtitle?: string;
  pages: number;
  periodKind: 'monthly' | 'quarterly' | 'annual' | 'adhoc';
  instruction: string;
}

export const OFFICIAL_BIR_FORM_META: Record<string, OfficialBirFormMeta> = {
  '2551Q': {
    id: '2551Q',
    displayFormNo: '2551Q',
    edition: 'January 2018(ENCS)',
    barcodeCode: '2551Q 01/18ENCS',
    windowTitle: 'BIR Form No. 2551Qv2018',
    title: 'Quarterly Percentage Tax Return',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '2550Q': {
    id: '2550Q',
    displayFormNo: '2550Q',
    edition: 'April 2024 (ENCS)',
    barcodeCode: '2550Q 04/24ENCS',
    windowTitle: 'BIR Form No. 2550Qv2024',
    title: 'Quarterly Value-Added Tax (VAT) Return',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1601-C': {
    id: '1601-C',
    displayFormNo: '1601-C',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1601-C 01/18ENCS',
    windowTitle: 'BIR Form No. 1601Cv2018',
    title: 'Monthly Remittance Return',
    subtitle: 'of Income Taxes Withheld on Compensation',
    pages: 2,
    periodKind: 'monthly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Tax Filer.',
  },
  '0619-F': {
    id: '0619-F',
    displayFormNo: '0619-F',
    edition: 'January 2018',
    title: 'Monthly Remittance Form',
    subtitle: 'of Final Income Taxes Withheld',
    windowTitle: 'BIR Form 0619-F January 2018',
    barcodeBase: '0619-F 01/18',
    pages: 1,
    periodKind: 'monthly',
  },
  '0619-E': {
    id: '0619-E',
    displayFormNo: '0619-E',
    edition: 'January 2018',
    barcodeCode: '0619-E 01/18',
    windowTitle: 'BIR Form No. 0619Ev2018',
    title: 'Monthly Remittance Form',
    subtitle: 'of Creditable Income Taxes Withheld (Expanded)',
    pages: 1,
    periodKind: 'monthly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1601-EQ': {
    id: '1601-EQ',
    displayFormNo: '1601-EQ',
    edition: 'January 2019 (ENCS)',
    barcodeCode: '1601-EQ 01/19ENCS',
    windowTitle: 'BIR Form No. 1601EQv2019',
    title: 'Quarterly Remittance Return',
    subtitle: 'of Creditable Income Taxes Withheld (Expanded)',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '0605': {
    id: '0605',
    displayFormNo: '0605',
    edition: 'July 1999 (ENCS)',
    barcodeCode: '0605 07/99ENCS',
    windowTitle: 'BIR Form No. 0605',
    title: 'Payment Form',
    pages: 1,
    periodKind: 'adhoc',
    instruction: ' Accomplish this form in triplicate. Use CAPITAL LETTERS and mark applicable boxes with an "X".',
  },
  '1701Q': {
    id: '1701Q',
    displayFormNo: '1701Q',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1701Q 01/18ENCS',
    windowTitle: 'BIR Form No. 1701Qv2018',
    title: 'Quarterly Income Tax Return',
    subtitle: 'For Individuals, Estates and Trusts',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1701': {
    id: '1701',
    displayFormNo: '1701',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1701 01/18ENCS',
    windowTitle: 'BIR Form No. 1701v2018',
    title: 'Annual Income Tax Return',
    subtitle: 'For Individuals (including MIXED Income Earner), Estates and Trusts',
    pages: 4,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1701A': {
    id: '1701A',
    displayFormNo: '1701A',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1701A 01/18ENCS',
    windowTitle: 'BIR Form No. 1701Av2018',
    title: 'Annual Income Tax Return',
    subtitle: 'For Individuals Earning Purely from Business/Profession (Those under the Graduated Income Tax Rates with OSD as Mode of Deduction OR Those who Opted to Avail of the 8% Flat Income Tax Rate)',
    pages: 2,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1701MS': {
    id: '1701MS',
    displayFormNo: '1701-MS',
    edition: 'August 2024',
    barcodeCode: '1701-MS 08/24',
    windowTitle: 'BIR Form No. 1701-MSv2024',
    title: 'Annual Income Tax Return',
    subtitle: 'For Individuals Classified as MICRO or SMALL Taxpayers',
    pages: 2,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1702Q': {
    id: '1702Q',
    displayFormNo: '1702Q',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1702Q 01/18ENCS',
    windowTitle: 'BIR Form No. 1702Qv2018C',
    title: 'Quarterly Income Tax Return',
    subtitle: 'For Corporations, Partnerships and Other Non-Individual Taxpayers',
    pages: 3,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1702RT': {
    id: '1702RT',
    displayFormNo: '1702-RT',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1702RT 01/18ENCS',
    windowTitle: 'BIR Form No. 1702RTv2018C',
    title: 'Annual Income Tax Return',
    subtitle: 'Corporation, Partnership and Other Non-Individual Taxpayer Subject Only to REGULAR Income Tax Rate',
    pages: 4,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1702EX': {
    id: '1702EX',
    displayFormNo: '1702-EX',
    edition: 'January 2018 (ENCS) v2',
    barcodeCode: '1702-EX 01/18ENCS v2',
    windowTitle: 'BIR Form No. 1702EXv2018C',
    title: 'Annual Income Tax Return',
    subtitle: 'Corporation, Partnership and Other Non-Individual Taxpayer EXEMPT Under the Tax Code, as Amended, [Sec. 30 and those exempted in Sec. 27(C)] and Other Special Laws, with NO Other Taxable Income',
    pages: 3,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1702MX': {
    id: '1702MX',
    displayFormNo: '1702-MX',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1702MX 01/18ENCS',
    windowTitle: 'BIR Form No. 1702MXv2018C',
    title: 'Annual Income Tax Return',
    subtitle: 'For Corporation, Partnership and Other Non-Individual with MIXED Income Subject to Multiple Income Tax Rates or with Income Subject to SPECIAL/PREFERENTIAL RATE',
    pages: 4,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1604-C': {
    id: '1604-C',
    displayFormNo: '1604-C',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1604-C 01/18ENCS',
    windowTitle: 'BIR Form No. 1604Cv2018',
    title: 'Annual Information Return',
    subtitle: 'of Income Taxes Withheld on Compensation',
    pages: 1,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Attach Alphalist of Employees.',
  },
  '1604-E': {
    id: '1604-E',
    displayFormNo: '1604-E',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1604-E 01/18ENCS',
    windowTitle: 'BIR Form No. 1604Ev2018',
    title: 'Annual Information Return',
    subtitle: 'of Creditable Income Taxes Withheld (Expanded)/Income Payments Exempt from Withholding Tax',
    pages: 2,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Attach Alphalist of Payees.',
  },
  '1600-VT': {
    id: '1600-VT',
    displayFormNo: '1600-VT',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1600-VT 01/18ENCS',
    windowTitle: 'BIR Form No. 1600VTv2018',
    title: 'Monthly Remittance Return',
    subtitle: 'of Value-Added Tax and Other Percentage Taxes Withheld (Under R.A. Nos. 1051, 7649, 8241, 8424 and 9337)',
    pages: 2,
    periodKind: 'monthly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Withholding Agent.',
  },
  '1601-FQ': {
    id: '1601-FQ',
    displayFormNo: '1601-FQ',
    edition: 'September 2020 (ENCS)',
    barcodeCode: '1601-FQ 09/20ENCS',
    windowTitle: 'BIR Form No. 1601FQv2020',
    title: 'Quarterly Remittance Return',
    subtitle: 'of Final Income Taxes Withheld',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1604-F': {
    id: '1604-F',
    displayFormNo: '1604-F',
    edition: 'January 2018',
    barcodeCode: '1604-F 01/18',
    windowTitle: 'BIR Form No. 1604Fv2018',
    title: 'Annual Information Return',
    subtitle: 'of Income Payments Subjected to Final Withholding Taxes',
    pages: 2,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark all applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Taxpayer.',
  },
  '1700': {
    id: '1700',
    displayFormNo: '1700',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1700 01/18ENCS',
    windowTitle: 'BIR Form No. 1700v2018',
    title: 'Annual Income Tax Return',
    subtitle: 'Individuals Earning Purely Compensation Income (Including Non-Business/Non-Profession Income)',
    pages: 2,
    periodKind: 'annual',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Three (3) copies must be filed: two (2) copies for BIR and one copy for the taxpayer.',
  },
  '1603': {
    id: '1603',
    displayFormNo: '1603Q',
    edition: 'January 2018 (ENCS)',
    barcodeCode: '1603Q 01/18ENCS',
    windowTitle: 'BIR Form No. 1603Qv2018',
    title: 'Quarterly Remittance Return',
    subtitle: 'of Final Income Taxes Withheld on Fringe Benefits Paid to Employees Other Than Rank and File',
    pages: 2,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X". Two copies MUST be filed with the BIR and one held by the Withholding Agent.',
  },
};

export function getOfficialBirFormMeta(formId: string): OfficialBirFormMeta {
  if (OFFICIAL_BIR_FORM_META[formId]) return OFFICIAL_BIR_FORM_META[formId];
  const ver = EBIR_FORM_VERSIONS[formId] || 'v2018';
  return {
    id: formId,
    displayFormNo: formId,
    edition: 'January 2018 (ENCS)',
    barcodeCode: `${formId} 01/18ENCS`,
    windowTitle: `BIR Form No. ${formId}${ver}`,
    title: `BIR Form ${formId} Tax Return`,
    pages: 1,
    periodKind: 'quarterly',
    instruction: 'Enter all required information in CAPITAL LETTERS using BLACK ink. Mark applicable boxes with an "X".',
  };
}

export interface ScheduleAtcRow {
  atcCode: string;
  taxableBase: number;
  rate: number; // percentage, e.g. 3 for 3%
}

export interface PaymentDetailRow {
  particulars: string;
  itemNo: string;
  draweeBank: string;
  number: string;
  date: string;
  amount: number;
  specifyText?: string;
}

export interface PeriodLedgerInput {
  salesTotal: number;
  vatableSales: number;
  governmentSales: number;
  zeroRatedSales: number;
  exemptSales: number;
  outputTax: number;
  purchasesTotal: number;
  vatablePurchasesGoods: number;
  vatablePurchasesServices: number;
  vatablePurchasesCapital: number;
  nonVatOrExemptPurchases: number;
  inputTaxGoods: number;
  inputTaxServices: number;
  inputTaxCapital: number;
  inputTaxTotal: number;
  expensesTotal: number;
  ewtMonth1: number;
  ewtMonth2: number;
  ewtMonth3: number;
  ewtPeriodTotal: number;
  ewtByAtc: Array<{ atcCode: string; description: string; baseAmount: number; rate: number; taxWithheld: number }>;
  // Payroll / 1601-C aggregates (from payroll_records when available)
  totalCompensation: number;
  mweBasicPay: number;
  mweHolidayOtNsdHazard: number;
  thirteenthMonthAndOther: number;
  deMinimisBenefits: number;
  mandatoryContributionsEe: number;
  otherNonTaxableComp: number;
  compensationWithholding: number;
}

export interface RecreatedFormDraftState {
  accountingPeriod: 'calendar' | 'fiscal';
  yearEndMonth: number;
  amendedReturn: boolean;
  shortPeriodReturn: boolean;
  anyTaxesWithheld: boolean;
  sheetsAttached: number;
  taxpayerTier: 'micro' | 'small' | 'medium' | 'large';
  extra: Record<string, string | number>;
  taxRelief: boolean;
  taxReliefSpecify: string;
  individualRateOption: 'graduated' | '8_percent';
  withholdingAgentCategory: 'private' | 'government';
  overpaymentOption: '' | 'refund' | 'tcc' | 'carry_over';

  // Taxpayer background overrides (initialized from active client / business profile)
  tin1: string;
  tin2: string;
  tin3: string;
  branchCode: string;
  rdoCode: string;
  taxpayerName: string;
  registeredAddress: string;
  zipCode: string;
  contactNumber: string;
  emailAddress: string;
  lineOfBusiness: string;

  // Schedule 1 / ATC rows (6 rows for 2551Q, 1601-EQ, 1600-VT)
  atcRows: ScheduleAtcRow[];

  // 2550Q VAT Computation (Part IV) editable inputs
  vatSalesPrivate: number;
  vatSalesGov: number;
  vatZeroRatedSales: number;
  vatExemptSales: number;
  vatCarriedOverPrevQtr: number;
  vatDeferredCapitalPrevQtr: number;
  vatTransitionalInput: number;
  vatPresumptiveInput: number;
  vatOtherCarryOverInput: number;
  vatOtherCarryOverSpecify: string;
  vatDomesticPurchases: number;
  vatDomesticInputTax: number;
  vatNonResidentServices: number;
  vatNonResidentInputTax: number;
  vatImportations: number;
  vatImportationsInputTax: number;
  vatOtherPurchases: number;
  vatOtherPurchasesSpecify: string;
  vatOtherPurchasesInputTax: number;
  vatPurchasesNoInputTax: number;
  vatExemptImportations: number;
  vatDeferredCapitalNextPeriod: number;
  vatInputAttrToExempt: number;
  vatRefundTccClaimed: number;
  vatOtherDeductionsInput: number;
  vatOtherDeductionsSpecify: string;
  vatAdvancePayments: number;

  // 1601-C Compensation inputs
  comp14Total: number;
  comp15MweBasic: number;
  comp16MweHolidayOt: number;
  comp17ThirteenthMonth: number;
  comp18DeMinimis: number;
  comp19MandatoryContrib: number;
  comp20OtherNonTaxable: number;
  comp20Specify: string;
  comp23Less250kExempt: number;
  comp25TaxWithheld: number;
  comp26PrevMonthAdjustment: number;

  // 0619-E / 1601-EQ / 0605 / 1603 inputs
  ewt0619Amount: number;
  ewt1601EqMonth1Remitted: number;
  ewt1601EqMonth2Remitted: number;
  ewt1601EqOverRemitPrevQtr: number;
  payment0605Atc: string;
  payment0605TaxType: string;
  payment0605Manner: 'self_assessment' | 'penalties' | 'tax_deposit' | 'second_installment' | 'prelim_audit' | 'delinquent_account';
  payment0605Type: 'installment' | 'partial' | 'full';
  payment0605BasicTax: number;
  fringeBenefitCashValue: number;

  // Income Tax (1701Q / 1701 / 1701A / 1701MS / 1702Q / 1702RT / 1702EX / 1702MX) inputs
  itrDeductionMode: 'itemized' | 'osd';
  itrSalesReceipts: number;
  itrSalesReturnsDiscounts: number;
  itrCostOfSalesServices: number;
  itrOtherTaxableIncome: number;
  itrOrdinaryItemizedDeductions: number;
  itrSpecialDeductions: number;
  itrNolco: number;
  itrLess250k8Percent: number;
  itrPriorQuartersTaxPaid: number;
  itrPriorYearExcessCredits: number;

  // Common Part II Credits & Penalties
  creditableTaxWithheld2307: number;
  taxPaidInPrevReturn: number;
  otherTaxCredits: number;
  otherTaxCreditsSpecify: string;
  surcharge: number;
  interest: number;
  compromise: number;

  // Tax Agent & Part III Payment Details
  taxAgentAccNo: string;
  taxAgentIssueDate: string;
  taxAgentExpiryDate: string;
  payments: PaymentDetailRow[];
}

export const round2 = (n: number): number => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

export function formatEBirAmount(n: number): string {
  const val = Number.isFinite(n) ? round2(n) : 0;
  const abs = Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return val < -0.004 ? `-${abs}` : abs;
}

export function splitTinParts(rawTin?: string, rawBranch?: string, fiveDigitBranch = false): {
  tin1: string;
  tin2: string;
  tin3: string;
  branchCode: string;
} {
  const digits = String(rawTin || '').replace(/\D/g, '');
  const tin1 = digits.slice(0, 3);
  const tin2 = digits.slice(3, 6);
  const tin3 = digits.slice(6, 9);
  const branchRaw = digits.length > 9 ? digits.slice(9) : String(rawBranch || '').replace(/\D/g, '');
  const padLen = fiveDigitBranch ? 5 : 3;
  const branchCode = (tin1 || tin2 || tin3)
    ? (branchRaw || '0').slice(0, padLen).padStart(padLen, '0')
    : '';
  return { tin1, tin2, tin3, branchCode };
}

export function buildProfileFullAddress(profile?: Partial<Client & BusinessProfile> | null): string {
  if (!profile) return '';
  const p = profile as Record<string, any>;
  const parts = [p.substreet, p.street, p.barangay, p.district, p.city, p.province]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  const joined = parts.length > 0 ? parts.join(', ') : String(profile.address || '').trim();
  return joined.toUpperCase();
}

export function buildProfileTaxpayerName(profile?: Partial<Client & BusinessProfile> | null): string {
  if (!profile) return '';
  const p = profile as Record<string, any>;
  if (p.lastName || p.firstName) {
    const last = String(p.lastName || '').trim();
    const first = String(p.firstName || '').trim();
    const mid = String(p.middleName || '').trim();
    const formatted = [last, [first, mid].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    if (formatted) return formatted.toUpperCase();
  }
  return String(profile.registeredName || profile.name || profile.tradeName || '').trim().toUpperCase();
}

/** Build initial Offline eBIRForms draft state from the active profile & compiled period ledger. */
export function buildInitialRecreatedFormState(
  formId: string,
  profile: Partial<Client & BusinessProfile> | null | undefined,
  ledger: PeriodLedgerInput,
  period: { year: number; month: number; quarter: number },
): RecreatedFormDraftState {
  const wf = resolveBusinessWorkflow(profile as Partial<Client>);
  const p = (profile || {}) as Record<string, any>;
  const fiveDigitBranch = formId === '2550Q' || formId === '1601-C';
  const tin = splitTinParts(p.tin, p.branchCode, fiveDigitBranch);
  const isFiscal = String(p.accountingType || '').toLowerCase() === 'fiscal';
  const yearEndMonth = Number(p.fiscalYearEndMonth || p.yearEndMonth || 12) || 12;
  const isGovAgent = String(p.category || '').toLowerCase() === 'government';
  const is8Pct = wf.incomeTaxRegime === '8_percent_flat' || wf.deductionMethod === 'none_8_percent';
  const isOsd = wf.deductionMethod === 'osd_40' || String(wf.incomeTaxRegime || '').includes('osd');

  // Build 6 Schedule 1 / ATC rows appropriate for the active form
  const atcRows: ScheduleAtcRow[] = Array.from({ length: 6 }, () => ({ atcCode: '', taxableBase: 0, rate: 0 }));
  if (formId === '2551Q') {
    const pctRate = round2((wf.percentageTaxRate || 0.03) * 100);
    if (ledger.salesTotal > 0 || wf.vatRegistrationType === 'non-vat') {
      atcRows[0] = {
        atcCode: 'PT010',
        taxableBase: round2(ledger.salesTotal),
        rate: pctRate > 0 ? pctRate : 3,
      };
    }
  } else if (formId === '1601-EQ' || formId === '1604-E' || formId === '1601-FQ' || formId === '1604-F') {
    ledger.ewtByAtc.slice(0, 6).forEach((item, idx) => {
      const ratePct = item.rate > 0 && item.rate < 1 ? round2(item.rate * 100) : round2(item.rate);
      atcRows[idx] = {
        atcCode: item.atcCode,
        taxableBase: round2(item.baseAmount),
        rate: ratePct,
      };
    });
  } else if (formId === '1600-VT') {
    const base = round2(ledger.vatablePurchasesGoods + ledger.vatablePurchasesServices);
    if (base > 0) {
      atcRows[0] = {
        atcCode: ledger.vatablePurchasesGoods >= ledger.vatablePurchasesServices ? 'WV010' : 'WV020',
        taxableBase: base,
        rate: 5,
      };
    }
  }

  const industryLabel =
    wf.industry === 'retail'
      ? 'WHOLESALE AND RETAIL TRADE'
      : wf.industry === 'manufacturing'
        ? 'MANUFACTURING'
        : wf.industry === 'construction'
          ? 'CONSTRUCTION'
          : 'PROFESSIONAL / GENERAL SERVICES';

  const paymentStartNo =
    formId === '2551Q'
      ? 25
      : formId === '2550Q'
        ? 27
        : formId === '1601-C'
          ? 37
          : (formId === '0619-E' || formId === '0619-F')
            ? 19
            : formId === '1601-EQ'
              ? 31
              : formId === '0605'
                ? 23
                : 25;

  const payments: PaymentDetailRow[] = [
    { itemNo: String(paymentStartNo), particulars: 'Cash/Bank Debit Memo', draweeBank: '', number: '', date: '', amount: 0 },
    { itemNo: String(paymentStartNo + 1), particulars: 'Check', draweeBank: '', number: '', date: '', amount: 0 },
    { itemNo: String(paymentStartNo + 2), particulars: 'Tax Debit Memo', draweeBank: '', number: '', date: '', amount: 0 },
    { itemNo: String(paymentStartNo + 3), particulars: 'Others (specify below)', draweeBank: '', number: '', date: '', amount: 0, specifyText: '' },
  ];

  // Auto-populate domestic purchases for 2550Q
  const domPurch = round2(ledger.vatablePurchasesGoods + ledger.vatablePurchasesServices + ledger.vatablePurchasesCapital);
  const domInput = round2(ledger.inputTaxGoods + ledger.inputTaxServices + ledger.inputTaxCapital) || round2(ledger.inputTaxTotal);

  return {
    accountingPeriod: isFiscal ? 'fiscal' : 'calendar',
    yearEndMonth,
    amendedReturn: false,
    shortPeriodReturn: false,
    anyTaxesWithheld:
      formId === '1601-C'
        ? ledger.compensationWithholding > 0
        : (formId === '0619-E' || formId === '0619-F')
          ? ledger.ewtPeriodTotal > 0
          : formId === '1601-EQ'
            ? ledger.ewtByAtc.some(r => r.taxWithheld > 0)
            : true,
    sheetsAttached: 0,
    taxpayerTier: (['micro', 'small', 'medium', 'large'].includes(String(profile?.taxpayerTier || '').toLowerCase()) ? String(profile?.taxpayerTier).toLowerCase() : 'micro') as 'micro' | 'small' | 'medium' | 'large',
    extra: {},
    taxRelief: wf.incomeTaxRegime === 'corp_special_5' || wf.subClassification === 'cooperative',
    taxReliefSpecify:
      wf.incomeTaxRegime === 'corp_special_5'
        ? 'RA 7916 (PEZA)'
        : wf.subClassification === 'cooperative'
          ? 'RA 9520 (CDA Cooperative)'
          : '',
    individualRateOption: is8Pct ? '8_percent' : 'graduated',
    withholdingAgentCategory: isGovAgent ? 'government' : 'private',
    overpaymentOption: '',

    tin1: tin.tin1,
    tin2: tin.tin2,
    tin3: tin.tin3,
    branchCode: tin.branchCode,
    rdoCode: normalizeEBirRdoCode(p.rdoCode),
    taxpayerName: buildProfileTaxpayerName(profile),
    registeredAddress: buildProfileFullAddress(profile),
    zipCode: String(p.zipCode || p.zip || '').trim(),
    contactNumber: String(p.phone || p.contactNumber || '').trim(),
    emailAddress: String(p.email || '').trim().toUpperCase(),
    lineOfBusiness: String(p.lineOfBusiness || industryLabel).toUpperCase(),

    atcRows,

    vatSalesPrivate: round2(ledger.vatableSales),
    vatSalesGov: round2(ledger.governmentSales),
    vatZeroRatedSales: round2(ledger.zeroRatedSales),
    vatExemptSales: round2(ledger.exemptSales),
    vatCarriedOverPrevQtr: 0,
    vatDeferredCapitalPrevQtr: 0,
    vatTransitionalInput: 0,
    vatPresumptiveInput: 0,
    vatOtherCarryOverInput: 0,
    vatOtherCarryOverSpecify: '',
    vatDomesticPurchases: domPurch,
    vatDomesticInputTax: domInput,
    vatNonResidentServices: 0,
    vatNonResidentInputTax: 0,
    vatImportations: 0,
    vatImportationsInputTax: 0,
    vatOtherPurchases: 0,
    vatOtherPurchasesSpecify: '',
    vatOtherPurchasesInputTax: 0,
    vatPurchasesNoInputTax: round2(ledger.nonVatOrExemptPurchases),
    vatExemptImportations: 0,
    vatDeferredCapitalNextPeriod: 0,
    vatInputAttrToExempt: 0,
    vatRefundTccClaimed: 0,
    vatOtherDeductionsInput: 0,
    vatOtherDeductionsSpecify: '',
    vatAdvancePayments: 0,

    comp14Total: round2(ledger.totalCompensation),
    comp15MweBasic: round2(ledger.mweBasicPay),
    comp16MweHolidayOt: round2(ledger.mweHolidayOtNsdHazard),
    comp17ThirteenthMonth: round2(ledger.thirteenthMonthAndOther),
    comp18DeMinimis: round2(ledger.deMinimisBenefits),
    comp19MandatoryContrib: round2(ledger.mandatoryContributionsEe),
    comp20OtherNonTaxable: round2(ledger.otherNonTaxableComp),
    comp20Specify: '',
    comp23Less250kExempt: 0,
    comp25TaxWithheld: round2(ledger.compensationWithholding),
    comp26PrevMonthAdjustment: 0,

    ewt0619Amount: round2(ledger.ewtPeriodTotal),
    ewt1601EqMonth1Remitted: round2(ledger.ewtMonth1),
    ewt1601EqMonth2Remitted: round2(ledger.ewtMonth2),
    ewt1601EqOverRemitPrevQtr: 0,
    payment0605Atc: 'MC200',
    payment0605TaxType: 'MC',
    payment0605Manner: 'self_assessment',
    payment0605Type: 'full',
    payment0605BasicTax: 0,
    fringeBenefitCashValue: 0,

    itrDeductionMode: isOsd ? 'osd' : 'itemized',
    itrSalesReceipts: round2(ledger.salesTotal),
    itrSalesReturnsDiscounts: 0,
    itrCostOfSalesServices: is8Pct ? 0 : round2(ledger.purchasesTotal),
    itrOtherTaxableIncome: 0,
    itrOrdinaryItemizedDeductions: is8Pct || isOsd ? 0 : round2(ledger.expensesTotal),
    itrSpecialDeductions: 0,
    itrNolco: 0,
    itrLess250k8Percent: is8Pct ? 250000 : 0,
    itrPriorQuartersTaxPaid: 0,
    itrPriorYearExcessCredits: 0,

    creditableTaxWithheld2307: 0,
    taxPaidInPrevReturn: 0,
    otherTaxCredits: 0,
    otherTaxCreditsSpecify: '',
    surcharge: 0,
    interest: 0,
    compromise: 0,

    taxAgentAccNo: '',
    taxAgentIssueDate: '',
    taxAgentExpiryDate: '',
    payments,
  };
}

export interface ComputedRecreatedTotals {
  // Schedule / Part IV computed tax due flowing into Part II
  scheduleRowTaxDues: number[];
  taxDueFromSchedule: number;
  totalTaxCredits: number;
  // True signed balance: negative = Overpayment / Excess Input Tax / Over-remittance (never clipped!)
  taxStillPayable: number;
  totalPenalties: number;
  totalAmountPayable: number;

  // 2550Q specific sub-totals
  vat31Output: number;
  vat32Output: number;
  vat35TotalSales: number;
  vat35TotalOutput: number;
  vat41CarryOverInput: number;
  vat48CurrentPurchases: number;
  vat48CurrentInput: number;
  vat49AvailableInput: number;
  vat54DeductionsInput: number;
  vat55AllowableInput: number;
  vat56NetVatPayable: number;

  // 1601-C specific sub-totals
  comp21TotalNonTaxable: number;
  comp22TotalTaxable: number;
  comp24NetTaxable: number;
  comp27TaxesForRemittance: number;

  // Income Tax specific sub-totals
  itrNetSales: number;
  itrGrossIncome: number;
  itrTotalGrossIncome: number;
  itrOsdDeduction: number;
  itrTotalDeductions: number;
  itrNetTaxableIncome: number;
  itrRegularTaxDue: number;
  itrMcitDue: number;
  itrEffectiveRateLabel: string;
}

/**
 * Pure deterministic calculation of all official BIR form totals from the interactive
 * Offline eBIRForms state. Preserves negative signs on overpayments, excess input VAT,
 * and net losses (no Math.max(0, ...) clipping on contra/overpayment lines).
 */
export function computeRecreatedFormTotals(
  formId: string,
  state: RecreatedFormDraftState,
  profile?: Partial<Client & BusinessProfile> | null,
): ComputedRecreatedTotals {
  const wf = resolveBusinessWorkflow(profile as Partial<Client>);

  const scheduleRowTaxDues = state.atcRows.map(r =>
    r.atcCode ? round2((Number(r.taxableBase) || 0) * ((Number(r.rate) || 0) / 100)) : 0
  );
  const scheduleSum = round2(scheduleRowTaxDues.reduce((s, n) => s + n, 0));

  // 2550Q Part IV calculations
  const vat31Output = round2(state.vatSalesPrivate * 0.12);
  const vat32Output = round2(state.vatSalesGov * 0.12);
  const vat35TotalSales = round2(
    state.vatSalesPrivate + state.vatSalesGov + state.vatZeroRatedSales + state.vatExemptSales
  );
  const vat35TotalOutput = round2(vat31Output + vat32Output);
  const vat41CarryOverInput = round2(
    state.vatCarriedOverPrevQtr +
      state.vatDeferredCapitalPrevQtr +
      state.vatTransitionalInput +
      state.vatPresumptiveInput +
      state.vatOtherCarryOverInput
  );
  const vat48CurrentPurchases = round2(
    state.vatDomesticPurchases +
      state.vatNonResidentServices +
      state.vatImportations +
      state.vatOtherPurchases +
      state.vatPurchasesNoInputTax +
      state.vatExemptImportations
  );
  const vat48CurrentInput = round2(
    state.vatDomesticInputTax +
      state.vatNonResidentInputTax +
      state.vatImportationsInputTax +
      state.vatOtherPurchasesInputTax
  );
  const vat49AvailableInput = round2(vat41CarryOverInput + vat48CurrentInput);
  const vat54DeductionsInput = round2(
    state.vatDeferredCapitalNextPeriod +
      state.vatInputAttrToExempt +
      state.vatRefundTccClaimed +
      state.vatOtherDeductionsInput
  );
  const vat55AllowableInput = round2(vat49AvailableInput - vat54DeductionsInput);
  // True signed Net VAT Payable / (Excess Input Tax) — negative means Excess Input Tax!
  const vat56NetVatPayable = round2(vat35TotalOutput - vat55AllowableInput);

  // 1601-C calculations
  const comp21TotalNonTaxable = round2(
    state.comp15MweBasic +
      state.comp16MweHolidayOt +
      state.comp17ThirteenthMonth +
      state.comp18DeMinimis +
      state.comp19MandatoryContrib +
      state.comp20OtherNonTaxable
  );
  const comp22TotalTaxable = round2(state.comp14Total - comp21TotalNonTaxable);
  const comp24NetTaxable = round2(comp22TotalTaxable - state.comp23Less250kExempt);
  const comp27TaxesForRemittance = round2(state.comp25TaxWithheld + state.comp26PrevMonthAdjustment);

  // Income Tax (1701 / 1702 series) calculations
  // Sales returns/discounts reduce net sales (true contra-revenue subtraction)
  const itrNetSales = round2(state.itrSalesReceipts - Math.abs(state.itrSalesReturnsDiscounts));
  const is8PctIndividual =
    ['1701Q', '1701A', '1701MS'].includes(formId) && state.individualRateOption === '8_percent';
  const itrGrossIncome = is8PctIndividual
    ? itrNetSales
    : round2(itrNetSales - state.itrCostOfSalesServices);
  const itrTotalGrossIncome = round2(itrGrossIncome + state.itrOtherTaxableIncome);
  const osdBase = formId.startsWith('1702') ? Math.max(0, itrTotalGrossIncome) : Math.max(0, itrNetSales);
  const itrOsdDeduction = !is8PctIndividual && state.itrDeductionMode === 'osd' ? round2(osdBase * 0.4) : 0;
  const itrTotalDeductions = is8PctIndividual
    ? round2(state.itrLess250k8Percent)
    : state.itrDeductionMode === 'osd'
      ? itrOsdDeduction
      : round2(state.itrOrdinaryItemizedDeductions + state.itrSpecialDeductions + state.itrNolco);
  // Net taxable income (can be negative for net loss on financial schedule; statutory tax applies to > 0)
  const itrNetTaxableIncome = round2(itrTotalGrossIncome - itrTotalDeductions);

  let itrRegularTaxDue = 0;
  let itrMcitDue = 0;
  let itrEffectiveRateLabel = '';
  if (formId.startsWith('1701')) {
    if (is8PctIndividual) {
      itrRegularTaxDue = itrNetTaxableIncome > 0 ? round2(itrNetTaxableIncome * 0.08) : 0;
      itrEffectiveRateLabel = '8% Flat Income Tax Rate';
    } else {
      // 2023+ TRAIN graduated annual brackets
      const ti = Math.max(0, itrNetTaxableIncome);
      if (ti <= 250000) itrRegularTaxDue = 0;
      else if (ti <= 400000) itrRegularTaxDue = round2((ti - 250000) * 0.15);
      else if (ti <= 800000) itrRegularTaxDue = round2(22500 + (ti - 400000) * 0.20);
      else if (ti <= 2000000) itrRegularTaxDue = round2(102500 + (ti - 800000) * 0.25);
      else if (ti <= 8000000) itrRegularTaxDue = round2(402500 + (ti - 2000000) * 0.30);
      else itrRegularTaxDue = round2(2202500 + (ti - 8000000) * 0.35);
      itrEffectiveRateLabel = 'Graduated Income Tax Table (Sec. 24(A))';
    }
  } else if (formId.startsWith('1702')) {
    if (formId === '1702EX') {
      itrRegularTaxDue = 0;
      itrEffectiveRateLabel = '0% Tax-Exempt (Sec. 30 / GPP / CDA)';
    } else if (formId === '1702MX') {
      itrRegularTaxDue = itrTotalGrossIncome > 0 ? round2(itrTotalGrossIncome * 0.05) : 0;
      itrEffectiveRateLabel = '5% Special Gross Income Earned (GIE)';
    } else {
      const corpRes = computeIncomeTaxByRegime({
        grossSalesOrReceipts: Math.max(0, itrNetSales),
        costOfSalesOrServices: Math.max(0, state.itrCostOfSalesServices),
        itemizedOperatingExpenses: Math.max(0, itrTotalDeductions),
        taxpayerClassification: 'Non-Individual',
        taxpayerSubClassification: wf.subClassification === 'sole_proprietor' ? 'corporation_msme' : wf.subClassification,
        vatRegistrationType: wf.vatRegistrationType,
        incomeTaxRegime: wf.incomeTaxRegime.startsWith('corp_') ? wf.incomeTaxRegime : 'corp_20_msme',
        deductionMethod: state.itrDeductionMode === 'osd' ? 'osd_40' : 'itemized',
        totalAssetsExcludingLand: (profile as any)?.totalAssetsExcludingLand,
        yearsOfOperation: (profile as any)?.yearsOfOperation,
      });
      const rcitRate = String(wf.incomeTaxRegime || '').includes('25') ? 0.25 : 0.20;
      itrRegularTaxDue = itrNetTaxableIncome > 0 ? round2(itrNetTaxableIncome * rcitRate) : 0;
      itrMcitDue = round2(corpRes.mcitDue || 0);
      itrEffectiveRateLabel = `${Math.round(rcitRate * 100)}% Corporate Income Tax (CREATE Act)`;
    }
  }

  let taxDueFromSchedule = 0;
  let totalTaxCredits = 0;

  if (formId === '2551Q' || formId === '1600-VT') {
    taxDueFromSchedule = scheduleSum;
    totalTaxCredits = round2(state.creditableTaxWithheld2307 + state.taxPaidInPrevReturn + state.otherTaxCredits);
  } else if (formId === '2550Q') {
    taxDueFromSchedule = vat56NetVatPayable;
    totalTaxCredits = round2(
      state.creditableTaxWithheld2307 +
        state.vatAdvancePayments +
        state.taxPaidInPrevReturn +
        state.otherTaxCredits
    );
  } else if (formId === '1601-C' || formId === '1604-C') {
    taxDueFromSchedule = comp27TaxesForRemittance;
    totalTaxCredits = round2(state.taxPaidInPrevReturn + state.otherTaxCredits);
  } else if ((formId === '0619-E' || formId === '0619-F')) {
    taxDueFromSchedule = round2(state.ewt0619Amount);
    totalTaxCredits = round2(state.taxPaidInPrevReturn);
  } else if (formId === '1601-EQ' || formId === '1604-E' || formId === '1601-FQ' || formId === '1604-F') {
    taxDueFromSchedule = scheduleSum;
    totalTaxCredits = round2(
      state.ewt1601EqMonth1Remitted +
        state.ewt1601EqMonth2Remitted +
        state.taxPaidInPrevReturn +
        state.ewt1601EqOverRemitPrevQtr +
        state.otherTaxCredits
    );
  } else if (formId === '0605') {
    taxDueFromSchedule = round2(state.payment0605BasicTax);
    totalTaxCredits = 0;
  } else if (formId === '1603') {
    // Grossed-up monetary value (cash / 0.65 * 0.35)
    const gumv = state.fringeBenefitCashValue > 0 ? round2(state.fringeBenefitCashValue / 0.65) : 0;
    taxDueFromSchedule = round2(gumv * 0.35);
    totalTaxCredits = round2(state.taxPaidInPrevReturn + state.otherTaxCredits);
  } else {
    // 1701Q / 1701 / 1701A / 1701MS / 1702Q / 1702RT / 1702EX / 1702MX
    taxDueFromSchedule = Math.max(itrRegularTaxDue, itrMcitDue);
    totalTaxCredits = round2(
      state.itrPriorYearExcessCredits +
        state.itrPriorQuartersTaxPaid +
        state.creditableTaxWithheld2307 +
        state.taxPaidInPrevReturn +
        state.otherTaxCredits
    );
  }

  const taxStillPayable = round2(taxDueFromSchedule - totalTaxCredits);
  const totalPenalties = round2(state.surcharge + state.interest + state.compromise);
  const totalAmountPayable = round2(taxStillPayable + totalPenalties);

  return {
    scheduleRowTaxDues,
    taxDueFromSchedule,
    totalTaxCredits,
    taxStillPayable,
    totalPenalties,
    totalAmountPayable,
    vat31Output,
    vat32Output,
    vat35TotalSales,
    vat35TotalOutput,
    vat41CarryOverInput,
    vat48CurrentPurchases,
    vat48CurrentInput,
    vat49AvailableInput,
    vat54DeductionsInput,
    vat55AllowableInput,
    vat56NetVatPayable,
    comp21TotalNonTaxable,
    comp22TotalTaxable,
    comp24NetTaxable,
    comp27TaxesForRemittance,
    itrNetSales,
    itrGrossIncome,
    itrTotalGrossIncome,
    itrOsdDeduction,
    itrTotalDeductions,
    itrNetTaxableIncome,
    itrRegularTaxDue,
    itrMcitDue,
    itrEffectiveRateLabel,
  };
}

/** Validate the interactive Offline eBIRForms fields the same way BIR's Validate button checks a return. */
export function validateRecreatedBirForm(
  formId: string,
  state: RecreatedFormDraftState,
  totals: ComputedRecreatedTotals,
): string[] {
  const errors: string[] = [];
  const tinDigits = `${state.tin1}${state.tin2}${state.tin3}`.replace(/\D/g, '');
  if (tinDigits.length !== 9) {
    errors.push('Part I — Taxpayer Identification Number (TIN) must have 9 digits (XXX-XXX-XXX).');
  }
  if (!String(state.rdoCode || '').trim()) {
    errors.push('Part I — RDO Code is required.');
  }
  if (!String(state.taxpayerName || '').trim()) {
    errors.push("Part I — Taxpayer's Name / Registered Name is required.");
  }
  if (!String(state.registeredAddress || '').trim()) {
    errors.push('Part I — Registered Address is required.');
  }
  if (state.taxRelief && !String(state.taxReliefSpecify || '').trim()) {
    errors.push('Part I — Please specify the Special Law or International Tax Treaty availed.');
  }
  if (state.otherTaxCredits > 0 && !String(state.otherTaxCreditsSpecify || '').trim() && formId !== '0619-E' && formId !== '0605') {
    errors.push('Part II — Specify description is required when Other Tax Credit/Payment is greater than 0.00.');
  }
  if (['2551Q', '1601-EQ', '1601-FQ', '1600-VT'].includes(formId)) {
    state.atcRows.forEach((row, idx) => {
      if (row.taxableBase > 0 && !row.atcCode) {
        errors.push(`Schedule 1 Row ${idx + 1} — Select an Alphanumeric Tax Code (ATC) for the entered Taxable Amount.`);
      }
    });
  }
  if (totals.totalAmountPayable < -0.004 && ['2551Q', '1601-EQ', '1701', '1701A', '1702RT'].includes(formId) && !state.overpaymentOption) {
    errors.push('Part II — Overpayment detected: please mark one overpayment disposition option (Refund / Tax Credit Certificate / Carry-over).');
  }
  return errors;
}

const escHtml = (s: any) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Open a dedicated print window containing the official recreated BIR form (all pages)
 * styled identically to an Offline eBIRForms printout (see BIR Form 2551Q / 2550Q / 1601-C / 0619-E / 1601-EQ).
 */
export function printRecreatedBirFormPages(
  meta: OfficialBirFormMeta,
  pagesHtml: string[],
  periodLabel: string,
): void {
  const w = window.open('', '_blank', 'width=960,height=820');
  if (!w) return;
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escHtml(meta.windowTitle)} — ${escHtml(periodLabel)}</title>
  <style>
    @page { size: legal portrait; margin: 8mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 12px;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 10px;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .ebir-print-page {
      width: 830px;
      margin: 0 auto 18px auto;
      background: #ffffff;
      border: 1.5px solid #000000;
      page-break-after: always;
    }
    .ebir-print-page:last-child {
      page-break-after: auto;
      margin-bottom: 0;
    }
    .ebir-no-print-bar {
      width: 830px;
      margin: 0 auto 10px auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      font-size: 12px;
    }
    .ebir-no-print-bar button {
      background: #1e3a8a;
      color: #fff;
      border: none;
      border-radius: 4px;
      padding: 6px 14px;
      font-weight: bold;
      cursor: pointer;
    }
    input, select {
      font-family: Arial, Helvetica, sans-serif;
      color: #000000 !important;
      -webkit-text-fill-color: #000000 !important;
      opacity: 1 !important;
    }
    @media print {
      body { padding: 0; }
      .ebir-no-print-bar { display: none !important; }
      .ebir-print-page { width: 100%; margin: 0; }
    }
  </style>
</head>
<body>
  <div class="ebir-no-print-bar">
    <span><strong>${escHtml(meta.windowTitle)}</strong> · Period: ${escHtml(periodLabel)} (${pagesHtml.length} page${pagesHtml.length > 1 ? 's' : ''})</span>
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>
  ${pagesHtml.map(p => `<div class="ebir-print-page">${p}</div>`).join('\n')}
  <script>window.onload = function() { setTimeout(function() { window.print(); }, 180); };</script>
</body>
</html>`;
  w.document.open();
  w.document.write(html);
  w.document.close();
}

export { EW_ATC_CODES };
