import React, { useState, useEffect, useRef } from 'react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { getNextDocumentSerial } from '../lib/documentSequences';
import { FileSignature, Plus, Trash2, Check, X, ChevronDown, ChevronUp, Save, FolderOpen, Paperclip, RefreshCw, Ban, Eye, Pencil } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Combobox } from './ui/Combobox';
import { supabase } from '../lib/supabase';
import { DEFAULT_GJ_COLUMNS } from './GeneralJournal';
import { JournalVoucher as JournalVoucherType, JournalVoucherLine, JournalEntry } from '../types';
import { addIntervalISO, loadJVTemplates, persistJVTemplates, readJVAttachment, type JVTemplate, type JVAttachment, type RecurrenceFrequency } from '../lib/glPosting';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { YearDropdownDateInput } from './ui/YearDropdownDateInput';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts } from '../lib/journalDefaults';
import { getLocalTodayIso } from '../lib/utils';

interface DraftLine {
  id: string;
  accountId: string;
  accountName: string;
  debit: string;
  credit: string;
}

const newDraftLine = (): DraftLine => ({ id: crypto.randomUUID(), accountId: '', accountName: '', debit: '', credit: '' });

/**
 * Checks whether a journal voucher represents a cash payment.
 * A cash payment voucher is one where any line credits a Cash account
 * (account name contains "Cash", e.g. "Cash on Hand", "Cash in Bank").
 * Cash payments belong in the Cash Disbursements Journal, not the General Journal.
 */
function isCashPaymentVoucher(voucher: { lines: Array<{ accountName?: string; credit?: number }> }): boolean {
  const creditLines = (voucher.lines || []).filter((line) => Number(line.credit || 0) > 0);
  return creditLines.length > 0 && creditLines.every((line) => (line.accountName || '').toLowerCase().includes('cash'));
}

export function JournalVoucher() {
  const { currentClient, currentClientId, saveJournalVoucher, deleteJournalVoucher, showToast } = useAccounting();
  const { canAction: canJournalVoucherAction } = useGranularPermissions('journal_voucher');

  const today = getLocalTodayIso();
  const [date, setDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [reference, setReference] = useState('');
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([newDraftLine(), newDraftLine()]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingVoucher, setEditingVoucher] = useState<JournalVoucherType | null>(null);
  // Run 010 / T010 — recurring, templates, attachments
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<RecurrenceFrequency>('Monthly');
  const [templates, setTemplates] = useState<JVTemplate[]>([]);
  const [templateName, setTemplateName] = useState('');
  const [attachments, setAttachments] = useState<JVAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevClientIdRef = useRef<string | null>(currentClientId || null);
  useEffect(() => {
    if (currentClientId) setTemplates(loadJVTemplates(currentClientId));
    if (prevClientIdRef.current && prevClientIdRef.current !== currentClientId) {
      setEditingVoucher(null);
      setDate(getLocalTodayIso());
      setReference('');
      setMemo('');
      setLines([newDraftLine(), newDraftLine()]);
      setIsRecurring(false);
      setAttachments([]);
      setVoidTarget(null);
      setVoidReason('');
      setExpandedId(null);
    }
    prevClientIdRef.current = currentClientId || null;
  }, [currentClientId]);

  const [voidTarget, setVoidTarget] = useState<JournalVoucherType | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const [voidedLoading, setVoidedLoading] = useState(false);
  const [voidedVouchers, setVoidedVouchers] = useState<Array<{
    id: string;
    date: string;
    reference: string;
    memo: string;
    voidedAt: string | null;
    voidReason: string | null;
  }>>([]);

  const loadVoidedVouchers = async () => {
    if (!currentClientId) { setVoidedVouchers([]); return; }
    setVoidedLoading(true);
    try {
      const { data, error } = await supabase
        .from('journal_vouchers')
        .select('id, date, reference, memo, voided_at, void_reason')
        .eq('client_id', currentClientId)
        .eq('is_voided', true)
        .order('voided_at', { ascending: false })
        .limit(100);
      if (error || !Array.isArray(data)) {
        setVoidedVouchers([]);
        return;
      }
      setVoidedVouchers(data.map((r: any) => ({
        id: String(r.id),
        date: String(r.date || ''),
        reference: String(r.reference || ''),
        memo: String(r.memo || ''),
        voidedAt: r.voided_at || null,
        voidReason: r.void_reason || null,
      })));
    } catch {
      setVoidedVouchers([]);
    } finally {
      setVoidedLoading(false);
    }
  };

  useEffect(() => {
    if (showVoided) void loadVoidedVouchers();
  }, [showVoided, currentClientId]);

  if (!currentClient || !currentClientId) return null;

  const rawAccounts = currentClient.accounts && currentClient.accounts.length > 0
    ? currentClient.accounts
    : getDefaultAccountsForIndustry(
        currentClient.industry,
        currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
        {
          taxpayerClassification: currentClient.taxpayerClassification,
          vatRegistrationType: currentClient.vatRegistrationType,
        }
      );
  const accounts = getPostableCoaAccounts(rawAccounts);
  const vouchers = currentClient.journalVouchers || [];
  const isCasMode = currentClient.booksMode === 'cas';

  const startEditVoucher = (v: JournalVoucherType) => {
    if ((v as any).isVoided || (v as any).is_voided) {
      showToast('Voided journal vouchers cannot be edited.');
      return;
    }
    if (isCasMode) {
      showToast('Posted journal vouchers cannot be modified in place (CAS / BIR Annex B). Use Reverse JV or Void instead.');
      return;
    }
    const vAny = v as any;
    setEditingVoucher(v);
    setDate(String(v.date || today).slice(0, 10));
    setReference(String(v.reference || ''));
    setMemo(String(v.memo || ''));
    const mappedLines: DraftLine[] = (v.lines || []).map(l => ({
      id: l.id || crypto.randomUUID(),
      accountId: l.accountId || '',
      accountName: l.accountName || '',
      debit: Number(l.debit || 0) > 0 ? String(l.debit) : '',
      credit: Number(l.credit || 0) > 0 ? String(l.credit) : '',
    }));
    setLines(mappedLines.length >= 2 ? mappedLines : [newDraftLine(), newDraftLine()]);
    setIsRecurring(Boolean(vAny.isRecurring));
    if (vAny.recurrenceFrequency) setRecurrenceFrequency(vAny.recurrenceFrequency as RecurrenceFrequency);
    setAttachments(Array.isArray(vAny.attachments) ? vAny.attachments : []);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cancelEditVoucher = () => {
    setEditingVoucher(null);
    setDate(today);
    setReference('');
    setMemo('');
    setLines([newDraftLine(), newDraftLine()]);
    setIsRecurring(false);
    setAttachments([]);
  };

  const totalDebit = lines.reduce((s, l) => s + (parseFloat(l.debit) || 0), 0);
  const totalCredit = lines.reduce((s, l) => s + (parseFloat(l.credit) || 0), 0);
  const isBalanced = Math.abs(totalDebit - totalCredit) < 0.01 && totalDebit > 0;

  const updateLine = (id: string, patch: Partial<DraftLine>) => {
    setLines(prev => prev.map(l => l.id === id ? { ...l, ...patch } : l));
  };

  const addLine = () => setLines(prev => [...prev, newDraftLine()]);
  const removeLine = (id: string) => setLines(prev => prev.length > 2 ? prev.filter(l => l.id !== id) : prev);

  const accountComboboxOptions = accounts.map(a => ({
    id: a.id,
    label: `${a.id} — ${a.name}`,
  }));

  const getLineAccountDisplayValue = (line: DraftLine): string => {
    if (!line.accountId && !line.accountName) return '';
    const matched =
      accounts.find(a => a.id === line.accountId) ||
      accounts.find(a => a.name.trim().toLowerCase() === (line.accountName || '').trim().toLowerCase());
    if (matched) return `${matched.id} — ${matched.name}`;
    return line.accountName || line.accountId || '';
  };

  const handleAccountComboboxChange = (id: string, selectedLabel: string) => {
    const trimmed = selectedLabel.trim();
    if (!trimmed) {
      updateLine(id, { accountId: '', accountName: '' });
      return;
    }
    const acct =
      accounts.find(a => `${a.id} — ${a.name}` === trimmed) ||
      accounts.find(a => a.name.trim().toLowerCase() === trimmed.toLowerCase()) ||
      accounts.find(a => a.id.trim().toLowerCase() === trimmed.toLowerCase());
    if (acct) {
      updateLine(id, { accountId: acct.id, accountName: acct.name });
    } else {
      updateLine(id, { accountId: '', accountName: trimmed });
    }
  };

  const buildGjEntries = (voucher: JournalVoucherType): JournalEntry[] => {
    // CASH PAYMENT vouchers should NOT be recorded in the General Journal.
    // They belong in the Cash Disbursements Journal instead.
    if (isCashPaymentVoucher(voucher)) {
      return [];
    }

    const columns = currentClient.gjColumns || DEFAULT_GJ_COLUMNS;
    const colIds = new Set(columns.map(c => c.id));
    return voucher.lines.map(line => {
      const values: Record<string, string> = {};
      if (colIds.has('date')) values['date'] = voucher.date;
      if (colIds.has('particulars')) values['particulars'] = `${voucher.memo}${line.accountName ? ` - ${line.accountName}` : ''}`;
      if (colIds.has('ref_no')) values['ref_no'] = voucher.reference;
      if (colIds.has('pr')) values['pr'] = line.accountId || '';
      if (colIds.has('debit')) values['debit'] = line.debit > 0 ? line.debit.toFixed(2) : '';
      if (colIds.has('credit')) values['credit'] = line.credit > 0 ? line.credit.toFixed(2) : '';
      return { id: crypto.randomUUID(), values };
    });
  };

  // RR No. 9-2009 sequential gapless JV number suggestion (e.g. JV-2026-0001)
  const nextSequentialJvRef = (() => {
    const yr = (date || today).slice(0, 4);
    const prefix = `JV-${yr}-`;
    let maxSeq = 0;
    for (const v of vouchers) {
      const m = String(v.reference || '').match(/^JV-(\d{4})-(\d+)$/i) || String(v.reference || '').match(/^JV-?(\d+)$/i);
      if (m) {
        const seq = Number(m[m.length - 1]);
        if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
      }
    }
    return `${prefix}${String(maxSeq + 1).padStart(6, '0')}`;
  })();

  const effectiveReference = reference.trim() || nextSequentialJvRef;

  const handleSave = async () => {
    if (saving) return;
    const isEditing = Boolean(editingVoucher);
    if (!canJournalVoucherAction(isEditing ? 'edit' : 'add')) {
      showToast(`Your profile does not have permission to ${isEditing ? 'edit' : 'add'} journal vouchers.`);
      return;
    }
    if (isEditing && ((editingVoucher as any)?.isVoided || (editingVoucher as any)?.is_voided)) {
      showToast('Voided journal vouchers cannot be modified.');
      return;
    }
    if (isEditing && isCasMode) {
      showToast('Posted journal vouchers cannot be modified in place (CAS / BIR Annex B). Use Reverse JV or Void instead.');
      return;
    }
    if (!date || !effectiveReference) {
      showToast('Date and Reference are required.');
      return;
    }
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isEditing && editingVoucher?.date && isDateInLockedPeriod(currentClientId, String(editingVoucher.date))) {
      showToast(`Edit blocked: original date (${editingVoucher.date}) falls within a locked accounting period (RR No. 9-2009).`);
      return;
    }
    if (isDateInLockedPeriod(currentClientId, date)) {
      showToast(`Posting blocked: ${date} falls within a locked accounting period (RR No. 9-2009). Re-open the period first if an authorized adjustment is required.`);
      return;
    }
    const duplicate = vouchers.some(
      v => String(v.id) !== String(editingVoucher?.id || '') &&
        String(v.reference || '').trim().toLowerCase() === effectiveReference.toLowerCase()
    );
    if (duplicate) {
      showToast(`Duplicate JV Reference "${effectiveReference}". Under BIR RR No. 9-2009, voucher numbers must be unique and sequential.`);
      return;
    }

    for (const l of lines) {
      const drRaw = l.debit.trim();
      const crRaw = l.credit.trim();
      const dr = drRaw === '' ? 0 : Number(drRaw);
      const cr = crRaw === '' ? 0 : Number(crRaw);
      if (!Number.isFinite(dr) || !Number.isFinite(cr) || dr < 0 || cr < 0) {
        showToast('Debit and credit amounts must be valid non-negative numbers.');
        return;
      }
      if ((dr > 0 || cr > 0) && !l.accountName.trim()) {
        showToast('Every line with a debit or credit amount must have an account selected.');
        return;
      }
    }

    const validLines = lines.filter(l => l.accountName.trim() && (Number(l.debit || 0) > 0 || Number(l.credit || 0) > 0));
    if (validLines.length < 2) {
      showToast('Add at least two lines, each with an account and a debit or credit amount.');
      return;
    }

    const finalLines: JournalVoucherLine[] = validLines.map(l => ({
      id: l.id,
      accountId: l.accountId,
      accountName: l.accountName.trim(),
      debit: Math.round((Number(l.debit) || 0) * 100) / 100,
      credit: Math.round((Number(l.credit) || 0) * 100) / 100,
    }));
    const finalDebit = Math.round(finalLines.reduce((s, l) => s + l.debit, 0) * 100) / 100;
    const finalCredit = Math.round(finalLines.reduce((s, l) => s + l.credit, 0) * 100) / 100;
    if (finalDebit <= 0 || Math.abs(finalDebit - finalCredit) >= 0.01) {
      showToast(`Debits and credits must balance. Currently off by ₱${Math.abs(finalDebit - finalCredit).toLocaleString(undefined, { minimumFractionDigits: 2 })}.`);
      return;
    }

    let finalReference = effectiveReference;
    if (!reference.trim() && !isEditing) {
      const { serial } = await getNextDocumentSerial(currentClientId, 'JV', {
        prefix: 'JV',
        year: Number((date || today).slice(0, 4)) || new Date().getFullYear(),
        minDigits: 6,
        existingNumbers: vouchers.map((v) => String(v.reference || '')),
      });
      finalReference = serial;
    }

    const previousVoucher = editingVoucher;
    const newVoucher = {
      id: previousVoucher ? previousVoucher.id : crypto.randomUUID(),
      date,
      reference: finalReference,
      memo,
      lines: finalLines,
      ...(isRecurring ? { isRecurring: true, recurrenceFrequency, nextDate: addIntervalISO(date, recurrenceFrequency) } : { isRecurring: false, recurrenceFrequency: undefined, nextDate: undefined }),
      ...(attachments.length ? { attachments } : {}),
    } as unknown as JournalVoucherType;

    setSaving(true);
    try {
      await saveJournalVoucher(currentClientId, newVoucher, buildGjEntries(newVoucher));
      const { logAudit } = await import('../lib/accessControl');
      logAudit({
        userEmail: 'accountant',
        action: previousVoucher ? 'UPDATE_JV' : 'CREATE_JV',
        entity: 'journal_voucher',
        entityId: newVoucher.id,
        clientId: currentClientId,
        ...(previousVoucher ? {
          beforeData: {
            reference: previousVoucher.reference,
            date: previousVoucher.date,
            memo: previousVoucher.memo,
            totalDebit: (previousVoucher.lines || []).reduce((s, l) => s + Number(l.debit || 0), 0),
          },
        } : {}),
        afterData: { reference: newVoucher.reference, date: newVoucher.date, memo: newVoucher.memo, totalDebit },
        details: previousVoucher
          ? `Edited ${newVoucher.reference} (${newVoucher.date}) ₱${totalDebit.toFixed(2)} in Loose-Leaf mode`
          : `Posted ${newVoucher.reference} (${newVoucher.date}) ₱${totalDebit.toFixed(2)}`,
      });
      showToast(previousVoucher ? 'Journal voucher updated' : 'Journal voucher saved');
    } catch (err) {
      const msg = (err as any)?.message || (err instanceof Error ? err.message : '') || 'Unable to save journal voucher.';
      showToast(msg);
      return;
    } finally {
      setSaving(false);
    }

    setEditingVoucher(null);
    setReference('');
    setMemo('');
    setLines([newDraftLine(), newDraftLine()]);
    setIsRecurring(false);
    setAttachments([]);
  };

  const handleCreateReversal = async (orig: JournalVoucherType) => {
    if (saving) return;
    if (!canJournalVoucherAction('add')) { showToast('Your profile does not have permission to post reversing vouchers.'); return; }
    if ((orig as any).isVoided || (orig as any).is_voided) {
      showToast('Voided journal vouchers cannot be reversed.');
      return;
    }
    const revDate = getLocalTodayIso();
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isDateInLockedPeriod(currentClientId, revDate)) {
      showToast(`Cannot post reversal on ${revDate}: period is locked.`);
      return;
    }
    setSaving(true);
    try {
      const { serial } = await getNextDocumentSerial(currentClientId, 'JV', {
        prefix: 'JV',
        year: Number(revDate.slice(0, 4)) || new Date().getFullYear(),
        minDigits: 6,
        existingNumbers: vouchers.map((v) => String(v.reference || '')),
      });
      const revVoucher: JournalVoucherType = {
        id: crypto.randomUUID(),
        date: revDate,
        reference: serial,
        memo: `Reversal of ${orig.reference}${orig.memo ? ` (${orig.memo})` : ''}`,
        lines: orig.lines.map(l => ({
          id: crypto.randomUUID(),
          accountId: l.accountId,
          accountName: l.accountName,
          debit: Number(l.credit) || 0,
          credit: Number(l.debit) || 0,
        })),
      };
      await saveJournalVoucher(currentClientId, revVoucher, buildGjEntries(revVoucher));
      const { logAudit } = await import('../lib/accessControl');
      logAudit({
        userEmail: 'accountant',
        action: 'REVERSE_JV',
        entity: 'journal_voucher',
        entityId: revVoucher.id,
        clientId: currentClientId,
        beforeData: { reversedVoucherId: orig.id, reversedReference: orig.reference },
        afterData: { reference: revVoucher.reference, date: revVoucher.date },
        details: `Created BIR-compliant reversing voucher ${revVoucher.reference} for ${orig.reference}`,
      });
      showToast(`Reversing voucher ${revVoucher.reference} posted`);
    } catch {
      showToast('Failed to create reversing voucher');
    } finally {
      setSaving(false);
    }
  };


  const openVoidModal = async (target: JournalVoucherType) => {
    if (!canJournalVoucherAction('delete')) { showToast('Your profile does not have permission to void journal vouchers.'); return; }
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isDateInLockedPeriod(currentClientId, target.date)) {
      showToast(`Cannot void ${target.reference}: period ${target.date.slice(0, 7)} is locked under RR No. 9-2009. Post a Reversing JV in an open period instead.`);
      return;
    }
    setVoidTarget(target);
    setVoidReason('');
  };

  const confirmVoidVoucher = async () => {
    if (!voidTarget || isVoiding) return;
    setIsVoiding(true);
    const reason = voidReason.trim() || 'Voided from Journal Voucher register';
    try {
      await deleteJournalVoucher(currentClientId, voidTarget.id, reason);
      const { logAudit } = await import('../lib/accessControl');
      logAudit({
        userEmail: 'accountant',
        action: 'VOID_JV',
        entity: 'journal_voucher',
        entityId: voidTarget.id,
        clientId: currentClientId,
        beforeData: { reference: voidTarget.reference, date: voidTarget.date, memo: voidTarget.memo },
        details: `Voided voucher ${voidTarget.reference} (${voidTarget.date}): ${reason}`,
      });
      showToast(`Voided voucher ${voidTarget.reference}. Recorded in the immutable audit trail.`);
      setVoidTarget(null);
      setVoidReason('');
      if (showVoided) void loadVoidedVouchers();
    } catch (e: any) {
      console.error(e);
      showToast(e?.message || 'Failed to void voucher.');
    } finally {
      setIsVoiding(false);
    }
  };
  // ---- Run 010 / T010 handlers ----
  const handleSaveTemplate = () => {
    if (!canJournalVoucherAction('edit')) { showToast('Your profile does not have permission to manage journal voucher templates.'); return; }
    const validLines = lines.filter(l => l.accountName.trim() && (Number(l.debit || 0) > 0 || Number(l.credit || 0) > 0));
    const tplDebit = Math.round(validLines.reduce((s, l) => s + (Number(l.debit) || 0), 0) * 100) / 100;
    const tplCredit = Math.round(validLines.reduce((s, l) => s + (Number(l.credit) || 0), 0) * 100) / 100;
    if (validLines.length < 2 || !templateName.trim() || tplDebit <= 0 || Math.abs(tplDebit - tplCredit) >= 0.01) {
      showToast('Enter a template name and at least two balanced lines before saving.');
      return;
    }
    const tpl: JVTemplate = {
      id: crypto.randomUUID(), name: templateName.trim(), memo,
      lines: validLines.map(l => ({ accountId: l.accountId, accountName: l.accountName, debit: parseFloat(l.debit) || 0, credit: parseFloat(l.credit) || 0 })),
      createdAt: new Date().toISOString(),
    };
    const next = [...templates, tpl];
    setTemplates(next);
    if (currentClientId) persistJVTemplates(currentClientId, next);
    setTemplateName('');
    showToast(`Template "${tpl.name}" saved`);
  };
  const handleApplyTemplate = (tpl: JVTemplate) => {
    if (!canJournalVoucherAction('add')) { showToast('Your profile does not have permission to add journal vouchers.'); return; }
    setMemo(tpl.memo);
    setLines(tpl.lines.map(l => ({ id: crypto.randomUUID(), accountId: l.accountId, accountName: l.accountName, debit: l.debit ? String(l.debit) : '', credit: l.credit ? String(l.credit) : '' })));
    showToast(`Template "${tpl.name}" applied`);
  };
  const handleAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList: File[] = e.target.files ? Array.from(e.target.files) : [];
    if (!fileList.length) return;
    const ALLOWED_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'csv', 'xlsx', 'xls', 'docx', 'txt']);
    const BLOCKED_MIME = /(svg|html|javascript|xml)/i;
    const MAX_BYTES = 10 * 1024 * 1024;
    const read: JVAttachment[] = [];
    let rejected = 0;
    for (const f of fileList) {
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      if (!ALLOWED_EXT.has(ext) || BLOCKED_MIME.test(f.type || '') || f.size > MAX_BYTES) {
        rejected++;
        continue;
      }
      try { read.push(await readJVAttachment(f)); } catch { rejected++; }
    }
    if (rejected > 0) {
      showToast(`${rejected} file(s) skipped: only PDF, JPG/PNG/WebP, CSV, XLSX, DOCX, or TXT up to 10 MB are allowed.`);
    }
    if (read.length > 0) setAttachments(prev => [...prev, ...read]);
    e.target.value = '';
  };
  const handleGenerateNext = async (v: JournalVoucherType & { nextDate?: string; recurrenceFrequency?: RecurrenceFrequency }) => {
    if (saving) return;
    if (!canJournalVoucherAction('add')) { showToast('Your profile does not have permission to generate journal vouchers.'); return; }
    if ((v as any).isVoided || (v as any).is_voided) {
      showToast('Voided journal vouchers cannot generate recurring entries.');
      return;
    }
    const freq = v.recurrenceFrequency || 'Monthly';
    const nextRunDate = v.nextDate || addIntervalISO(v.date || today, freq);
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isDateInLockedPeriod(currentClientId, nextRunDate)) {
      showToast(`Posting blocked: ${nextRunDate} falls within a locked accounting period (RR No. 9-2009).`);
      return;
    }
    setSaving(true);
    try {
      const { serial } = await getNextDocumentSerial(currentClientId, 'JV', {
        prefix: 'JV',
        year: Number(nextRunDate.slice(0, 4)) || new Date().getFullYear(),
        minDigits: 6,
        existingNumbers: vouchers.map((x) => String(x.reference || '')),
      });
      const generated: any = {
        ...v,
        id: crypto.randomUUID(),
        reference: serial,
        date: nextRunDate,
        lines: (v.lines || []).map(l => ({ ...l, id: crypto.randomUUID() })),
        isRecurring: false,
        nextDate: undefined,
        recurrenceFrequency: undefined,
        attachments: undefined,
        parentVoucherId: v.id,
      };
      const updatedTemplate: any = { ...v, isRecurring: true, recurrenceFrequency: freq, nextDate: addIntervalISO(nextRunDate, freq) };
      await saveJournalVoucher(currentClientId, updatedTemplate, buildGjEntries(updatedTemplate));
      await saveJournalVoucher(currentClientId, generated, buildGjEntries(generated));
      showToast(`Generated recurring voucher ${serial} for ${generated.date}`);
    } catch {
      showToast('Failed to generate recurring voucher');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="Journal Voucher" icon={<FileSignature className="w-5 h-5 text-cyan-500" />} />
      <div className="p-4 md:p-6 flex-1">
      {(canJournalVoucherAction('add') || Boolean(editingVoucher)) && <section>
      {editingVoucher && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <div className="font-semibold">
            Editing Journal Voucher <span className="font-mono font-bold">{editingVoucher.reference}</span> (Loose-Leaf Mode · changes will be recorded in the audit log)
          </div>
          <button
            type="button"
            onClick={cancelEditVoucher}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"
          >
            <X className="w-3.5 h-3.5" /> Cancel Edit
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4 bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-100 dark:border-slate-700">
        <div>
          <label className="form-label">Date</label>
          <YearDropdownDateInput value={date} onChange={value => setDate(value)} className="form-input" />
        </div>
        <div>
          <label className="form-label">Reference (auto-sequential if blank)</label>
          <input type="text" value={reference} onChange={e => setReference(e.target.value)} placeholder={nextSequentialJvRef} className="form-input font-mono" />
        </div>
        <div>
          <label className="form-label">Memo</label>
          <input type="text" value={memo} onChange={e => setMemo(e.target.value)} placeholder="Purpose of this voucher" className="form-input" />
        </div>
      </div>

      {/* Run 010 / T010 — recurring + templates + attachments */}
      <div className="flex flex-wrap items-end gap-3 mb-4 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-100 dark:border-slate-700">
        <label className="flex items-center gap-2 cursor-pointer mb-1">
          <input type="checkbox" className="w-4 h-4 rounded accent-cyan-600" checked={isRecurring} onChange={e => setIsRecurring(e.target.checked)} />
          <span className="text-xs font-bold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5"><RefreshCw className="w-3.5 h-3.5" /> Recurring entry</span>
        </label>
        {isRecurring && (
          <select value={recurrenceFrequency} onChange={e => setRecurrenceFrequency(e.target.value as RecurrenceFrequency)} className="form-input !py-1.5 !text-xs">
            <option value="Monthly">Monthly</option>
            <option value="Quarterly">Quarterly</option>
            <option value="Annually">Annually</option>
          </select>
        )}
        <span className="w-px h-6 bg-slate-200 dark:bg-slate-700" />
        <input type="text" value={templateName} onChange={e => setTemplateName(e.target.value)} placeholder="Template name" className="form-input !py-1.5 !text-xs !w-40" />
        <button type="button" onClick={handleSaveTemplate} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200">
          <Save className="w-3.5 h-3.5" /> Save as Template
        </button>
        {templates.length > 0 && (
          <select onChange={e => { const t = templates.find(x => x.id === e.target.value); if (t) handleApplyTemplate(t); e.target.value = ''; }} defaultValue="" className="form-input !py-1.5 !text-xs !w-44">
            <option value="" disabled>Load template…</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        <span className="w-px h-6 bg-slate-200 dark:bg-slate-700" />
        <button type="button" onClick={() => fileInputRef.current?.click()} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200">
          <Paperclip className="w-3.5 h-3.5" /> Attach{attachments.length > 0 && ` (${attachments.length})`}
        </button>
        <input ref={fileInputRef} type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xlsx,.xls,.docx,.txt" className="hidden" onChange={handleAttachmentUpload} />
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 w-full">
            {attachments.map((a, i) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-cyan-50 dark:bg-cyan-950/30 text-cyan-700 dark:text-cyan-300 text-[10px] font-semibold">
                <Paperclip className="w-3 h-3" /> {a.name}
                <button type="button" onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))} className="hover:text-red-500 font-bold">×</button>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-xl p-3 mb-4 text-xs text-amber-800 dark:text-amber-300">
        <strong>Note:</strong> Journal vouchers that credit a <strong>Cash</strong> account (cash payments) are recorded in the <strong>Cash Disbursements Journal</strong>, not in the General Journal. Only non-cash adjusting and transfer entries will appear in the General Journal.
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-visible mb-4">
        <div className="overflow-visible">
<table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase tracking-wider font-bold">
              <th className="px-3 py-2.5 text-left">Account</th>
              <th className="px-3 py-2.5 text-right w-32">Debit</th>
              <th className="px-3 py-2.5 text-right w-32">Credit</th>
              <th className="px-3 py-2.5 w-10"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {lines.map(line => (
              <tr key={line.id}>
                <td className="px-2 py-1.5">
                  {accounts.length > 0 ? (
                    <Combobox
                      value={getLineAccountDisplayValue(line)}
                      onChange={v => handleAccountComboboxChange(line.id, v)}
                      options={accountComboboxOptions}
                      placeholder="Type or choose an account…"
                      selectionOnly={true}
                      inputClassName="form-input bg-blue-50 dark:bg-blue-900/10 border-blue-200 dark:border-blue-900/50 font-bold text-blue-800 dark:text-blue-300 !py-1.5 text-xs min-w-[200px]"
                    />
                  ) : (
                    <input
                      type="text"
                      value={line.accountName}
                      onChange={e => updateLine(line.id, { accountName: e.target.value })}
                      placeholder="Account title"
                      className="w-full bg-transparent border border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-cyan-500 rounded px-2 py-1.5 outline-none"
                    />
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="number"
                    value={line.debit}
                    onChange={e => updateLine(line.id, { debit: e.target.value, credit: e.target.value ? '' : line.credit })}
                    placeholder="0.00"
                    className="w-full text-right font-mono bg-transparent border border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-cyan-500 rounded px-2 py-1.5 outline-none"
                  />
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="number"
                    value={line.credit}
                    onChange={e => updateLine(line.id, { credit: e.target.value, debit: e.target.value ? '' : line.debit })}
                    placeholder="0.00"
                    className="w-full text-right font-mono bg-transparent border border-transparent hover:border-slate-300 dark:hover:border-slate-600 focus:border-cyan-500 rounded px-2 py-1.5 outline-none"
                  />
                </td>
                <td className="px-2 py-1.5 text-center">
                  <button onClick={() => removeLine(line.id)} disabled={lines.length <= 2} className="p-1 text-slate-300 hover:text-red-500 disabled:opacity-30 disabled:cursor-not-allowed rounded transition">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 dark:bg-slate-800/50 font-bold border-t-2 border-slate-200 dark:border-slate-700">
            <tr>
              <td className="px-3 py-2.5 text-right">Total</td>
              <td className="px-3 py-2.5 text-right font-mono">₱{totalDebit.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
              <td className="px-3 py-2.5 text-right font-mono">₱{totalCredit.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
</div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <button onClick={addLine} className="text-xs font-bold text-cyan-700 dark:text-cyan-400 border border-cyan-200 dark:border-cyan-800 rounded-lg px-3 py-1.5 hover:bg-cyan-50 dark:hover:bg-cyan-950/20 transition flex items-center gap-1.5">
          <Plus className="w-3.5 h-3.5" /> Add Line
        </button>
        <div className={`px-4 py-2 rounded-xl font-bold flex items-center gap-2 text-xs ${
          totalDebit === 0 && totalCredit === 0
            ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
            : isBalanced
              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
              : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
        }`}>
          {totalDebit === 0 && totalCredit === 0
            ? <>Enter debit &amp; credit amounts</>
            : isBalanced
              ? <><Check className="w-4 h-4" /> Balanced</>
              : <><X className="w-4 h-4" /> Out of Balance: ₱{Math.abs(totalDebit - totalCredit).toLocaleString(undefined, { minimumFractionDigits: 2 })}</>}
        </div>
      </div>

      <button
        onClick={handleSave}
        disabled={!isBalanced || saving}
        className="w-full bg-cyan-600 hover:bg-cyan-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold py-3 rounded-xl transition-colors shadow-sm shadow-cyan-500/20 flex justify-center items-center gap-2 mb-8"
      >
        {saving ? 'Saving…' : editingVoucher ? <><Save className="w-5 h-5" /> Update Journal Voucher</> : <><Plus className="w-5 h-5" /> Save Journal Voucher</>}
      </button>

      </section>}

      <div className="flex items-center justify-between gap-2 mb-3">
        <h3 className="text-sm font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider">Voucher Register</h3>
        <button
          type="button"
          onClick={() => setShowVoided(prev => !prev)}
          className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg border transition-colors ${
            showVoided
              ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300'
              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300'
          }`}
        >
          <Eye className="w-3.5 h-3.5" />
          {showVoided ? 'Hide Voided' : 'Show Voided'}
        </button>
      </div>
      <div className="space-y-2">
        {vouchers.length === 0 && (
          <div className="text-center py-8 text-slate-400 text-sm">No journal vouchers saved yet.</div>
        )}
        {[...vouchers].reverse().map(v => {
          const vTotal = v.lines.reduce((s, l) => s + l.debit, 0);
          const isExpanded = expandedId === v.id;
          const isCashPayment = isCashPaymentVoucher(v);
          const vAny = v as any;
          const canGenerateNext = Boolean(vAny.isRecurring);
          const isDueNow = Boolean(vAny.isRecurring && vAny.nextDate && vAny.nextDate <= today);
          return (
            <div key={v.id} className="bg-white dark:bg-slate-900/20 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 cursor-pointer" onClick={() => setExpandedId(isExpanded ? null : v.id)}>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono font-bold text-slate-500">{v.date}</span>
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-200">{v.reference}</span>
                  {v.memo && <span className="text-xs text-slate-400 italic">"{v.memo}"</span>}
                  {isCashPayment && (
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                      Cash Payment · CDJ only
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-black text-slate-700 dark:text-slate-300">₱{vTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                  {canGenerateNext && canJournalVoucherAction('add') && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={(e) => { e.stopPropagation(); void handleGenerateNext(vAny); }}
                      title={vAny.nextDate ? `Generate next recurring voucher for ${vAny.nextDate}` : 'Generate next recurring voucher'}
                      className={`inline-flex items-center gap-1 text-[10px] font-bold rounded-lg px-2 py-1 border transition ${
                        isDueNow
                          ? 'bg-cyan-600 text-white border-cyan-600 hover:bg-cyan-700'
                          : 'text-cyan-700 dark:text-cyan-400 border-cyan-200 dark:border-cyan-800 hover:bg-cyan-50 dark:hover:bg-cyan-950/20'
                      }`}
                    >
                      <RefreshCw className="w-3 h-3" /> Generate Next
                    </button>
                  )}
                  {vAny.isRecurring && (
                    <span className="text-[10px] font-bold text-cyan-600 dark:text-cyan-400">
                      Recurring · {vAny.recurrenceFrequency || 'Monthly'}{vAny.nextDate ? ` · Next ${vAny.nextDate}` : ''}
                    </span>
                  )}
                  {vAny.attachments?.length > 0 && <span className="text-[10px] text-slate-400 inline-flex items-center gap-0.5"><Paperclip className="w-3 h-3" />{vAny.attachments.length}</span>}
                  {!isCasMode && canJournalVoucherAction('edit') && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); startEditVoucher(v); }}
                      title="Edit journal voucher (Loose-Leaf mode, open periods only)"
                      className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded border border-cyan-200 dark:border-cyan-800 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/30 transition"
                    >
                      <Pencil className="w-3 h-3" /> Edit
                    </button>
                  )}
                  {canJournalVoucherAction('add') && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={(e) => { e.stopPropagation(); void handleCreateReversal(v); }}
                      title="Post a BIR-compliant reversing voucher (swaps Debits & Credits)"
                      className="text-[10px] font-bold px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                      Reverse JV
                    </button>
                  )}
                  {canJournalVoucherAction('delete') && <button type="button" onClick={(e) => { e.stopPropagation(); void openVoidModal(v); }} title="Void voucher (recorded in audit log)" className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-md transition">
                    <Ban className="w-3 h-3" /> Void
                  </button>}
                  {isExpanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                </div>
              </div>
              {isExpanded && (
                <div className="border-t border-slate-100 dark:border-slate-800 px-4 py-3">
                  <div className="overflow-x-auto">
<table className="w-full text-xs">
                    <thead>
                      <tr className="text-slate-400 uppercase text-[10px]">
                        <th className="text-left py-1">Account</th>
                        <th className="text-right py-1">Debit</th>
                        <th className="text-right py-1">Credit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.lines.map(l => (
                        <tr key={l.id} className="border-t border-slate-50 dark:border-slate-800/50">
                          <td className="py-1.5">{l.accountName}</td>
                          <td className="py-1.5 text-right font-mono">{l.debit > 0 ? l.debit.toLocaleString(undefined, { minimumFractionDigits: 2 }) : '—'}</td>
                          <td className="py-1.5 text-right font-mono">{l.credit > 0 ? l.credit.toLocaleString(undefined, { minimumFractionDigits: 2 }) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
</div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showVoided && (
        <div className="mt-6 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/10 p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="text-xs font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
              Voided Journal Vouchers (BIR Audit Trail · Read-Only)
            </div>
            <button
              type="button"
              onClick={() => void loadVoidedVouchers()}
              disabled={voidedLoading}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${voidedLoading ? 'animate-spin' : ''}`} />
              {voidedLoading ? 'Loading…' : 'Refresh'}
            </button>
          </div>
          {voidedVouchers.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
              {voidedLoading ? 'Loading voided vouchers…' : 'No voided journal vouchers recorded for this client.'}
            </div>
          ) : (
            <div className="space-y-2">
              {voidedVouchers.map(v => (
                <div key={v.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-200/70 dark:border-rose-900/50 bg-white dark:bg-slate-900/60 px-3.5 py-2.5 text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">VOID</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{v.reference}</span>
                      <span className="font-mono text-slate-500">{v.date}</span>
                      {v.memo && <span className="italic text-slate-500 dark:text-slate-400">"{v.memo}"</span>}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Voided {v.voidedAt ? new Date(v.voidedAt).toLocaleString() : '—'}
                      {v.voidReason ? ` · Reason: ${v.voidReason}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <Modal
        open={Boolean(voidTarget)}
        onClose={() => { if (!isVoiding) { setVoidTarget(null); setVoidReason(''); } }}
        title={`Void Voucher ${voidTarget?.reference || ''}`}
      >
        <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300">
          <p>
            BIR RR No. 9-2009 / Annex B prohibits erasing posted journal vouchers. Confirming will soft-void this voucher, remove it from active ledger balances, and preserve it in the immutable audit trail.
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Reason for voiding <span className="text-slate-400 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="e.g., Incorrect account posting, duplicate entry"
              className="form-input w-full"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={isVoiding}
              onClick={() => { setVoidTarget(null); setVoidReason(''); }}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isVoiding}
              onClick={() => void confirmVoidVoucher()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
            >
              <Ban className="w-3.5 h-3.5" />
              {isVoiding ? 'Voiding…' : 'Confirm Void'}
            </button>
          </div>
        </div>
      </Modal>
          </div>
    </div>
  );
}
