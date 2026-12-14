// BIR Form 2307 (Certificate of Creditable Tax Withheld at Source)
// and BIR Form 2316 (Certificate of Compensation Payment / Tax Withheld)
// PDF & Print Generators (Phase 2 BIR Annex B Compliance).
import { jsPDF } from 'jspdf';
import type { BusinessProfile } from '../types';
import { assertPaidExportAllowed, getEntitlements, hasAnnualEntitlement } from './subscription';

function assertAnnual2316Allowed(): boolean {
  if (!assertPaidExportAllowed('BIR Form 2316 annual certificates')) return false;
  const ent = getEntitlements();
  if (hasAnnualEntitlement(ent, 'compliance') || hasAnnualEntitlement(ent, 'team')) return true;
  return assertPaidExportAllowed('BIR Form 2316 annual certificates', { annualModule: 'compliance' });
}

export interface Bir2307IncomeRow {
  incomePayment: string;
  atc: string;
  month1: number;
  month2: number;
  month3: number;
  total: number;
  taxWithheld: number;
}

export interface Bir2307CertificateData {
  periodFrom: string; // YYYY-MM-DD or MM/DD/YYYY
  periodTo: string;
  payeeTin: string;
  payeeName: string;
  payeeAddress: string;
  payeeZipCode?: string;
  payorTin: string;
  payorBranchCode?: string;
  payorName: string;
  payorAddress: string;
  payorZipCode?: string;
  payorVatStatus?: 'vat' | 'non-vat';
  rows: Bir2307IncomeRow[];
  signatoryName?: string;
  signatoryTitle?: string;
}

export interface Bir2316CertificateData {
  taxYear: number;
  periodFrom: string; // MM/DD
  periodTo: string;   // MM/DD
  employeeTin: string;
  employeeName: string;
  employeeRdo?: string;
  employeeAddress?: string;
  employeeZipCode?: string;
  employeeBirthDate?: string;
  employeeContact?: string;
  isMwe?: boolean;
  employerTin: string;
  employerBranchCode?: string;
  employerName: string;
  employerAddress: string;
  employerZipCode?: string;
  // Summary of Compensation & Tax
  grossCompensation: number;
  nonTaxable13thMonth: number;
  nonTaxableDeMinimis: number;
  nonTaxableMandatoryContrib: number; // SSS, PhilHealth, Pag-IBIG EE share & union dues
  nonTaxableOther: number;
  totalNonTaxable: number;
  taxableCompensation: number;
  taxDue: number;
  taxWithheldPresentEmployer: number;
  taxWithheldPreviousEmployer?: number;
  totalTaxWithheld: number;
  signatoryName?: string;
  signatoryTitle?: string;
}

/** Formats any TIN into BIR 14-digit format: XXX-XXX-XXX-XXXXX (5-digit branch code). */
export function formatBirTin5(tinRaw?: string, branchCodeRaw?: string): string {
  const digits = String(tinRaw || '').replace(/\D/g, '');
  if (!digits) return '000-000-000-00000';
  const base9 = digits.slice(0, 9).padEnd(9, '0');
  const branchFromTin = digits.length > 9 ? digits.slice(9, 14) : '';
  const branchDigits = String(branchCodeRaw || branchFromTin || '00000').replace(/\D/g, '').slice(0, 5).padStart(5, '0');
  return `${base9.slice(0, 3)}-${base9.slice(3, 6)}-${base9.slice(6, 9)}-${branchDigits}`;
}

/** Draws a right-aligned PHP amount with a vector peso mark (prevents jsPDF ± glyph issue). */
function drawPesoAmount(doc: jsPDF, value: number, right: number, y: number) {
  const numericValue = Number(value) || 0;
  const amountText = Math.abs(numericValue).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const negative = numericValue < 0;
  const pesoW = doc.getTextWidth('P');
  const amtW = doc.getTextWidth(amountText);
  const minusW = negative ? doc.getTextWidth('-') : 0;
  const gap = 2.5;
  let x = right - minusW - pesoW - gap - amtW;

  if (negative) {
    doc.text('-', x, y);
    x += minusW;
  }
  doc.text('P', x, y);
  const fs = doc.getFontSize();
  const barStart = x + Math.max(0.2, pesoW * 0.05);
  const barEnd = x + pesoW * 0.95;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(Math.max(0.3, fs * 0.045));
  doc.line(barStart, y - fs * 0.40, barEnd, y - fs * 0.40);
  doc.line(barStart, y - fs * 0.20, barEnd, y - fs * 0.20);
  doc.text(amountText, x + pesoW + gap, y);
}

const fmtHtmlPhp = (n: number) =>
  `&#8369;${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const escHtml = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));

export function buildProfileAddress(profile?: BusinessProfile | null): string {
  if (!profile) return '';
  return [
    (profile as any).substreet,
    (profile as any).street,
    (profile as any).barangay,
    (profile as any).district,
    (profile as any).city,
  ].filter(Boolean).join(', ');
}

/** Downloads BIR Form 2307 (Certificate of Creditable Tax Withheld at Source) as A4 PDF. */
export function downloadBir2307Pdf(data: Bir2307CertificateData) {
  if (!assertPaidExportAllowed('BIR Form 2307 PDF certificates')) return;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 32;
  const contentW = pageW - margin * 2;
  let y = 30;

  // Outer frame
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(1.2);
  doc.rect(margin, y, contentW, 780);

  // Header
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentW, 56, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(8);
  doc.text('REPUBLIC OF THE PHILIPPINES  •  DEPARTMENT OF FINANCE  •  BUREAU OF INTERNAL REVENUE', pageW / 2, y + 13, { align: 'center' });
  doc.setFontSize(13);
  doc.text('BIR FORM NO. 2307', margin + 10, y + 32);
  doc.setFontSize(11);
  doc.text('Certificate of Creditable Tax Withheld at Source', pageW / 2 + 25, y + 31, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('(January 2018 ENCS — Computer-Generated Certificate)', pageW / 2 + 25, y + 45, { align: 'center' });
  y += 56;

  // Period Covered
  doc.setLineWidth(0.7);
  doc.rect(margin, y, contentW, 24);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('1  For the Period   From:', margin + 8, y + 15);
  doc.setFont('helvetica', 'normal');
  doc.text(data.periodFrom || '—', margin + 115, y + 15);
  doc.setFont('helvetica', 'bold');
  doc.text('To:', margin + 270, y + 15);
  doc.setFont('helvetica', 'normal');
  doc.text(data.periodTo || '—', margin + 290, y + 15);
  y += 24;

  // Part I - Payee Information
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part I — Payee Information', margin + 8, y + 11);
  y += 16;

  doc.rect(margin, y, contentW, 56);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('2  TIN:', margin + 8, y + 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(formatBirTin5(data.payeeTin), margin + 70, y + 14);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('3  Payee\'s Name:', margin + 8, y + 29);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(data.payeeName || '—', margin + 85, y + 29, { maxWidth: contentW - 95 });

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('4  Registered Address:', margin + 8, y + 44);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`${data.payeeAddress || '—'}${data.payeeZipCode ? ` (${data.payeeZipCode})` : ''}`, margin + 102, y + 44, { maxWidth: contentW - 112 });
  y += 56;

  // Part II - Payor Information
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part II — Payor Information', margin + 8, y + 11);
  y += 16;

  doc.rect(margin, y, contentW, 56);
  const payorTinLabel = data.payorVatStatus === 'non-vat' ? 'NON-VAT REG TIN' : 'VAT REG TIN';
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text(`6  ${payorTinLabel}:`, margin + 8, y + 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(formatBirTin5(data.payorTin, data.payorBranchCode), margin + 102, y + 14);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('7  Payor\'s Name:', margin + 8, y + 29);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(data.payorName || '—', margin + 85, y + 29, { maxWidth: contentW - 95 });

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('8  Registered Address:', margin + 8, y + 44);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`${data.payorAddress || '—'}${data.payorZipCode ? ` (${data.payorZipCode})` : ''}`, margin + 102, y + 44, { maxWidth: contentW - 112 });
  y += 56;

  // Part III - Details of Monthly Income Payments and Taxes Withheld
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part III — Details of Monthly Income Payments and Taxes Withheld', margin + 8, y + 11);
  y += 16;

  const cols = [
    { label: 'Income Payments Subject to EWT', x: margin + 4, w: 158, align: 'left' as const },
    { label: 'ATC', x: margin + 164, w: 46, align: 'left' as const },
    { label: '1st Month', x: margin + 212, w: 62, align: 'right' as const },
    { label: '2nd Month', x: margin + 276, w: 62, align: 'right' as const },
    { label: '3rd Month', x: margin + 340, w: 62, align: 'right' as const },
    { label: 'Total', x: margin + 404, w: 64, align: 'right' as const },
    { label: 'Tax Withheld', x: margin + 470, w: 58, align: 'right' as const },
  ];

  doc.setFillColor(248, 250, 252);
  doc.rect(margin, y, contentW, 20, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7);
  for (const c of cols) {
    if (c.align === 'right') doc.text(c.label, c.x + c.w - 2, y + 13, { align: 'right' });
    else doc.text(c.label, c.x + 2, y + 13);
  }
  y += 20;

  let totM1 = 0, totM2 = 0, totM3 = 0, totAll = 0, totTax = 0;
  const rawRows = data.rows.length ? data.rows : [{ incomePayment: 'No income payments recorded', atc: '—', month1: 0, month2: 0, month3: 0, total: 0, taxWithheld: 0 }];
  // Group by ATC + incomePayment when > 18 rows (matches BIR Form 2307 quarterly ATC grouping)
  const groupedRows = rawRows.length > 18
    ? Array.from(
        rawRows.reduce((acc, r) => {
          const key = `${String(r.atc || '—').toUpperCase()}|${String(r.incomePayment || 'Income Payment').trim()}`;
          const prev = acc.get(key) || { incomePayment: r.incomePayment || 'Income Payment', atc: r.atc || '—', month1: 0, month2: 0, month3: 0, total: 0, taxWithheld: 0 };
          prev.month1 += Number(r.month1 || 0);
          prev.month2 += Number(r.month2 || 0);
          prev.month3 += Number(r.month3 || 0);
          prev.total += Number(r.total || 0);
          prev.taxWithheld += Number(r.taxWithheld || 0);
          acc.set(key, prev);
          return acc;
        }, new Map<string, typeof rawRows[number]>()).values()
      )
    : rawRows;

  const drawTableHeader = () => {
    doc.setFillColor(248, 250, 252);
    doc.rect(margin, y, contentW, 20, 'FD');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7);
    for (const c of cols) {
      if (c.align === 'right') doc.text(c.label, c.x + c.w - 2, y + 13, { align: 'right' });
      else doc.text(c.label, c.x + 2, y + 13);
    }
    y += 20;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  };

  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  const pageMaxY = doc.internal.pageSize.getHeight() - 120;
  for (const r of groupedRows) {
    if (y + 20 > pageMaxY) {
      doc.addPage();
      y = margin;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
      doc.text('BIR Form No. 2307 — Continuation Sheet (Part III Details of Monthly Income Payments and Taxes Withheld)', margin, y + 10);
      y += 18;
      drawTableHeader();
    }
    totM1 += Number(r.month1 || 0);
    totM2 += Number(r.month2 || 0);
    totM3 += Number(r.month3 || 0);
    totAll += Number(r.total || 0);
    totTax += Number(r.taxWithheld || 0);
    doc.rect(margin, y, contentW, 20);
    doc.text(String(r.incomePayment || 'Income Payment').slice(0, 34), cols[0].x + 2, y + 13);
    doc.text(String(r.atc || '—'), cols[1].x + 2, y + 13);
    drawPesoAmount(doc, r.month1, cols[2].x + cols[2].w - 2, y + 13);
    drawPesoAmount(doc, r.month2, cols[3].x + cols[3].w - 2, y + 13);
    drawPesoAmount(doc, r.month3, cols[4].x + cols[4].w - 2, y + 13);
    drawPesoAmount(doc, r.total, cols[5].x + cols[5].w - 2, y + 13);
    drawPesoAmount(doc, r.taxWithheld, cols[6].x + cols[6].w - 2, y + 13);
    y += 20;
  }

  // Total Row
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentW, 22, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('TOTAL', cols[0].x + 2, y + 14);
  drawPesoAmount(doc, totM1, cols[2].x + cols[2].w - 2, y + 14);
  drawPesoAmount(doc, totM2, cols[3].x + cols[3].w - 2, y + 14);
  drawPesoAmount(doc, totM3, cols[4].x + cols[4].w - 2, y + 14);
  drawPesoAmount(doc, totAll, cols[5].x + cols[5].w - 2, y + 14);
  drawPesoAmount(doc, totTax, cols[6].x + cols[6].w - 2, y + 14);
  y += 28;

  // Attestation & Signatures
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  doc.text(
    'We declare, under the penalties of perjury, that this certificate has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct, pursuant to the provisions of the National Internal Revenue Code, as amended, and the regulations issued under authority thereof.',
    margin + 8,
    y + 10,
    { maxWidth: contentW - 16 },
  );
  y += 54;
  doc.line(margin + 36, y, margin + 230, y);
  doc.line(pageW - margin - 230, y, pageW - margin - 36, y);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text(data.signatoryName || 'Payor / Payor\'s Authorized Representative', margin + 133, y + 12, { align: 'center' });
  doc.text('Conformed: Payee / Authorized Representative', pageW - margin - 133, y + 12, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
  doc.text(data.signatoryTitle || 'Signature over Printed Name / Title', margin + 133, y + 23, { align: 'center' });
  doc.text('Signature over Printed Name / Date Signed', pageW - margin - 133, y + 23, { align: 'center' });

  const safePayee = String(data.payeeName || 'payee').replace(/[^a-z0-9-_]+/gi, '-').slice(0, 32);
  doc.save(`BIR-2307-${safePayee}-${data.periodTo || 'cert'}.pdf`);
}

/** Opens browser print preview for BIR Form 2307. */
export function printBir2307Html(data: Bir2307CertificateData) {
  if (!assertPaidExportAllowed('BIR Form 2307 printable certificates')) return;
  const win = window.open('', '_blank', 'width=940,height=780');
  if (!win) throw new Error('Pop-up blocked — allow pop-ups to print BIR Form 2307.');
  const totM1 = data.rows.reduce((s, r) => s + Number(r.month1 || 0), 0);
  const totM2 = data.rows.reduce((s, r) => s + Number(r.month2 || 0), 0);
  const totM3 = data.rows.reduce((s, r) => s + Number(r.month3 || 0), 0);
  const totAll = data.rows.reduce((s, r) => s + Number(r.total || 0), 0);
  const totTax = data.rows.reduce((s, r) => s + Number(r.taxWithheld || 0), 0);
  const payorTinLabel = data.payorVatStatus === 'non-vat' ? 'NON-VAT REG TIN' : 'VAT REG TIN';

  const rowsHtml = data.rows.map(r => `
    <tr>
      <td>${escHtml(r.incomePayment)}</td>
      <td style="text-align:center;font-family:monospace">${escHtml(r.atc)}</td>
      <td class="num">${fmtHtmlPhp(r.month1)}</td>
      <td class="num">${fmtHtmlPhp(r.month2)}</td>
      <td class="num">${fmtHtmlPhp(r.month3)}</td>
      <td class="num">${fmtHtmlPhp(r.total)}</td>
      <td class="num"><strong>${fmtHtmlPhp(r.taxWithheld)}</strong></td>
    </tr>`).join('');

  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>BIR Form 2307 - ${escHtml(data.payeeName)}</title><style>
    body{font:11px Arial,Helvetica,sans-serif;color:#0f172a;margin:20px;background:#fff}
    .box{border:1.5px solid #0f172a}
    .hdr{background:#f1f5f9;padding:10px 14px;border-bottom:1.5px solid #0f172a;text-align:center}
    .hdr h1{margin:4px 0 2px;font-size:16px}
    .sec{background:#e2e8f0;padding:4px 10px;font-weight:bold;border-top:1px solid #0f172a;border-bottom:1px solid #0f172a;font-size:10px;text-transform:uppercase}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 10px}
    table{width:100%;border-collapse:collapse}
    th,td{border:1px solid #94a3b8;padding:6px;font-size:10px}
    th{background:#f8fafc;text-transform:uppercase;font-size:9px}
    .num{text-align:right;font-family:monospace;white-space:nowrap}
    .tot{background:#f1f5f9;font-weight:bold}
    .sigs{display:grid;grid-template-columns:1fr 1fr;gap:40px;padding:28px 24px 14px;text-align:center}
    .sigline{border-top:1px solid #0f172a;padding-top:4px;font-weight:bold}
    @media print{@page{margin:8mm}body{margin:0}}
  </style></head><body><div class="box">
    <div class="hdr">
      <div style="font-size:9px;letter-spacing:.5px">REPUBLIC OF THE PHILIPPINES • DEPARTMENT OF FINANCE • BUREAU OF INTERNAL REVENUE</div>
      <h1>BIR FORM NO. 2307 — Certificate of Creditable Tax Withheld at Source</h1>
      <div style="font-size:9px">Period Covered: <strong>${escHtml(data.periodFrom)}</strong> to <strong>${escHtml(data.periodTo)}</strong></div>
    </div>
    <div class="sec">Part I — Payee Information</div>
    <div class="grid">
      <div><strong>TIN:</strong> ${escHtml(formatBirTin5(data.payeeTin))}</div>
      <div><strong>Payee Name:</strong> ${escHtml(data.payeeName)}</div>
      <div style="grid-column:1/-1"><strong>Registered Address:</strong> ${escHtml(data.payeeAddress)} ${escHtml(data.payeeZipCode || '')}</div>
    </div>
    <div class="sec">Part II — Payor Information</div>
    <div class="grid">
      <div><strong>${payorTinLabel}:</strong> ${escHtml(formatBirTin5(data.payorTin, data.payorBranchCode))}</div>
      <div><strong>Payor Name:</strong> ${escHtml(data.payorName)}</div>
      <div style="grid-column:1/-1"><strong>Registered Address:</strong> ${escHtml(data.payorAddress)} ${escHtml(data.payorZipCode || '')}</div>
    </div>
    <div class="sec">Part III — Details of Monthly Income Payments and Taxes Withheld</div>
    <table>
      <thead><tr><th>Income Payments Subject to EWT</th><th>ATC</th><th class="num">1st Month</th><th class="num">2nd Month</th><th class="num">3rd Month</th><th class="num">Total</th><th class="num">Tax Withheld</th></tr></thead>
      <tbody>${rowsHtml}
        <tr class="tot"><td colspan="2">TOTAL</td><td class="num">${fmtHtmlPhp(totM1)}</td><td class="num">${fmtHtmlPhp(totM2)}</td><td class="num">${fmtHtmlPhp(totM3)}</td><td class="num">${fmtHtmlPhp(totAll)}</td><td class="num">${fmtHtmlPhp(totTax)}</td></tr>
      </tbody>
    </table>
    <p style="padding:8px 10px;font-size:9.5px;margin:0">We declare, under the penalties of perjury, that this certificate has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct, pursuant to the provisions of the National Internal Revenue Code, as amended.</p>
    <div class="sigs">
      <div><div class="sigline">${escHtml(data.signatoryName || 'Payor / Authorized Representative')}</div><div style="font-size:9px">${escHtml(data.signatoryTitle || 'Signature over Printed Name / Title')}</div></div>
      <div><div class="sigline">Conformed: Payee / Authorized Representative</div><div style="font-size:9px">Signature over Printed Name / Date Signed</div></div>
    </div>
  </div><script>window.onload=function(){window.focus();window.print();};</script></body></html>`);
  win.document.close();
}

/** Downloads BIR Form 2316 (Certificate of Compensation Payment / Tax Withheld) as A4 PDF. */
export function downloadBir2316Pdf(data: Bir2316CertificateData) {
  if (!assertAnnual2316Allowed()) return;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 32;
  const contentW = pageW - margin * 2;
  let y = 30;

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(1.2);
  doc.rect(margin, y, contentW, 780);

  // Header
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentW, 56, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(8);
  doc.text('REPUBLIC OF THE PHILIPPINES  •  DEPARTMENT OF FINANCE  •  BUREAU OF INTERNAL REVENUE', pageW / 2, y + 13, { align: 'center' });
  doc.setFontSize(13);
  doc.text('BIR FORM NO. 2316', margin + 10, y + 32);
  doc.setFontSize(10.5);
  doc.text('Certificate of Compensation Payment / Tax Withheld', pageW / 2 + 25, y + 31, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('(For Compensation Payment With or Without Tax Withheld — Sept 2021 ENCS)', pageW / 2 + 25, y + 45, { align: 'center' });
  y += 56;

  // Year & Period
  doc.setLineWidth(0.7);
  doc.rect(margin, y, contentW, 24);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('1  For the Year:', margin + 8, y + 15);
  doc.setFont('helvetica', 'normal');
  doc.text(String(data.taxYear), margin + 78, y + 15);
  doc.setFont('helvetica', 'bold');
  doc.text('2  For the Period   From:', margin + 170, y + 15);
  doc.setFont('helvetica', 'normal');
  doc.text(data.periodFrom || '01/01', margin + 275, y + 15);
  doc.setFont('helvetica', 'bold');
  doc.text('To:', margin + 350, y + 15);
  doc.setFont('helvetica', 'normal');
  doc.text(data.periodTo || '12/31', margin + 370, y + 15);
  y += 24;

  // Part I - Employee Information
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part I — Employee Information', margin + 8, y + 11);
  y += 16;

  doc.rect(margin, y, contentW, 64);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('3  TIN:', margin + 8, y + 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(formatBirTin5(data.employeeTin), margin + 62, y + 14);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('RDO Code:', margin + 320, y + 14);
  doc.setFont('helvetica', 'normal');
  doc.text(data.employeeRdo || '—', margin + 372, y + 14);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('4  Employee\'s Name:', margin + 8, y + 30);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(data.employeeName || '—', margin + 96, y + 30);
  if (data.isMwe) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
    doc.text('[X] Minimum Wage Earner (MWE)', margin + 320, y + 30);
  }

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('6  Registered Address:', margin + 8, y + 46);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`${data.employeeAddress || '—'}${data.employeeZipCode ? ` (${data.employeeZipCode})` : ''}`, margin + 102, y + 46, { maxWidth: contentW - 112 });
  y += 64;

  // Part II - Employer Information (Present)
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part II — Employer Information (Present)', margin + 8, y + 11);
  y += 16;

  doc.rect(margin, y, contentW, 56);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('12 TIN:', margin + 8, y + 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(formatBirTin5(data.employerTin, data.employerBranchCode), margin + 62, y + 14);

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('13 Employer\'s Name:', margin + 8, y + 29);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(data.employerName || '—', margin + 96, y + 29, { maxWidth: contentW - 106 });

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
  doc.text('14 Registered Address:', margin + 8, y + 44);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text(`${data.employerAddress || '—'}${data.employerZipCode ? ` (${data.employerZipCode})` : ''}`, margin + 102, y + 44, { maxWidth: contentW - 112 });
  y += 56;

  // Part IV-A & IV-B Summary
  doc.setFillColor(226, 232, 240);
  doc.rect(margin, y, contentW, 16, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('Part IV-A — Summary of Compensation Income & Tax Withheld', margin + 8, y + 11);
  y += 16;

  const summaryRows: Array<[string, number, boolean?]> = [
    ['19  Gross Compensation Income from Present Employer', data.grossCompensation],
    ['20  Less: Total Non-Taxable / Exempt Compensation Income', data.totalNonTaxable],
    ['      • 13th Month Pay & Other Benefits (up to P90,000 cap)', data.nonTaxable13thMonth],
    ['      • De Minimis Benefits', data.nonTaxableDeMinimis],
    ['      • SSS, GSIS, PHIC, HDMF Contributions & Union Dues (EE Share)', data.nonTaxableMandatoryContrib],
    ['      • Salaries & Other Forms of Compensation (MWE / Exempt)', data.nonTaxableOther],
    ['21  Taxable Compensation Income from Present Employer', data.taxableCompensation, true],
    ['24  Tax Due (TRAIN / RA 10963 Graduated Tax Table)', data.taxDue, true],
    ['25A Amount of Taxes Withheld — Present Employer', data.taxWithheldPresentEmployer],
    ['25B Amount of Taxes Withheld — Previous Employer', data.taxWithheldPreviousEmployer || 0],
    ['26  Total Amount of Taxes Withheld as Adjusted', data.totalTaxWithheld, true],
  ];

  const right = margin + contentW - 10;
  for (const [label, amt, bold] of summaryRows) {
    if (bold) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentW, 22, 'FD');
    } else {
      doc.rect(margin, y, contentW, 20);
    }
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 8.5 : 8);
    doc.text(label, margin + 10, y + (bold ? 14 : 13));
    drawPesoAmount(doc, amt, right, y + (bold ? 14 : 13));
    y += bold ? 22 : 20;
  }

  y += 22;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  doc.text(
    'We declare, under the penalties of perjury, that this certificate has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct, pursuant to the provisions of the National Internal Revenue Code, as amended, and the regulations issued under authority thereof.',
    margin + 8,
    y,
    { maxWidth: contentW - 16 },
  );
  y += 58;
  doc.line(margin + 36, y, margin + 230, y);
  doc.line(pageW - margin - 230, y, pageW - margin - 36, y);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text(data.signatoryName || 'Present Employer / Authorized Agent', margin + 133, y + 12, { align: 'center' });
  doc.text(data.employeeName || 'Employee Signature over Printed Name', pageW - margin - 133, y + 12, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
  doc.text(data.signatoryTitle || 'Signature over Printed Name / Date Signed', margin + 133, y + 23, { align: 'center' });
  doc.text('Conformed (Substituted Filing if Qualified)', pageW - margin - 133, y + 23, { align: 'center' });

  const safeEmp = String(data.employeeName || 'employee').replace(/[^a-z0-9-_]+/gi, '-').slice(0, 32);
  doc.save(`BIR-2316-${safeEmp}-${data.taxYear}.pdf`);
}

/** Opens browser print preview for BIR Form 2316. */
export function printBir2316Html(data: Bir2316CertificateData) {
  if (!assertAnnual2316Allowed()) return;
  const win = window.open('', '_blank', 'width=940,height=780');
  if (!win) throw new Error('Pop-up blocked — allow pop-ups to print BIR Form 2316.');
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>BIR Form 2316 - ${escHtml(data.employeeName)} (${data.taxYear})</title><style>
    body{font:11px Arial,Helvetica,sans-serif;color:#0f172a;margin:20px;background:#fff}
    .box{border:1.5px solid #0f172a}
    .hdr{background:#f1f5f9;padding:10px 14px;border-bottom:1.5px solid #0f172a;text-align:center}
    .hdr h1{margin:4px 0 2px;font-size:15px}
    .sec{background:#e2e8f0;padding:4px 10px;font-weight:bold;border-top:1px solid #0f172a;border-bottom:1px solid #0f172a;font-size:10px;text-transform:uppercase}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 10px}
    table{width:100%;border-collapse:collapse}
    td{border:1px solid #94a3b8;padding:6px 8px;font-size:10.5px}
    .num{text-align:right;font-family:monospace;white-space:nowrap}
    .hl{background:#f8fafc;font-weight:bold}
    .sigs{display:grid;grid-template-columns:1fr 1fr;gap:40px;padding:28px 24px 14px;text-align:center}
    .sigline{border-top:1px solid #0f172a;padding-top:4px;font-weight:bold}
    @media print{@page{margin:8mm}body{margin:0}}
  </style></head><body><div class="box">
    <div class="hdr">
      <div style="font-size:9px">REPUBLIC OF THE PHILIPPINES • DEPARTMENT OF FINANCE • BUREAU OF INTERNAL REVENUE</div>
      <h1>BIR FORM NO. 2316 — Certificate of Compensation Payment / Tax Withheld</h1>
      <div style="font-size:9.5px">Taxable Year: <strong>${data.taxYear}</strong> · Period: <strong>${escHtml(data.periodFrom)}</strong> to <strong>${escHtml(data.periodTo)}</strong></div>
    </div>
    <div class="sec">Part I — Employee Information</div>
    <div class="grid">
      <div><strong>TIN:</strong> ${escHtml(formatBirTin5(data.employeeTin))}</div>
      <div><strong>RDO Code:</strong> ${escHtml(data.employeeRdo || '—')}</div>
      <div><strong>Employee Name:</strong> ${escHtml(data.employeeName)}</div>
      <div><strong>Classification:</strong> ${data.isMwe ? 'Minimum Wage Earner (MWE)' : 'Regular Compensation Earner'}</div>
      <div style="grid-column:1/-1"><strong>Address:</strong> ${escHtml(data.employeeAddress || '—')} ${escHtml(data.employeeZipCode || '')}</div>
    </div>
    <div class="sec">Part II — Present Employer Information</div>
    <div class="grid">
      <div><strong>TIN:</strong> ${escHtml(formatBirTin5(data.employerTin, data.employerBranchCode))}</div>
      <div><strong>Employer Name:</strong> ${escHtml(data.employerName)}</div>
      <div style="grid-column:1/-1"><strong>Registered Address:</strong> ${escHtml(data.employerAddress)} ${escHtml(data.employerZipCode || '')}</div>
    </div>
    <div class="sec">Part IV-A — Summary of Compensation &amp; Taxes Withheld</div>
    <table>
      <tr><td>19 Gross Compensation Income from Present Employer</td><td class="num">${fmtHtmlPhp(data.grossCompensation)}</td></tr>
      <tr><td>20 Less: Total Non-Taxable / Exempt Compensation Income</td><td class="num">${fmtHtmlPhp(data.totalNonTaxable)}</td></tr>
      <tr><td style="padding-left:22px">• 13th Month Pay &amp; Other Benefits</td><td class="num">${fmtHtmlPhp(data.nonTaxable13thMonth)}</td></tr>
      <tr><td style="padding-left:22px">• De Minimis Benefits</td><td class="num">${fmtHtmlPhp(data.nonTaxableDeMinimis)}</td></tr>
      <tr><td style="padding-left:22px">• SSS, PhilHealth, Pag-IBIG EE Share &amp; Union Dues</td><td class="num">${fmtHtmlPhp(data.nonTaxableMandatoryContrib)}</td></tr>
      <tr><td style="padding-left:22px">• Other Exempt Compensation (MWE / Holiday / OT)</td><td class="num">${fmtHtmlPhp(data.nonTaxableOther)}</td></tr>
      <tr class="hl"><td>21 Taxable Compensation Income from Present Employer</td><td class="num">${fmtHtmlPhp(data.taxableCompensation)}</td></tr>
      <tr class="hl"><td>24 Tax Due</td><td class="num">${fmtHtmlPhp(data.taxDue)}</td></tr>
      <tr><td>25A Tax Withheld — Present Employer</td><td class="num">${fmtHtmlPhp(data.taxWithheldPresentEmployer)}</td></tr>
      <tr><td>25B Tax Withheld — Previous Employer</td><td class="num">${fmtHtmlPhp(data.taxWithheldPreviousEmployer || 0)}</td></tr>
      <tr class="hl"><td>26 Total Amount of Taxes Withheld as Adjusted</td><td class="num">${fmtHtmlPhp(data.totalTaxWithheld)}</td></tr>
    </table>
    <p style="padding:8px 10px;font-size:9.5px;margin:0">We declare, under the penalties of perjury, that this certificate has been made in good faith, verified by us, and to the best of our knowledge and belief, is true and correct, pursuant to the provisions of the National Internal Revenue Code, as amended.</p>
    <div class="sigs">
      <div><div class="sigline">${escHtml(data.signatoryName || 'Present Employer / Authorized Agent')}</div><div style="font-size:9px">${escHtml(data.signatoryTitle || 'Signature over Printed Name / Date Signed')}</div></div>
      <div><div class="sigline">${escHtml(data.employeeName)}</div><div style="font-size:9px">Employee Signature over Printed Name / Date Signed</div></div>
    </div>
  </div><script>window.onload=function(){window.focus();window.print();};</script></body></html>`);
  win.document.close();
}
