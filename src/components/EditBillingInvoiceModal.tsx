import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Save, X, AlertTriangle } from 'lucide-react';
import { Modal } from './ui/Modal';
import { useAccounting } from '../context/AccountingContext';
import { formatTIN } from '../lib/utils';
import type { BillingInvoice, BillingInvoiceLineItem } from '../types';

export interface EditBillingInvoiceModalProps {
  invoice: BillingInvoice | null;
  onClose: () => void;
  onSaved?: (updated: BillingInvoice) => void;
}

interface EditableLine {
  id: string;
  description: string;
  nature: 'Income' | 'Advances';
  qty: string;
  unitPrice: string;
  original: BillingInvoiceLineItem;
}

const round2 = (n: number) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const peso = (n: number) =>
  `₱${(Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const isAdvanceLine = (li: BillingInvoiceLineItem): boolean =>
  li.natureBilling === 'Advances' || li.lineKind === 'client_advance';

export function EditBillingInvoiceModal({ invoice, onClose, onSaved }: EditBillingInvoiceModalProps) {
  const { currentClient, saveBillingInvoice, deleteBillingInvoice, showToast } = useAccounting();
  const isCasMode = currentClient?.booksMode === 'cas';

  const [invoiceNo, setInvoiceNo] = useState('');
  const [date, setDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerTin, setCustomerTin] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [vatType, setVatType] = useState('VATable');
  const [discountPercent, setDiscountPercent] = useState('0');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [amendmentReason, setAmendmentReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!invoice) return;
    setError('');
    setAmendmentReason('');
    setInvoiceNo(invoice.invoiceNo || '');
    setDate(invoice.date || '');
    setDueDate(invoice.dueDate || invoice.date || '');
    setCustomerName(invoice.customerName || '');
    setCustomerTin(invoice.customerTin || '');
    setCustomerAddress(invoice.customerAddress || '');
    setCustomerEmail(invoice.customerEmail || '');
    setVatType(invoice.vatType || 'Non-VAT');
    setDiscountPercent(String(invoice.discountPercent ?? 0));
    setDescription(invoice.description || '');

    const rawLines = Array.isArray(invoice.lineItems) && invoice.lineItems.length > 0
      ? invoice.lineItems
      : [
          {
            id: `li_${invoice.id}_0`,
            description: invoice.description || 'Service / Billing Item',
            qty: 1,
            unitPrice: Number(invoice.netOfVat || invoice.amount || 0),
            amount: Number(invoice.netOfVat || invoice.amount || 0),
            natureBilling: 'Income' as const,
            lineKind: 'fee' as const,
          },
        ];

    setLines(
      rawLines.map((li, idx) => ({
        id: li.id || `li_${idx}_${Date.now()}`,
        description: li.description || '',
        nature: isAdvanceLine(li) ? 'Advances' : 'Income',
        qty: String(li.qty ?? 1),
        unitPrice: String(li.unitPrice ?? li.amount ?? 0),
        original: li,
      })),
    );
  }, [invoice]);

  const computed = useMemo(() => {
    const discPct = Math.max(0, Math.min(100, parseFloat(discountPercent) || 0));
    let incomeGrossBeforeDisc = 0;
    let advancesTotal = 0;

    const normalizedItems: BillingInvoiceLineItem[] = lines.map((l) => {
      const qty = Math.max(0, parseFloat(l.qty) || 0);
      const unitPrice = Math.max(0, parseFloat(l.unitPrice) || 0);
      const amt = round2(qty * unitPrice);
      if (l.nature === 'Advances') advancesTotal = round2(advancesTotal + amt);
      else incomeGrossBeforeDisc = round2(incomeGrossBeforeDisc + amt);
      return {
        ...l.original,
        id: l.id,
        description: l.description.trim() || (l.nature === 'Advances' ? 'Client Advance' : 'Service Fee'),
        qty,
        unitPrice,
        amount: amt,
        natureBilling: l.nature,
        lineKind: l.nature === 'Advances' ? 'client_advance' : 'fee',
      };
    });

    const discountedIncome = round2(incomeGrossBeforeDisc * (1 - discPct / 100));
    const isVatable = vatType === 'VAT' || vatType === 'VATable';
    const outputTax = isVatable ? round2(discountedIncome * 0.12) : 0;
    const grossTotal = round2(discountedIncome + outputTax + advancesTotal);

    return {
      normalizedItems,
      discPct,
      incomeSubtotal: discountedIncome,
      advancesTotal,
      outputTax,
      grossTotal,
    };
  }, [lines, discountPercent, vatType]);

  const handleAddLine = () => {
    setLines((prev) => [
      ...prev,
      {
        id: `li_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        description: '',
        nature: 'Income',
        qty: '1',
        unitPrice: '0',
        original: { id: '', description: '', qty: 1, unitPrice: 0, amount: 0 },
      },
    ]);
  };

  const handleRemoveLine = (idx: number) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice || saving) return;

    const cleanInvNo = invoiceNo.trim();
    const cleanCustomer = customerName.trim();
    if (!cleanInvNo) {
      setError('Invoice No. is required.');
      return;
    }
    if (!cleanCustomer) {
      setError('Customer Name is required.');
      return;
    }
    if (computed.grossTotal <= 0) {
      setError('Total invoice amount must be greater than ₱0.00.');
      return;
    }

    // Duplicate Invoice No. guard (excluding current invoice)
    const existing = currentClient?.billingInvoices || [];
    const dup = existing.find(
      (inv) =>
        String(inv.id) !== String(invoice.id) &&
        String(inv.invoiceNo || '').trim().toLowerCase() === cleanInvNo.toLowerCase(),
    );
    if (dup) {
      setError(`Duplicate Invoice No.: "${cleanInvNo}" already exists in Billing.`);
      return;
    }

    const existingPaid = round2(Number(invoice.amountPaid || 0));
    const nextStatus: BillingInvoice['status'] =
      existingPaid >= computed.grossTotal - 0.004
        ? 'Paid'
        : existingPaid > 0.004
          ? 'Partial'
          : 'Outstanding';

    const autoSummary = computed.normalizedItems.map((li) => li.description).join('; ').slice(0, 220);

    const updated: BillingInvoice = {
      ...invoice,
      invoiceNo: cleanInvNo,
      date: date || invoice.date,
      dueDate: dueDate || date || invoice.dueDate,
      customerName: cleanCustomer,
      customerTin: customerTin.trim(),
      customerAddress: customerAddress.trim(),
      customerEmail: customerEmail.trim() || undefined,
      vatType,
      discountPercent: computed.discPct,
      lineItems: computed.normalizedItems,
      netOfVat: computed.incomeSubtotal,
      outputTax: computed.outputTax,
      amount: computed.grossTotal,
      description: description.trim() || autoSummary,
      status: nextStatus,
    };

    if (isCasMode && !amendmentReason.trim()) {
      setError('Reason for amendment is required in BIR CAS append-only mode.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      if (isCasMode) {
        const reasonText = `Amended & re-issued: ${amendmentReason.trim()}`;
        await deleteBillingInvoice(invoice.id, reasonText);
        const amendedId = `inv_amend_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const amendedInvoice: BillingInvoice = {
          ...updated,
          id: amendedId,
          parentInvoiceId: invoice.id,
        };
        await saveBillingInvoice(amendedId, amendedInvoice);
        showToast(`Original invoice voided into CAS audit trail and re-issued as ${cleanInvNo}.`);
        onSaved?.(amendedInvoice);
      } else {
        await saveBillingInvoice(invoice.id, updated);
        showToast(`Invoice ${cleanInvNo} updated.`);
        onSaved?.(updated);
      }
      onClose();
    } catch (err) {
      setError(`Unable to ${isCasMode ? 'amend and re-issue' : 'update'} invoice: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={!!invoice} onClose={onClose} title={`Edit Invoice ${invoice?.invoiceNo || ''}`} maxWidth="max-w-4xl">
      <form onSubmit={handleSave} className="space-y-4">
        {isCasMode && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div>
              <strong>BIR CAS Append-Only Mode:</strong> Saving will void the original invoice into the immutable audit trail and issue a new amended record—never overwriting the posted row in place.
            </div>
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="form-label">Invoice No.</label>
            <input
              type="text"
              value={invoiceNo}
              onChange={(e) => setInvoiceNo(e.target.value)}
              className="form-input font-mono"
              required
            />
          </div>
          <div>
            <label className="form-label">Invoice Date</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="form-input" required />
          </div>
          <div>
            <label className="form-label">Due Date</label>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="form-input" />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="form-label">Bill To (Customer Name)</label>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="form-input"
              required
            />
          </div>
          <div>
            <label className="form-label">Customer TIN</label>
            <input
              type="text"
              value={customerTin}
              onChange={(e) => setCustomerTin(formatTIN(e.target.value))}
              placeholder="000-000-000"
              maxLength={11}
              className="form-input font-mono"
            />
          </div>
          <div>
            <label className="form-label">Customer Address</label>
            <input
              type="text"
              value={customerAddress}
              onChange={(e) => setCustomerAddress(e.target.value)}
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">Customer Email</label>
            <input
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              className="form-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="form-label">VAT Type</label>
            <select value={vatType} onChange={(e) => setVatType(e.target.value)} className="form-input">
              <option value="VAT">VAT (12% on Income)</option>
              <option value="VATable">VATable (12% on Income)</option>
              <option value="Non-VAT">Non-VAT</option>
              <option value="VAT Exempt">VAT Exempt</option>
              <option value="Exempt">Exempt</option>
              <option value="Zero-Rated">Zero-Rated</option>
            </select>
          </div>
          <div>
            <label className="form-label">Discount (% on Income)</label>
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={discountPercent}
              onChange={(e) => setDiscountPercent(e.target.value)}
              className="form-input font-mono"
            />
          </div>
          <div>
            <label className="form-label">Summary / Notes</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional summary"
              className="form-input"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Line Items
            </span>
            <button
              type="button"
              onClick={handleAddLine}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-bold hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
            >
              <Plus className="w-3.5 h-3.5" /> Add Line
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-2.5 py-2">Description</th>
                  <th className="px-2 py-2 w-32">Nature</th>
                  <th className="px-2 py-2 w-20 text-right">Qty</th>
                  <th className="px-2 py-2 w-32 text-right">Unit Price</th>
                  <th className="px-2 py-2 w-28 text-right">Amount</th>
                  <th className="px-2 py-2 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {lines.map((line, idx) => {
                  const lineAmt = round2((parseFloat(line.qty) || 0) * (parseFloat(line.unitPrice) || 0));
                  return (
                    <tr key={line.id}>
                      <td className="p-2">
                        <input
                          type="text"
                          value={line.description}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)),
                            )
                          }
                          placeholder="Item description"
                          className="form-input text-xs py-1.5"
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={line.nature}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, nature: e.target.value as 'Income' | 'Advances' } : x,
                              ),
                            )
                          }
                          className="form-input text-xs py-1.5"
                        >
                          <option value="Income">Income / Fee</option>
                          <option value="Advances">Client Advance</option>
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.qty}
                          onChange={(e) =>
                            setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)))
                          }
                          className="form-input text-xs py-1.5 text-right font-mono"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.unitPrice}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)),
                            )
                          }
                          className="form-input text-xs py-1.5 text-right font-mono"
                        />
                      </td>
                      <td className="p-2 text-right font-mono font-semibold whitespace-nowrap">{peso(lineAmt)}</td>
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          disabled={lines.length <= 1}
                          onClick={() => handleRemoveLine(idx)}
                          className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg disabled:opacity-30"
                          title="Remove line"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
          <div className="flex flex-wrap gap-4">
            <span>Income (Net): <strong>{peso(computed.incomeSubtotal)}</strong></span>
            <span>VAT (12%): <strong>{peso(computed.outputTax)}</strong></span>
            <span>Client Advances: <strong>{peso(computed.advancesTotal)}</strong></span>
          </div>
          <div className="text-sm font-black text-emerald-700 dark:text-emerald-400">
            Total Due: {peso(computed.grossTotal)}
          </div>
        </div>

        {isCasMode && (
          <div>
            <label className="form-label">
              Reason for Amendment <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={amendmentReason}
              onChange={(e) => setAmendmentReason(e.target.value)}
              placeholder="e.g., Corrected line item amount / updated customer TIN"
              required
              className="form-input"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" /> Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? (isCasMode ? 'Amending…' : 'Saving…') : (isCasMode ? 'Void Original & Re-issue' : 'Save Changes')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
