// birInventoryCompliance.ts — Philippine BIR Annual Inventory List & Schedules
// Compliance Engine pursuant to RMC No. 57-2015 as amended by RMC No. 8-2023.
//
// Supports all official BIR annexes & documents:
//   - Annex A: Retail / Manufacturing (Merchandise, Raw Materials, WIP, Finished Goods)
//   - Annex B & B-1: Real Estate (Saleable Units & Cost Per Project + Trade A/R Recon)
//   - Annex C: Construction (Outstanding Receivables & Realized Gross Profit / % Completion)
//   - Annex D: Verbatim Notarized Sworn Declaration (DVD-R or USB Flash Drive per RMC 8-2023)
//   - Supporting Submission Docs: RDO Transmittal Letter + Printable DVD-R / USB Label
//   - Multi-Client Firm Batch Packet & Firm-Wide Monitoring Register (.xlsx)

import * as XLSX from 'xlsx';
import { supabase } from './supabase';
import type { Client } from '../types';

export type BirInventoryIndustry = 'retail_manufacturing' | 'real_estate' | 'construction' | 'exempt_service';
export type InventoryLocationCode = 'O' | 'CH' | 'P' | 'CO';
export type InventoryCostingMethod = 'FIFO' | 'Weighted Average' | 'Standard Costing' | 'Specific Identification';
export type SubmissionMediaType = 'USB Flash Drive' | 'DVD-R';
export type ComplianceFilingStatus = 'not_started' | 'in_progress' | 'ready' | 'filed';

/** Annex A — Retail / Manufacturing Inventory Row */
export interface AnnexARow {
  id: string;
  productCode: string;
  itemDescription: string;
  locationAddress: string;
  locationCode: InventoryLocationCode; // O, CH, P, CO (BIR Note 1b)
  locationRemarks: string;             // Consignor / Related Party / Consignee name
  valuationMethod: InventoryCostingMethod; // BIR Note 2
  unitPrice: number;
  quantityInStock: number;
  unitOfMeasurement: string;           // pcs, kg, grams, liters, boxes
  totalWeightOrVolume: string;
}

/** Annex B — Real Estate Inventory of Saleable Units & Cost Per Project */
export interface AnnexBRow {
  id: string;
  projectName: string;           // A
  projectedRevenue: number;      // B
  actualCostPrior: number;       // C
  actualCostCurrent: number;     // D  (E = C + D)
  estCostToComplete: number;     // F  (G = E + F)
  realizedProfitPrior: number;   // H  (I = (T / B) * (B - G), T from Annex B-1)
  unitsAvailable: number;        // J
  unitsSoldPrior: number;        // K
  unitsSoldCurrent: number;      // L  (M = J - (K + L))
  manualCollectionsT?: number;   // Optional override if B-1 not matched by project name
}

/** Annex B-1 — Real Estate Trade A/R Reconciliation Per Project */
export interface AnnexB1Row {
  id: string;
  projectName: string;        // A
  // A/R Beginning
  arBegDeferred: number;      // B
  arBegInstPrincipal: number; // C1
  arBegInstInterest: number;  // C2
  arBegVat: number;           // D
  arBegZeroRated: number;     // E
  arBegExempt: number;        // F  (G = B+C1+C2+D+E+F)
  // Sales During the Year
  salesCash: number;          // H
  salesDeferred: number;      // I
  salesInstPrincipal: number; // J1
  salesInstInterest: number;  // J2
  salesZeroRated: number;     // K
  salesExempt: number;        // L  (M = H+I+J1+J2+K+L)
  // Collections During the Year
  collCash: number;           // N
  collDeferred: number;       // O
  collInstPrincipal: number;  // P1
  collInstInterest: number;   // P2
  collVat: number;            // Q
  collZeroRated: number;      // R
  collExempt: number;         // S  (T = N+O+P1+P2+Q+R+S)
  // A/R Ending
  arEndDeferred: number;      // U
  arEndInstPrincipal: number; // V1
  arEndInstInterest: number;  // V2
  arEndVat: number;           // W
  arEndZeroRated: number;     // X
  arEndExempt: number;        // Y  (Z = U+V1+V2+W+X+Y)
}

/** Annex C — Construction Industry Receivables & % of Completion Per Project */
export interface AnnexCRow {
  id: string;
  projectName: string;          // A
  clientName: string;           // B
  contractPrice: number;        // C
  arBegNetVat: number;          // D
  arBegVat: number;             // E
  billingsCurrent: number;      // F
  collectionsCurrent: number;   // G
  arEndNetVat: number;          // H
  arEndVat: number;             // I
  totalEstProjectCost: number;  // J  (K = C - J)
  costIncurredToDate: number;   // L  (M = max(0, J - L))
  realizedProfitPrior: number;  // N  (O = ((L/J)*K) - N; P = (L/J)*100%)
}

export interface AnnexDSignatory {
  authorizedRepName: string;
  nationality: string;
  position: string;
  tin: string;
  province: string;
  cityMunicipality: string;
  residenceCertNo: string;
  residenceCertPlace: string;
  residenceCertDate: string;
  submissionDate: string;
  mediaType: SubmissionMediaType;
}

export interface BirInventoryComplianceWorkbook {
  clientId: string;
  taxYear: number;
  industry: BirInventoryIndustry;
  fiscalYearEnd: string; // e.g., "December 31, 2026"
  filingStatus: ComplianceFilingStatus;
  filedDate?: string;
  birReceiptRef?: string;
  // RMC 8-2023 Working Capital Asset-Rich Balance Sheet Check (>= 50% threshold)
  totalAssets: number;
  workingCapitalAssets: number; // A/R + Inventory
  annexA: AnnexARow[];
  annexB: AnnexBRow[];
  annexB1: AnnexB1Row[];
  annexC: AnnexCRow[];
  signatory: AnnexDSignatory;
  updatedAt?: string;
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const digitsOnly = (s: string | undefined) => String(s || '').replace(/\D/g, '');
const esc = (s: string | undefined) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtNum = (n: number) =>
  r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPeso = (n: number) => `₱${fmtNum(n)}`;

export function formatTinDashed(tin: string | undefined, branch?: string): string {
  const d = digitsOnly(tin).padEnd(9, '0').slice(0, 9);
  const b = (digitsOnly(branch) || '0000').padStart(4, '0').slice(0, 4);
  return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6, 9)}-${b}`;
}

export function detectDefaultIndustry(client: Partial<Client> | null | undefined): BirInventoryIndustry {
  const ind = String(client?.industry || '').toLowerCase();
  const sub = String(client?.businessSubType || '').toLowerCase();
  if (ind.includes('real-estate') || ind.includes('real_estate') || ind.includes('property')) return 'real_estate';
  if (ind.includes('construct') || ind.includes('contractor')) return 'construction';
  if (ind === 'general-services' || sub === 'gpp' || sub === 'professional') return 'exempt_service';
  return 'retail_manufacturing';
}

export function applicableSchedulesLabel(industry: BirInventoryIndustry): string {
  switch (industry) {
    case 'retail_manufacturing':
      return 'Annex "A" (Merchandise / Raw Materials / Goods in Process / Finished Goods Inventory)';
    case 'real_estate':
      return 'Annexes "B" and "B-1" (Real Estate Saleable Units & Trade A/R Reconciliation)';
    case 'construction':
      return 'Annex "C" (Construction Outstanding Receivables & Realized Gross Profit)';
    case 'exempt_service':
      return 'Not Applicable (Service / Non-Inventory Taxpayer)';
  }
}

export function createEmptyBirInventoryWorkbook(
  clientId: string,
  taxYear: number,
  client?: Partial<Client> | null,
): BirInventoryComplianceWorkbook {
  return {
    clientId,
    taxYear,
    industry: detectDefaultIndustry(client),
    fiscalYearEnd: `December 31, ${taxYear}`,
    filingStatus: 'not_started',
    totalAssets: 0,
    workingCapitalAssets: 0,
    annexA: [],
    annexB: [],
    annexB1: [],
    annexC: [],
    signatory: {
      authorizedRepName: client?.proprietor || '',
      nationality: 'Filipino',
      position: 'President / Authorized Representative',
      tin: '',
      province: 'Metro Manila',
      cityMunicipality: client?.city || '',
      residenceCertNo: '',
      residenceCertPlace: client?.city || '',
      residenceCertDate: '',
      submissionDate: `${taxYear + 1}-01-30`,
      mediaType: 'USB Flash Drive',
    },
  };
}

// ============================================================================
// ANNEX COMPUTATIONS (EXACT BIR RMC 57-2015 / RMC 8-2023 FORMULAS)
// ============================================================================

export function computeAnnexARowCost(row: AnnexARow): number {
  return r2((Number(row.unitPrice) || 0) * (Number(row.quantityInStock) || 0));
}

export function computeAnnexB1Totals(row: AnnexB1Row) {
  const arBegBal = r2(row.arBegDeferred + row.arBegInstPrincipal + row.arBegInstInterest + row.arBegVat + row.arBegZeroRated + row.arBegExempt);
  const totalSales = r2(row.salesCash + row.salesDeferred + row.salesInstPrincipal + row.salesInstInterest + row.salesZeroRated + row.salesExempt);
  const totalCollections = r2(row.collCash + row.collDeferred + row.collInstPrincipal + row.collInstInterest + row.collVat + row.collZeroRated + row.collExempt);
  const arEndBal = r2(row.arEndDeferred + row.arEndInstPrincipal + row.arEndInstInterest + row.arEndVat + row.arEndZeroRated + row.arEndExempt);
  return { arBegBal, totalSales, totalCollections, arEndBal };
}

export function computeAnnexBRow(row: AnnexBRow, b1List: AnnexB1Row[]) {
  const totalCostIncurredE = r2(row.actualCostPrior + row.actualCostCurrent);
  const totalEstCostG = r2(totalCostIncurredE + row.estCostToComplete);
  const matchedB1 = b1List.find(
    (x) => x.projectName.trim().toLowerCase() === row.projectName.trim().toLowerCase() && row.projectName.trim() !== '',
  );
  const collectionsT = matchedB1 ? computeAnnexB1Totals(matchedB1).totalCollections : r2(row.manualCollectionsT || 0);
  // Official BIR Annex B formula: I = (T / B) * (B - G)
  const realizedProfitCurrentI =
    row.projectedRevenue > 0 ? r2((collectionsT / row.projectedRevenue) * (row.projectedRevenue - totalEstCostG)) : 0;
  const unsoldUnitsM = Math.max(0, r2(row.unitsAvailable - (row.unitsSoldPrior + row.unitsSoldCurrent)));
  return {
    totalCostIncurredE,
    totalEstCostG,
    collectionsT,
    realizedProfitCurrentI,
    unsoldUnitsM,
  };
}

export function computeAnnexCRow(row: AnnexCRow) {
  const estProfitK = r2(row.contractPrice - row.totalEstProjectCost);
  const estCostToCompleteM = r2(Math.max(0, row.totalEstProjectCost - row.costIncurredToDate));
  // Official BIR Annex C formulas: P = (L / J) * 100%, O = ((L / J) * K) - N
  const pctCompletionP = row.totalEstProjectCost > 0 ? r2((row.costIncurredToDate / row.totalEstProjectCost) * 100) : 0;
  const realizedProfitCurrentO =
    row.totalEstProjectCost > 0
      ? r2((row.costIncurredToDate / row.totalEstProjectCost) * estProfitK - row.realizedProfitPrior)
      : 0;
  return {
    estProfitK,
    estCostToCompleteM,
    pctCompletionP,
    realizedProfitCurrentO,
  };
}

export function summarizeBirInventoryWorkbook(wb: BirInventoryComplianceWorkbook) {
  const annexATotalCost = r2(wb.annexA.reduce((s, r) => s + computeAnnexARowCost(r), 0));
  const annexATotalQty = r2(wb.annexA.reduce((s, r) => s + (Number(r.quantityInStock) || 0), 0));
  const annexBTotalEstCost = r2(wb.annexB.reduce((s, r) => s + computeAnnexBRow(r, wb.annexB1).totalEstCostG, 0));
  const annexBTotalUnsold = r2(wb.annexB.reduce((s, r) => s + computeAnnexBRow(r, wb.annexB1).unsoldUnitsM, 0));
  const annexB1TotalArEnd = r2(wb.annexB1.reduce((s, r) => s + computeAnnexB1Totals(r).arEndBal, 0));
  const annexCTotalContract = r2(wb.annexC.reduce((s, r) => s + (Number(r.contractPrice) || 0), 0));
  const annexCTotalArEnd = r2(wb.annexC.reduce((s, r) => s + (Number(r.arEndNetVat) || 0) + (Number(r.arEndVat) || 0), 0));

  const rowCount =
    wb.industry === 'retail_manufacturing'
      ? wb.annexA.length
      : wb.industry === 'real_estate'
      ? wb.annexB.length + wb.annexB1.length
      : wb.industry === 'construction'
      ? wb.annexC.length
      : 0;

  const primaryValue =
    wb.industry === 'retail_manufacturing'
      ? annexATotalCost
      : wb.industry === 'real_estate'
      ? annexBTotalEstCost
      : wb.industry === 'construction'
      ? annexCTotalContract
      : 0;

  const workingCapitalRatio = wb.totalAssets > 0 ? r2((wb.workingCapitalAssets / wb.totalAssets) * 100) : 0;
  const requiresSubmissionByRatio = workingCapitalRatio >= 50;

  return {
    rowCount,
    primaryValue,
    annexATotalCost,
    annexATotalQty,
    annexBTotalEstCost,
    annexBTotalUnsold,
    annexB1TotalArEnd,
    annexCTotalContract,
    annexCTotalArEnd,
    workingCapitalRatio,
    requiresSubmissionByRatio,
  };
}

// ============================================================================
// 1-CLICK SYNC FROM CAPOTBOOKS INVENTORY_ITEMS (FOR BUSINESS & FIRM EDITIONS)
// ============================================================================

export async function fetchCapotInventoryAsAnnexA(
  clientId: string,
  defaultAddress: string,
): Promise<{ rows: AnnexARow[]; error?: string }> {
  try {
    const { data, error } = await supabase
      .from('inventory_items')
      .select('id, code, sku, name, description, unit, unit_cost, cost, quantity, qty_on_hand, stock, valuation_method, location')
      .eq('client_id', clientId);

    if (error) return { rows: [], error: error.message };
    const rows: AnnexARow[] = (data || []).map((item: any, idx: number) => ({
      id: `sync_${item.id || idx}_${Date.now()}`,
      productCode: String(item.code || item.sku || `SKU-${idx + 1}`),
      itemDescription: String(item.name || item.description || 'Unnamed Item'),
      locationAddress: String(item.location || defaultAddress || 'Head Office'),
      locationCode: 'O',
      locationRemarks: '',
      valuationMethod:
        String(item.valuation_method || '').toLowerCase().includes('fifo')
          ? 'FIFO'
          : String(item.valuation_method || '').toLowerCase().includes('standard')
          ? 'Standard Costing'
          : 'Weighted Average',
      unitPrice: Number(item.unit_cost ?? item.cost ?? 0) || 0,
      quantityInStock: Number(item.qty_on_hand ?? item.quantity ?? item.stock ?? 0) || 0,
      unitOfMeasurement: String(item.unit || 'pcs'),
      totalWeightOrVolume: '',
    }));
    return { rows };
  } catch (err: any) {
    return { rows: [], error: err?.message || 'Unable to load inventory items' };
  }
}

// ============================================================================
// EXCEL IMPORTER (ANNEX A TEMPLATE OR GENERIC INVENTORY LIST)
// ============================================================================

export function importAnnexAFromExcel(arrayBuffer: ArrayBuffer, defaultAddress: string): AnnexARow[] {
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
  const parsed: AnnexARow[] = [];

  const toNum = (v: any) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v || '').replace(/[,₱\s]/g, ''));
    return Number.isFinite(n) ? r2(n) : 0;
  };

  let headerIdx = -1;
  let colCode = 0, colDesc = 1, colAddr = 2, colLocCode = 3, colRem = 4, colMethod = 5, colPrice = 6, colQty = 7, colUom = 8, colWeight = 9;

  for (let r = 0; r < Math.min(20, rows.length); r++) {
    const upper = (rows[r] || []).map((c) => String(c ?? '').toUpperCase().trim());
    if (upper.some((c) => c.includes('ITEM DESCRIPTION') || c.includes('PRODUCT') || c.includes('SKU'))) {
      headerIdx = r;
      upper.forEach((h, c) => {
        if (h.includes('PRODUCT') || h.includes('SKU') || h === 'CODE') colCode = c;
        else if (h.includes('DESCRIPTION') || h.includes('ITEM NAME')) colDesc = c;
        else if (h.includes('ADDRESS') || h.includes('LOCATION')) colAddr = c;
        else if (h === 'LOC CODE' || h.includes('OWNERSHIP')) colLocCode = c;
        else if (h.includes('REMARKS')) colRem = c;
        else if (h.includes('VALUATION') || h.includes('METHOD')) colMethod = c;
        else if (h.includes('UNIT PRICE') || h.includes('UNIT COST')) colPrice = c;
        else if (h.includes('QUANTITY') || h.includes('QTY')) colQty = c;
        else if (h.includes('UNIT OF') || h === 'UOM') colUom = c;
        else if (h.includes('WEIGHT') || h.includes('VOLUME')) colWeight = c;
      });
      break;
    }
  }

  const startRow = headerIdx >= 0 ? headerIdx + 1 : 1;
  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r] || [];
    const desc = String(row[colDesc] ?? '').trim();
    const code = String(row[colCode] ?? '').trim();
    if (!desc && !code) continue;
    if (/^(note\s*1|note\s*2|total|grand total|use the following)/i.test(code) || /^(total|grand total)/i.test(desc)) break;

    const rawLoc = String(row[colLocCode] ?? 'O').trim().toUpperCase();
    const locCode: InventoryLocationCode = (['O', 'CH', 'P', 'CO'] as InventoryLocationCode[]).includes(rawLoc as InventoryLocationCode)
      ? (rawLoc as InventoryLocationCode)
      : 'O';

    const rawMethod = String(row[colMethod] ?? '').toLowerCase();
    const method: InventoryCostingMethod = rawMethod.includes('fifo')
      ? 'FIFO'
      : rawMethod.includes('standard')
      ? 'Standard Costing'
      : rawMethod.includes('specific')
      ? 'Specific Identification'
      : 'Weighted Average';

    parsed.push({
      id: `imp_${Date.now()}_${r}`,
      productCode: code || `ITEM-${parsed.length + 1}`,
      itemDescription: desc || code,
      locationAddress: String(row[colAddr] ?? '').trim() || defaultAddress || 'Head Office',
      locationCode: locCode,
      locationRemarks: String(row[colRem] ?? '').trim(),
      valuationMethod: method,
      unitPrice: toNum(row[colPrice]),
      quantityInStock: toNum(row[colQty]),
      unitOfMeasurement: String(row[colUom] ?? '').trim() || 'pcs',
      totalWeightOrVolume: String(row[colWeight] ?? '').trim(),
    });
  }
  return parsed;
}

// ============================================================================
// OFFICIAL BIR RMC 8-2023 EXCEL EXPORTER (EXACT ANNEX A, B, B-1, C FORMATS)
// ============================================================================

export function exportBirInventoryExcel(
  wbData: BirInventoryComplianceWorkbook,
  client: Partial<Client> | null | undefined,
): void {
  const wb = XLSX.utils.book_new();
  const companyName = (client?.registeredName || client?.name || 'NAME OF COMPANY').toUpperCase();
  const tinStr = formatTinDashed(client?.tin, client?.branchCode);
  const asOfLine = `As of ${wbData.fiscalYearEnd || `December 31, ${wbData.taxYear}`}`;

  if (wbData.industry === 'retail_manufacturing' || wbData.annexA.length > 0) {
    const aoa: any[][] = [
      ['For Retail / Manufacturing Industry', '', '', '', '', '', '', '', '', '', 'ANNEX A'],
      [],
      [companyName],
      [`TIN: ${tinStr} | RDO: ${client?.rdoCode || '—'}`],
      ['MERCHANDISE / RAW MATERIALS / GOODS IN PROCESS / FINISHED GOODS INVENTORY'],
      [asOfLine],
      [],
      [
        'PRODUCT / INVENTORY CODE',
        'ITEM DESCRIPTION',
        'LOCATION — ADDRESS (Note 1)',
        'LOCATION — CODE (O/CH/P/CO)',
        'LOCATION — REMARKS',
        'INVENTORY VALUATION METHOD (Note 2)',
        'UNIT PRICE',
        'QUANTITY IN STOCKS',
        'UNIT OF MEASUREMENT (In weight or volume)',
        'TOTAL WEIGHT / VOLUME',
        'TOTAL COST',
      ],
    ];
    let grandTotal = 0;
    wbData.annexA.forEach((row) => {
      const cost = computeAnnexARowCost(row);
      grandTotal += cost;
      aoa.push([
        row.productCode,
        row.itemDescription,
        row.locationAddress,
        row.locationCode,
        row.locationRemarks,
        row.valuationMethod,
        r2(row.unitPrice),
        r2(row.quantityInStock),
        row.unitOfMeasurement,
        row.totalWeightOrVolume,
        cost,
      ]);
    });
    aoa.push(['', 'TOTAL INVENTORY COST', '', '', '', '', '', '', '', '', r2(grandTotal)]);
    aoa.push([]);
    aoa.push(['Note 1(a): Include all goods whether taxpayer has title thereto or not, provided situated at Head Office, Branch, or Facilities, plus goods out on consignment.']);
    aoa.push(['Note 1(b) Codes: O = Goods owned by taxpayer | CH = Goods on consignment held by taxpayer | P = Parked goods / related parties | CO = Goods out on consignment held by other entity.']);
    aoa.push(['Note 2: Costing Method applied (FIFO, Weighted Average, Standard Costing, Specific Identification).']);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'ANNEX A');
  }

  if (wbData.industry === 'real_estate' || wbData.annexB.length > 0 || wbData.annexB1.length > 0) {
    const bAoa: any[][] = [
      ['For Real Estate Industry', '', '', '', '', '', '', '', '', '', '', '', 'ANNEX B'],
      [],
      [companyName],
      [`TIN: ${tinStr} | RDO: ${client?.rdoCode || '—'}`],
      ['Inventory of Saleable Units with Corresponding Cost Per Project'],
      [asOfLine],
      [],
      [
        'PROJECT (A)',
        'TOTAL PROJECTED / ESTIMATED REVENUE (B)',
        'ACTUAL COST INCURRED - PRIOR YEAR(S) (C)',
        'ACTUAL COST INCURRED - CURRENT YEAR (D)',
        'TOTAL COST INCURRED TO DATE E=(C+D)',
        'ESTIMATED COST TO COMPLETE (F)',
        'TOTAL ESTIMATED PROJECT COST G=(E+F)',
        'REALIZED GROSS PROFIT - PRIOR YEAR(S) (H)',
        'REALIZED GROSS PROFIT - CURRENT YEAR I=(T/B)*(B-G)',
        'SALEABLE UNITS AVAILABLE FOR SALE (J)',
        'UNITS SOLD PRIOR YEAR(S) (K)',
        'UNITS SOLD CURRENT YEAR (L)',
        'UNSOLD AT YEAR END M=J-(K+L)',
      ],
    ];
    wbData.annexB.forEach((row) => {
      const c = computeAnnexBRow(row, wbData.annexB1);
      bAoa.push([
        row.projectName,
        r2(row.projectedRevenue),
        r2(row.actualCostPrior),
        r2(row.actualCostCurrent),
        c.totalCostIncurredE,
        r2(row.estCostToComplete),
        c.totalEstCostG,
        r2(row.realizedProfitPrior),
        c.realizedProfitCurrentI,
        r2(row.unitsAvailable),
        r2(row.unitsSoldPrior),
        r2(row.unitsSoldCurrent),
        c.unsoldUnitsM,
      ]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(bAoa), 'ANNEX B');

    const b1Aoa: any[][] = [
      ['For Real Estate Industry', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'ANNEX B-1'],
      [],
      [companyName],
      ['Schedule of Inventory of Saleable Units Per Project with the Corresponding Trade Accounts Receivable Reconciliation'],
      [asOfLine],
      [],
      [
        'PROJECT (A)',
        'A/R BEG: Deferred Cash Net (B)', 'A/R BEG: Inst Principal (C1)', 'A/R BEG: Inst Interest (C2)', 'A/R BEG: VAT (D)', 'A/R BEG: Zero Rated (E)', 'A/R BEG: Exempt (F)', 'A/R BEG: Balance (G)',
        'SALES: Cash (H)', 'SALES: Deferred Cash (I)', 'SALES: Inst Principal (J1)', 'SALES: Inst Interest (J2)', 'SALES: Zero Rated (K)', 'SALES: Exempt (L)', 'SALES: Total Sales (M)',
        'COLL: Cash (N)', 'COLL: Deferred Cash (O)', 'COLL: Inst Principal (P1)', 'COLL: Inst Interest (P2)', 'COLL: VAT (Q)', 'COLL: Zero Rated (R)', 'COLL: Exempt (S)', 'COLL: Total Collection (T)',
        'A/R END: Deferred Cash Net (U)', 'A/R END: Inst Principal (V1)', 'A/R END: Inst Interest (V2)', 'A/R END: VAT (W)', 'A/R END: Zero Rated (X)', 'A/R END: Exempt (Y)', 'A/R END: Balance (Z)',
      ],
    ];
    wbData.annexB1.forEach((row) => {
      const t = computeAnnexB1Totals(row);
      b1Aoa.push([
        row.projectName,
        r2(row.arBegDeferred), r2(row.arBegInstPrincipal), r2(row.arBegInstInterest), r2(row.arBegVat), r2(row.arBegZeroRated), r2(row.arBegExempt), t.arBegBal,
        r2(row.salesCash), r2(row.salesDeferred), r2(row.salesInstPrincipal), r2(row.salesInstInterest), r2(row.salesZeroRated), r2(row.salesExempt), t.totalSales,
        r2(row.collCash), r2(row.collDeferred), r2(row.collInstPrincipal), r2(row.collInstInterest), r2(row.collVat), r2(row.collZeroRated), r2(row.collExempt), t.totalCollections,
        r2(row.arEndDeferred), r2(row.arEndInstPrincipal), r2(row.arEndInstInterest), r2(row.arEndVat), r2(row.arEndZeroRated), r2(row.arEndExempt), t.arEndBal,
      ]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(b1Aoa), 'ANNEX B-1');
  }

  if (wbData.industry === 'construction' || wbData.annexC.length > 0) {
    const cAoa: any[][] = [
      ['For Construction Industry', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'ANNEX C'],
      [],
      [companyName],
      [`TIN: ${tinStr} | RDO: ${client?.rdoCode || '—'}`],
      ['Schedule of Outstanding Receivables - Beginning and Ending and Realized Gross Profit Per Project'],
      [asOfLine],
      [],
      [
        'PROJECT (A)',
        'CLIENT (B)',
        'CONTRACT PRICE (C)',
        'A/R BEG NET OF VAT (D)',
        'A/R BEG VAT (E)',
        'BILLINGS DURING THE YEAR (F)',
        'COLLECTIONS DURING THE YEAR (G)',
        'A/R END NET OF VAT (H)',
        'A/R END VAT (I)',
        'TOTAL ESTIMATED PROJECT COST (J)',
        'ESTIMATED PROFIT K=(C-J)',
        'COST INCURRED TO DATE (L)',
        'ESTIMATED COST TO COMPLETE (M)',
        'REALIZED PROFIT PRIOR YEAR(S) (N)',
        'REALIZED PROFIT CURRENT YEAR O=((L/J)*K)-N',
        '% OF COMPLETION P=(L/J)*100%',
      ],
    ];
    wbData.annexC.forEach((row) => {
      const c = computeAnnexCRow(row);
      cAoa.push([
        row.projectName,
        row.clientName,
        r2(row.contractPrice),
        r2(row.arBegNetVat),
        r2(row.arBegVat),
        r2(row.billingsCurrent),
        r2(row.collectionsCurrent),
        r2(row.arEndNetVat),
        r2(row.arEndVat),
        r2(row.totalEstProjectCost),
        c.estProfitK,
        r2(row.costIncurredToDate),
        c.estCostToCompleteM,
        r2(row.realizedProfitPrior),
        c.realizedProfitCurrentO,
        `${c.pctCompletionP}%`,
      ]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cAoa), 'ANNEX C');
  }

  if (wb.SheetNames.length === 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['No applicable BIR inventory schedules encoded.']]), 'Summary');
  }

  const safeClient = companyName.replace(/[^A-Z0-9]+/g, '_').slice(0, 32) || 'TAXPAYER';
  XLSX.writeFile(wb, `BIR_RMC8-2023_Inventory_${safeClient}_${wbData.taxYear}.xlsx`);
}

/** Accounting Firm Multi-Client Master Compliance Monitoring Register (.xlsx) */
export function exportFirmMasterComplianceRegister(
  items: { client: Client; workbook: BirInventoryComplianceWorkbook }[],
  taxYear: number,
): void {
  const wb = XLSX.utils.book_new();
  const rows = items.map(({ client, workbook }, idx) => {
    const s = summarizeBirInventoryWorkbook(workbook);
    return {
      '#': idx + 1,
      'Client Name': client.registeredName || client.name,
      'TIN': formatTinDashed(client.tin, client.branchCode),
      'RDO': client.rdoCode || '—',
      'Prescribed Annex': applicableSchedulesLabel(workbook.industry),
      'Filing Status': workbook.filingStatus.replace('_', ' ').toUpperCase(),
      'Storage Media': workbook.signatory.mediaType,
      'Working Capital %': `${s.workingCapitalRatio}%`,
      'Encoded Rows': s.rowCount,
      'Total Inventory / Contract Value': s.primaryValue,
      'Authorized Signatory': workbook.signatory.authorizedRepName || '—',
      'Target / Filed Date': workbook.filedDate || workbook.signatory.submissionDate || `${taxYear + 1}-01-30`,
      'BIR Receipt / Stamp Ref': workbook.birReceiptRef || '',
    };
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), `RMC 8-2023 Master ${taxYear}`);
  XLSX.writeFile(wb, `Firm_BIR_Inventory_Compliance_Master_${taxYear}.xlsx`);
}

// ============================================================================
// PRINTABLE COMPLIANCE PACKET: ANNEX D (VERBATIM RMC 8-2023), RDO TRANSMITTAL,
// AND DVD-R / USB FLASH DRIVE PHYSICAL LABEL
// ============================================================================

const PACKET_STYLES = `
  <style>
    @page { size: A4 portrait; margin: 16mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Times New Roman', Times, serif; color: #0f172a; font-size: 11.5pt; line-height: 1.5; margin: 0; }
    .page { page-break-after: always; }
    .page:last-child { page-break-after: auto; }
    .annex-tag { text-align: right; font-weight: bold; font-size: 11pt; margin-bottom: 6px; }
    .title { text-align: center; font-weight: bold; font-size: 13pt; letter-spacing: 0.5px; margin: 0 0 18px 0; text-transform: uppercase; }
    .venue { margin-bottom: 16px; font-size: 11pt; }
    .p { text-align: justify; margin: 0 0 12px 0; }
    ul.bullets { margin: 10px 0 16px 22px; padding: 0; }
    ul.bullets li { margin-bottom: 10px; text-align: justify; }
    .bold { font-weight: bold; }
    .ul { text-decoration: underline; font-weight: bold; }
    .sig-block { margin-top: 30px; display: flex; justify-content: flex-end; }
    .sig-inner { width: 55%; text-align: center; }
    .sig-line { border-top: 1px solid #0f172a; padding-top: 4px; font-size: 10.5pt; }
    .jurat { margin-top: 24px; text-align: justify; font-size: 11pt; }
    .notary { text-align: right; margin-top: 28px; font-weight: bold; }
    .doc-nums { margin-top: 14px; font-size: 10.5pt; line-height: 1.4; }
    .sans { font-family: Arial, Helvetica, sans-serif; }
    .label-card { border: 2px dashed #334155; border-radius: 10px; padding: 18px 22px; margin-top: 18px; background: #f8fafc; }
    .label-hdr { font-size: 11pt; font-weight: 800; text-transform: uppercase; border-bottom: 2px solid #0f172a; padding-bottom: 6px; margin-bottom: 10px; display: flex; justify-content: space-between; }
    .kv { width: 100%; border-collapse: collapse; font-size: 10pt; }
    .kv td { padding: 4px 6px; border-bottom: 1px solid #cbd5e1; }
    .kv td:first-child { width: 36%; font-weight: 700; color: #334155; }
  </style>
`;

function annexDBodyHtml(wb: BirInventoryComplianceWorkbook, client: Partial<Client> | null | undefined): string {
  const sig = wb.signatory;
  const company = client?.registeredName || client?.name || '____________________________';
  const addr = [client?.street, client?.barangay, client?.city, client?.address].filter(Boolean).join(', ') || '__________________________________________';
  const media = sig.mediaType || 'USB Flash Drive';
  const schedules = applicableSchedulesLabel(wb.industry);

  return `
    <div class="page">
      <div class="annex-tag">ANNEX D</div>
      <div class="title">SWORN DECLARATION</div>

      <div class="venue">
        REPUBLIC OF THE PHILIPPINES<br/>
        PROVINCE OF <span class="ul">${esc(sig.province || '________________________')}</span><br/>
        CITY/MUNICIPALITY OF <span class="ul">${esc(sig.cityMunicipality || '________________________')}</span>
      </div>

      <p class="p">
        I, <span class="ul">${esc(sig.authorizedRepName || '(Name of Authorized Representative)')}</span>,
        <span class="ul">${esc(sig.nationality || 'Filipino')}</span>, of legal age designated as
        <span class="ul">${esc(sig.position || '(Position)')}</span> of
        <span class="ul">${esc(company)}</span>, with business address located at
        <span class="ul">${esc(addr)}</span> do hereby certify the following:
      </p>

      <ul class="bullets">
        <li>
          That in compliance with Section 13 of Revenue Regulations No. V-1, otherwise known as the Bookkeeping Regulations, submitted herewith is the <strong>${esc(media)}</strong> containing the summary list(s) / schedule(s) of inventory (<em>stocks-in-trade, materials, supplies and other goods, etc.</em>) and/or other schedules <span class="ul">${esc(schedules)}</span> as of taxable year ending <span class="ul">${esc(wb.fiscalYearEnd || `December 31, ${wb.taxYear}`)}</span>.
        </li>
        <li>
          That the contents of the <strong>${esc(media)}</strong> being submitted herewith conform to the prescribed format as required by the Bureau of Internal Revenue under <strong>Revenue Memorandum Circular No. 57-2015, as amended by RMC No. 8-2023</strong>.
        </li>
        <li>
          That the summary list(s)/ schedule(s) of inventory and/or other schedules has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct pursuant to the provisions of the NIRC, as amended, and the rules and regulations and other revenue issuances issued under authority thereof.
        </li>
      </ul>

      <p class="p bold" style="margin-top:16px;">
        I HEREBY DECLARE UNDER THE PENALTIES OF PERJURY THAT THE FOREGOING ATTESTATIONS ARE TRUE AND CORRECT.
      </p>

      <div class="sig-block">
        <div class="sig-inner">
          <div class="bold" style="margin-bottom:4px;">${esc(sig.authorizedRepName || '')}&nbsp;</div>
          <div class="sig-line">
            Name and Signature of Authorized Representative<br/>
            TIN: <span class="bold">${sig.tin ? formatTinDashed(sig.tin) : '___________________________'}</span>
          </div>
        </div>
      </div>

      <div class="jurat">
        SUBSCRIBED and sworn to before me, in the City/Municipality of <span class="ul">${esc(sig.cityMunicipality || '______________')}</span>,
        this _____ day of ____________, ${wb.taxYear + 1} by <span class="ul">${esc(sig.authorizedRepName || '________________________')}</span>
        with Residence Certificate / Competent ID No. <span class="ul">${esc(sig.residenceCertNo || '__________________')}</span>
        issued at <span class="ul">${esc(sig.residenceCertPlace || '________________')}</span>,
        on <span class="ul">${esc(sig.residenceCertDate || '______________')}</span>.
      </div>

      <div class="notary">Notary Public</div>
      <div class="doc-nums">
        Doc. No. ______<br/>
        Page No. ______<br/>
        Book No. ______<br/>
        Series of ${wb.taxYear + 1}
      </div>
    </div>`;
}

function transmittalAndLabelBodyHtml(wb: BirInventoryComplianceWorkbook, client: Partial<Client> | null | undefined): string {
  const sig = wb.signatory;
  const company = client?.registeredName || client?.name || 'TAXPAYER';
  const tin = formatTinDashed(client?.tin, client?.branchCode);
  const summary = summarizeBirInventoryWorkbook(wb);

  return `
    <div class="page sans" style="font-size:10.5pt;">
      <div style="text-align:center; font-weight:800; font-size:13pt; margin-bottom:4px;">
        BIR INVENTORY LIST TRANSMITTAL LETTER &amp; MEDIA LABEL
      </div>
      <div style="text-align:center; color:#475569; font-size:9.5pt; margin-bottom:16px;">
        Pursuant to Revenue Memorandum Circular No. 57-2015, as amended by RMC No. 8-2023
      </div>

      <p><strong>Date:</strong> ${esc(sig.submissionDate || `${wb.taxYear + 1}-01-30`)}</p>
      <p>
        <strong>THE REVENUE DISTRICT OFFICER</strong><br/>
        Bureau of Internal Revenue — Revenue District Office No. <strong>${esc(client?.rdoCode || '___')}</strong><br/>
        Philippines
      </p>
      <p>
        <strong>Subject:</strong> Submission of Annual Inventory List &amp; Prescribed Schedules (Taxable Year Ending ${esc(wb.fiscalYearEnd)}) — <strong>${esc(company)}</strong> (TIN: ${tin})
      </p>
      <p style="text-align:justify;">
        Dear Sir / Madam: In compliance with Section 13 of Revenue Regulations No. V-1 and RMC No. 57-2015, as amended by RMC No. 8-2023, we respectfully submit herewith our properly labelled <strong>${esc(sig.mediaType)}</strong> containing the soft copy of our prescribed Inventory Schedule(s) (<strong>${esc(applicableSchedulesLabel(wb.industry))}</strong>) together with the duly notarized <strong>Sworn Declaration (Annex "D")</strong>.
      </p>

      <table class="kv" style="margin:12px 0;">
        <tr><td>Taxpayer / Registered Name</td><td><strong>${esc(company)}</strong></td></tr>
        <tr><td>TIN &amp; Branch Code</td><td>${tin}</td></tr>
        <tr><td>RDO Code</td><td>RDO ${esc(client?.rdoCode || '—')}</td></tr>
        <tr><td>Prescribed Schedule(s)</td><td>${esc(applicableSchedulesLabel(wb.industry))}</td></tr>
        <tr><td>Total Items / Projects Encoded</td><td>${summary.rowCount}</td></tr>
        <tr><td>Total Inventory / Contract Value</td><td><strong>${fmtPeso(summary.primaryValue)}</strong></td></tr>
      </table>

      <div style="margin-top:26px; display:flex; justify-content:space-between; gap:24px;">
        <div style="width:46%; text-align:center;">
          <div style="border-bottom:1px solid #0f172a; font-weight:700; padding-bottom:2px;">${esc(sig.authorizedRepName || '_______________________')}</div>
          <div style="font-size:9pt; color:#475569;">${esc(sig.position || 'Authorized Representative')}</div>
        </div>
        <div style="width:46%; text-align:center;">
          <div style="border-bottom:1px solid #0f172a; padding-bottom:2px;">&nbsp;</div>
          <div style="font-size:9pt; color:#475569;">Received by BIR RDO (Signature, Date &amp; Stamp)</div>
        </div>
      </div>

      <!-- Cut-out Physical Media Label for DVD-R or USB Flash Drive -->
      <div class="label-card">
        <div class="label-hdr">
          <span>OFFICIAL BIR ${esc(sig.mediaType.toUpperCase())} LABEL (RMC 8-2023)</span>
          <span>TY ${wb.taxYear}</span>
        </div>
        <table class="kv">
          <tr><td>TAXPAYER NAME</td><td><strong>${esc(company)}</strong></td></tr>
          <tr><td>TIN / RDO</td><td><strong>${tin}</strong> · RDO ${esc(client?.rdoCode || '—')}</td></tr>
          <tr><td>TAXABLE YEAR ENDED</td><td>${esc(wb.fiscalYearEnd)}</td></tr>
          <tr><td>CONTENTS / ANNEXES</td><td>${esc(applicableSchedulesLabel(wb.industry))}</td></tr>
          <tr><td>TOTAL VALUE / ITEMS</td><td>${fmtPeso(summary.primaryValue)} (${summary.rowCount} records)</td></tr>
        </table>
      </div>
    </div>`;
}

export function buildSingleClientInventoryPacketHtml(
  wb: BirInventoryComplianceWorkbook,
  client: Partial<Client> | null | undefined,
): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BIR Inventory Compliance Packet (${wb.taxYear})</title>${PACKET_STYLES}</head><body>${annexDBodyHtml(wb, client)}${transmittalAndLabelBodyHtml(wb, client)}</body></html>`;
}

export function buildMultiClientInventoryBatchPacketHtml(
  items: { client: Client; workbook: BirInventoryComplianceWorkbook }[],
  taxYear: number,
): string {
  const body = items.map(({ client, workbook }) => annexDBodyHtml(workbook, client) + transmittalAndLabelBodyHtml(workbook, client)).join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Multi-Client BIR Inventory Compliance Batch Packet (${taxYear})</title>${PACKET_STYLES}</head><body>${body}</body></html>`;
}

// ============================================================================
// PERSISTENCE (Supabase `client_bir_inventory_compliance` + localStorage)
// ============================================================================

const localKey = (clientId: string, taxYear: number) => `capot.bir_inv_compliance.${clientId}.${taxYear}`;

export async function loadBirInventoryWorkbook(
  clientId: string,
  taxYear: number,
  client?: Partial<Client> | null,
): Promise<{ workbook: BirInventoryComplianceWorkbook; source: 'supabase' | 'local' }> {
  let localFallback: BirInventoryComplianceWorkbook | null = null;
  try {
    const raw = localStorage.getItem(localKey(clientId, taxYear));
    if (raw) localFallback = JSON.parse(raw) as BirInventoryComplianceWorkbook;
  } catch { /* ignore */ }

  try {
    const { data, error } = await supabase
      .from('client_bir_inventory_compliance')
      .select('payload, updated_at')
      .eq('client_id', clientId)
      .eq('tax_year', taxYear)
      .maybeSingle();

    if (!error && data?.payload && typeof data.payload === 'object') {
      const merged: BirInventoryComplianceWorkbook = {
        ...createEmptyBirInventoryWorkbook(clientId, taxYear, client),
        ...(data.payload as Partial<BirInventoryComplianceWorkbook>),
        clientId,
        taxYear,
        updatedAt: data.updated_at,
      };
      try { localStorage.setItem(localKey(clientId, taxYear), JSON.stringify(merged)); } catch { /* ignore */ }
      return { workbook: merged, source: 'supabase' };
    }
  } catch { /* table optional — fallback to localStorage */ }

  return {
    workbook: localFallback || createEmptyBirInventoryWorkbook(clientId, taxYear, client),
    source: 'local',
  };
}

export async function saveBirInventoryWorkbook(
  workbook: BirInventoryComplianceWorkbook,
  userId?: string | null,
): Promise<{ savedTo: 'supabase' | 'local'; error?: string }> {
  const stamped: BirInventoryComplianceWorkbook = {
    ...workbook,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(localKey(workbook.clientId, workbook.taxYear), JSON.stringify(stamped));
  } catch { /* ignore */ }

  try {
    const { error } = await supabase
      .from('client_bir_inventory_compliance')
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
