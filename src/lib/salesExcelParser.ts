import * as XLSX from 'xlsx';
import { getMonthName } from './utils';

export type ParsedSaleVatType = 'VATable' | 'VAT Exempt' | 'Zero-Rated';

export interface ParsedExcelInvoiceRow {
  rowNumber: number;
  sheetName: string;
  date: string; // YYYY-MM-DD (timezone-safe)
  datMonthYear: string; // e.g. "January 2026"
  ref: string; // Invoice No. (or OR No. fallback)
  orNo: string;
  buyerName: string;
  buyerTin: string;
  buyerAddress: string;
  vatType: ParsedSaleVatType;
  amount: number; // Gross cash / invoice amount
  netOfVat: number; // VATable net (or exempt/zero-rated base)
  outputTax: number; // Output VAT
  exemptAmount: number;
  zeroRatedAmount: number;
  vatableAmount: number;
  incomeType: 'Sale of Goods' | 'Service Income';
  desc: string;
  isDuplicateRefInSheet: boolean;
}

export interface ParsedExcelSheet {
  sheetIndex: number;
  sheetName: string;
  bookTitle: string;
  entityName: string;
  tin: string;
  periodLabel: string;
  detectedIncomeType: 'Sale of Goods' | 'Service Income';
  detectedPaymentType: string;
  rows: ParsedExcelInvoiceRow[];
  skippedCancelledCount: number;
  skippedBlankCount: number;
  duplicateRefCount: number;
  totalCash: number;
  totalExempt: number;
  totalVatable: number;
  totalOutputVat: number;
  totalZeroRated: number;
  excelReportedTotalCash: number | null;
  warnings: string[];
}

export interface ParsedSalesWorkbook {
  fileName: string;
  sheets: ParsedExcelSheet[];
  totalInvoices: number;
  totalSkippedCancelled: number;
  totalCash: number;
  totalExempt: number;
  totalVatable: number;
  totalOutputVat: number;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const round2 = (n: number): number => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const pad2 = (n: number): string => String(n).padStart(2, '0');

const formatIsoYmd = (year: number, month: number, day: number): string =>
  `${year}-${pad2(month)}-${pad2(day)}`;

const buildDatMonthYear = (isoDate: string): string => {
  const parts = String(isoDate || '').slice(0, 10).split('-').map(Number);
  if (parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12) {
    return `${getMonthName(parts[1])} ${parts[0]}`;
  }
  const now = new Date();
  return `${getMonthName(now.getMonth() + 1)} ${now.getFullYear()}`;
};

const parseNumericCell = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    let cleaned = value.trim().replace(/[₱$,\s]/g, '');
    if (!cleaned || /^[-–—]+$/.test(cleaned)) return 0;
    const negMatch = cleaned.match(/^\((.+)\)$/);
    if (negMatch) cleaned = `-${negMatch[1]}`;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

const isCancelledToken = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const upper = value.trim().toUpperCase();
  return upper.includes('CANCEL') || upper === 'VOID' || upper === 'VOIDED' || upper === 'SPOILED';
};

/**
 * Timezone-safe date parser for Excel serial numbers, JS Date instances, and date strings.
 * Avoids `new Date("YYYY-MM-DD")` local timezone drift.
 */
const parseExcelDateCell = (value: unknown): string | null => {
  if (value == null || value === '') return null;

  if (typeof value === 'number' && Number.isFinite(value) && value > 20000 && value < 80000) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y > 1900 && parsed.m >= 1 && parsed.m <= 12 && parsed.d >= 1 && parsed.d <= 31) {
      return formatIsoYmd(parsed.y, parsed.m, parsed.d);
    }
  }

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // SheetJS with cellDates: true can produce UTC midnight dates; read UTC components
    // unless local hours suggest timezone offset near midnight.
    const y = value.getUTCFullYear();
    const m = value.getUTCMonth() + 1;
    const d = value.getUTCDate();
    if (y > 1900) return formatIsoYmd(y, m, d);
  }

  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw) return null;

    // YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (isoMatch) {
      const [, y, m, d] = isoMatch.map(Number);
      if (y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31) return formatIsoYmd(y, m, d);
    }

    // MM/DD/YYYY or M/D/YY
    const usMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (usMatch) {
      let [, m, d, y] = usMatch.map(Number);
      if (y < 100) y += 2000;
      if (y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31) return formatIsoYmd(y, m, d);
    }

    // Mon DD, YYYY
    const namedMatch = raw.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
    if (namedMatch) {
      const m = MONTH_MAP[namedMatch[1].toLowerCase()];
      const d = Number(namedMatch[2]);
      const y = Number(namedMatch[3]);
      if (m && y > 1900 && d >= 1 && d <= 31) return formatIsoYmd(y, m, d);
    }

    // DD-Mon-YYYY or DD Mon YY
    const dmyNamedMatch = raw.match(/^(\d{1,2})[\s-]+([A-Za-z]+)[\s-]+(\d{2,4})$/);
    if (dmyNamedMatch) {
      const d = Number(dmyNamedMatch[1]);
      const m = MONTH_MAP[dmyNamedMatch[2].toLowerCase()];
      let y = Number(dmyNamedMatch[3]);
      if (y < 100) y += 2000;
      if (m && y > 1900 && d >= 1 && d <= 31) return formatIsoYmd(y, m, d);
    }
  }

  return null;
};

const inferFallbackDateFromSheet = (periodLabel: string, sheetName: string): string => {
  const combined = `${periodLabel} ${sheetName}`.toLowerCase();
  const yearMatch = combined.match(/\b(20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
  let month = 1;
  for (const [token, mNum] of Object.entries(MONTH_MAP)) {
    const re = new RegExp(`\\b${token}\\b`, 'i');
    if (re.test(combined)) {
      month = mNum;
      break;
    }
  }
  return formatIsoYmd(year, month, 1);
};

interface DetectedColumns {
  headerEndRow: number;
  dateCol: number;
  customerCol: number;
  tinCol: number;
  addressCol: number;
  orNoCol: number;
  invoiceNoCol: number;
  cashCol: number;
  exemptCol: number;
  vatableCol: number;
  outputVatCol: number;
  zeroRatedCol: number;
  isServiceBook: boolean;
}

const detectHeaderColumns = (grid: unknown[][]): DetectedColumns | null => {
  const scanLimit = Math.min(40, grid.length);
  for (let r = 0; r < scanLimit; r++) {
    const row = grid[r] || [];
    const nextRow = grid[r + 1] || [];
    const colCount = Math.max(row.length, nextRow.length, 10);
    const mergedLabels: string[] = [];

    for (let c = 0; c < colCount; c++) {
      const a = String(row[c] ?? '').trim();
      const b = String(nextRow[c] ?? '').trim();
      mergedLabels.push(`${a} ${b}`.trim().toUpperCase());
    }

    const joined = mergedLabels.join(' | ');
    const hasInvoice = joined.includes('INVOICE') || joined.includes('OR. NO') || joined.includes('OR NO');
    const hasAmount = joined.includes('CASH') || joined.includes('VATABLE') || joined.includes('VAT-EXEMPT') || joined.includes('EXEMPT');
    if (!hasInvoice || !hasAmount) continue;

    // Determine whether the header spans 1 or 2 rows (e.g. Row 21 has OR/INVOICE/CASH/VAT and Row 22 has DATE/CUSTOMERS NAME)
    const nextRowText = nextRow.map(v => String(v ?? '').trim().toUpperCase()).join(' ');
    const isTwoRowHeader =
      nextRowText.includes('DATE') ||
      nextRowText.includes('CUSTOMER') ||
      nextRowText.includes('BUYER') ||
      nextRowText.includes('NAME') ||
      nextRowText.includes('NO.');

    const findCol = (patterns: RegExp[], fallback = -1): number => {
      for (const re of patterns) {
        const idx = mergedLabels.findIndex(lbl => re.test(lbl));
        if (idx >= 0) return idx;
      }
      return fallback;
    };

    const dateCol = findCol([/\bDATE\b/], 0);
    const customerCol = findCol([/CUSTOMER/, /BUYER/, /CLIENT/, /NAME/], 1);
    const tinCol = findCol([/\bTIN\b/], -1);
    const addressCol = findCol([/ADDRESS/], -1);
    const orNoCol = findCol([/OR\.?\s*NO/, /OFFICIAL\s*RECEIPT/], 2);
    const invoiceNoCol = findCol([/INVOICE\s*NO/, /\bSI\s*NO/, /\bINV\.?\s*NO/, /\bINVOICE\b/], 3);
    const cashCol = findCol([/\bCASH\b/, /GROSS/, /INVOICE\s*AMOUNT/, /TOTAL\s*AMOUNT/], 4);
    const exemptCol = findCol([/VAT[\s-]*EXEMPT/, /\bEXEMPT\b/], 5);
    const vatableCol = findCol([/\bVATABLE\b/, /TAXABLE/], 6);
    const outputVatCol = findCol([/OUTPUT\s*VAT/, /OUTPUT\s*TAX/, /\bVAT\b(?!.*EXEMPT)(?!ABLE)/], 7);
    const zeroRatedCol = findCol([/ZERO[\s-]*RATED/, /0[\s-]*RATED/], -1);

    const isServiceBook =
      joined.includes('SERVICE') || joined.includes('RECEIPTS');

    return {
      headerEndRow: isTwoRowHeader ? r + 1 : r,
      dateCol,
      customerCol,
      tinCol,
      addressCol,
      orNoCol,
      invoiceNoCol,
      cashCol,
      exemptCol,
      vatableCol,
      outputVatCol,
      zeroRatedCol,
      isServiceBook,
    };
  }
  return null;
};

const normalizeRef = (value: unknown): string => {
  if (value == null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? String(value) : String(value).trim();
  }
  return String(value).trim();
};

const slugifySheet = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'sheet';

export function parseSalesExcelWorkbook(
  buffer: ArrayBuffer,
  fileName: string
): ParsedSalesWorkbook {
  const wb = XLSX.read(buffer, {
    type: 'array',
    cellDates: false,
    cellNF: false,
    cellText: false,
  });

  const sheets: ParsedExcelSheet[] = [];

  wb.SheetNames.forEach((sheetName, sheetIndex) => {
    const ws = wb.Sheets[sheetName];
    if (!ws) return;

    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: true,
      defval: null,
    });

    // Extract book metadata from top rows above table header
    let bookTitle = '';
    let entityName = '';
    let tin = '';
    let periodLabel = '';
    const metaScanRows = Math.min(25, grid.length);
    for (let r = 0; r < metaScanRows; r++) {
      const firstNonEmpty = (grid[r] || []).find(v => v != null && String(v).trim() !== '');
      if (!firstNonEmpty) continue;
      const text = String(firstNonEmpty).trim();
      const upper = text.toUpperCase();
      if (!bookTitle && (upper.includes('SALES JOURNAL') || upper.includes('RECEIPTS JOURNAL') || upper.includes('SALES BOOK') || upper.includes('RECEIPTS BOOK'))) {
        bookTitle = text;
      } else if (!tin && upper.includes('TIN')) {
        tin = text;
      } else if (!periodLabel && (upper.includes('FOR THE MONTH') || upper.includes('FOR THE PERIOD') || /\b(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)\s+20\d{2}\b/i.test(text))) {
        periodLabel = text;
      } else if (bookTitle && !entityName && !upper.includes('OR. NO') && !upper.includes('INVOICE') && !upper.includes('DATE')) {
        entityName = text;
      }
    }

    const cols = detectHeaderColumns(grid);
    const warnings: string[] = [];

    if (!cols) {
      sheets.push({
        sheetIndex,
        sheetName,
        bookTitle,
        entityName,
        tin,
        periodLabel,
        detectedIncomeType: /receipt|clinic|service/i.test(`${bookTitle} ${sheetName}`) ? 'Service Income' : 'Sale of Goods',
        detectedPaymentType: 'Cash',
        rows: [],
        skippedCancelledCount: 0,
        skippedBlankCount: 0,
        duplicateRefCount: 0,
        totalCash: 0,
        totalExempt: 0,
        totalVatable: 0,
        totalOutputVat: 0,
        totalZeroRated: 0,
        excelReportedTotalCash: null,
        warnings: ['Could not detect Invoice / Cash / VAT columns in this sheet.'],
      });
      return;
    }

    const isServiceSheet =
      cols.isServiceBook ||
      /CASH RECEIPTS|SERVICE/i.test(`${bookTitle} ${sheetName}`);
    const detectedIncomeType: 'Sale of Goods' | 'Service Income' = isServiceSheet
      ? 'Service Income'
      : 'Sale of Goods';
    const detectedPaymentType = 'Cash';

    const fallbackDate = inferFallbackDateFromSheet(periodLabel, sheetName);
    let lastDate: string = fallbackDate;

    const rows: ParsedExcelInvoiceRow[] = [];
    let skippedCancelledCount = 0;
    let skippedBlankCount = 0;
    let excelReportedTotalCash: number | null = null;
    const refCounts = new Map<string, number>();

    for (let r = cols.headerEndRow + 1; r < grid.length; r++) {
      const row = grid[r] || [];
      const rawDate = cols.dateCol >= 0 ? row[cols.dateCol] : null;
      const rawCustomer = cols.customerCol >= 0 ? row[cols.customerCol] : null;
      const rawTin = cols.tinCol >= 0 ? row[cols.tinCol] : null;
      const rawAddress = cols.addressCol >= 0 ? row[cols.addressCol] : null;
      const rawOrNo = cols.orNoCol >= 0 ? row[cols.orNoCol] : null;
      const rawInvNo = cols.invoiceNoCol >= 0 ? row[cols.invoiceNoCol] : null;
      const rawCash = cols.cashCol >= 0 ? row[cols.cashCol] : null;
      const rawExempt = cols.exemptCol >= 0 ? row[cols.exemptCol] : null;
      const rawVatable = cols.vatableCol >= 0 ? row[cols.vatableCol] : null;
      const rawOutputVat = cols.outputVatCol >= 0 ? row[cols.outputVatCol] : null;
      const rawZeroRated = cols.zeroRatedCol >= 0 ? row[cols.zeroRatedCol] : null;

      const dateStrUpper = String(rawDate ?? '').trim().toUpperCase();
      const custStrUpper = String(rawCustomer ?? '').trim().toUpperCase();

      // Stop at section subtotal / grand total row so trailing blank template blocks aren't read
      if (
        dateStrUpper.startsWith('TOTAL') ||
        dateStrUpper.includes('TOTAL SALES') ||
        dateStrUpper.includes('GRAND TOTAL') ||
        custStrUpper.startsWith('TOTAL ') ||
        custStrUpper === 'TOTAL'
      ) {
        const reported = parseNumericCell(rawCash);
        if (reported > 0 || excelReportedTotalCash === null) {
          excelReportedTotalCash = round2(reported);
        }
        break;
      }

      // Skip repeated headers or explicit SKIP markers
      if (dateStrUpper === 'DATE' || dateStrUpper === 'SKIP' || custStrUpper === 'CUSTOMERS NAME') {
        continue;
      }

      // Carry forward date when present on this row
      const parsedDate = parseExcelDateCell(rawDate);
      if (parsedDate) {
        lastDate = parsedDate;
      }

      const invNo = normalizeRef(rawInvNo);
      const orNo = normalizeRef(rawOrNo);
      const ref = invNo || orNo;

      // Skip rows with no invoice/OR number
      if (!ref) {
        if (rawCustomer != null || rawCash != null) skippedBlankCount++;
        continue;
      }

      // Skip cancelled / voided / spoiled invoices
      if (
        isCancelledToken(rawCustomer) ||
        isCancelledToken(rawCash) ||
        isCancelledToken(rawExempt) ||
        isCancelledToken(rawVatable)
      ) {
        skippedCancelledCount++;
        continue;
      }

      const cashVal = round2(parseNumericCell(rawCash));
      const exemptVal = round2(parseNumericCell(rawExempt));
      const vatableVal = round2(parseNumericCell(rawVatable));
      const outputVatVal = round2(parseNumericCell(rawOutputVat));
      const zeroRatedVal = round2(parseNumericCell(rawZeroRated));

      // Skip completely empty / zero-value invoice rows
      if (cashVal === 0 && exemptVal === 0 && vatableVal === 0 && outputVatVal === 0 && zeroRatedVal === 0) {
        skippedBlankCount++;
        continue;
      }

      // Determine VAT classification & balanced net/VAT figures
      let vatType: ParsedSaleVatType = 'VAT Exempt';
      let amount = cashVal;
      let netOfVat = 0;
      let outputTax = 0;
      let exemptAmount = 0;
      let zeroRatedAmount = 0;

      if (vatableVal > 0 || outputVatVal > 0) {
        vatType = 'VATable';
        outputTax = outputVatVal > 0 ? outputVatVal : round2(vatableVal * 0.12);
        amount = cashVal > 0 ? cashVal : round2(exemptVal + vatableVal + outputTax + zeroRatedVal);
        // Keep amount === round2(netOfVat + outputTax) so GL debit === credit to ₱0.00
        netOfVat = round2(amount - outputTax);
        exemptAmount = exemptVal > 0 ? exemptVal : 0;
        zeroRatedAmount = zeroRatedVal > 0 ? zeroRatedVal : 0;
      } else if (zeroRatedVal > 0 && exemptVal === 0) {
        vatType = 'Zero-Rated';
        amount = cashVal > 0 ? cashVal : zeroRatedVal;
        netOfVat = amount;
        outputTax = 0;
        exemptAmount = 0;
        zeroRatedAmount = amount;
      } else {
        vatType = 'VAT Exempt';
        amount = cashVal > 0 ? cashVal : exemptVal;
        netOfVat = amount;
        outputTax = 0;
        exemptAmount = amount;
        zeroRatedAmount = 0;
      }

      const buyerName = String(rawCustomer ?? '').trim() || 'CASH CUSTOMER';
      const buyerTin = String(rawTin ?? '').trim();
      const buyerAddress = String(rawAddress ?? '').trim();
      const refKey = ref.toLowerCase();
      refCounts.set(refKey, (refCounts.get(refKey) || 0) + 1);

      rows.push({
        rowNumber: r + 1,
        sheetName,
        date: lastDate,
        datMonthYear: buildDatMonthYear(lastDate),
        ref,
        orNo,
        buyerName,
        buyerTin,
        buyerAddress,
        vatType,
        amount,
        netOfVat,
        outputTax,
        exemptAmount,
        zeroRatedAmount,
        vatableAmount: vatableVal,
        incomeType: detectedIncomeType,
        desc: `Imported from ${sheetName} (Row ${r + 1})`,
        isDuplicateRefInSheet: false,
      });
    }

    // Mark intra-sheet duplicate invoice numbers for developer visibility
    let duplicateRefCount = 0;
    for (const item of rows) {
      if ((refCounts.get(item.ref.toLowerCase()) || 0) > 1) {
        item.isDuplicateRefInSheet = true;
        duplicateRefCount++;
      }
    }

    const totalCash = round2(rows.reduce((s, x) => s + x.amount, 0));
    const totalExempt = round2(rows.reduce((s, x) => s + x.exemptAmount, 0));
    const totalVatable = round2(rows.reduce((s, x) => s + (x.vatType === 'VATable' ? Math.max(0, round2(x.netOfVat - x.exemptAmount - x.zeroRatedAmount)) : 0), 0));
    const totalOutputVat = round2(rows.reduce((s, x) => s + x.outputTax, 0));
    const totalZeroRated = round2(rows.reduce((s, x) => s + x.zeroRatedAmount, 0));

    if (excelReportedTotalCash !== null && Math.abs(totalCash - excelReportedTotalCash) >= 0.05) {
      warnings.push(
        `Parsed total (₱${totalCash.toLocaleString('en-PH', { minimumFractionDigits: 2 })}) differs from sheet subtotal row (₱${excelReportedTotalCash.toLocaleString('en-PH', { minimumFractionDigits: 2 })}) — check if the sheet's Excel SUM range missed trailing rows.`
      );
    }
    if (duplicateRefCount > 0) {
      warnings.push(`${duplicateRefCount} row(s) share a repeated Invoice # inside this sheet.`);
    }

    sheets.push({
      sheetIndex,
      sheetName,
      bookTitle,
      entityName,
      tin,
      periodLabel,
      detectedIncomeType,
      detectedPaymentType,
      rows,
      skippedCancelledCount,
      skippedBlankCount,
      duplicateRefCount,
      totalCash,
      totalExempt,
      totalVatable,
      totalOutputVat,
      totalZeroRated,
      excelReportedTotalCash,
      warnings,
    });
  });

  return {
    fileName,
    sheets,
    totalInvoices: sheets.reduce((s, sh) => s + sh.rows.length, 0),
    totalSkippedCancelled: sheets.reduce((s, sh) => s + sh.skippedCancelledCount, 0),
    totalCash: round2(sheets.reduce((s, sh) => s + sh.totalCash, 0)),
    totalExempt: round2(sheets.reduce((s, sh) => s + sh.totalExempt, 0)),
    totalVatable: round2(sheets.reduce((s, sh) => s + sh.totalVatable, 0)),
    totalOutputVat: round2(sheets.reduce((s, sh) => s + sh.totalOutputVat, 0)),
  };
}

/**
 * Converts a parsed sheet's invoice rows into CAPOTBOOKS `sales` records ready for `saveSalesBatch`.
 */
export function buildSalePayloadsForSheet(
  sheet: ParsedExcelSheet,
  options: {
    clientId: string;
    paymentType: string;
    incomeTypeOverride?: string;
    resolveRowIncomeType?: (row: ParsedExcelInvoiceRow) => string | undefined;
    existingRefsLower?: Set<string>;
    skipExistingRefs?: boolean;
  }
): { payloads: any[]; skippedExisting: number } {
  const slug = slugifySheet(sheet.sheetName);
  const clientSlug = String(options.clientId || 'client').replace(/[^a-zA-Z0-9]/g, '').slice(-8) || 'c';
  const payloads: any[] = [];
  const seenInSheet = new Set<string>();
  let skippedExisting = 0;

  for (const row of sheet.rows) {
    const refLower = row.ref.trim().toLowerCase();
    if (options.skipExistingRefs && (options.existingRefsLower?.has(refLower) || seenInSheet.has(refLower))) {
      skippedExisting++;
      continue;
    }
    seenInSheet.add(refLower);

    const safeRef = row.ref.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'inv';
    const id = `xls_${clientSlug}_${slug}_r${row.rowNumber}_${safeRef}`;

    payloads.push({
      id,
      datMonthYear: row.datMonthYear,
      date: row.date,
      ref: row.ref,
      paymentType: options.paymentType || sheet.detectedPaymentType || 'Cash',
      buyerTin: row.buyerTin,
      buyerName: row.buyerName,
      buyerAddress: row.buyerAddress,
      vatType: row.vatType,
      amount: row.amount,
      netOfVat: row.netOfVat,
      outputTax: row.outputTax,
      incomeType: options.resolveRowIncomeType?.(row) || options.incomeTypeOverride || row.incomeType,
      desc: row.desc,
      exemptAmount: row.exemptAmount,
      zeroRatedAmount: row.zeroRatedAmount,
      withholdingOption: 'w/o',
      atcCode: null,
      whtRate: null,
      whtAmount: 0,
      attachment: null,
    });
  }

  return { payloads, skippedExisting };
}
