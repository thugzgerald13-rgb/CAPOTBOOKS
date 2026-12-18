// Invoice PDF export + PH payment-link builder (Run 007 / T007).
// Parity: QuickBooks "Send invoice / download PDF / pay now" — we generate a
// branded PDF and a copyable payment message (GCash/Maya/bank) since no live
// payment gateway is connected yet.
import { jsPDF } from 'jspdf';
import type { BillingInvoice, BusinessProfile, DebitCreditMemo } from '../types';
import { formatBirTin5 } from './birCertificatePdf';

const money = (n: number) => `₱${Math.abs(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Draws the Philippine peso sign as vector strokes so jsPDF's built-in
 * Helvetica/Times fonts cannot substitute the unsupported ₱ glyph with ±.
 * The rendered mark is a P with two crossbars, followed by the formatted value.
 */
function drawPesoAmount(doc: jsPDF, value: number, right: number, y: number) {
  const numericValue = Number(value) || 0;
  const amountText = Math.abs(numericValue).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const negative = numericValue < 0;
  const pesoLetterWidth = doc.getTextWidth('P');
  const amountWidth = doc.getTextWidth(amountText);
  const minusWidth = negative ? doc.getTextWidth('-') : 0;
  const gap = 3;
  let x = right - minusWidth - pesoLetterWidth - gap - amountWidth;

  if (negative) {
    doc.text('-', x, y);
    x += minusWidth;
  }

  const pesoX = x;
  doc.text('P', pesoX, y);
  const fontSize = doc.getFontSize();
  const barStart = pesoX + Math.max(0.2, pesoLetterWidth * 0.05);
  const barEnd = pesoX + pesoLetterWidth * 0.95;
  doc.setDrawColor(51, 65, 85);
  doc.setLineWidth(Math.max(0.35, fontSize * 0.045));
  doc.line(barStart, y - fontSize * 0.40, barEnd, y - fontSize * 0.40);
  doc.line(barStart, y - fontSize * 0.20, barEnd, y - fontSize * 0.20);
  doc.text(amountText, pesoX + pesoLetterWidth + gap, y);
}

function profileField(profile: BusinessProfile | undefined, key: string): string {
  if (!profile) return '';
  return String((profile as Record<string, any>)[key] ?? '').trim();
}

/** Formats BIR Annex B / EOPT compliant seller TIN line with 5-digit branch code:
 *  VAT REG TIN: XXX-XXX-XXX-00000 or NON-VAT REG TIN: XXX-XXX-XXX-00000.
 */
export function formatBirTinHeader(profile?: BusinessProfile, vatTypeOverride?: string): string {
  const rawTin = profileField(profile, 'tin');
  if (!rawTin) return '';
  const branch = profileField(profile, 'branchCode') || '00000';
  const formatted = formatBirTin5(rawTin, branch);
  const regType = String(profileField(profile, 'vatRegistrationType') || '').toLowerCase();
  const isNonVat =
    regType.includes('non-vat') ||
    regType.includes('nonvat') ||
    regType === 'percentage' ||
    regType === 'exempt' ||
    (!regType && /non-vat|nonvat|exempt/i.test(String(vatTypeOverride || '')));
  return `${isNonVat ? 'NON-VAT REG TIN' : 'VAT REG TIN'}: ${formatted}`;
}

/** Branded A4 invoice PDF. Triggers a browser download. */
export function downloadInvoicePdf(inv: BillingInvoice, profile?: BusinessProfile) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  let y = 60;

  // Header band
  doc.setFillColor(99, 102, 241); // indigo-500
  doc.rect(0, 0, pageW, 90, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(22); doc.setFont('helvetica', 'bold');
  doc.text(profileField(profile, 'tradeName') || 'CAPOT Books', margin, 40);
  doc.setFontSize(9); doc.setFont('helvetica', 'normal');
  const tinHeader = formatBirTinHeader(profile, inv.vatType);
  if (tinHeader) doc.text(tinHeader, margin, 56);
  doc.setFontSize(17); doc.setFont('helvetica', 'bold');
  doc.text(`BILL NO.: ${inv.invoiceNo}`, pageW - margin, 52, { align: 'right' });
  doc.setFontSize(10); doc.setFont('helvetica', 'normal');
  doc.text(`Date: ${inv.date}    Due: ${inv.dueDate}`, pageW - margin, 72, { align: 'right' });

  y = 130;
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10); doc.setFont('helvetica', 'bold');
  doc.text('BILL TO', margin, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
  y += 16;
  doc.text(inv.customerName, margin, y); y += 14;
  doc.text(`TIN: ${inv.customerTin}`, margin, y); y += 14;
  doc.text(inv.customerAddress, margin, y, { maxWidth: pageW - margin * 2 }); y += 24;

  // Line items table
  const tableX = margin, tableW = pageW - margin * 2;
  doc.setFillColor(241, 245, 249);
  doc.rect(tableX, y, tableW, 22, 'F');
  doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.setTextColor(71, 85, 105);
  doc.text('DESCRIPTION', tableX + 10, y + 14);
  doc.text('AMOUNT', tableX + tableW - 10, y + 14, { align: 'right' });
  y += 22;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 41, 59);
  doc.text(inv.description || 'Services rendered', tableX + 10, y + 16);
  drawPesoAmount(doc, inv.amount, tableX + tableW - 10, y + 16);
  y += 30;
  doc.setDrawColor(226, 232, 240); doc.line(tableX, y, tableX + tableW, y); y += 16;

  // Totals
  const right = tableX + tableW - 10;
  doc.setFontSize(10);
  doc.text(`Subtotal (${inv.vatType})`, right - 140, y, { align: 'right' });
  drawPesoAmount(doc, inv.netOfVat ?? inv.amount, right, y); y += 16;
  if (inv.vatType === 'VATable') {
    doc.text('Output VAT (12%)', right - 140, y, { align: 'right' });
    drawPesoAmount(doc, inv.outputTax ?? 0, right, y); y += 16;
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
  doc.setFillColor(238, 242, 255); doc.rect(tableX, y - 10, tableW, 26, 'F');
  doc.setTextColor(79, 70, 229);
  doc.text('TOTAL DUE', right - 140, y + 7, { align: 'right' });
  drawPesoAmount(doc, inv.amount, right, y + 7);
  y += 40;

  // Statutory BIR Tax-Status Notice (Sec. 113 NIRC / RR No. 7-2024 EOPT Act)
  if (inv.vatType && inv.vatType !== 'VATable') {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(180, 83, 9);
    const notice = inv.vatType === 'Zero-Rated'
      ? 'ZERO-RATED SALE'
      : 'VAT-EXEMPT / NON-VAT — THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX';
    doc.text(notice, margin, y); y += 16;
  }

  // Payment instructions (only print channels actually configured in Business Profile)
  const gcashNum = profileField(profile, 'gcashNumber');
  const mayaNum = profileField(profile, 'mayaNumber');
  const bankInfo = profileField(profile, 'bankDetails');
  if (gcashNum || mayaNum || bankInfo) {
    doc.setTextColor(71, 85, 105); doc.setFontSize(9); doc.setFont('helvetica', 'bold');
    doc.text('PAYMENT INSTRUCTIONS', margin, y); y += 14;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(`Reference: ${inv.invoiceNo}`, margin, y); y += 12;
    if (gcashNum) { doc.text(`GCash: ${gcashNum}`, margin, y); y += 12; }
    if (mayaNum) { doc.text(`Maya: ${mayaNum}`, margin, y); y += 12; }
    if (bankInfo) { doc.text(`Bank transfer: ${bankInfo}`, margin, y); y += 12; }
    y += 6;
  }

  // BIR ATP / PTU / CAS Acknowledgement Certificate disclosure (RR No. 7-2024)
  const permitNo = profileField(profile, 'casPermitNo') || profileField(profile, 'birPermitNo') || profileField(profile, 'atpNumber');
  const permitDate = profileField(profile, 'birPermitDate');
  const serialRange = profileField(profile, 'serialRange');
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(100, 116, 139);
  if (permitNo) {
    const permitMeta = [
      `BIR Permit / AC / ATP No.: ${permitNo}`,
      permitDate ? `Date Issued: ${permitDate}` : '',
      serialRange ? `Approved Serial Range: ${serialRange}` : '',
    ].filter(Boolean).join('   |   ');
    doc.text(permitMeta, margin, y, { maxWidth: pageW - margin * 2 });
  } else {
    doc.text(
      'System-generated billing statement — not a BIR-registered Sales/Service Invoice without an active BIR ATP, PTU, or CAS Acknowledgement Certificate.',
      margin,
      y,
      { maxWidth: pageW - margin * 2 },
    );
  }

  doc.save(`bill-${String(inv.invoiceNo || inv.id).replace(/[^a-z0-9-_]+/gi, '-')}.pdf`);
}

/** Copyable payment message (what "payment link" copies to clipboard / email body). */
export function buildPaymentMessage(inv: BillingInvoice, profile?: BusinessProfile): string {
  const biz = profileField(profile, 'tradeName') || 'our business';
  const gcashNum = profileField(profile, 'gcashNumber');
  const mayaNum = profileField(profile, 'mayaNumber');
  const bankInfo = profileField(profile, 'bankDetails');
  const paymentChannels = [
    gcashNum ? `- GCash: ${gcashNum}` : '',
    mayaNum ? `- Maya: ${mayaNum}` : '',
    bankInfo ? `- Bank: ${bankInfo}` : '',
  ].filter(Boolean);
  const lines = [
    `Payment for Invoice ${inv.invoiceNo}`,
    `Amount due: ${money(inv.amount)}`,
    `Due date: ${inv.dueDate}`,
    ...(paymentChannels.length ? ['', 'Pay via:', ...paymentChannels] : []),
    `Reference: ${inv.invoiceNo} — ${inv.customerName}`,
    ``,
    `Thank you — ${biz}`,
  ];
  return lines.join('\n');
}

/** Copy payment message to clipboard. Returns true on success. */
export async function copyPaymentMessage(inv: BillingInvoice, profile?: BusinessProfile): Promise<boolean> {
  const text = buildPaymentMessage(inv, profile);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback: textarea + execCommand
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); return true; } catch { return false; }
    finally { ta.remove(); }
  }
}

/** Open the user's mail client with a pre-filled payment reminder. */
export function openPaymentReminderEmail(inv: BillingInvoice, profile?: BusinessProfile) {
  const subject = encodeURIComponent(`Reminder: Invoice ${inv.invoiceNo} — ${money(inv.amount)} due ${inv.dueDate}`);
  const body = encodeURIComponent(buildPaymentMessage(inv, profile));
  window.open(`mailto:?subject=${subject}&body=${body}`, '_blank');
}

// ---------------------------------------------------------------------------
// Template-aware renderers (billing invoice, e-invoice, SOA)
// ---------------------------------------------------------------------------
import type { InvoiceTemplate, EInvoice, SoaRecord } from '../types';

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};

function sellerAddress(profile: BusinessProfile | undefined): string {
  if (!profile) return '';
  const parts = [profileField(profile, 'substreet'), profileField(profile, 'street'),
    profileField(profile, 'barangay'), profileField(profile, 'district'),
    profileField(profile, 'city'), profileField(profile, 'zipCode')].filter(Boolean);
  return parts.join(', ');
}

function sellerContact(profile: BusinessProfile | undefined): string {
  if (!profile) return '';
  const parts = [profileField(profile, 'phone'), profileField(profile, 'email')].filter(Boolean);
  return parts.join('  ·  ');
}

/** Structural header renderer supporting all 5 layouts:
 *  modern (full color band), classic (double-rule boxed), minimal (top accent),
 *  left-accent (vertical left margin bar), and accounting-firm (top accent + grouped lines). */
function drawHeader(doc: jsPDF, tpl: InvoiceTemplate, profile: BusinessProfile | undefined, pageW: number, margin: number): number {
  const [r, g, b] = hexToRgb(tpl.primaryColor);
  const layout = tpl.layoutStyle || 'modern';
  const pageH = doc.internal.pageSize.getHeight();
  const company = tpl.companyNameOverride || profileField(profile, 'tradeName') || profileField(profile, 'registeredName') || profileField(profile, 'name') || 'CAPOT Books';
  const addr = tpl.showSellerAddress !== false ? sellerAddress(profile) : '';
  const contact = sellerContact(profile);
  const tin = tpl.showSellerTin !== false ? formatBirTinHeader(profile) : '';

  if (layout === 'left-accent') {
    // Full-height left vertical accent strip
    doc.setFillColor(r, g, b);
    doc.rect(0, 0, 14, pageH, 'F');
    let y = 34;
    let textX = margin;
    if (tpl.showLogo && tpl.logoDataUrl) {
      try { doc.addImage(tpl.logoDataUrl, 'PNG' as any, margin, 22, 42, 30); textX = margin + 52; } catch { /* no logo */ }
    }
    doc.setTextColor(r, g, b);
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(company, textX, y);
    y += 14;
    doc.setTextColor(71, 85, 105);
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
    doc.setFontSize(8.5);
    if (tpl.tagline) { doc.text(tpl.tagline, textX, y); y += 11; }
    if (addr) { doc.text(addr, textX, y, { maxWidth: pageW - textX - margin }); y += 11; }
    if (contact) { doc.text(contact, textX, y, { maxWidth: pageW - textX - margin }); y += 11; }
    if (tin) { doc.text(tin, textX, y); y += 11; }
    const bottomY = Math.max(y + 6, 98);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(1);
    doc.line(margin, bottomY, pageW - margin, bottomY);
    return bottomY;
  }

  if (layout === 'classic' || layout === 'minimal' || layout === 'accounting-firm') {
    if (layout === 'minimal' || layout === 'accounting-firm') {
      doc.setFillColor(r, g, b);
      doc.rect(0, 0, pageW, 6, 'F');
    }
    let y = 32;
    let textX = margin;
    if (tpl.showLogo && tpl.logoDataUrl) {
      try { doc.addImage(tpl.logoDataUrl, 'PNG' as any, margin, 20, 42, 30); textX = margin + 52; } catch { /* no logo */ }
    }
    doc.setTextColor(layout === 'classic' ? r : 15, layout === 'classic' ? g : 23, layout === 'classic' ? b : 42);
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(company, textX, y);
    y += 14;
    doc.setTextColor(71, 85, 105);
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
    doc.setFontSize(8.5);
    if (tpl.tagline) { doc.text(tpl.tagline, textX, y); y += 11; }
    if (addr) { doc.text(addr, textX, y, { maxWidth: pageW - textX - margin }); y += 11; }
    if (contact) { doc.text(contact, textX, y, { maxWidth: pageW - textX - margin }); y += 11; }
    if (tin) { doc.text(tin, textX, y); y += 11; }
    const bottomY = Math.max(y + 8, 98);
    if (layout === 'classic') {
      doc.setDrawColor(r, g, b);
      doc.setLineWidth(2);
      doc.line(margin, bottomY - 3, pageW - margin, bottomY - 3);
      doc.setLineWidth(0.75);
      doc.line(margin, bottomY, pageW - margin, bottomY);
    } else {
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(1);
      doc.line(margin, bottomY, pageW - margin, bottomY);
    }
    return bottomY;
  }

  // Default: 'modern' full-color header band
  const BAND_H = 115;
  doc.setFillColor(r, g, b);
  doc.rect(0, 0, pageW, BAND_H, 'F');
  doc.setTextColor(255, 255, 255);
  const cx = pageW / 2;
  let y = 30;
  if (tpl.showLogo && tpl.logoDataUrl) {
    try { doc.addImage(tpl.logoDataUrl, 'PNG' as any, cx - 20, 14, 40, 28); y = 52; } catch { /* no logo */ }
  }
  doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(company, cx, y, { align: 'center' });
  y += 16;
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
  doc.setFontSize(8.5);
  if (tpl.tagline) { doc.text(tpl.tagline, cx, y, { align: 'center' }); y += 12; }
  if (addr) { doc.text(addr, cx, y, { align: 'center', maxWidth: pageW - margin * 2 }); y += 12; }
  if (contact) { doc.text(contact, cx, y, { align: 'center', maxWidth: pageW - margin * 2 }); y += 12; }
  if (tin) { doc.text(tin, cx, y, { align: 'center' }); y += 12; }
  return BAND_H;
}

/** Right-aligned document title + meta, drawn below the header band. Returns y. */
function drawDocTitleMeta(doc: jsPDF, tpl: InvoiceTemplate, title: string, metaLines: string[], pageW: number, margin: number, startY: number): number {
  const [pr, pg, pb] = hexToRgb(tpl.primaryColor);
  doc.setTextColor(pr, pg, pb);
  doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  doc.setFontSize(18);
  let y = startY;
  doc.text(title, pageW - margin, y, { align: 'right' });
  y += 18;
  doc.setTextColor(71, 85, 105);
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
  doc.setFontSize(9);
  for (const line of metaLines) {
    doc.text(line, pageW - margin, y, { align: 'right' });
    y += 13;
  }
  return y;
}

function drawFooter(doc: jsPDF, tpl: InvoiceTemplate, profile: BusinessProfile | undefined, y: number, margin: number, pageW: number) {
  doc.setTextColor(71, 85, 105); doc.setFontSize(9); doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  if (tpl.showPaymentInstructions !== false) {
    doc.text('PAYMENT INSTRUCTIONS', margin, y); y += 14;
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(9);
    if (tpl.paymentInstructions) {
      tpl.paymentInstructions.split('\n').forEach(line => { doc.text(line, margin, y); y += 12; });
    } else {
      const gcashNum = profileField(profile, 'gcashNumber');
      const mayaNum = profileField(profile, 'mayaNumber');
      const bankInfo = profileField(profile, 'bankDetails');
      if (gcashNum) { doc.text(`GCash: ${gcashNum}`, margin, y); y += 12; }
      if (mayaNum) { doc.text(`Maya: ${mayaNum}`, margin, y); y += 12; }
      if (bankInfo) { doc.text(`Bank: ${bankInfo}`, margin, y); y += 12; }
    }
    y += 6;
  }
  if (tpl.termsAndConditions) {
    doc.setFontSize(8); doc.setTextColor(100, 116, 139);
    doc.text('TERMS & CONDITIONS', margin, y); y += 11;
    tpl.termsAndConditions.split('\n').forEach(line => { doc.text(line, margin, y, { maxWidth: pageW - margin * 2 }); y += 10; });
    y += 4;
  }
  // Optional Payment QR image (GCash / Maya / QRPh) & Authorized Signatory
  if (tpl.paymentQrDataUrl || tpl.signatureDataUrl || tpl.signatoryName) {
    const blockY = y + 4;
    if (tpl.paymentQrDataUrl) {
      try {
        doc.addImage(tpl.paymentQrDataUrl, 'PNG', margin, blockY, 64, 64);
      } catch { /* ignore unsupported image format */ }
    }
    if (tpl.signatureDataUrl || tpl.signatoryName) {
      const sigX = pageW - margin - 150;
      if (tpl.signatureDataUrl) {
        try {
          doc.addImage(tpl.signatureDataUrl, 'PNG', sigX + 25, blockY, 100, 32);
        } catch { /* ignore */ }
      }
      doc.setDrawColor(100, 116, 139);
      doc.line(sigX, blockY + 38, pageW - margin, blockY + 38);
      doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(30, 41, 59);
      doc.text(tpl.signatoryName || 'Authorized Signatory', sigX + 75, blockY + 50, { align: 'center' });
      if (tpl.signatoryTitle) {
        doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text(tpl.signatoryTitle, sigX + 75, blockY + 61, { align: 'center' });
      }
    }
    y = blockY + 74;
  }

  // Optional BIR EOPT Supplementary Stamp
  if (tpl.showNotValidInputTaxStamp) {
    doc.setDrawColor(220, 38, 38);
    doc.setLineWidth(1.2);
    doc.rect(margin, y, pageW - margin * 2, 20);
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(185, 28, 28);
    doc.text('THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX', pageW / 2, y + 13, { align: 'center' });
    y += 28;
  }

  if (tpl.birFooterNote) {
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(tpl.birFooterNote, margin, y);
    y += 12;
  }
  if (tpl.footerNote) { doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(148, 163, 184); doc.text(tpl.footerNote, margin, y); }
}

/** Template-aware billing invoice PDF with service lines, discount and VAT breakdown. */
export function downloadTemplatedInvoicePdf(inv: BillingInvoice, profile: BusinessProfile | undefined, tpl: InvoiceTemplate) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 48;
  const tableX = margin;
  const tableW = pageW - margin * 2;
  const right = tableX + tableW - 8;
  const sourceLines = Array.isArray(inv.lineItems) && inv.lineItems.length
    ? inv.lineItems
    : [{ description: inv.description || 'Services rendered', qty: 1, unitPrice: Number(inv.amount) || 0, amount: Number(inv.amount) || 0 }];
  const lineAmount = (line: any) => line.amount == null ? (Number(line.qty) || 0) * (Number(line.unitPrice) || 0) : Number(line.amount) || 0;
  const subtotal = sourceLines.reduce((sum, line) => sum + lineAmount(line), 0);
  const discountPercent = Math.max(0, Number(inv.discountPercent) || 0);
  const discountAmount = Math.max(0, subtotal - Number(inv.amount || 0));
  let y = drawHeader(doc, tpl, profile, pageW, margin) + 22;
  const titleBottom = drawDocTitleMeta(doc, tpl, `BILL NO.: ${inv.invoiceNo}`, [`Date: ${inv.date}    Due: ${inv.dueDate}`], pageW, margin, y + 2);

  // Buyer block shares the title row horizontally, then content continues below both.
  let buyerY = y + 2;
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10); doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  doc.text('BILL TO', margin, buyerY); buyerY += 16;
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(10.5);
  doc.text(inv.customerName || '', margin, buyerY); buyerY += 13;
  if (tpl.showBuyerTin && inv.customerTin) { doc.text(`TIN: ${inv.customerTin}`, margin, buyerY); buyerY += 13; }
  if (tpl.showBuyerAddress && inv.customerAddress) {
    const addressLines = doc.splitTextToSize(inv.customerAddress, tableW * 0.55);
    doc.text(addressLines, margin, buyerY);
    buyerY += addressLines.length * 12 + 3;
  }
  if (inv.customerEmail) { doc.text(inv.customerEmail, margin, buyerY); buyerY += 13; }
  y = Math.max(titleBottom, buyerY) + 16;

  // Nature Billing and its linked posting account remain internal accounting
  // metadata. Customer-facing invoice PDFs show only description and amount.
  const drawTableHeader = () => {
    doc.setFillColor(241, 245, 249); doc.rect(tableX, y, tableW, 22, 'F');
    doc.setFontSize(8); doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setTextColor(71, 85, 105);
    doc.text('DESCRIPTION', tableX + 8, y + 14);
    doc.text('AMOUNT', right, y + 14, { align: 'right' });
    y += 22;
  };
  drawTableHeader();
  const renderLineRows = (rows: any[], sectionTitle?: string) => {
    if (!rows.length) return;
    if (sectionTitle) {
      if (y + 20 > pageH - 110) { doc.addPage(); y = 52; drawTableHeader(); }
      doc.setFillColor(248, 250, 252);
      doc.rect(tableX, y, tableW, 18, 'F');
      doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(71, 85, 105);
      doc.text(sectionTitle.toUpperCase(), tableX + 8, y + 12);
      y += 18;
    }
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 41, 59);
    for (const line of rows) {
      const description = String(line.description || '—');
      const wrapped = doc.splitTextToSize(description, tableW - 130);
      const rowH = Math.max(20, wrapped.length * 11 + 8);
      if (y + rowH > pageH - 110) {
        doc.addPage();
        y = 52;
        drawTableHeader();
        doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 41, 59);
      }
      doc.text(wrapped, tableX + 8, y + 13);
      const amount = line.amount == null ? (Number(line.qty) || 0) * (Number(line.unitPrice) || 0) : Number(line.amount) || 0;
      drawPesoAmount(doc, amount, right, y + 13);
      y += rowH;
      doc.setDrawColor(226, 232, 240); doc.line(tableX, y, tableX + tableW, y);
    }
  };
  if (tpl.layoutStyle === 'accounting-firm') {
    const feeLines = sourceLines.filter((l: any) => l.natureBilling !== 'Advances');
    const advLines = sourceLines.filter((l: any) => l.natureBilling === 'Advances');
    renderLineRows(feeLines, 'Professional Fees (Income)');
    renderLineRows(advLines, 'Client Advances / Reimbursements (Non-VAT)');
  } else {
    renderLineRows(sourceLines);
  }
  y += 18;

  const totals = (label: string, value: number, bold = false) => {
    if (y > pageH - 130) { doc.addPage(); y = 60; }
    doc.setFont(tpl.fontFamily || 'helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9.5); doc.setTextColor(51, 65, 85);
    doc.text(label, right - 155, y, { align: 'right' });
    drawPesoAmount(doc, value, right, y);
    y += 15;
  };
  const isScPwd = inv.customerClassification === 'senior_citizen' || inv.customerClassification === 'pwd' || !!inv.scPwdIdNo || Number(inv.scPwdDiscount || 0) > 0;
  const scPwdDiscountAmt = Number(inv.scPwdDiscount || 0);
  if (tpl.showVatBreakdown !== false) {
    totals('Subtotal (VAT-inclusive)', subtotal);
    if (scPwdDiscountAmt > 0) totals(inv.customerClassification === 'pwd' ? 'PWD Discount (20%)' : 'Senior Citizen Discount (20%)', -scPwdDiscountAmt);
    else if (discountAmount > 0) totals(`Discount (${discountPercent.toFixed(2).replace(/\.00$/, '')}%)`, -discountAmount);
    if (inv.vatType === 'VATable') {
      totals('Net of VAT', Number(inv.netOfVat) || 0);
      totals('Output VAT (12%)', Number(inv.outputTax) || 0);
    } else {
      totals(inv.vatType === 'Zero-Rated' ? 'Zero-rated sales' : 'VAT-exempt sales', Number(inv.amount) || 0);
    }
  }
  const [sr, sg, sb] = hexToRgb(tpl.secondaryColor);
  doc.setFillColor(sr, sg, sb); doc.rect(tableX, y - 10, tableW, 27, 'F');
  const [pr, pg, pb] = hexToRgb(tpl.primaryColor);
  doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(pr, pg, pb);
  doc.text('TOTAL DUE', right - 155, y + 7, { align: 'right' });
  drawPesoAmount(doc, inv.amount, right, y + 7);
  y += 32;
  if (isScPwd) {
    if (y > pageH - 110) { doc.addPage(); y = 60; }
    doc.setDrawColor(148, 163, 184);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(tableX, y, tableW, 44, 3, 3, 'FD');
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(30, 41, 59);
    const badgeLabel = inv.customerClassification === 'pwd' ? 'PWD DISCOUNT COMPLIANCE (RA 10754)' : 'SENIOR CITIZEN DISCOUNT COMPLIANCE (RA 9994)';
    doc.text(badgeLabel, tableX + 8, y + 13);
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(51, 65, 85);
    doc.text(`OSCA / PWD ID No.: ${inv.scPwdIdNo || '________________'}`, tableX + 8, y + 26);
    doc.text(`Cardholder Name: ${inv.scPwdName || inv.customerName || '________________'}`, tableX + 210, y + 26);
    doc.text('Signature: ________________________', tableX + 8, y + 38);
    y += 54;
  } else {
    y += 8;
  }
  drawFooter(doc, tpl, profile, y, margin, pageW);
  doc.save(`bill-${String(inv.invoiceNo || inv.id).replace(/[^a-z0-9-_]+/gi, '-')}.pdf`);
}

const htmlEscape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));

/** Opens a real browser print dialog for the service invoice. */
export function printTemplatedInvoice(inv: BillingInvoice, profile: BusinessProfile | undefined, tpl: InvoiceTemplate) {
  const win = window.open('', '_blank', 'width=920,height=720');
  if (!win) throw new Error('Pop-up blocked — allow pop-ups to print this invoice.');
  const company = tpl.companyNameOverride || profileField(profile, 'tradeName') || profileField(profile, 'registeredName') || profileField(profile, 'name') || 'CAPOTBOOKS Business';
  const address = sellerAddress(profile);
  const contact = sellerContact(profile);
  const layout = tpl.layoutStyle || 'modern';
  const fontCss = tpl.fontFamily === 'times' ? 'Georgia, "Times New Roman", serif' : tpl.fontFamily === 'courier' ? '"Courier New", monospace' : 'Arial, Helvetica, sans-serif';
  const items = inv.lineItems?.length ? inv.lineItems : [{ id: '1', description: inv.description || 'Services rendered', qty: 1, unitPrice: inv.amount, amount: inv.amount, natureBilling: 'Income' as const }];
  const fmtAmt = (n: number) => `&#8369;${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  let lineRows = '';
  if (layout === 'accounting-firm') {
    const feeItems = items.filter(i => i.natureBilling !== 'Advances');
    const advItems = items.filter(i => i.natureBilling === 'Advances');
    if (feeItems.length) {
      lineRows += `<tr class="subhdr"><td colspan="2">Professional Fees (Income)</td></tr>`;
      lineRows += feeItems.map(i => `<tr><td>${htmlEscape(i.description)}</td><td class="num">${fmtAmt(Number(i.amount ?? (i.qty * i.unitPrice)))}</td></tr>`).join('');
    }
    if (advItems.length) {
      lineRows += `<tr class="subhdr"><td colspan="2">Client Advances / Reimbursements (Non-VAT)</td></tr>`;
      lineRows += advItems.map(i => `<tr><td>${htmlEscape(i.description)}</td><td class="num">${fmtAmt(Number(i.amount ?? (i.qty * i.unitPrice)))}</td></tr>`).join('');
    }
  } else {
    lineRows = items.map(i => `<tr><td>${htmlEscape(i.description)}</td><td class="num">${fmtAmt(Number(i.amount ?? (i.qty * i.unitPrice)))}</td></tr>`).join('');
  }

  const isScPwd = inv.customerClassification === 'senior_citizen' || inv.customerClassification === 'pwd' || !!inv.scPwdIdNo || Number(inv.scPwdDiscount || 0) > 0;
  const totalRows = [
    ...(Number(inv.scPwdDiscount || 0) > 0 ? [
      `<tr><td>${inv.customerClassification === 'pwd' ? 'PWD Discount (20%)' : 'Senior Citizen Discount (20%)'}</td><td class="num">-${fmtAmt(Number(inv.scPwdDiscount || 0))}</td></tr>`,
    ] : []),
    ...(tpl.showVatBreakdown && inv.vatType === 'VATable' ? [
      `<tr><td>Net of VAT</td><td class="num">${fmtAmt(inv.netOfVat)}</td></tr>`,
      `<tr><td>12% Output VAT</td><td class="num">${fmtAmt(inv.outputTax)}</td></tr>`,
    ] : []),
    `<tr class="grand"><td>TOTAL AMOUNT DUE</td><td class="num">${fmtAmt(inv.amount)}</td></tr>`,
  ].join('');
  const scPwdHtml = isScPwd ? `<div style="margin-top:14px;border:1px solid #94a3b8;background:#f8fafc;border-radius:6px;padding:8px 12px;font-size:10px">
    <div style="font-weight:bold;color:#0f172a;margin-bottom:4px">${inv.customerClassification === 'pwd' ? 'PWD DISCOUNT COMPLIANCE (RA 10754)' : 'SENIOR CITIZEN DISCOUNT COMPLIANCE (RA 9994)'}</div>
    <div><strong>OSCA / PWD ID No.:</strong> ${htmlEscape(inv.scPwdIdNo || '________________')} &nbsp;&nbsp; <strong>Cardholder Name:</strong> ${htmlEscape(inv.scPwdName || inv.customerName || '________________')}</div>
    <div style="margin-top:6px"><strong>Cardholder Signature:</strong> ____________________________</div>
  </div>` : '';

  const headerStyle = layout === 'modern'
    ? `background:${tpl.primaryColor};color:#fff;padding:18px 20px;border-radius:8px;`
    : layout === 'classic'
    ? `border-bottom:4px double ${tpl.primaryColor};padding-bottom:14px;`
    : layout === 'left-accent'
    ? `border-left:6px solid ${tpl.primaryColor};background:#f8fafc;padding:14px 16px;border-bottom:1px solid #e2e8f0;border-radius:0 6px 6px 0;`
    : `border-top:4px solid ${tpl.primaryColor};border-bottom:1px solid #e2e8f0;padding:14px 0;`;

  const bgOffsetTop = Number(tpl.printOffsetTopMm || 0);
  const bgOffsetLeft = Number(tpl.printOffsetLeftMm || 0);
  const bgOpacity = Math.max(0.05, Math.min(1, Number(tpl.backgroundOpacity ?? 1)));
  const isDataOnly = Boolean(tpl.dataOnlyPrint);
  const bgImgHtml = !isDataOnly && tpl.backgroundDataUrl
    ? `<img class="bg-letterhead" src="${tpl.backgroundDataUrl}" alt="" style="opacity:${bgOpacity}">`
    : '';
  const dataOnlyCss = isDataOnly
    ? `@media print{.bg-letterhead{display:none!important}header{background:transparent!important;border:0!important;color:#0f172a!important}th,.totals{background:transparent!important}}`
    : '';

  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${htmlEscape(tpl.documentTitle || 'INVOICE')} ${htmlEscape(inv.invoiceNo)}</title><style>
    .bg-letterhead{position:fixed;inset:0;width:100%;height:100%;object-fit:fill;z-index:-1;pointer-events:none}
    .page-content{position:relative;z-index:1;margin-top:${bgOffsetTop}mm;margin-left:${bgOffsetLeft}mm}
    body{font:12px ${fontCss};color:#1f2937;margin:28px;background:#fff;${layout === 'left-accent' ? `border-left:8px solid ${tpl.primaryColor};padding-left:20px;` : ''}}
    ${dataOnlyCss}
    header{${headerStyle}margin-bottom:18px;display:flex;justify-content:space-between;align-items:flex-start;gap:20px}
    .brand{display:flex;align-items:center;gap:12px}
    .brand img{max-height:48px;max-width:90px;object-fit:contain;${layout === 'modern' ? 'background:#fff;padding:3px;border-radius:4px;' : ''}}
    .company{font-size:17px;font-weight:bold}
    .doc{text-align:right}
    .doc h1{font-size:18px;margin:0 0 6px;${layout !== 'modern' ? `color:${tpl.primaryColor};` : ''}}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:16px 0}
    table{width:100%;border-collapse:collapse;margin-top:16px}
    th,td{padding:8px;border-bottom:1px solid #d1d5db;text-align:left}
    th{background:${tpl.secondaryColor};text-transform:uppercase;font-size:10px}
    .subhdr td{background:#f8fafc;font-weight:bold;text-transform:uppercase;font-size:10px;color:#475569}
    .num{text-align:right;white-space:nowrap;font-family:monospace}
    .totals{width:55%;margin-left:auto;background:${tpl.secondaryColor};border-radius:6px}
    .totals td{border:0;padding:6px 10px}
    .grand{font-weight:bold;border-top:2px solid ${tpl.primaryColor}!important;font-size:13px}
    .bottom{display:flex;justify-content:space-between;align-items:flex-end;gap:20px;margin-top:24px}
    .paybox{display:flex;align-items:center;gap:12px;max-width:60%}
    .paybox img{width:76px;height:76px;object-fit:contain;border:1px solid #cbd5e1;padding:3px;border-radius:4px}
    .sig{text-align:center;min-width:170px}
    .sig img{max-height:42px;object-fit:contain;display:block;margin:0 auto 4px}
    .sig-line{border-top:1px solid #475569;padding-top:4px;font-weight:bold;font-size:11px}
    .eopt-stamp{margin-top:18px;border:2px solid #dc2626;color:#b91c1c;text-align:center;font-weight:900;font-size:11px;letter-spacing:0.8px;padding:6px;border-radius:4px}
    .terms{margin-top:16px;color:#64748b;font-size:10px}
    @media print{@page{margin:0}body{margin:12mm}}
  </style></head><body>
    ${bgImgHtml}
    <div class="page-content">
    <header>
      <div class="brand">
        ${tpl.showLogo && tpl.logoDataUrl ? `<img src="${tpl.logoDataUrl}" alt="Logo">` : ''}
        <div>
          <div class="company">${htmlEscape(company)}</div>
          ${tpl.tagline ? `<div style="font-size:11px;opacity:.85">${htmlEscape(tpl.tagline)}</div>` : ''}
          ${tpl.showSellerAddress !== false && address ? `<div style="font-size:10px;opacity:.85">${htmlEscape(address)}</div>` : ''}
          ${contact ? `<div style="font-size:10px;opacity:.85">${htmlEscape(contact)}</div>` : ''}
          ${tpl.showSellerTin !== false && formatBirTinHeader(profile, inv.vatType) ? `<div style="font-size:10px;opacity:.85;font-weight:bold">${htmlEscape(formatBirTinHeader(profile, inv.vatType))}</div>` : ''}
        </div>
      </div>
      <div class="doc">
        <h1>${htmlEscape(tpl.documentTitle || 'INVOICE')}</h1>
        <div><strong>No.:</strong> ${htmlEscape(inv.invoiceNo)}</div>
        <div>Date: ${htmlEscape(inv.date)} · Due: ${htmlEscape(inv.dueDate)}</div>
      </div>
    </header>
    <section class="meta">
      <div><strong>Bill To</strong><br>${htmlEscape(inv.customerName)}<br>${tpl.showBuyerTin ? `TIN: ${htmlEscape(inv.customerTin)}<br>` : ''}${tpl.showBuyerAddress ? `${htmlEscape(inv.customerAddress)}<br>` : ''}${htmlEscape(inv.customerEmail || '')}</div>
      <div style="text-align:right"><strong>VAT Classification</strong><br>${htmlEscape(inv.vatType)}</div>
    </section>
    <table><thead><tr><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${lineRows}</tbody></table>
    <table class="totals"><tbody>${totalRows}</tbody></table>
    ${scPwdHtml}
    <div class="bottom">
      <div class="paybox">
        ${tpl.paymentQrDataUrl ? `<img src="${tpl.paymentQrDataUrl}" alt="Payment QR">` : ''}
        ${tpl.showPaymentInstructions && tpl.paymentInstructions ? `<div style="font-size:10px;color:#475569"><strong>Payment Instructions</strong><br>${htmlEscape(tpl.paymentInstructions).replace(/\n/g, '<br>')}</div>` : ''}
      </div>
      ${tpl.signatoryName || tpl.signatureDataUrl ? `<div class="sig">${tpl.signatureDataUrl ? `<img src="${tpl.signatureDataUrl}" alt="Signature">` : ''}<div class="sig-line">${htmlEscape(tpl.signatoryName || 'Authorized Signatory')}</div>${tpl.signatoryTitle ? `<div style="font-size:10px;color:#64748b">${htmlEscape(tpl.signatoryTitle)}</div>` : ''}</div>` : ''}
    </div>
    ${tpl.showNotValidInputTaxStamp ? `<div class="eopt-stamp">THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX</div>` : ''}
    ${tpl.termsAndConditions ? `<div class="terms"><strong>TERMS &amp; CONDITIONS</strong><br>${htmlEscape(tpl.termsAndConditions).replace(/\n/g, '<br>')}</div>` : ''}
    ${tpl.birFooterNote ? `<div class="terms" style="font-weight:bold;color:#334155">${htmlEscape(tpl.birFooterNote)}</div>` : ''}
    ${tpl.footerNote ? `<div class="terms">${htmlEscape(tpl.footerNote)}</div>` : ''}
    <script>window.onload=function(){window.focus();window.print();};</script>
    </div>
  </body></html>`);
  win.document.close();
}

export function downloadEInvoicePdf(inv: EInvoice, profile: BusinessProfile | undefined, tpl: InvoiceTemplate) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  const bandH = drawHeader(doc, tpl, profile, pageW, margin);
  let y = bandH + 22;
  drawDocTitleMeta(doc, tpl, tpl.documentTitle || 'ELECTRONIC INVOICE', [`E-Invoice #: ${inv.invoiceNo}`, `Date: ${inv.date}${inv.dueDate ? `    Due: ${inv.dueDate}` : ''}`], pageW, margin, y);
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10); doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  doc.text('SOLD TO / BUYER', margin, y);
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(11); y += 16;
  doc.text(inv.buyerName, margin, y); y += 14;
  if (tpl.showBuyerTin) { doc.text(`TIN: ${inv.buyerTin}`, margin, y); y += 14; }
  if (tpl.showBuyerAddress && inv.buyerAddress) { doc.text(inv.buyerAddress, margin, y, { maxWidth: pageW - margin * 2 }); y += 14; }
  if (inv.buyerEmail) { doc.text(inv.buyerEmail, margin, y); y += 14; }
  y += 10;

  const tableX = margin, tableW = pageW - margin * 2;
  doc.setFillColor(241, 245, 249); doc.rect(tableX, y, tableW, 22, 'F');
  doc.setFontSize(8); doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setTextColor(71, 85, 105);
  doc.text('DESCRIPTION', tableX + 8, y + 14);
  doc.text('QTY', tableX + tableW - 200, y + 14);
  doc.text('UNIT PRICE', tableX + tableW - 140, y + 14);
  doc.text('AMOUNT', tableX + tableW - 8, y + 14, { align: 'right' });
  y += 22;
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 41, 59);
  for (const li of inv.lineItems) {
    const lineTotal = (li.quantity || 0) * (li.unitPrice || 0);
    doc.text(li.description || '—', tableX + 8, y + 14, { maxWidth: tableW - 220 });
    doc.text(String(li.quantity || 0), tableX + tableW - 200, y + 14);
    doc.text(money(li.unitPrice || 0), tableX + tableW - 140, y + 14);
    doc.text(money(lineTotal), tableX + tableW - 8, y + 14, { align: 'right' });
    y += 20;
    if (y > 680) { doc.addPage(); y = 60; }
  }
  y += 10;
  doc.setDrawColor(226, 232, 240); doc.line(tableX, y, tableX + tableW, y); y += 16;

  const right = tableX + tableW - 8;
  doc.setFontSize(10);
  const row = (label: string, val: string, bold = false) => {
    if (bold) doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); else doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
    doc.text(label, right - 160, y, { align: 'right' }); doc.text(val, right, y, { align: 'right' }); y += 16;
  };
  if (tpl.showVatBreakdown !== false) {
    row('Vatable Sales', money(inv.vatableSales));
    row('Zero-Rated Sales', money(inv.zeroRatedSales));
    row('VAT-Exempt Sales', money(inv.exemptSales));
    row('Output VAT (12%)', money(inv.outputVat));
  }
  if (tpl.showWithholding && inv.withholdingTax) row('Withholding Tax', money(inv.withholdingTax));
  const [sr, sg, sb] = hexToRgb(tpl.secondaryColor);
  doc.setFillColor(sr, sg, sb); doc.rect(tableX, y - 10, tableW, 26, 'F');
  doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(12);
  const [pr, pg, pb] = hexToRgb(tpl.primaryColor); doc.setTextColor(pr, pg, pb);
  doc.text('AMOUNT DUE', right - 160, y + 7, { align: 'right' });
  doc.text(money(inv.amountDue), right, y + 7, { align: 'right' });
  y += 40;

  if (tpl.showQrPlaceholder) {
    doc.setDrawColor(203, 213, 225); doc.setFillColor(248, 250, 252);
    doc.roundedRect(tableX, y, 60, 60, 4, 4, 'FD');
    doc.setFontSize(7); doc.setTextColor(148, 163, 184); doc.text('QR', tableX + 22, y + 34);
    doc.text('(e-invoice delivery)', tableX + 70, y + 30);
    y += 80;
  }

  drawFooter(doc, tpl, profile, y, margin, pageW);
  doc.save(`e-invoice-${String(inv.invoiceNo || inv.id).replace(/[^a-z0-9-_]+/gi, '-')}.pdf`);
}

/** Statement of Account PDF. */
export function downloadSoaPdf(soa: SoaRecord, profile: BusinessProfile | undefined, tpl: InvoiceTemplate) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  const bandH = drawHeader(doc, tpl, profile, pageW, margin);
  let y = bandH + 22;
  const statementTitle = soa.statementType === 'activity' ? 'ACCOUNT ACTIVITY STATEMENT' : soa.statementType === 'invoice' ? 'INVOICE STATEMENT' : (tpl.documentTitle || 'STATEMENT OF ACCOUNT');
  const statementMeta = soa.statementType === 'activity'
    ? [`Period: ${soa.periodFrom} to ${soa.periodTo}`, `Generated: ${soa.generatedAt.slice(0, 10)}`]
    : [`Statement date: ${soa.statementDate || soa.periodTo}`, `Generated: ${soa.generatedAt.slice(0, 10)}`];
  drawDocTitleMeta(doc, tpl, statementTitle, statementMeta, pageW, margin, y);
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10); doc.setFont(tpl.fontFamily || 'helvetica', 'bold');
  doc.text('CLIENT', margin, y);
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(11); y += 16;
  doc.text(soa.clientName, margin, y); y += 14;
  if (soa.clientTin) { doc.text(`TIN: ${soa.clientTin}`, margin, y); y += 14; }
  if (soa.clientAddress) { doc.text(soa.clientAddress, margin, y, { maxWidth: pageW - margin * 2 }); y += 20; }

  const tableX = margin, tableW = pageW - margin * 2;
  doc.setFillColor(241, 245, 249); doc.rect(tableX, y, tableW, 22, 'F');
  doc.setFontSize(8); doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setTextColor(71, 85, 105);
  doc.text('DATE', tableX + 8, y + 14);
  doc.text('REFERENCE', tableX + 90, y + 14);
  doc.text('DESCRIPTION', tableX + 190, y + 14);
  doc.text('DEBIT', tableX + tableW - 130, y + 14);
  doc.text('CREDIT', tableX + tableW - 65, y + 14);
  doc.text('BALANCE', tableX + tableW - 8, y + 14, { align: 'right' });
  y += 22;
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 41, 59);
  if (soa.statementType === 'activity' || soa.openingBalance !== 0) {
    doc.setFont(tpl.fontFamily || 'helvetica', 'italic');
    doc.text('Opening balance', tableX + 8, y + 14);
    doc.text(money(soa.openingBalance), tableX + tableW - 8, y + 14, { align: 'right' });
    y += 20;
  }
  doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
  for (const l of soa.lines) {
    doc.text(l.date, tableX + 8, y + 14);
    doc.text(l.reference, tableX + 90, y + 14);
    doc.text(l.description, tableX + 190, y + 14, { maxWidth: 180 });
    if (l.debit) doc.text(money(l.debit), tableX + tableW - 130, y + 14);
    if (l.credit) doc.text(money(l.credit), tableX + tableW - 65, y + 14);
    doc.text(money(l.balance), tableX + tableW - 8, y + 14, { align: 'right' });
    y += 20;
    if (y > 680) { doc.addPage(); y = 60; }
  }
  y += 6;
  const [sr, sg, sb] = hexToRgb(tpl.secondaryColor);
  doc.setFillColor(sr, sg, sb); doc.rect(tableX, y - 10, tableW, 26, 'F');
  doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(11);
  const [pr, pg, pb] = hexToRgb(tpl.primaryColor); doc.setTextColor(pr, pg, pb);
  doc.text('CLOSING BALANCE', tableX + tableW - 130, y + 7, { align: 'right' });
  doc.text(money(soa.closingBalance), tableX + tableW - 8, y + 7, { align: 'right' });
  y += 40;

  if ((soa.financeCharges || 0) > 0) {
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(71, 85, 105);
    doc.text(`Finance charges: ${money(soa.financeCharges || 0)}${soa.financeChargeRate ? ` (${soa.financeChargeRate}% one-time statement calculation)` : ''}. Not posted to the General Ledger.`, margin, y, { maxWidth: pageW - margin * 2 });
    y += 18;
  }
  if (soa.zeroBalanceCustomers?.length) {
    doc.setFont(tpl.fontFamily || 'helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(71, 85, 105);
    doc.text('ZERO-BALANCE CUSTOMERS', margin, y); y += 11;
    doc.setFont(tpl.fontFamily || 'helvetica', 'normal');
    const zeroLines = doc.splitTextToSize(soa.zeroBalanceCustomers.join(', '), pageW - margin * 2);
    doc.text(zeroLines, margin, y); y += zeroLines.length * 10 + 6;
  }

  drawFooter(doc, tpl, profile, y, margin, pageW);
  doc.save(`soa-${soa.clientName.replace(/[^a-z0-9]+/gi, '-')}-${soa.periodFrom}.pdf`);
}


/** BIR Annex B / EOPT Credit Memo & Debit Memo A4 PDF Generator. */
export function downloadCreditDebitMemoPdf(
  memo: DebitCreditMemo,
  profile?: BusinessProfile,
  tpl?: InvoiceTemplate,
) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  const tableX = margin;
  const tableW = pageW - margin * 2;
  const right = tableX + tableW - 8;
  const isDebit = memo.type === 'debit';
  const docTitle = isDebit ? 'DEBIT MEMO' : 'CREDIT MEMO';
  const memoNo = memo.memoNo || `${isDebit ? 'DM' : 'CM'}-${String(memo.id || '').slice(-6)}`;
  const activeTpl: InvoiceTemplate = tpl || {
    id: 'memo-default',
    name: docTitle,
    primaryColor: isDebit ? '#0f766e' : '#4338ca',
    secondaryColor: '#f1f5f9',
    documentTitle: docTitle,
    layoutStyle: 'minimal',
    fontFamily: 'helvetica',
    showLogo: false,
    showSellerTin: true,
    showSellerAddress: true,
    showBuyerTin: true,
    showBuyerAddress: true,
    showVatBreakdown: true,
    showWithholding: false,
    showQrPlaceholder: false,
  } as InvoiceTemplate;

  let y = drawHeader(doc, activeTpl, profile, pageW, margin) + 22;
  const titleBottom = drawDocTitleMeta(
    doc,
    activeTpl,
    `${docTitle} NO.: ${memoNo}`,
    [`Date: ${memo.date || '—'}`, `Ref. Invoice #: ${memo.invoiceNumber || '—'}`],
    pageW,
    margin,
    y + 2,
  );

  let partyY = y + 2;
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(9.5); doc.setFont('helvetica', 'bold');
  doc.text(memo.partyType === 'supplier' ? 'SUPPLIER' : 'ISSUED TO', margin, partyY);
  partyY += 14;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
  doc.text(memo.customerName || memo.supplierName || '—', margin, partyY);
  partyY += 13;
  if (memo.customerTin) { doc.setFontSize(9); doc.text(`TIN: ${memo.customerTin}`, margin, partyY); partyY += 12; }
  if (memo.customerAddress) {
    doc.setFontSize(9);
    const addrLines = doc.splitTextToSize(memo.customerAddress, tableW * 0.55);
    doc.text(addrLines, margin, partyY);
    partyY += addrLines.length * 11 + 2;
  }
  y = Math.max(titleBottom, partyY) + 18;

  // Details Table
  doc.setFillColor(241, 245, 249);
  doc.rect(tableX, y, tableW, 22, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(71, 85, 105);
  doc.text('PARTICULARS / REASON FOR ADJUSTMENT', tableX + 8, y + 14);
  doc.text('AMOUNT', right, y + 14, { align: 'right' });
  y += 22;

  const reasonText = `${isDebit ? 'Debit adjustment' : 'Credit adjustment'} referencing Invoice #${memo.invoiceNumber || 'N/A'} — ${memo.reason || 'Billing / price adjustment'}`;
  const wrapped = doc.splitTextToSize(reasonText, tableW - 140);
  const rowH = Math.max(26, wrapped.length * 13 + 12);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(30, 41, 59);
  doc.text(wrapped, tableX + 8, y + 15);
  drawPesoAmount(doc, Number(memo.amount || 0), right, y + 15);
  doc.setDrawColor(226, 232, 240);
  doc.line(tableX, y + rowH, tableX + tableW, y + rowH);
  y += rowH + 18;

  // VAT Breakdown
  const vatType = memo.vatType || 'VATable';
  const gross = Number(memo.amount || 0);
  const net = memo.netOfVat != null ? Number(memo.netOfVat) : (vatType === 'VATable' ? +(gross / 1.12).toFixed(2) : gross);
  const vat = memo.vatAmount != null ? Number(memo.vatAmount) : (vatType === 'VATable' ? +(gross - net).toFixed(2) : 0);

  doc.setFontSize(9.5); doc.setTextColor(51, 65, 85);
  if (vatType === 'VATable') {
    doc.text('Net of VAT Adjustment', right - 155, y, { align: 'right' });
    drawPesoAmount(doc, net, right, y);
    y += 15;
    doc.text('12% VAT Adjustment', right - 155, y, { align: 'right' });
    drawPesoAmount(doc, vat, right, y);
    y += 16;
  } else {
    doc.text(`${vatType} Adjustment`, right - 155, y, { align: 'right' });
    drawPesoAmount(doc, gross, right, y);
    y += 16;
  }

  doc.setFillColor(241, 245, 249);
  doc.rect(tableX, y - 10, tableW, 27, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.setTextColor(15, 23, 42);
  doc.text(`TOTAL ${docTitle} AMOUNT`, right - 155, y + 7, { align: 'right' });
  drawPesoAmount(doc, gross, right, y + 7);
  y += 42;

  // Signature lines
  doc.setDrawColor(148, 163, 184);
  doc.line(margin, y + 26, margin + 180, y + 26);
  doc.line(pageW - margin - 180, y + 26, pageW - margin, y + 26);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(71, 85, 105);
  doc.text('Prepared / Approved By', margin + 90, y + 38, { align: 'center' });
  doc.text('Received / Conformed By', pageW - margin - 90, y + 38, { align: 'center' });

  doc.save(`${isDebit ? 'debit-memo' : 'credit-memo'}-${String(memoNo).replace(/[^a-z0-9-_]+/gi, '-')}.pdf`);
}

/** Opens browser print preview for a BIR-compliant Credit Memo or Debit Memo. */
export function printCreditDebitMemo(
  memo: DebitCreditMemo,
  profile?: BusinessProfile,
  tpl?: InvoiceTemplate,
) {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) throw new Error('Pop-up blocked — allow pop-ups to print this memo.');
  const isDebit = memo.type === 'debit';
  const docTitle = isDebit ? 'DEBIT MEMO' : 'CREDIT MEMO';
  const memoNo = memo.memoNo || `${isDebit ? 'DM' : 'CM'}-${String(memo.id || '').slice(-6)}`;
  const company = tpl?.companyNameOverride || profileField(profile, 'tradeName') || profileField(profile, 'registeredName') || profileField(profile, 'name') || 'CAPOTBOOKS Business';
  const tinHeader = formatBirTinHeader(profile, memo.vatType);
  const address = sellerAddress(profile);
  const fmtAmt = (n: number) => `&#8369;${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const gross = Number(memo.amount || 0);
  const vatType = memo.vatType || 'VATable';
  const net = memo.netOfVat != null ? Number(memo.netOfVat) : (vatType === 'VATable' ? +(gross / 1.12).toFixed(2) : gross);
  const vat = memo.vatAmount != null ? Number(memo.vatAmount) : (vatType === 'VATable' ? +(gross - net).toFixed(2) : 0);

  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${docTitle} ${htmlEscape(memoNo)}</title><style>
    body{font:12px Arial,Helvetica,sans-serif;color:#1e293b;margin:28px;background:#fff}
    header{border-top:4px solid ${isDebit ? '#0f766e' : '#4338ca'};border-bottom:1px solid #cbd5e1;padding:12px 0;display:flex;justify-content:space-between;gap:20px;margin-bottom:18px}
    .company{font-size:17px;font-weight:bold}
    .doc{text-align:right}
    .doc h1{margin:0 0 4px;font-size:18px;color:${isDebit ? '#0f766e' : '#4338ca'}}
    table{width:100%;border-collapse:collapse;margin-top:16px}
    th,td{padding:8px;border-bottom:1px solid #cbd5e1;text-align:left}
    th{background:#f1f5f9;font-size:10px;text-transform:uppercase}
    .num{text-align:right;font-family:monospace;white-space:nowrap}
    .totals{width:52%;margin-left:auto;margin-top:14px;background:#f8fafc;border-radius:6px}
    .totals td{border:0;padding:6px 10px}
    .grand{font-weight:bold;border-top:2px solid #0f172a!important;font-size:13px}
    .sigs{display:grid;grid-template-columns:1fr 1fr;gap:48px;margin-top:48px;text-align:center}
    .sigline{border-top:1px solid #475569;padding-top:4px;font-size:11px;font-weight:bold}
    @media print{@page{margin:10mm}body{margin:0}}
  </style></head><body>
    <header>
      <div>
        <div class="company">${htmlEscape(company)}</div>
        ${address ? `<div style="font-size:10px;color:#475569">${htmlEscape(address)}</div>` : ''}
        ${tinHeader ? `<div style="font-size:10px;font-weight:bold;color:#0f172a">${htmlEscape(tinHeader)}</div>` : ''}
      </div>
      <div class="doc">
        <h1>${docTitle}</h1>
        <div><strong>No.:</strong> ${htmlEscape(memoNo)}</div>
        <div>Date: ${htmlEscape(memo.date)} · Ref. Invoice: ${htmlEscape(memo.invoiceNumber || '—')}</div>
      </div>
    </header>
    <div>
      <strong>${memo.partyType === 'supplier' ? 'Supplier' : 'Issued To'}:</strong> ${htmlEscape(memo.customerName || memo.supplierName || '—')}<br>
      ${memo.customerTin ? `<strong>TIN:</strong> ${htmlEscape(memo.customerTin)}<br>` : ''}
      ${memo.customerAddress ? `${htmlEscape(memo.customerAddress)}` : ''}
    </div>
    <table>
      <thead><tr><th>Particulars / Reason</th><th class="num">Amount</th></tr></thead>
      <tbody><tr><td>${htmlEscape(memo.reason || `${docTitle} adjustment for Invoice #${memo.invoiceNumber || 'N/A'}`)}</td><td class="num">${fmtAmt(gross)}</td></tr></tbody>
    </table>
    <table class="totals"><tbody>
      ${vatType === 'VATable' ? `<tr><td>Net of VAT</td><td class="num">${fmtAmt(net)}</td></tr><tr><td>12% VAT</td><td class="num">${fmtAmt(vat)}</td></tr>` : `<tr><td>${htmlEscape(vatType)}</td><td class="num">${fmtAmt(gross)}</td></tr>`}
      <tr class="grand"><td>TOTAL ${docTitle}</td><td class="num">${fmtAmt(gross)}</td></tr>
    </tbody></table>
    <div class="sigs">
      <div><div class="sigline">Prepared / Approved By</div></div>
      <div><div class="sigline">Received / Conformed By</div></div>
    </div>
    <script>window.onload=function(){window.focus();window.print();};</script>
  </body></html>`);
  win.document.close();
}
