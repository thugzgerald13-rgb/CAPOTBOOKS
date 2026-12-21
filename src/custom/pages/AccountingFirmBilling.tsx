import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { loadFirmEngagements, type FirmClientEngagement } from '../../lib/firmPracticeStore';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAccounting } from '../../context/AccountingContext';
import { formatTIN } from '../../lib/utils';
import { CreditCard, Plus, Trash2, RefreshCw, CheckCircle2, FileDown, Link2, Bell, FileSignature, Printer, Mail, ArrowLeft, ArrowRight, Save, Eye, X, Ban, Pencil, UserPlus } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { getNextDocumentSerial } from '../../lib/documentSequences';
import { getTransmissionByInvoice } from '../../lib/eisStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { DEFAULT_CRJ_COLUMNS } from '../../components/CashReceiptsJournal';
import type { BillingInvoice, BillingInvoiceLineItem, DebitCreditMemo, JournalEntry, InvoiceTemplate } from '../../types';
import { copyPaymentMessage, openPaymentReminderEmail, downloadTemplatedInvoicePdf, printTemplatedInvoice, downloadCreditDebitMemoPdf, printCreditDebitMemo } from '../../lib/invoicePdf';
import { toast } from '../../components/ui/Toast';
import { SoaTab } from '../../components/SoaTab';
import { SoaExcelImportModal } from '../../components/SoaExcelImportModal';
import { EditBillingInvoiceModal } from '../../components/EditBillingInvoiceModal';
import { useAuth } from '../../context/AuthContext';
import { isFeatureVisible, useFeatureVisibility } from '../../lib/featureVisibility';
import { FileSpreadsheet } from 'lucide-react';
import { TemplateEditor } from '../../components/TemplateEditor';
import { listTemplatesFor, getTemplate } from '../../lib/invoiceTemplates';
import { useGranularPermissions } from '../../lib/useGranularPermissions';
import { YearDropdownDateInput } from '../../components/ui/YearDropdownDateInput';
import { Modal } from '../../components/ui/Modal';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts } from '../../lib/journalDefaults';


function addInterval(dateStr: string, frequency: 'Monthly' | 'Quarterly' | 'Annually', intervals = 1): string {
  // Clamp month-end dates (e.g. Jan 31 → Feb 28/29) instead of overflowing
  // into the following month. UTC avoids browser timezone shifts for date-only values.
  const [year, month, day] = dateStr.split('-').map(Number);
  const monthOffset = (frequency === 'Monthly' ? 1 : frequency === 'Quarterly' ? 3 : 12) * Math.max(1, intervals);
  const targetMonth = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
  const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate();
  targetMonth.setUTCDate(Math.min(day, lastDay));
  return targetMonth.toISOString().slice(0, 10);
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00Z`).getTime();
  const end = new Date(`${endDate}T00:00:00Z`).getTime();
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

const money = (value: number) => `₱${(Number(value) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const roundMoney = (value: number) => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

/** Allocate the invoice's discounted gross amount across lines in cents. */
function allocateBillingLineGrossAmounts(lines: BillingInvoiceLineItem[], grossTotal: number): number[] {
  const rawSubtotal = lines.reduce((sum, line) => sum + Math.max(0, Number(line.amount ?? (Number(line.qty || 0) * Number(line.unitPrice || 0))) || 0), 0);
  let allocated = 0;
  return lines.map((line, index) => {
    const rawAmount = Math.max(0, Number(line.amount ?? (Number(line.qty || 0) * Number(line.unitPrice || 0))) || 0);
    const share = rawSubtotal > 0 ? rawAmount / rawSubtotal : (lines.length ? 1 / lines.length : 0);
    const lineGross = index === lines.length - 1
      ? roundMoney(grossTotal - allocated)
      : roundMoney(grossTotal * share);
    allocated = roundMoney(allocated + lineGross);
    return lineGross;
  });
}

export default function AccountingFirmBilling() {
  const { clients, ownerClientId, setCurrentClientId, currentClient, currentClientId, saveClient, saveBillingInvoice, deleteBillingInvoice, saveDebitCreditMemo, deleteDebitCreditMemo, saveSale, deleteSale, saveJournalEntry, saveTinEntry, showToast, businessProfile } = useAccounting();
  const invoices: BillingInvoice[] = currentClient?.billingInvoices || [];
  const location = useLocation();
  const isFirmBooks = Boolean(ownerClientId && currentClientId === ownerClientId);
  const isExternalClient = Boolean(ownerClientId && currentClientId && currentClientId !== ownerClientId);
  const billClientParam = useMemo(() => new URLSearchParams(location.search).get('billClient') || '', [location.search]);
  const [billClientId, setBillClientId] = useState('');
  const [engagements, setEngagements] = useState<Record<string, FirmClientEngagement>>({});
  const [prefilledEngagement, setPrefilledEngagement] = useState<FirmClientEngagement | null>(null);
  const billableClients = useMemo(
    () => Object.values(clients || {}).filter(c => c.id !== ownerClientId),
    [clients, ownerClientId]
  );
  // Invoices issued inside a client workspace belong to that active client,
  // falling back to the user's own business profile only for missing fields.
  const issuerProfile = currentClient ? {
    ...businessProfile,
    ...currentClient,
    name: currentClient.name || businessProfile?.name || '',
    registeredName: currentClient.name || businessProfile?.registeredName || '',
    tradeName: currentClient.name || currentClient.tradeName || businessProfile?.tradeName || '',
    tin: currentClient.tin || businessProfile?.tin || '',
    address: [currentClient.substreet, currentClient.street, currentClient.barangay, currentClient.district, currentClient.city, currentClient.zipCode].filter(Boolean).join(', ') || businessProfile?.address || '',
  } : businessProfile;
  const navigate = useNavigate();
  const { canAction: canBillingAction, canDropdownOption: canBillingDropdown } = useGranularPermissions('billing');
  const { canAction: canEisAction } = useGranularPermissions('eis_center');
  const { canAction: canTinLibraryAction } = useGranularPermissions('tinlibrary');
  const billingPaymentOptions = [
    { value: 'Cash', label: 'Cash', permission: 'cash' },
    { value: 'Check', label: 'Check', permission: 'check' },
    { value: 'E-Payment', label: 'E-Payment', permission: 'e_payment' },
    { value: 'Bank Transfer', label: 'Bank Transfer', permission: 'bank_transfer' },
    { value: 'Credit Card', label: 'Credit Card', permission: 'credit_card' },
  ].filter((option) => canBillingDropdown('payment_type', option.permission));
  const canInvoiceTab = canBillingDropdown('document_type', 'invoice');
  const canSoaTab = canBillingDropdown('document_type', 'statement_of_account');
  const canEInvoiceTab = canEisAction('view');
  const eisBadgeFor = (invoiceId: string) => {
    const t = currentClientId ? getTransmissionByInvoice(currentClientId, invoiceId) : undefined;
    if (!t) return null;
    const map: Record<string, { label: string; cls: string }> = {
      queued: { label: 'EIS Queued', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
      submitted: { label: 'EIS Submitted', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
      accepted: { label: 'EIS Accepted', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
      rejected: { label: 'EIS Rejected', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
      cancelled: { label: 'EIS Cancelled', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
    };
    const s = map[t.status];
    if (!s) return null;
    return <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border ${s.cls}`} title={`EisUniqueId: ${t.eisUniqueId}`}>{s.label}</span>;
  };

  const getLocalTodayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const today = getLocalTodayIso();

  // Bill creation state. Entered line amounts are VAT-inclusive for VATable invoices.
  const [invoiceStep, setInvoiceStep] = useState<1 | 2 | 3 | 4>(1);
  const [date, setDate] = useState(today);
  const [dueDate, setDueDate] = useState(addDays(today, 14));
  const [invoiceNo, setInvoiceNo] = useState('');
  const [customerTin, setCustomerTin] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const defaultBillingVatType = (() => {
    const reg = String(currentClient?.vatRegistrationType || '').toLowerCase();
    if (reg === 'non-vat') return 'Non-VAT';
    if (reg === 'exempt') return 'VAT Exempt';
    if (reg === 'zero-rated') return 'Zero-Rated';
    return 'VATable';
  })();
  const [vatType, setVatType] = useState(defaultBillingVatType);

  useEffect(() => {
    setVatType(defaultBillingVatType);
  }, [defaultBillingVatType]);
  const [lineItems, setLineItems] = useState<BillingInvoiceLineItem[]>([{ id: crypto.randomUUID(), description: '', natureBilling: 'Income', advanceAccountId: '', advanceAccountTitle: '', postingAccountTitle: '', qty: 1, unitPrice: 0, amount: 0 }]);
  const [discountPercent, setDiscountPercent] = useState('0');
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<'Monthly' | 'Quarterly' | 'Annually'>('Monthly');
  const [recordedInvoice, setRecordedInvoice] = useState<BillingInvoice | null>(null);
  const [isSavingInvoice, setIsSavingInvoice] = useState(false);
  const [isSavingAdvanceAccount, setIsSavingAdvanceAccount] = useState(false);
  const [generatingRecurringId, setGeneratingRecurringId] = useState<string | null>(null);
  const generatingRecurringRef = useRef(false);
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [newCustomerTin, setNewCustomerTin] = useState('');
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerAddress, setNewCustomerAddress] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [isSavingNewCustomer, setIsSavingNewCustomer] = useState(false);

  const [statusFilter, setStatusFilter] = useState<'All' | 'Outstanding' | 'Partial' | 'Overdue' | 'Paid' | 'Recurring'>('All');
  const [payingId, setPayingId] = useState<string | null>(null);
  const [payPaymentType, setPayPaymentType] = useState('Cash');
  const [payAmountInput, setPayAmountInput] = useState<string>('');
  const [payReceiptNo, setPayReceiptNo] = useState<string>('');
  const [showAdvancesModal, setShowAdvancesModal] = useState<boolean>(false);
  const [advancesSearch, setAdvancesSearch] = useState<string>('');
  const [advancesTab, setAdvancesTab] = useState<'all' | 'bir' | 'statutory' | 'other'>('all');
  const [selectedAdvancePurchaseIds, setSelectedAdvancePurchaseIds] = useState<string[]>([]);
  const [birAdvanceAccountId, setBirAdvanceAccountId] = useState<string>('');
  const [statutoryAdvanceAccountId, setStatutoryAdvanceAccountId] = useState<string>('');
  // The E-Invoice tab is intentionally hidden; EIS actions remain available where permitted.
  const { isAdmin } = useAuth();
  useFeatureVisibility();
  const canUseSoaExcelImport = isAdmin || isFeatureVisible('soa-excel-import');
  const [soaExcelImportOpen, setSoaExcelImportOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<BillingInvoice | null>(null);
  const [activeTab, setActiveTab] = useState<'billing' | 'soa' | 'memos'>('billing');
  const [memoType, setMemoType] = useState<'credit' | 'debit'>('credit');
  const [memoNo, setMemoNo] = useState('');
  const [memoDate, setMemoDate] = useState(today);
  const [memoInvoiceId, setMemoInvoiceId] = useState('');
  const [memoInvoiceNo, setMemoInvoiceNo] = useState('');
  const [memoPartyName, setMemoPartyName] = useState('');
  const [memoPartyTin, setMemoPartyTin] = useState('');
  const [memoPartyAddress, setMemoPartyAddress] = useState('');
  const [memoVatType, setMemoVatType] = useState('VATable');
  const [memoAmount, setMemoAmount] = useState('');
  const [memoReason, setMemoReason] = useState('');
  const [isSavingMemo, setIsSavingMemo] = useState(false);
  const debitCreditMemos: DebitCreditMemo[] = currentClient?.debitCreditMemos || [];
  const [templateId, setTemplateId] = useState<string>('builtin-standard-blue');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<InvoiceTemplate | null>(null);
  const templates = useMemo(() => currentClientId ? listTemplatesFor(currentClientId, 'billing') : [], [currentClientId, activeTab]);
  const selectedTemplate = useMemo(() => currentClientId ? getTemplate(currentClientId, templateId) : getTemplate('', templateId), [currentClientId, templateId]);

  const coaAccounts = useMemo(() => {
    if (!currentClient) return [];
    return currentClient.accounts?.length
      ? currentClient.accounts
      : getDefaultAccountsForIndustry(currentClient.industry, currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric');
  }, [currentClient?.accounts, currentClient?.industry, currentClient?.coaFormat]);

  const postableAccounts = useMemo(() => getPostableCoaAccounts(coaAccounts), [coaAccounts]);
  // The company default for Advances must be a postable detail account whose
  // hierarchy descends from the TRADE AND OTHER RECEIVABLES COA group.
  // Normalize '&' and punctuation so both "TRADE & OTHER RECEIVABLES" and
  // "TRADE AND OTHER RECEIVABLES" match imported/custom charts.
  const advanceAccountOptions = useMemo(() => {
    const normalizeGroupTitle = (value: unknown) => String(value || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/&/g, ' AND ')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();
    const targetGroupIds = new Set(
      coaAccounts
        .filter(account => normalizeGroupTitle(account.name) === 'TRADE AND OTHER RECEIVABLES')
        .map(account => String(account.id))
    );
    if (!targetGroupIds.size) return [];

    const accountsById = new Map(coaAccounts.map(account => [String(account.id), account]));
    return postableAccounts.filter(account => {
      let parentId = account.parentId ? String(account.parentId) : '';
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        if (targetGroupIds.has(parentId)) return true;
        visited.add(parentId);
        parentId = String(accountsById.get(parentId)?.parentId || '');
      }
      return false;
    });
  }, [coaAccounts, postableAccounts]);
  const defaultAdvanceAccount = advanceAccountOptions.find(account => String(account.id) === String(currentClient?.defaultAdvanceAccountId || ''));
  const defaultAdvanceAccountId = defaultAdvanceAccount ? String(defaultAdvanceAccount.id) : '';
  const defaultAdvanceAccountTitle = defaultAdvanceAccount?.name || '';

  // Persist per-category default Advance Accounts (BIR Tax vs Statutory) per firm client.
  useEffect(() => {
    if (!currentClientId) return;
    try {
      const savedBir = localStorage.getItem(`capotbooks_firm_adv_acct_${currentClientId}_bir`) || '';
      const savedStat = localStorage.getItem(`capotbooks_firm_adv_acct_${currentClientId}_statutory`) || '';
      const validBir = advanceAccountOptions.find(a => String(a.id) === savedBir)
        || advanceAccountOptions.find(a => /\bbir\b|tax/i.test(String(a.name || '')));
      const validStat = advanceAccountOptions.find(a => String(a.id) === savedStat)
        || advanceAccountOptions.find(a => /\b(sss|hdmf|pag[\s-]?ibig|philhealth|phic|statutory)\b/i.test(String(a.name || '')));
      setBirAdvanceAccountId(validBir ? String(validBir.id) : '');
      setStatutoryAdvanceAccountId(validStat ? String(validStat.id) : '');
    } catch {
      // ignore storage read errors
    }
  }, [currentClientId, advanceAccountOptions]);

  const handleSaveCategoryAdvanceAccount = (category: 'bir' | 'statutory', accountId: string) => {
    if (!canBillingAction('edit')) {
      showToast('Your profile does not have permission to change default Advance Accounts.');
      return;
    }
    const selected = advanceAccountOptions.find(a => String(a.id) === accountId);
    const nextId = selected ? String(selected.id) : '';
    if (category === 'bir') setBirAdvanceAccountId(nextId);
    else setStatutoryAdvanceAccountId(nextId);
    if (currentClientId) {
      try {
        localStorage.setItem(`capotbooks_firm_adv_acct_${currentClientId}_${category}`, nextId);
      } catch {
        // ignore storage write errors
      }
    }
    const label = category === 'bir' ? 'BIR Tax Advances' : 'Statutory Advances (SSS / PHIC / HDMF)';
    showToast(selected ? `Default ${label} account saved: ${selected.name}.` : `Default ${label} account cleared.`);
  };

  const getDefaultAdvanceAccountFor = (category?: 'bir' | 'statutory' | 'other') => {
    if (category === 'bir') {
      const match = advanceAccountOptions.find(a => String(a.id) === birAdvanceAccountId);
      if (match) return { id: String(match.id), title: match.name };
    }
    if (category === 'statutory') {
      const match = advanceAccountOptions.find(a => String(a.id) === statutoryAdvanceAccountId);
      if (match) return { id: String(match.id), title: match.name };
    }
    return { id: defaultAdvanceAccountId, title: defaultAdvanceAccountTitle };
  };

  const classifyAdvanceCategory = (text: string): 'bir' | 'statutory' | 'other' => {
    if (/\b(bir|efps|ebir|ebirforms|2550[mq]?|2551[mq]?|1601[cef]|1604[cef]|1701[aq]?|1702[q]?|0619[ef]|0605|2307|2000|withholding\s+tax|income\s+tax|percentage\s+tax|vat\s+payment|bir\s+tax)\b/i.test(text)) {
      return 'bir';
    }
    if (/\b(sss|hdmf|pag[\s-]?ibig|philhealth|phic|prn|statutory|social\s+security|mandatory\s+contribution)\b/i.test(text)) {
      return 'statutory';
    }
    return 'other';
  };

  // Accounting-firm helper: find disbursements in Purchases/CDJ posted to any
  // Advance / Receivable account (or SSS/HDMF/PhilHealth/BIR advance) that have
  // not yet been pulled into an existing Billing Invoice.
  const unbilledAdvances = useMemo(() => {
    const billedPurchaseIds = new Set<string>();
    invoices.forEach(inv => {
      (inv.lineItems || []).forEach(li => {
        if (li.sourcePurchaseId) billedPurchaseIds.add(String(li.sourcePurchaseId));
      });
    });
    const currentDraftIds = new Set(
      lineItems.map(li => li.sourcePurchaseId).filter((x): x is string => Boolean(x))
    );
    const advTitles = new Set(
      advanceAccountOptions.map(a => String(a.name || '').trim().toLowerCase()).filter(Boolean)
    );
    return (currentClient?.purchases || [])
      .filter((p: any) => {
        const pid = String(p.id);
        if (billedPurchaseIds.has(pid) || currentDraftIds.has(pid)) return false;
        const acctLower = String(p.accountTitle || '').trim().toLowerCase();
        const detailsLower = `${p.supplierName || ''} ${p.transactionDetails || ''} ${p.invoiceNo || ''}`.toLowerCase();
        const isAdvAccount = advTitles.has(acctLower) || /advance|reimburs|receivable|due from client/i.test(acctLower);
        const isStatutoryKeyword = /\b(sss|hdmf|pag-?ibig|philhealth|phic|bir|efps|ebir|2550|2551|1601|1701|1702|0619|0605|prn)\b/i.test(detailsLower);
        return isAdvAccount || (isStatutoryKeyword && /advance|receivable|payable|tax|statutory/i.test(acctLower));
      })
      .map((p: any) => ({
        ...p,
        advanceCategory: classifyAdvanceCategory(`${p.supplierName || ''} ${p.accountTitle || ''} ${p.transactionDetails || ''} ${p.invoiceNo || ''}`),
      }))
      .sort((a: any, b: any) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [advanceAccountOptions, currentClient?.purchases, invoices, lineItems]);

  const handleImportSelectedAdvances = () => {
    if (selectedAdvancePurchaseIds.length === 0) return;
    const chosen = unbilledAdvances.filter((p: any) => selectedAdvancePurchaseIds.includes(String(p.id)));
    const newLines: BillingInvoiceLineItem[] = chosen.map((p: any) => {
      const cat: 'bir' | 'statutory' | 'other' = p.advanceCategory || 'other';
      const matchedOpt = advanceAccountOptions.find(
        a => String(a.name || '').trim().toLowerCase() === String(p.accountTitle || '').trim().toLowerCase()
      );
      const catDefault = getDefaultAdvanceAccountFor(cat);
      const refPart = p.invoiceNo ? ` (${p.invoiceNo})` : '';
      const detailPart = p.transactionDetails ? ` — ${p.transactionDetails}` : '';
      const prefix = cat === 'bir' ? 'Reimbursement (BIR)' : cat === 'statutory' ? 'Reimbursement (Statutory)' : 'Reimbursement';
      const desc = `${prefix}: ${p.supplierName || p.accountTitle || 'Client Advance'}${refPart}${detailPart}`;
      const amt = Number(p.amount || 0);
      return {
        id: crypto.randomUUID(),
        description: desc,
        natureBilling: 'Advances',
        advanceCategory: cat,
        advanceAccountId: matchedOpt ? String(matchedOpt.id) : catDefault.id,
        advanceAccountTitle: matchedOpt ? matchedOpt.name : catDefault.title,
        postingAccountTitle: '',
        qty: 1,
        unitPrice: amt,
        amount: amt,
        sourcePurchaseId: String(p.id),
      };
    });
    setLineItems(prev => {
      const nonEmpty = prev.filter(r => r.description.trim() || Number(r.amount || 0) > 0);
      return [...nonEmpty, ...newLines];
    });
    setSelectedAdvancePurchaseIds([]);
    setShowAdvancesModal(false);
    showToast(`Added ${newLines.length} unbilled advance${newLines.length === 1 ? '' : 's'} to bill.`);
  };

  const defaultIncomeAccount = useMemo(() => postableAccounts
    .find(account => /revenue|income|sales/i.test(String(account.type || '')) && account.normalSide !== 'debit'), [postableAccounts]);
  const defaultIncomeAccountTitle = defaultIncomeAccount?.name || '';


  // Load retainer engagements so firm books can bill accounting clients.
  useEffect(() => {
    if (!isFirmBooks || !billableClients.length) return;
    let cancelled = false;
    loadFirmEngagements(billableClients.map(c => c.id))
      .then(result => { if (!cancelled) setEngagements(result); })
      .catch(() => { /* graceful: dropdown still works without engagements */ });
    return () => { cancelled = true; };
  }, [isFirmBooks, billableClients]);

  const applyBillClient = (clientId: string) => {
    setBillClientId(clientId);
    const target = clientId ? clients?.[clientId] : undefined;
    if (!target) { setPrefilledEngagement(null); return; }
    const address = [target.substreet, target.street, target.barangay, target.district, target.city, target.zipCode].filter(Boolean).join(', ');
    setCustomerTin(target.tin ? formatTIN(target.tin) : '');
    setCustomerName(target.name || '');
    setCustomerAddress(address);
    setCustomerEmail((target as any).email || '');
    const engagement = engagements[clientId];
    if (engagement && Number(engagement.retainerFee) > 0) {
      setPrefilledEngagement(engagement);
      setLineItems([{ id: crypto.randomUUID(), description: `Monthly retainer fee - ${target.name || 'client'}`, natureBilling: 'Income', advanceAccountId: '', advanceAccountTitle: '', postingAccountTitle: defaultIncomeAccountTitle, qty: 1, unitPrice: Number(engagement.retainerFee), amount: Number(engagement.retainerFee) }]);
    } else {
      setPrefilledEngagement(null);
    }
  };

  // Support deep links: /billing?billClient=<clientId>
  useEffect(() => {
    if (!isFirmBooks || !billClientParam) return;
    if (billClientId === billClientParam && (prefilledEngagement?.clientId === billClientParam || !engagements[billClientParam])) return;
    if (!clients?.[billClientParam]) return;
    applyBillClient(billClientParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFirmBooks, billClientParam, clients, engagements]);

  if (!currentClient || !currentClientId) return null;


  const cleanLineItems = lineItems.map(item => {
    const legacyAmount = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
    const isAdv = item.natureBilling === 'Advances';
    const advCat = isAdv ? (item.advanceCategory || 'other') : undefined;
    const catDefault = isAdv ? getDefaultAdvanceAccountFor(advCat) : { id: '', title: '' };
    return {
      ...item,
      description: item.description.trim(),
      natureBilling: (isAdv ? 'Advances' : 'Income') as 'Income' | 'Advances',
      advanceCategory: advCat,
      advanceAccountId: isAdv ? (String(item.advanceAccountId || '').trim() || catDefault.id) : '',
      advanceAccountTitle: isAdv ? (String(item.advanceAccountTitle || '').trim() || catDefault.title) : '',
      postingAccountTitle: String(item.postingAccountTitle || (isAdv ? '' : defaultIncomeAccountTitle)).trim(),
      qty: Math.max(0, Number(item.qty) || 0),
      unitPrice: Math.max(0, Number(item.unitPrice) || 0),
      amount: Math.max(0, Math.round((Number(item.amount ?? legacyAmount) || 0) * 100) / 100),
    };
  });
  const subtotal = cleanLineItems.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const discountRate = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  const discountAmount = roundMoney(subtotal * discountRate / 100);
  const grossAmount = roundMoney(Math.max(0, subtotal - discountAmount));
  const isVatable = vatType === 'VATable';
  // Allocate the invoice discount proportionally, then calculate VAT only on
  // Income lines. Advances are receivables/liabilities and are never taxable.
  const discountedLineGrossAmounts = allocateBillingLineGrossAmounts(cleanLineItems, grossAmount);
  const vatBreakdown = cleanLineItems.reduce((totals, item, index) => {
    const lineGross = discountedLineGrossAmounts[index] || 0;
    if (item.natureBilling === 'Advances') {
      totals.netOfVat += lineGross;
    } else if (isVatable) {
      const lineNet = roundMoney(lineGross / 1.12);
      totals.netOfVat += lineNet;
      totals.outputTax += roundMoney(lineGross - lineNet);
    }
    return totals;
  }, { netOfVat: 0, outputTax: 0 });
  const netOfVat = isVatable ? roundMoney(vatBreakdown.netOfVat) : grossAmount;
  const outputTax = isVatable ? roundMoney(vatBreakdown.outputTax) : 0;
  const customerDirectory = currentClient?.tinLibrary?.customers || [];


  const paidCrjIds = new Set(
    (currentClient?.crjEntries || []).map((e: any) => String(e.id || ''))
  );
  const getStatus = (inv: BillingInvoice): 'Outstanding' | 'Partial' | 'Overdue' | 'Paid' => {
    const paidAmt = Number(inv.amountPaid || 0);
    if (inv.status === 'Paid' || paidAmt >= inv.amount - 0.01 || paidCrjIds.has(`billing-payment-${inv.id}`)) return 'Paid';
    if (inv.status === 'Partial' || paidAmt > 0.004) return 'Partial';
    return inv.dueDate < today ? 'Overdue' : 'Outstanding';
  };

  const filteredInvoices = invoices.filter(inv => {
    if (statusFilter === 'All') return true;
    if (statusFilter === 'Recurring') return Boolean(inv.isRecurring);
    return getStatus(inv) === statusFilter;
  }).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const billingSaleIdFor = (invoice: BillingInvoice, line: BillingInvoiceLineItem, index: number) => {
    const safe = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
    return `billing_${safe(invoice.customerTin || 'customer')}_${safe(invoice.invoiceNo || invoice.id)}_${safe(line.id || String(index + 1))}`;
  };

  /** Create/update the sale source rows that feed the Sales Journal and GL. */
  const postBillingInvoiceToSalesJournal = async (invoice: BillingInvoice): Promise<BillingInvoice> => {
    const sourceLines: BillingInvoiceLineItem[] = Array.isArray(invoice.lineItems) && invoice.lineItems.length
      ? invoice.lineItems
      : [{ id: 'billing-line-1', description: invoice.description || 'Services billed', qty: 1, unitPrice: invoice.amount, amount: invoice.amount, natureBilling: 'Income' as const, postingAccountTitle: defaultIncomeAccountTitle }];
    const grossTotal = Math.max(0, Number(invoice.amount) || 0);
    const vatable = invoice.vatType === 'VATable';
    const lineGrossAmounts = allocateBillingLineGrossAmounts(sourceLines, grossTotal);
    const enrichedLines = sourceLines.map((line, index) => ({
      ...line,
      salesJournalSaleId: line.salesJournalSaleId || billingSaleIdFor(invoice, line, index),
    }));

    for (let index = 0; index < enrichedLines.length; index += 1) {
      const line = enrichedLines[index];
      const lineGross = lineGrossAmounts[index] || 0;
      const nature = line.natureBilling === 'Advances' ? 'Advances' : 'Income';
      // An Advances line is credited to its linked receivables account in full;
      // only Income lines have VAT extracted from their VAT-inclusive amount.
      const lineNet = nature === 'Advances'
        ? lineGross
        : vatable ? roundMoney(lineGross / 1.12) : lineGross;
      const lineOutputVat = nature === 'Income' && vatable
        ? roundMoney(lineGross - lineNet)
        : 0;
      const accountTitle = nature === 'Advances'
        ? String(line.advanceAccountTitle || '').trim()
        : String(line.postingAccountTitle || defaultIncomeAccountTitle).trim();
      if (!accountTitle) throw new Error(nature === 'Advances' ? 'An advance account title is not linked.' : 'No postable Revenue account is available.');

      const sale = {
        id: line.salesJournalSaleId,
        date: invoice.date,
        ref: invoice.invoiceNo,
        // Billing creates an invoice receivable; routing it as On Account places
        // the row in the Sales Journal without recognizing a second sale later.
        paymentType: 'On Account',
        buyerTin: invoice.customerTin,
        buyerName: invoice.customerName,
        buyerAddress: invoice.customerAddress,
        vatType: nature === 'Advances' ? 'Advances' : invoice.vatType,
        amount: lineGross,
        netOfVat: lineNet,
        outputTax: lineOutputVat,
        incomeType: accountTitle,
        desc: `Billing ${invoice.invoiceNo}: ${line.description}`,
        // Advances are not exempt or zero-rated sales; they are credited to
        // the linked advance account and excluded from all VAT classifications.
        exemptAmount: nature === 'Income' && !vatable && invoice.vatType === 'VAT Exempt' ? lineGross : 0,
        zeroRatedAmount: nature === 'Income' && !vatable && invoice.vatType === 'Zero-Rated' ? lineGross : 0,
      };
      await saveSale(String(line.salesJournalSaleId), sale);
    }

    return { ...invoice, lineItems: enrichedLines };
  };

  const validateBillingLines = () => {
    const enteredLines = cleanLineItems.filter(item => item.description || item.advanceAccountTitle || Number(item.amount) > 0);
    const validLines = enteredLines.filter(item => item.description && Number(item.amount) > 0 && (
      item.natureBilling === 'Income'
        ? Boolean(item.postingAccountTitle || defaultIncomeAccountTitle)
        : Boolean((item.advanceAccountId && item.advanceAccountTitle) || (defaultAdvanceAccountId && defaultAdvanceAccountTitle))
    ));
    if (!validLines.length || validLines.length !== enteredLines.length) {
      showToast('Complete each bill line with a description, choose Income or Advances, set the company default Advance Account in Step 2, and enter an amount greater than zero.');
      return false;
    }
    if (!defaultIncomeAccountTitle && validLines.some(item => item.natureBilling === 'Income')) {
      showToast('No postable Revenue account is available in the Chart of Accounts for Income billing.');
      return false;
    }
    return true;
  };

  const handleSaveDefaultAdvanceAccount = async (accountId: string) => {
    if (!canBillingAction('edit')) {
      showToast('Your profile does not have permission to change the company default Advance Account.');
      return;
    }
    const selected = advanceAccountOptions.find(account => String(account.id) === accountId);
    setIsSavingAdvanceAccount(true);
    try {
      await saveClient(currentClientId, {
        ...currentClient,
        defaultAdvanceAccountId: selected ? String(selected.id) : '',
        defaultAdvanceAccountTitle: selected?.name || '',
      });
      showToast(selected ? `Company default Advance Account saved: ${selected.name}.` : 'Company default Advance Account cleared.');
    } catch (error) {
      console.error('Could not save company default Advance Account:', error);
      showToast('Could not save the company default Advance Account. Please try again.');
    } finally {
      setIsSavingAdvanceAccount(false);
    }
  };

  const openNewCustomer = () => {
    if (!canTinLibraryAction('add')) {
      showToast('Your profile does not have permission to add customers to the TIN Library.');
      return;
    }
    setNewCustomerTin('');
    setNewCustomerName('');
    setNewCustomerAddress('');
    setNewCustomerEmail('');
    setNewCustomerOpen(true);
  };

  const handleCreateCustomer = async () => {
    if (isSavingNewCustomer) return;
    if (!canTinLibraryAction('add')) {
      showToast('Your profile does not have permission to add customers to the TIN Library.');
      return;
    }
    const formattedTin = formatTIN(newCustomerTin);
    const tinDigits = formattedTin.replace(/\D/g, '');
    const name = newCustomerName.trim();
    const address = newCustomerAddress.trim();
    const email = newCustomerEmail.trim();

    if (tinDigits.length !== 9) {
      showToast('Enter a valid 9-digit customer TIN.');
      return;
    }
    if (!name || !address) {
      showToast('Customer name and address are required.');
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Enter a valid customer email address or leave it blank.');
      return;
    }

    const existingCustomer = customerDirectory.find(customer => String(customer.tin || '').replace(/\D/g, '') === tinDigits);
    if (existingCustomer) {
      setCustomerTin(formatTIN(existingCustomer.tin));
      setCustomerName(existingCustomer.name);
      setCustomerAddress(existingCustomer.address || '');
      setCustomerEmail(email);
      setNewCustomerOpen(false);
      showToast('This customer is already in the TIN Library and has been selected.');
      return;
    }

    const customerEntry = {
      // Stable TIN-based ID prevents duplicate customer master records on retry.
      id: `tin_customer_${tinDigits}`,
      tin: formattedTin,
      name,
      address,
    };

    setIsSavingNewCustomer(true);
    try {
      await saveTinEntry(customerEntry, 'customer');
      setCustomerTin(formattedTin);
      setCustomerName(name);
      setCustomerAddress(address);
      setCustomerEmail(email);
      setNewCustomerOpen(false);
      showToast('New customer saved to TIN Library and selected for this invoice.');
    } catch (error) {
      console.error('Could not save new billing customer to TIN Library:', error);
      showToast('Unable to save the new customer. Check your TIN Library permissions and connection.');
    } finally {
      setIsSavingNewCustomer(false);
    }
  };

  const handleAddInvoice = async () => {
    if (isSavingInvoice || recordedInvoice) return;
    if (!canBillingAction('add')) { showToast('Your profile does not have permission to create invoices.'); return; }
    if (!canInvoiceTab) { showToast('Invoice creation is not enabled for your profile.'); return; }
    if (!invoiceNo.trim() || !customerTin.trim() || !customerName.trim() || !customerAddress.trim()) {
      showToast('Invoice No., customer TIN, name, and address are required.');
      setInvoiceStep(1);
      return;
    }
    if (!date || !dueDate || dueDate < date) {
      showToast('Enter valid invoice and due dates. The due date cannot be earlier than the invoice date.');
      setInvoiceStep(1);
      return;
    }
    if (invoices.some(inv => inv.invoiceNo.trim().toLowerCase() === invoiceNo.trim().toLowerCase())) {
      showToast('That Invoice No. already exists. Enter a unique Invoice No.');
      setInvoiceStep(1);
      return;
    }
    if (!validateBillingLines()) { setInvoiceStep(2); return; }
    const validLines = cleanLineItems.filter(item => item.description && Number(item.amount) > 0);
    if (customerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
      showToast('Enter a valid customer email address or leave it blank.');
      setInvoiceStep(1);
      return;
    }

    const normalizedLines = validLines.map(item => ({
      id: item.id || crypto.randomUUID(),
      description: item.description,
      natureBilling: item.natureBilling === 'Advances' ? 'Advances' as const : 'Income' as const,
      advanceCategory: item.natureBilling === 'Advances' ? (item.advanceCategory || 'other') : undefined,
      advanceAccountId: item.advanceAccountId || undefined,
      advanceAccountTitle: item.advanceAccountTitle || undefined,
      postingAccountTitle: item.natureBilling === 'Income' ? (item.postingAccountTitle || defaultIncomeAccountTitle) : undefined,
      sourcePurchaseId: item.sourcePurchaseId || undefined,
      // Keep legacy quantity/unit-price fields populated for downstream EIS
      // integrations; the recorded and displayed amount remains user-entered.
      qty: 1,
      unitPrice: Number(item.amount) || 0,
      amount: Math.round((Number(item.amount) || 0) * 100) / 100,
    }));
    const newInvoice: BillingInvoice = {
      id: crypto.randomUUID(),
      date,
      dueDate,
      invoiceNo: invoiceNo.trim(),
      customerTin: customerTin.trim(),
      customerName: customerName.trim(),
      customerAddress: customerAddress.trim(),
      customerEmail: customerEmail.trim() || undefined,
      vatType,
      lineItems: normalizedLines,
      discountPercent: discountRate,
      description: normalizedLines.map(item => item.description).join('; '),
      amount: Math.round(grossAmount * 100) / 100,
      netOfVat: Math.round(netOfVat * 100) / 100,
      outputTax: Math.round(outputTax * 100) / 100,
      status: 'Outstanding',
      isRecurring,
      ...(isRecurring ? { recurrenceFrequency, nextBillingDate: addInterval(date, recurrenceFrequency) } : {}),
      templateId,
    };

    setIsSavingInvoice(true);
    try {
      const invoiceWithSales = await postBillingInvoiceToSalesJournal(newInvoice);
      await saveBillingInvoice(invoiceWithSales.id, invoiceWithSales);
      setRecordedInvoice(invoiceWithSales);
      showToast(isRecurring ? 'Recurring bill recorded and posted to the Sales Journal' : 'Bill recorded and posted to the Sales Journal');
    } catch (error) {
      console.error('Billing invoice or Sales Journal posting failed:', error);
      showToast('Failed to fully record the invoice. Retry using the same Invoice No.; Sales Journal rows are safely upserted.');
    } finally {
      setIsSavingInvoice(false);
    }
  };

  const advanceInvoiceStep = () => {
    if (invoiceStep === 1) {
      if (!invoiceNo.trim() || !customerTin.trim() || !customerName.trim() || !customerAddress.trim()) {
        showToast('Complete the Invoice No., customer TIN, name, and address first.'); return;
      }
      if (!date || !dueDate || dueDate < date) { showToast('Check the invoice date and due date.'); return; }
      if (customerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) { showToast('Enter a valid customer email address or leave it blank.'); return; }
      if (invoices.some(inv => inv.invoiceNo.trim().toLowerCase() === invoiceNo.trim().toLowerCase())) { showToast('That Invoice No. already exists.'); return; }
      setInvoiceStep(2); return;
    }
    if (invoiceStep === 2) {
      if (!validateBillingLines()) return;
      setInvoiceStep(3); return;
    }
    if (invoiceStep === 3) setInvoiceStep(4);
  };

  const resetInvoiceForm = () => {
    const nextToday = getLocalTodayIso();
    setInvoiceStep(1);
    setDate(nextToday);
    setDueDate(addDays(nextToday, 14));
    setInvoiceNo('');
    setCustomerTin('');
    setCustomerName('');
    setCustomerAddress('');
    setCustomerEmail('');
    setVatType(defaultBillingVatType);
    setLineItems([{ id: crypto.randomUUID(), description: '', natureBilling: 'Income', advanceAccountId: '', advanceAccountTitle: '', postingAccountTitle: defaultIncomeAccountTitle, qty: 1, unitPrice: 0, amount: 0 }]);
    setDiscountPercent('0');
    setIsRecurring(false);
    setRecurrenceFrequency('Monthly');
    setRecordedInvoice(null);
  };

  const handlePrintNewInvoice = (inv: BillingInvoice) => {
    if (!canBillingAction('print')) { showToast('Your profile does not have permission to print invoices.'); return; }
    try { const tpl = inv.templateId && currentClientId ? getTemplate(currentClientId, inv.templateId) : selectedTemplate; printTemplatedInvoice(inv, issuerProfile, tpl); }
    catch (error) { console.error(error); showToast(error instanceof Error ? error.message : 'Could not open the print window'); }
  };

  const handleEmailNewInvoice = (inv: BillingInvoice) => {
    if (!canBillingAction('print')) { showToast('Your profile does not have permission to generate invoice PDFs.'); return; }
    if (!canBillingAction('edit')) { showToast('Your profile does not have permission to email invoices.'); return; }
    if (!inv.customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.customerEmail)) {
      showToast('Enter and save a valid customer email address before preparing the email.');
      return;
    }
    try {
      const tpl = inv.templateId && currentClientId ? getTemplate(currentClientId, inv.templateId) : selectedTemplate;
      downloadTemplatedInvoicePdf(inv, issuerProfile, tpl);
      const subject = encodeURIComponent(`Invoice ${inv.invoiceNo} from ${issuerProfile?.name || issuerProfile?.registeredName || issuerProfile?.tradeName || 'CAPOTBOOKS'}`);
      const body = encodeURIComponent(`Dear ${inv.customerName},\n\nPlease find the invoice PDF downloaded from CAPOTBOOKS. Attach the downloaded file to this email before sending.\n\nInvoice: ${inv.invoiceNo}\nInvoice date: ${inv.date}\nDue date: ${inv.dueDate}\nAmount due: ${money(inv.amount)}\n\nThank you.`);
      window.location.href = `mailto:${encodeURIComponent(inv.customerEmail)}?subject=${subject}&body=${body}`;
      showToast('Invoice PDF downloaded and email draft prepared. Attach the PDF before sending.');
    } catch (error) { console.error(error); showToast('Failed to prepare invoice email'); }
  };

  const handleSaveInvoiceEmail = async () => {
    if (!recordedInvoice) return;
    if (!customerEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
      showToast('Enter a valid customer email address.'); return;
    }
    const updated = { ...recordedInvoice, customerEmail: customerEmail.trim() };
    try {
      await saveBillingInvoice(updated.id, updated);
      setRecordedInvoice(updated);
      showToast('Customer email saved to the invoice');
    } catch (error) {
      console.error(error);
      showToast('Could not save the customer email');
    }
  };

  const handleGenerateNext = async (template: BillingInvoice) => {
    if (!canBillingAction('add')) { showToast('Your profile does not have permission to create bills.'); return; }
    if (!template.isRecurring || !template.nextBillingDate || !template.recurrenceFrequency) return;
    if (template.nextBillingDate > today) {
      showToast(`The next bill is scheduled for ${template.nextBillingDate}.`);
      return;
    }
    if (generatingRecurringRef.current) return;

    const scheduledDate = template.nextBillingDate;
    const existingGenerated = invoices.find(inv => inv.parentInvoiceId === template.id && inv.date === scheduledDate);
    generatingRecurringRef.current = true;
    setGeneratingRecurringId(template.id);
    try {
      if (existingGenerated) {
        // Repair either side of a partial prior save without duplicating the bill
        // or its Sales Journal rows (the generated sale IDs are deterministic).
        const repairedGenerated = await postBillingInvoiceToSalesJournal(existingGenerated);
        await saveBillingInvoice(repairedGenerated.id, repairedGenerated);
        const generatedCount = invoices.filter(inv => inv.parentInvoiceId === template.id).length;
        const advancedTemplate = { ...template, nextBillingDate: addInterval(template.date, template.recurrenceFrequency, generatedCount + 2) };
        await saveBillingInvoice(advancedTemplate.id, advancedTemplate);
        showToast(`The bill for ${scheduledDate} already exists. Its Sales Journal rows were checked and the schedule advanced.`);
        return;
      }

      const dueTermDays = daysBetween(template.date, template.dueDate);
      const priorBills = invoices.filter(inv => inv.parentInvoiceId === template.id).length;
      const { serial: generatedBillNo } = await getNextDocumentSerial(currentClientId, 'SI', {
        prefix: 'SI',
        year: Number(String(scheduledDate || '').slice(0, 4)) || new Date().getFullYear(),
        minDigits: 6,
        existingNumbers: invoices.map(inv => inv.invoiceNo),
      });

      // Strip one-off Client Advances and reset payment state so recurring invoices start fresh and unpaid
      const recurringLines = (template.lineItems || [])
        .filter(item => item.natureBilling !== 'Advances')
        .map(item => ({ ...item, salesJournalSaleId: undefined, sourcePurchaseId: undefined }));
      const recurringAmount = recurringLines.length > 0
        ? roundMoney(recurringLines.reduce((sum, item) => sum + (Number(item.amount) || 0), 0))
        : template.amount;
      const generated: BillingInvoice = {
        ...template,
        id: crypto.randomUUID(),
        date: scheduledDate,
        dueDate: addDays(scheduledDate, dueTermDays),
        invoiceNo: generatedBillNo,
        customerEmail: template.customerEmail,
        amount: recurringAmount,
        lineItems: recurringLines,
        status: 'Outstanding',
        amountPaid: 0,
        payments: [],
        isRecurring: false,
        recurrenceFrequency: undefined,
        nextBillingDate: undefined,
        parentInvoiceId: template.id,
        datePaid: undefined,
        paymentType: undefined,
      };

      const updatedTemplate: BillingInvoice = {
        ...template,
        nextBillingDate: addInterval(template.date, template.recurrenceFrequency, priorBills + 2),
      };

      // Save the bill and advance the schedule together. A date-based duplicate guard
      // above protects against repeated clicks if the user retries after a network error.
      // Persist the new bill first. If advancing the schedule then fails, a retry
      // detects the existing child bill and advances the schedule without duplicating it.
      const generatedWithSales = await postBillingInvoiceToSalesJournal(generated);
      await saveBillingInvoice(generatedWithSales.id, generatedWithSales);
      await saveBillingInvoice(updatedTemplate.id, updatedTemplate);
      showToast(`Generated Invoice No. ${generatedWithSales.invoiceNo} and posted it to the Sales Journal.`);
    } catch (error) {
      console.error('Failed to generate recurring bill:', error);
      showToast('Failed to generate the recurring bill. The schedule was not confirmed as advanced.');
    } finally {
      generatingRecurringRef.current = false;
      setGeneratingRecurringId(null);
    }
  };

  const buildCashReceiptEntry = (inv: BillingInvoice, paymentType: string, amountCollected: number, entryIdSuffix = '', receiptNo = ''): JournalEntry => {
    const columns = currentClient.crjColumns?.length ? currentClient.crjColumns : DEFAULT_CRJ_COLUMNS;
    const colIds = new Set(columns.map(c => c.id));
    const values: Record<string, string> = {};
    const cleanRef = receiptNo.trim();
    if (colIds.has('date')) values['date'] = today;
    if (colIds.has('reference')) values['reference'] = cleanRef ? `${cleanRef} (${inv.invoiceNo})` : inv.invoiceNo;
    if (colIds.has('payor')) values['payor'] = inv.customerName;
    const isPartial = amountCollected < inv.amount - 0.01;
    if (colIds.has('description')) values['description'] = `${isPartial ? 'Partial billing payment' : 'Billing payment'} received - ${paymentType}${cleanRef ? ` · Receipt ${cleanRef}` : ''}`;
    if (colIds.has('post_ref')) values['post_ref'] = inv.customerTin;
    if (colIds.has('cash')) values['cash'] = amountCollected.toFixed(2);
    if (colIds.has('ar')) values['ar'] = amountCollected.toFixed(2);
    return { id: entryIdSuffix ? `billing-payment-${inv.id}-${entryIdSuffix}` : `billing-payment-${inv.id}`, values };
  };

  const handleConfirmPaid = async (inv: BillingInvoice) => {
    if (!canBillingAction('post')) { showToast('Your profile does not have permission to post invoice payments.'); return; }
    const payment = billingPaymentOptions.find((option) => option.value === payPaymentType);
    if (!payment || !canBillingDropdown('payment_type', payment.permission) || payPaymentType === 'On Account') { showToast('Select a valid payment method to settle this receivable.'); return; }

    const prevPaid = Number(inv.amountPaid || 0);
    const remaining = Math.max(0, roundMoney(inv.amount - prevPaid));
    const rawPayInput = String(payAmountInput || '').replace(/,/g, '').trim();
    const parsedInput = rawPayInput === '' ? remaining : parseFloat(rawPayInput);
    if (!Number.isFinite(parsedInput) || parsedInput <= 0.004) {
      showToast('Enter a valid payment amount greater than zero.');
      return;
    }
    if (parsedInput > remaining + 0.004) {
      showToast(`Payment amount (${money(parsedInput)}) exceeds the remaining balance (${money(remaining)}).`);
      return;
    }
    const payAmt = roundMoney(parsedInput);

    const newAmountPaid = roundMoney(prevPaid + payAmt);
    const isNowFullyPaid = newAmountPaid >= inv.amount - 0.004;
    const paymentRecId = String(Date.now());
    const nextPayments = [
      ...(inv.payments || []),
      { id: paymentRecId, date: today, amount: payAmt, paymentType: payPaymentType, ...(payReceiptNo.trim() ? { reference: payReceiptNo.trim() } : {}) },
    ];
    const updatedInvoice: BillingInvoice = {
      ...inv,
      status: isNowFullyPaid ? 'Paid' : 'Partial',
      amountPaid: isNowFullyPaid ? inv.amount : newAmountPaid,
      payments: nextPayments,
      datePaid: today,
      paymentType: payPaymentType,
    };
    const isSingleFull = prevPaid === 0 && isNowFullyPaid;
    try {
      await saveBillingInvoice(updatedInvoice.id, updatedInvoice);
      await saveJournalEntry('CRJ', buildCashReceiptEntry(inv, payPaymentType, payAmt, isSingleFull ? '' : paymentRecId, payReceiptNo));
      showToast(
        isNowFullyPaid
          ? 'Full payment recorded: Cash/Bank debited and Accounts Receivable credited.'
          : `Partial payment of ${money(payAmt)} recorded (${money(roundMoney(inv.amount - newAmountPaid))} remaining).`
      );
      setPayingId(null);
      setPayAmountInput('');
      setPayReceiptNo('');
    } catch (error) {
      console.error('Failed to record billing payment:', error);
      showToast('Failed to record invoice payment.');
    }
  };


  const [voidTarget, setVoidTarget] = useState<BillingInvoice | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  const [voidedLoading, setVoidedLoading] = useState(false);
  const [voidedInvoices, setVoidedInvoices] = useState<Array<{
    id: string;
    invoiceNo: string;
    date: string;
    customerName: string;
    amount: number;
    voidedAt: string | null;
    voidReason: string | null;
  }>>([]);

  const loadVoidedInvoices = async () => {
    if (!currentClientId) { setVoidedInvoices([]); return; }
    setVoidedLoading(true);
    try {
      const { data, error } = await supabase
        .from('billing_invoices')
        .select('id, invoice_no, date, customer_name, amount, voided_at, void_reason')
        .eq('client_id', currentClientId)
        .eq('is_voided', true)
        .order('voided_at', { ascending: false })
        .limit(100);
      if (error || !Array.isArray(data)) {
        setVoidedInvoices([]);
        return;
      }
      setVoidedInvoices(data.map((r: any) => ({
        id: String(r.id),
        invoiceNo: String(r.invoice_no || ''),
        date: String(r.date || ''),
        customerName: String(r.customer_name || ''),
        amount: Number(r.amount || 0),
        voidedAt: r.voided_at || null,
        voidReason: r.void_reason || null,
      })));
    } catch {
      setVoidedInvoices([]);
    } finally {
      setVoidedLoading(false);
    }
  };

  useEffect(() => {
    if (showVoided) void loadVoidedInvoices();
  }, [showVoided, currentClientId]);

  const openVoidModal = (invoice: BillingInvoice) => {
    if (!canBillingAction('delete')) { showToast('Your profile does not have permission to void invoices.'); return; }
    setVoidTarget(invoice);
    setVoidReason('');
  };

  const confirmVoidInvoice = async () => {
    if (!voidTarget || isVoiding) return;
    const paidAlready = Number(voidTarget.amountPaid || 0);
    if (voidTarget.status === 'Paid' || voidTarget.status === 'Partial' || paidAlready > 0.004 || (voidTarget.payments && voidTarget.payments.length > 0)) {
      showToast('Cannot void a Paid or Partially Paid invoice because it has linked Cash Receipts (CRJ). Issue a Credit Memo or reverse the payment receipt first.');
      setVoidTarget(null);
      return;
    }
    setIsVoiding(true);
    const reason = voidReason.trim() || 'Voided from Firm Billing workspace';
    try {
      const postedIds = (voidTarget.lineItems || []).map(item => item.salesJournalSaleId).filter((saleId): saleId is string => Boolean(saleId));
      for (const saleId of postedIds) await deleteSale(saleId, reason);
      await deleteBillingInvoice(voidTarget.id, reason);
      showToast(`Voided invoice ${voidTarget.invoiceNo}. Recorded in the immutable audit trail.`);
      setVoidTarget(null);
      setVoidReason('');
      if (showVoided) void loadVoidedInvoices();
    } catch (e: any) {
      console.error(e);
      showToast(e?.message || 'Failed to void bill and its linked Sales Journal rows.');
    } finally {
      setIsVoiding(false);
    }
  };
  // Run 007 / T007 — PDF export, payment link copy, email reminder
  const handleDownloadPdf = (inv: BillingInvoice) => {
    if (!canBillingAction('print')) { showToast('Your profile does not have permission to print invoices.'); return; }
    try { const tpl = inv.templateId && currentClientId ? getTemplate(currentClientId, inv.templateId) : selectedTemplate; downloadTemplatedInvoicePdf(inv, issuerProfile, tpl); showToast('Invoice PDF downloaded'); }
    catch { showToast('Failed to generate PDF'); }
  };
  const handleCopyPaymentLink = async (inv: BillingInvoice) => {
    if (!canBillingAction('edit')) { showToast('Your profile does not have permission to manage invoice follow-ups.'); return; }
    const ok = await copyPaymentMessage(inv, issuerProfile);
    showToast(ok ? 'Payment details copied — paste to your customer' : 'Could not copy payment details');
  };
  const handleSendReminder = (inv: BillingInvoice) => {
    if (!canBillingAction('edit')) { showToast('Your profile does not have permission to manage invoice follow-ups.'); return; }
    openPaymentReminderEmail(inv, issuerProfile);
    toast.info(`Payment reminder drafted for ${inv.invoiceNo}`);
  };

  const statusBadge = (status: 'Outstanding' | 'Partial' | 'Overdue' | 'Paid') => {
    if (status === 'Paid') return 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/30 dark:border-emerald-900';
    if (status === 'Partial') return 'text-blue-700 bg-blue-50 border-blue-200 dark:text-blue-300 dark:bg-blue-950/30 dark:border-blue-900';
    if (status === 'Overdue') return 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/30 dark:border-rose-900';
    return 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/30 dark:border-amber-900';
  };

  const handleSaveFirmMemo = async () => {
    if (!canBillingAction('post')) {
      showToast('Your profile does not have permission to post Credit/Debit Memos.');
      return;
    }
    if (isSavingMemo) return;
    const amt = Number(memoAmount || 0);
    if (!memoPartyName.trim() || amt <= 0) {
      showToast('Enter the client name and a positive adjustment amount.');
      return;
    }
    const id = `memo_${Date.now()}`;
    const memoPrefix = memoType === 'debit' ? 'DM' : 'CM';
    const generatedNo = memoNo.trim() || (await getNextDocumentSerial(currentClientId, memoPrefix, {
      prefix: memoPrefix,
      year: Number(String(memoDate || '').slice(0, 4)) || new Date().getFullYear(),
      minDigits: 4,
      existingNumbers: debitCreditMemos.map(m => m.memoNo),
    })).serial;
    const net = memoVatType === 'VATable' ? +(amt / 1.12).toFixed(2) : amt;
    const vat = memoVatType === 'VATable' ? +(amt - net).toFixed(2) : 0;
    const payload: DebitCreditMemo = {
      id,
      type: memoType,
      memoNo: generatedNo,
      partyType: 'customer',
      invoiceId: memoInvoiceId,
      invoiceNumber: memoInvoiceNo.trim(),
      supplierName: memoPartyName.trim(),
      customerName: memoPartyName.trim(),
      customerTin: memoPartyTin.trim(),
      customerAddress: memoPartyAddress.trim(),
      vatType: memoVatType,
      netOfVat: net,
      vatAmount: vat,
      date: memoDate || today,
      amount: amt,
      reason: memoReason.trim() || `${memoType === 'debit' ? 'Debit' : 'Credit'} adjustment`,
      createdAt: new Date().toISOString(),
    };
    setIsSavingMemo(true);
    try {
      await saveDebitCreditMemo(id, payload);
      setMemoNo('');
      setMemoAmount('');
      setMemoReason('');
      showToast(`${memoType === 'debit' ? 'Debit' : 'Credit'} Memo ${generatedNo} saved and posted.`);
    } catch (error) {
      console.error('Failed to save memo:', error);
      showToast('Could not save memo. Check period locks and connection.');
    } finally {
      setIsSavingMemo(false);
    }
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="Billing" icon={<CreditCard className="w-5 h-5 text-indigo-500" />} />
      <div className="p-4 md:p-6 flex-1">
      {isExternalClient && ownerClientId && (
        <div className="mx-4 md:mx-6 mt-4 flex items-start justify-between gap-3 flex-wrap rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200">
          <div>
            <span className="font-bold">You are viewing {currentClient.name || 'an accounting client'}'s books.</span> Invoices created here are issued by that client to its own customers. To bill this client for your firm's professional fees, switch to your firm books.
          </div>
          <button type="button" onClick={() => setCurrentClientId(ownerClientId)} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 font-bold shrink-0">
            Switch to Firm Books <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Billing and SOA tabs */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-5">
        <div className="flex items-center gap-2 flex-wrap">
        <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
          {([
            ['billing', 'Billing Invoice', canInvoiceTab],
            ['soa', 'SOA', canSoaTab],
            ['memos', 'Credit / Debit Memos', canInvoiceTab],
          ] as const).filter(([, , allowed]) => allowed).map(([key, label]) => (
            <button key={key} onClick={() => setActiveTab(key)} className={`px-4 py-2 rounded-lg text-xs font-bold transition ${activeTab === key ? 'bg-indigo-600 text-white shadow' : 'text-slate-600 dark:text-slate-300 hover:text-indigo-600'}`}>
              {label}
            </button>
          ))}
        </div>
        {canUseSoaExcelImport && canInvoiceTab && (
          <button
            type="button"
            onClick={() => setSoaExcelImportOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-cyan-300 dark:border-cyan-700 bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/30 dark:hover:bg-cyan-950/50 text-cyan-800 dark:text-cyan-200 shadow-sm transition-colors cursor-pointer"
            title="Import multi-row Statement of Account Excel workbook (Bill To, Address, RF/SF/OS/OI/AR/MS/PD)"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
            <span>Import SOA Excel</span>
          </button>
        )}
        </div>
        {activeTab === 'billing' && canInvoiceTab && (
          <div className="flex items-center gap-2">
            <select value={templateId} onChange={e => setTemplateId(e.target.value)} className="text-xs font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-3 py-2 bg-white dark:bg-slate-800">
              {templates.map(t => <option key={t.id} value={t.id}>Template: {t.name}{t.builtin ? ' (built-in)' : ''}</option>)}
            </select>
            {canBillingAction('edit') && <button onClick={() => { setEditingTpl(null); setEditorOpen(true); }} className="text-xs font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5">
              <Pencil className="w-3.5 h-3.5" /> Customize
            </button>}
          </div>
        )}
      </div>

      {activeTab === 'soa' && canSoaTab && <SoaTab />}
      {activeTab === 'memos' && canInvoiceTab && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/30 p-5 space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-base font-black text-slate-900 dark:text-white">Issue Firm Credit Memo / Debit Memo</h2>
                <p className="text-xs text-slate-500">Issue BIR Annex B Credit or Debit Memos against client billings (GPP-exempt: no CWT applied).</p>
              </div>
              <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                <button type="button" onClick={() => setMemoType('credit')} className={`px-3 py-1.5 rounded-md text-xs font-bold ${memoType === 'credit' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>Credit Memo (CM)</button>
                <button type="button" onClick={() => setMemoType('debit')} className={`px-3 py-1.5 rounded-md text-xs font-bold ${memoType === 'debit' ? 'bg-teal-600 text-white' : 'text-slate-600 dark:text-slate-300'}`}>Debit Memo (DM)</button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="form-label">Reference Invoice (optional)</label>
                <select
                  value={memoInvoiceId}
                  onChange={e => {
                    const invId = e.target.value;
                    setMemoInvoiceId(invId);
                    const inv = invoices.find(i => i.id === invId);
                    if (inv) {
                      setMemoInvoiceNo(inv.invoiceNo);
                      setMemoPartyName(inv.customerName);
                      setMemoPartyTin(inv.customerTin || '');
                      setMemoPartyAddress(inv.customerAddress || '');
                      setMemoVatType(inv.vatType || 'VATable');
                    }
                  }}
                  className="form-input"
                >
                  <option value="">— Select existing invoice —</option>
                  {invoices.map(inv => <option key={inv.id} value={inv.id}>{inv.invoiceNo} · {inv.customerName} ({money(inv.amount)})</option>)}
                </select>
              </div>
              <div>
                <label className="form-label">Memo No. (auto if blank)</label>
                <input value={memoNo} onChange={e => setMemoNo(e.target.value)} placeholder={memoType === 'debit' ? 'DM-0001' : 'CM-0001'} className="form-input font-mono" />
              </div>
              <div>
                <label className="form-label">Memo Date</label>
                <input type="date" value={memoDate} onChange={e => setMemoDate(e.target.value)} className="form-input" />
              </div>
              <div>
                <label className="form-label">Client Name *</label>
                <input value={memoPartyName} onChange={e => setMemoPartyName(e.target.value)} placeholder="Client Registered Name" className="form-input" />
              </div>
              <div>
                <label className="form-label">Client TIN</label>
                <input value={memoPartyTin} onChange={e => setMemoPartyTin(e.target.value)} placeholder="000-000-000-00000" className="form-input font-mono" />
              </div>
              <div>
                <label className="form-label">Ref. Invoice No.</label>
                <input value={memoInvoiceNo} onChange={e => setMemoInvoiceNo(e.target.value)} placeholder="BILL-0001" className="form-input font-mono" />
              </div>
              <div>
                <label className="form-label">VAT Treatment</label>
                <select value={memoVatType} onChange={e => setMemoVatType(e.target.value)} className="form-input">
                  <option value="VATable">VATable (12%)</option>
                  <option value="VAT-Exempt">VAT-Exempt</option>
                  <option value="Zero-Rated">Zero-Rated</option>
                  <option value="Non-VAT">Non-VAT</option>
                </select>
              </div>
              <div>
                <label className="form-label">Adjustment Amount (₱) *</label>
                <input type="number" min="0" step="0.01" value={memoAmount} onChange={e => setMemoAmount(e.target.value)} placeholder="0.00" className="form-input text-right font-mono" />
              </div>
              <div>
                <label className="form-label">Reason / Particulars</label>
                <input value={memoReason} onChange={e => setMemoReason(e.target.value)} placeholder="Fee adjustment, advance reversal, or billing correction" className="form-input" />
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" disabled={isSavingMemo} onClick={() => { void handleSaveFirmMemo(); }} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50">
                <Save className="w-4 h-4" /> {isSavingMemo ? 'Saving…' : `Save ${memoType === 'debit' ? 'Debit' : 'Credit'} Memo`}
              </button>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/30 overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-900 dark:text-white">Issued Credit &amp; Debit Memos ({debitCreditMemos.length})</h3>
            </div>
            {debitCreditMemos.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No Credit or Debit Memos issued yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="p-3 text-left">Type</th>
                      <th className="p-3 text-left">Memo No.</th>
                      <th className="p-3 text-left">Date</th>
                      <th className="p-3 text-left">Ref. Invoice</th>
                      <th className="p-3 text-left">Client</th>
                      <th className="p-3 text-left">Reason</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {debitCreditMemos.map(m => (
                      <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="p-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${m.type === 'debit' ? 'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300' : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'}`}>{m.type}</span></td>
                        <td className="p-3 font-mono font-bold">{m.memoNo || m.id.slice(-6)}</td>
                        <td className="p-3 font-mono">{m.date}</td>
                        <td className="p-3 font-mono">{m.invoiceNumber || '—'}</td>
                        <td className="p-3 font-semibold">{m.customerName || m.supplierName}</td>
                        <td className="p-3 text-slate-500 max-w-xs truncate">{m.reason}</td>
                        <td className="p-3 text-right font-mono font-bold tabular-nums">{money(m.amount)}</td>
                        <td className="p-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button type="button" onClick={() => downloadCreditDebitMemoPdf(m, issuerProfile as any, selectedTemplate)} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 text-slate-700 dark:text-slate-200 font-bold text-[11px] inline-flex items-center gap-1"><FileDown className="w-3 h-3" /> PDF</button>
                            <button type="button" onClick={() => printCreditDebitMemo(m, issuerProfile as any, selectedTemplate)} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-bold inline-flex items-center gap-1"><Printer className="w-3 h-3" /> Print</button>
                            <button type="button" onClick={() => { void deleteDebitCreditMemo(m.id); }} className="p-1 text-slate-400 hover:text-rose-600" title="Delete memo"><Trash2 className="w-3.5 h-3.5" /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
      {activeTab === 'billing' && canInvoiceTab && (<>
      {canBillingAction('add') && <section className="mb-6 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/30 overflow-hidden">
        <div className="p-4 md:p-5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2"><Plus className="w-5 h-5 text-indigo-500" /> Create Sales / Service Invoice</h2>
              <p className="text-xs text-slate-500 mt-1">Create a customer invoice, track payment, or set it to recur on a monthly, quarterly, or annual schedule.</p>
            </div>
            {recordedInvoice && <span className="text-[10px] font-black uppercase tracking-wider rounded-full px-3 py-1 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">Recorded · {recordedInvoice.invoiceNo}</span>}
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-4">
            {([
              [1, 'Customer & Dates'], [2, 'Services Billed'], [3, 'Preview'], [4, 'Record & Send'],
            ] as const).map(([step, label]) => (
              <button key={step} type="button" onClick={() => { if (step <= invoiceStep) setInvoiceStep(step as 1 | 2 | 3 | 4); }} disabled={step > invoiceStep}
                className={`rounded-xl px-3 py-2 text-left border transition ${invoiceStep === step ? 'bg-indigo-600 text-white border-indigo-600' : invoiceStep > step ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-300 dark:border-emerald-900' : 'bg-slate-50 text-slate-400 border-slate-200 dark:bg-slate-800 dark:border-slate-700'} disabled:opacity-60`}>
                <span className="block text-[9px] font-black uppercase tracking-widest opacity-75">Step {step}</span>
                <span className="block text-[11px] font-extrabold mt-0.5">{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 md:p-5">
          {invoiceStep === 1 && <>
            <h3 className="text-sm font-black text-slate-800 dark:text-white mb-1">Customer & invoice details</h3>
            <p className="text-[11px] text-slate-500 mb-4">Choose a saved customer from the TIN Library or enter the buyer details manually.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {isFirmBooks && (
                <div className="md:col-span-2 lg:col-span-3 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/20 p-3">
                  <label className="form-label">Bill accounting client</label>
                  <select aria-label="Bill accounting client" value={billClientId} onChange={e => applyBillClient(e.target.value)} className="form-input">
                    <option value="">Select an accounting client (optional)</option>
                    {billableClients.map(c => <option key={c.id} value={c.id}>{c.name}{c.tin ? ` · ${c.tin}` : ''}</option>)}
                  </select>
                  <p className="mt-1.5 text-[10px] text-slate-500">Prefills customer details and the retainer fee from the client's engagement.</p>
                </div>
              )}
              <div className="md:col-span-2">
                <label className="form-label">Saved customer</label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <select value={customerDirectory.some(c => c.tin === customerTin) ? customerTin : ''} onChange={e => {
                    const customer = customerDirectory.find(c => c.tin === e.target.value);
                    if (customer) {
                      setCustomerTin(formatTIN(customer.tin));
                      setCustomerName(customer.name);
                      setCustomerAddress(customer.address || '');
                      setCustomerEmail('');
                    }
                  }} className="form-input min-w-[220px] flex-1">
                    <option value="">Select customer (optional)</option>
                    {customerDirectory.map(customer => <option key={customer.id} value={customer.tin}>{customer.name} · {customer.tin}</option>)}
                  </select>
                  {canTinLibraryAction('add') && <button type="button" onClick={openNewCustomer} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/30 px-3 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/50 transition">
                    <UserPlus className="w-3.5 h-3.5" /> Add New Customer
                  </button>}
                </div>
                <p className="mt-1.5 text-[10px] text-slate-500">New customers are saved to TIN Library and selected automatically for this invoice.</p>
              </div>
              <div><label className="form-label">Invoice No. <span className="text-rose-500">*</span></label><input type="text" value={invoiceNo} onChange={e => setInvoiceNo(e.target.value)} placeholder="INV-001" className="form-input" /></div>
              <div><label className="form-label">Invoice date <span className="text-rose-500">*</span></label><YearDropdownDateInput value={date} onChange={setDate} className="form-input" /></div>
              <div><label className="form-label">Due date <span className="text-rose-500">*</span></label><YearDropdownDateInput value={dueDate} onChange={setDueDate} className="form-input" /></div>
              <div><label className="form-label">Customer TIN <span className="text-rose-500">*</span></label><input type="text" value={customerTin} onChange={e => setCustomerTin(formatTIN(e.target.value))} placeholder="000-000-000" maxLength={11} className="form-input font-mono" /></div>
              <div><label className="form-label">Customer name <span className="text-rose-500">*</span></label><input type="text" value={customerName} onChange={e => setCustomerName(e.target.value)} placeholder="Company / Full Name" className="form-input" /></div>
              <div className="md:col-span-2"><label className="form-label">Customer address <span className="text-rose-500">*</span></label><input type="text" value={customerAddress} onChange={e => setCustomerAddress(e.target.value)} placeholder="Business / Residential Address" className="form-input" /></div>
              <div><label className="form-label">Customer email (optional)</label><input type="email" value={customerEmail} onChange={e => setCustomerEmail(e.target.value)} placeholder="customer@example.com" className="form-input" /></div>
              <div><label className="form-label">VAT classification</label><select value={vatType} onChange={e => setVatType(e.target.value)} className="form-input">{currentClient?.vatRegistrationType !== 'non-vat' && currentClient?.vatRegistrationType !== 'exempt' && <option value="VATable">VATable (12% VAT-inclusive)</option>}<option value="Non-VAT">Non-VAT (No Output VAT)</option><option value="VAT Exempt">VAT Exempt</option><option value="Zero-Rated">Zero-Rated</option></select></div>
            </div>
            <div className="mt-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/50 p-3 text-[11px] text-indigo-800 dark:text-indigo-200">
              For VATable invoices, entered Income amounts are treated as VAT-inclusive and output VAT is computed only on Income lines. Advances lines are excluded from VAT and credited in full to the company's linked Advance Account. VAT Exempt and Zero-Rated bills do not calculate output VAT.
            </div>
          </>}

          {invoiceStep === 2 && <>
            <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
              <div><h3 className="text-sm font-black text-slate-800 dark:text-white">Services & items billed</h3><p className="text-[11px] text-slate-500 mt-1">Enter each description, choose Income, BIR Tax Advances, Statutory Advances (SSS / PHIC / HDMF), or Other Client Advances, and type the amount directly.</p></div>
              <button type="button" onClick={() => setLineItems(items => [...items, { id: crypto.randomUUID(), description: '', natureBilling: 'Income', advanceAccountId: '', advanceAccountTitle: '', postingAccountTitle: defaultIncomeAccountTitle, qty: 1, unitPrice: 0, amount: 0 }])} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300"><Plus className="w-3.5 h-3.5" /> Add service line</button>
              <button type="button" onClick={() => { setSelectedAdvancePurchaseIds([]); setAdvancesSearch(''); setAdvancesTab('all'); setShowAdvancesModal(true); }} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 px-3 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40">
                <FileDown className="w-3.5 h-3.5" /> Pull Unbilled Advances ({unbilledAdvances.length})
              </button>
            </div>
            <div className="mb-3 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/20 p-3">
              <div className="mb-2">
                <span className="block text-[10px] font-black uppercase tracking-wider text-indigo-800 dark:text-indigo-200">Default Client Advance Accounts (Trade &amp; Other Receivables)</span>
                <p className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80">Saved for {currentClient.name || 'this firm'} and mapped automatically when billing BIR Tax, Statutory (SSS / PHIC / HDMF), or Other Client Advances.</p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-amber-800 dark:text-amber-300 mb-1">BIR Tax Advances</label>
                  <select
                    aria-label="Default BIR Tax Advances Account"
                    value={birAdvanceAccountId}
                    disabled={!canBillingAction('edit')}
                    onChange={event => handleSaveCategoryAdvanceAccount('bir', event.target.value)}
                    className="form-input text-xs"
                  >
                    <option value="">{defaultAdvanceAccountTitle ? `Fallback: ${defaultAdvanceAccountTitle}` : 'Select BIR advance account…'}</option>
                    {advanceAccountOptions.map(account => <option key={account.id} value={account.id}>{account.id} — {account.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-cyan-800 dark:text-cyan-300 mb-1">Statutory Advances (SSS / PHIC / HDMF)</label>
                  <select
                    aria-label="Default Statutory Advances Account"
                    value={statutoryAdvanceAccountId}
                    disabled={!canBillingAction('edit')}
                    onChange={event => handleSaveCategoryAdvanceAccount('statutory', event.target.value)}
                    className="form-input text-xs"
                  >
                    <option value="">{defaultAdvanceAccountTitle ? `Fallback: ${defaultAdvanceAccountTitle}` : 'Select statutory advance account…'}</option>
                    {advanceAccountOptions.map(account => <option key={account.id} value={account.id}>{account.id} — {account.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-indigo-800 dark:text-indigo-200 mb-1">Other Client Advances (General)</label>
                  <select
                    aria-label="Company default Advance Account Title"
                    value={defaultAdvanceAccountId}
                    disabled={isSavingAdvanceAccount || !canBillingAction('edit')}
                    onChange={event => void handleSaveDefaultAdvanceAccount(event.target.value)}
                    className="form-input text-xs"
                  >
                    <option value="">{advanceAccountOptions.length ? 'Select general advance account…' : 'No postable accounts under Trade & Other Receivables'}</option>
                    {advanceAccountOptions.map(account => <option key={account.id} value={account.id}>{account.id} — {account.name}</option>)}
                  </select>
                </div>
              </div>
              {isSavingAdvanceAccount && <p className="mt-1.5 text-[10px] text-indigo-600 dark:text-indigo-300">Saving company default…</p>}
              {!canBillingAction('edit') && <p className="mt-1.5 text-[10px] text-slate-500">You need Billing edit permission to change these firm settings.</p>}
              {!advanceAccountOptions.length && <p className="mt-2 text-[10px] text-amber-700 dark:text-amber-300">Add postable detail accounts beneath Trade &amp; Other Receivables in the Chart of Accounts first.</p>}
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full min-w-[820px] text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 uppercase tracking-wider text-[9px]"><tr><th className="text-left p-3">Description</th><th className="text-left p-3 w-72">Nature Billing</th><th className="text-right p-3 w-40">Amount (₱)</th><th className="w-12 p-3"></th></tr></thead>
                <tbody>{lineItems.map((item, index) => {
                  const natureSelectValue = item.natureBilling === 'Advances'
                    ? `Advances:${item.advanceCategory || 'other'}`
                    : 'Income';
                  const catDefault = item.natureBilling === 'Advances'
                    ? getDefaultAdvanceAccountFor(item.advanceCategory || 'other')
                    : { id: '', title: '' };
                  return (
                  <tr key={item.id || index} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="p-2"><input aria-label={`Service description ${index + 1}`} value={item.description} onChange={e => setLineItems(items => items.map((row, i) => i === index ? { ...row, description: e.target.value } : row))} placeholder="Service performed / item supplied" className="form-input" /></td>
                  <td className="p-2 space-y-1.5">
                    <select
                      aria-label={`Nature billing ${index + 1}`}
                      value={natureSelectValue}
                      onChange={e => {
                        const val = e.target.value;
                        if (val === 'Income') {
                          setLineItems(items => items.map((row, i) => i === index ? { ...row, natureBilling: 'Income', advanceCategory: undefined, advanceAccountId: '', advanceAccountTitle: '' } : row));
                        } else {
                          const cat = (val.split(':')[1] || 'other') as 'bir' | 'statutory' | 'other';
                          const def = getDefaultAdvanceAccountFor(cat);
                          setLineItems(items => items.map((row, i) => i === index ? { ...row, natureBilling: 'Advances', advanceCategory: cat, advanceAccountId: def.id, advanceAccountTitle: def.title } : row));
                        }
                      }}
                      className="form-input"
                    >
                      <option value="Income">Income (Professional Fee)</option>
                      <option value="Advances:bir">BIR Tax Advances</option>
                      <option value="Advances:statutory">Statutory Advances (SSS / PHIC / HDMF)</option>
                      <option value="Advances:other">Other Client Advances</option>
                    </select>
                    {item.natureBilling === 'Advances' && (
                      <select
                        aria-label={`Advance account ${index + 1}`}
                        value={item.advanceAccountId || catDefault.id}
                        onChange={e => {
                          const opt = advanceAccountOptions.find(a => String(a.id) === e.target.value);
                          setLineItems(items => items.map((row, i) => i === index ? { ...row, advanceAccountId: opt ? String(opt.id) : '', advanceAccountTitle: opt ? opt.name : '' } : row));
                        }}
                        className="mt-1 w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200"
                      >
                        <option value="">{catDefault.title ? `Default: ${catDefault.title}` : 'Select Advance Account...'}</option>
                        {advanceAccountOptions.map(opt => (
                          <option key={opt.id} value={String(opt.id)}>{opt.id} — {opt.name}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="p-2"><input aria-label={`Amount ${index + 1}`} type="number" min="0" step="0.01" value={item.amount ?? 0} onChange={e => setLineItems(items => items.map((row, i) => i === index ? { ...row, amount: Math.max(0, Number(e.target.value) || 0) } : row))} placeholder="0.00" className="form-input text-right" /></td>
                  <td className="p-2"><button type="button" disabled={lineItems.length === 1} onClick={() => setLineItems(items => items.filter((_, i) => i !== index))} className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-30" title="Remove line"><Trash2 className="w-4 h-4" /></button></td>
                </tr>
                  );
                })}</tbody>
              </table>
            </div>
            <div className="mt-2 space-y-1 text-[10px] text-slate-500">
              <p>Income lines post to <strong>{defaultIncomeAccountTitle || 'a postable Revenue account'}</strong> in the Sales Journal.</p>
              <p>Each BIR Tax, Statutory, or Other Client Advance line is excluded from Output VAT and credited in full to its linked Advance Account.</p>
              {advanceAccountOptions.length > 0 && !defaultAdvanceAccountId && <p className="text-amber-700 dark:text-amber-300">Select and save the company default Advance Account above before recording any Advances lines.</p>}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              <div className="space-y-3">
                <div><label className="form-label">Discount (%)</label><input type="number" min="0" max="100" step="0.01" value={discountPercent} onChange={e => setDiscountPercent(String(Math.min(100, Math.max(0, Number(e.target.value) || 0))))} className="form-input max-w-xs" /></div>
                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-600 dark:text-slate-300"><input type="checkbox" className="w-4 h-4 rounded" checked={isRecurring} onChange={e => setIsRecurring(e.target.checked)} /> Set as recurring bill</label>
                {isRecurring && <div className="space-y-1"><label className="form-label">Bill frequency</label><select value={recurrenceFrequency} onChange={e => setRecurrenceFrequency(e.target.value as 'Monthly' | 'Quarterly' | 'Annually')} className="form-input max-w-xs"><option value="Monthly">Monthly</option><option value="Quarterly">Quarterly</option><option value="Annually">Annually</option></select><p className="text-[10px] text-slate-500">Next bill: {addInterval(date, recurrenceFrequency)}. On that date, use Generate Next Bill in the recurring schedule to create the next bill with a new Invoice No.</p></div>}
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-4 space-y-2 text-xs">
                {prefilledEngagement && (() => {
                  const ewtRate = Number(prefilledEngagement.ewtRate) || 0;
                  const ewtBase = isVatable ? netOfVat : grossAmount;
                  const ewtAmount = roundMoney(ewtBase * ewtRate);
                  return (
                    <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50 dark:bg-indigo-950/30 p-2 space-y-1">
                      <div className="text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Retainer collection preview ({prefilledEngagement.ewtAtc})</div>
                      <div className="flex justify-between"><span className="text-slate-500">Creditable EWT ({(ewtRate * 100).toFixed(0)}%)</span><strong>- {money(ewtAmount)}</strong></div>
                      <div className="flex justify-between"><span className="text-slate-500">Net collectible</span><strong>{money(roundMoney(grossAmount - ewtAmount))}</strong></div>
                    </div>
                  );
                })()}
                <div className="flex justify-between"><span className="text-slate-500">Subtotal</span><strong>{money(subtotal)}</strong></div>
                <div className="flex justify-between"><span className="text-slate-500">Discount ({discountRate.toFixed(2)}%)</span><strong>- {money(discountAmount)}</strong></div>
                {isVatable ? <><div className="flex justify-between"><span className="text-slate-500">Net of VAT (Income net + Advances)</span><strong>{money(netOfVat)}</strong></div><div className="flex justify-between"><span className="text-slate-500">Output VAT on Income only (12%)</span><strong>{money(outputTax)}</strong></div></> : <div className="text-slate-500">{vatType} · No output VAT</div>}
                <div className="border-t border-slate-200 dark:border-slate-700 pt-3 flex justify-between text-sm"><strong className="text-slate-800 dark:text-white">TOTAL DUE</strong><strong className="text-indigo-600 dark:text-indigo-300">{money(grossAmount)}</strong></div>
              </div>
            </div>
          </>}

          {invoiceStep === 3 && <>
            <h3 className="text-sm font-black text-slate-800 dark:text-white mb-1">Bill preview</h3>
            <p className="text-[11px] text-slate-500 mb-4">Review the actual customer and service details before recording the invoice.</p>
            <div className="max-w-4xl mx-auto rounded-xl border border-slate-200 bg-white text-slate-800 p-5 md:p-7 shadow-sm">
              <div className="flex justify-between gap-5 flex-wrap border-b-2 border-double border-slate-400 pb-4">
                <div><h4 className="font-black text-lg">{issuerProfile?.name || issuerProfile?.registeredName || issuerProfile?.tradeName || 'CAPOTBOOKS Business'}</h4><p className="text-[10px] text-slate-500">{issuerProfile?.address || [issuerProfile?.street, issuerProfile?.barangay, issuerProfile?.city].filter(Boolean).join(', ')}</p><p className="text-[10px] text-slate-500">{issuerProfile?.tin ? `TIN: ${issuerProfile.tin}` : ''}</p></div>
                <div className="text-right"><h4 className="font-black text-xl tracking-widest">{selectedTemplate?.documentTitle || 'INVOICE'}</h4><p className="text-xs">{invoiceNo || 'Invoice No. not entered'}</p><p className="text-[10px] text-slate-500">Date: {date} · Due: {dueDate}</p></div>
              </div>
              <div className="grid grid-cols-2 gap-4 my-5 text-xs"><div><p className="font-black text-[9px] uppercase tracking-widest text-slate-400 mb-1">Bill to</p><p className="font-bold">{customerName || 'Customer name not entered'}</p><p>{customerTin}</p><p>{customerAddress}</p><p>{customerEmail}</p></div><div><p className="font-black text-[9px] uppercase tracking-widest text-slate-400 mb-1">VAT classification</p><p>{vatType}{isVatable ? ' · 12% VAT-inclusive' : ''}</p></div></div>
              <div className="overflow-x-auto"><table className="w-full text-xs"><thead className="bg-slate-100"><tr><th className="text-left p-2">Description</th><th className="text-left p-2">Nature Billing</th><th className="text-right p-2">Amount</th></tr></thead><tbody>{cleanLineItems.filter(item => item.description || item.advanceAccountTitle || Number(item.amount) > 0).map((item, index) => <tr key={item.id || index} className="border-b border-slate-200"><td className="p-2">{item.description || '—'}</td><td className="p-2">{item.natureBilling === 'Advances' ? `Advances · ${item.advanceAccountTitle || 'Account not linked'}` : 'Income'}</td><td className="p-2 text-right">{money(Number(item.amount) || 0)}</td></tr>)}</tbody></table></div>
              <div className="max-w-xs ml-auto mt-4 space-y-1.5 text-xs"><div className="flex justify-between"><span>Subtotal</span><strong>{money(subtotal)}</strong></div><div className="flex justify-between"><span>Discount ({discountRate.toFixed(2)}%)</span><strong>- {money(discountAmount)}</strong></div>{isVatable && <><div className="flex justify-between"><span>Net of VAT (Income net + Advances)</span><strong>{money(netOfVat)}</strong></div><div className="flex justify-between"><span>Output VAT on Income only (12%)</span><strong>{money(outputTax)}</strong></div></>}<div className="border-t-2 border-slate-800 pt-2 flex justify-between text-sm font-black"><span>TOTAL DUE</span><span>{money(grossAmount)}</span></div></div>
              <p className="text-center text-[9px] text-slate-400 mt-7 border-t border-slate-200 pt-3">Generated from CAPOTBOOKS billing records. This document is not proof of payment.</p>
            </div>
            <div className="mt-3 text-[10px] text-slate-500">Template: {selectedTemplate?.name || 'Standard'} · Terms and conditions follow the selected invoice template. No separate invoice note field is shown.</div>
          </>}

          {invoiceStep === 4 && <>
            <h3 className="text-sm font-black text-slate-800 dark:text-white mb-1">Record & deliver invoice</h3>
            <p className="text-[11px] text-slate-500 mb-4">Record the invoice first. Then download the PDF, open the browser print dialog, or prepare an email draft.</p>
            {!recordedInvoice ? <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50 dark:bg-indigo-950/20 p-4">
              <div className="text-xs text-indigo-800 dark:text-indigo-200 mb-3"><strong>Ready to record:</strong> {invoiceNo || 'Invoice No. pending'} · {customerName || 'Customer pending'} · {money(grossAmount)} total due.</div>
              <button type="button" onClick={handleAddInvoice} disabled={isSavingInvoice} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 text-xs font-black disabled:opacity-60"><Save className="w-4 h-4" /> {isSavingInvoice ? 'Recording…' : 'Record Invoice'}</button>
            </div> : <>
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/20 p-4 mb-4"><div className="font-black text-sm text-emerald-800 dark:text-emerald-200">Bill {recordedInvoice.invoiceNo} recorded</div><div className="text-xs text-emerald-700 dark:text-emerald-300 mt-1">{recordedInvoice.customerName} · {money(recordedInvoice.amount)} · Due {recordedInvoice.dueDate}</div></div>
              <div className="flex flex-col sm:flex-row sm:items-end gap-2 mb-4">
                <div className="flex-1"><label className="form-label">Customer email for delivery</label><input type="email" value={customerEmail || recordedInvoice.customerEmail || ''} onChange={e => setCustomerEmail(e.target.value)} placeholder="customer@example.com" className="form-input" /></div>
                <button type="button" onClick={handleSaveInvoiceEmail} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">Save recipient</button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button type="button" onClick={() => handleDownloadPdf(recordedInvoice)} className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50 dark:bg-indigo-950/20 p-4 text-left hover:border-indigo-400"><FileDown className="w-5 h-5 text-indigo-600 mb-2" /><span className="block text-xs font-black">Save as PDF</span><span className="block text-[10px] text-slate-500 mt-1">Download customer invoice</span></button>
                <button type="button" onClick={() => handlePrintNewInvoice(recordedInvoice)} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 text-left hover:border-slate-400"><Printer className="w-5 h-5 text-slate-600 dark:text-slate-300 mb-2" /><span className="block text-xs font-black">Print</span><span className="block text-[10px] text-slate-500 mt-1">Open browser print dialog</span></button>
                <button type="button" onClick={() => handleEmailNewInvoice(recordedInvoice)} className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/20 p-4 text-left hover:border-emerald-400"><Mail className="w-5 h-5 text-emerald-600 mb-2" /><span className="block text-xs font-black">Email customer</span><span className="block text-[10px] text-slate-500 mt-1">Prepare email with PDF download</span></button>
              </div>
              <button type="button" onClick={resetInvoiceForm} className="mt-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 text-xs font-black">Create another bill</button>
            </>}
          </>}

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <button type="button" onClick={() => setInvoiceStep(step => Math.max(1, step - 1) as 1 | 2 | 3 | 4)} disabled={invoiceStep === 1 || !!recordedInvoice} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 disabled:opacity-30"><ArrowLeft className="w-3.5 h-3.5" /> Back</button>
            {invoiceStep < 4 && <button type="button" onClick={advanceInvoiceStep} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 text-xs font-black">{invoiceStep === 2 ? 'Preview bill' : invoiceStep === 3 ? 'Record & send' : 'Next'} <ArrowRight className="w-3.5 h-3.5" /></button>}
          </div>
        </div>
      </section>}

      <div className="flex items-center gap-2 mb-4">
        <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Filter:</label>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)} className="text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 rounded-lg outline-none">
          <option value="All">All</option>
          <option value="Outstanding">Outstanding</option>
          <option value="Partial">Partially Paid</option>
          <option value="Overdue">Overdue</option>
          <option value="Paid">Paid</option>
          <option value="Recurring">Recurring Bills</option>
        </select>
        <button
          type="button"
          onClick={() => setShowVoided(prev => !prev)}
          className={`ml-auto inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg border transition-colors ${
            showVoided
              ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300'
              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300'
          }`}
        >
          <Eye className="w-3.5 h-3.5" />
          {showVoided ? 'Hide Voided' : 'Show Voided'}
        </button>
      </div>

      <div className="space-y-3">
        {filteredInvoices.length === 0 && (
          <div className="py-8"><EmptyState compact icon={<CreditCard className="w-7 h-7" />} title={statusFilter === 'Recurring' ? 'No recurring bills yet' : 'No bills yet'} description="Create a bill to start tracking receivables and payments." /></div>
        )}
        {filteredInvoices.map(inv => {
          const status = getStatus(inv);
          const canGenerateNext = inv.isRecurring && inv.nextBillingDate && inv.nextBillingDate <= today;
          return (
            <div key={inv.id} className="bg-white dark:bg-slate-900/20 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/20 text-indigo-600 dark:text-indigo-400 shrink-0">
                    <CreditCard className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-extrabold text-xs text-slate-900 dark:text-white">{inv.customerName}</span>
                      <span className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded-md text-[10px] font-bold">{inv.invoiceNo}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border ${statusBadge(status)}`}>{status}</span>
                      {inv.isRecurring && (
                        <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-cyan-50 text-cyan-600 dark:bg-cyan-900/30 dark:text-cyan-400 flex items-center gap-1">
                          <RefreshCw className="w-2.5 h-2.5" /> Recurring · {inv.recurrenceFrequency}
                        </span>
                      )}
                      {eisBadgeFor(inv.id)}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1">
                      Issued {inv.date} · Due {inv.dueDate} · TIN {inv.customerTin}{inv.isRecurring && inv.nextBillingDate ? ` · Next bill ${inv.nextBillingDate}` : ''}
                    </div>
                    {inv.payments && inv.payments.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {inv.payments.map(pmt => (
                          <span key={pmt.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 text-[10px] font-medium text-emerald-800 dark:text-emerald-300">
                            {pmt.date} · {money(pmt.amount)} · {pmt.paymentType}{pmt.reference ? ` · ${pmt.reference}` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-base font-black text-slate-800 dark:text-slate-200">₱{inv.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                  {getStatus(inv) === 'Paid' && <div className="text-[10px] text-emerald-600">Paid {inv.datePaid || today}{inv.paymentType ? ` via ${inv.paymentType}` : ''}</div>}
                  {getStatus(inv) === 'Partial' && <div className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold">Paid {money(Number(inv.amountPaid || 0))} · Bal {money(Math.max(0, inv.amount - Number(inv.amountPaid || 0)))}</div>}
                </div>
              </div>

              <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 justify-end">
                {getStatus(inv) !== 'Paid' && canBillingAction('post') && (
                  payingId === inv.id ? (
                    <div className="flex flex-wrap items-center gap-2 mr-auto">
                      <select
                        value={payPaymentType}
                        onChange={e => setPayPaymentType(e.target.value)}
                        aria-label="Payment method"
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
                      >
                        {billingPaymentOptions
                          .filter(o => o.value !== 'On Account' && canBillingDropdown('payment_type', o.permission))
                          .map(o => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                      </select>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={payAmountInput}
                        onChange={e => setPayAmountInput(e.target.value)}
                        placeholder={Math.max(0, inv.amount - Number(inv.amountPaid || 0)).toFixed(2)}
                        aria-label="Payment amount"
                        className="w-28 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-right text-slate-800 dark:text-slate-100"
                      />
                      <input
                        type="text"
                        value={payReceiptNo}
                        onChange={e => setPayReceiptNo(e.target.value)}
                        placeholder="CR / AR # (optional)"
                        aria-label="Collection or Acknowledgement Receipt number"
                        className="w-36 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => { void handleConfirmPaid(inv); }}
                        className="text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg px-3 py-1.5 transition"
                      >
                        Record Payment
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayingId(null)}
                        className="text-xs font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400 px-2 py-1.5"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const firstValid = billingPaymentOptions.find(o => o.value !== 'On Account' && canBillingDropdown('payment_type', o.permission));
                        if (firstValid && payPaymentType === 'On Account') setPayPaymentType(firstValid.value);
                        setPayingId(inv.id); setPayAmountInput(Math.max(0, inv.amount - Number(inv.amountPaid || 0)).toFixed(2)); setPayReceiptNo('');
                      }}
                      className="text-xs text-emerald-700 dark:text-emerald-400 font-bold border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 transition flex items-center gap-1.5"
                    >
                      Record Payment
                    </button>
                  )
                )}
                {canGenerateNext && canBillingAction('add') && (
                  <button onClick={() => handleGenerateNext(inv)} disabled={generatingRecurringId === inv.id} className="text-xs text-cyan-700 dark:text-cyan-400 font-bold border border-cyan-200 dark:border-cyan-800 rounded-lg px-3 py-1.5 hover:bg-cyan-50 dark:hover:bg-cyan-950/20 transition flex items-center gap-1.5 disabled:opacity-50">
                    <RefreshCw className="w-3.5 h-3.5" /> {generatingRecurringId === inv.id ? 'Generating…' : 'Generate Next Bill'}
                  </button>
                )}
                {canBillingAction('edit') && <button type="button" onClick={() => setEditingInvoice(inv)} title="Edit invoice details and line items" className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 rounded-lg transition-all">
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>}
                {canBillingAction('print') && <button onClick={() => handleDownloadPdf(inv)} className="text-xs text-slate-600 dark:text-slate-300 font-bold border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 transition flex items-center gap-1.5">
                  <FileDown className="w-3.5 h-3.5" /> PDF
                </button>}
                {inv.customerEmail && canBillingAction('edit') && canBillingAction('print') && <button onClick={() => handleEmailNewInvoice(inv)} className="text-xs text-emerald-700 dark:text-emerald-400 font-bold border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 transition flex items-center gap-1.5"><Mail className="w-3.5 h-3.5" /> Email</button>}
                {canBillingAction('delete') && <button type="button" onClick={() => openVoidModal(inv)} title="Void invoice (recorded in audit log)" className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg transition-all">
                  <Ban className="w-3.5 h-3.5" /> Void
                </button>}
              </div>
            </div>
          );
        })}
      </div>

      {showVoided && (
        <div className="mt-6 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/10 p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="text-xs font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
              Voided Bills (BIR Audit Trail · Read-Only)
            </div>
            <button
              type="button"
              onClick={() => void loadVoidedInvoices()}
              disabled={voidedLoading}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${voidedLoading ? 'animate-spin' : ''}`} />
              {voidedLoading ? 'Loading…' : 'Refresh'}
            </button>
          </div>
          {voidedInvoices.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
              {voidedLoading ? 'Loading voided bills…' : 'No voided bills recorded for this client.'}
            </div>
          ) : (
            <div className="space-y-2">
              {voidedInvoices.map(v => (
                <div key={v.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-200/70 dark:border-rose-900/50 bg-white dark:bg-slate-900/60 px-3.5 py-2.5 text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">VOID</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{v.invoiceNo}</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-300">{v.customerName}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Issued {v.date || '—'} · Voided {v.voidedAt ? new Date(v.voidedAt).toLocaleString() : '—'}
                      {v.voidReason ? ` · Reason: ${v.voidReason}` : ''}
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-right font-bold text-slate-500 dark:text-slate-400 line-through">
                    ₱{v.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </>)}

      <Modal
        open={Boolean(voidTarget)}
        onClose={() => { if (!isVoiding) { setVoidTarget(null); setVoidReason(''); } }}
        title={`Void Invoice ${voidTarget?.invoiceNo || ''}`}
      >
        <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300">
          <p>
            Under BIR Annex B, posted invoices are soft-voided rather than permanently erased. This invoice and its linked Sales Journal lines will be removed from active totals and preserved in the immutable audit trail.
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Reason for voiding <span className="text-slate-400 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="e.g., Duplicate entry, wrong client TIN, cancelled billing"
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
              onClick={() => void confirmVoidInvoice()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
            >
              <Ban className="w-3.5 h-3.5" />
              {isVoiding ? 'Voiding…' : 'Confirm Void'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={newCustomerOpen}
        onClose={() => { if (!isSavingNewCustomer) setNewCustomerOpen(false); }}
        title="Add new customer"
        description="Register the customer in the TIN Library and use the details on this invoice."
        size="lg"
        closeOnBackdrop={!isSavingNewCustomer}
        closeOnEscape={!isSavingNewCustomer}
        footer={(
          <>
            <button type="button" onClick={() => setNewCustomerOpen(false)} disabled={isSavingNewCustomer} className="rounded-lg border border-slate-300 dark:border-slate-600 px-4 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={handleCreateCustomer} disabled={isSavingNewCustomer} className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
              {isSavingNewCustomer ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
              {isSavingNewCustomer ? 'Saving customer…' : 'Save & Select Customer'}
            </button>
          </>
        )}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="form-label">Customer TIN <span className="text-rose-500">*</span></label>
            <input type="text" value={newCustomerTin} onChange={e => setNewCustomerTin(formatTIN(e.target.value))} placeholder="000-000-000" maxLength={11} autoFocus className="form-input font-mono" />
          </div>
          <div>
            <label className="form-label">Customer name <span className="text-rose-500">*</span></label>
            <input type="text" value={newCustomerName} onChange={e => setNewCustomerName(e.target.value)} placeholder="Registered customer / business name" className="form-input" />
          </div>
          <div className="md:col-span-2">
            <label className="form-label">Customer address <span className="text-rose-500">*</span></label>
            <input type="text" value={newCustomerAddress} onChange={e => setNewCustomerAddress(e.target.value)} placeholder="Complete registered address" className="form-input" />
          </div>
          <div className="md:col-span-2">
            <label className="form-label">Customer email (optional)</label>
            <input type="email" value={newCustomerEmail} onChange={e => setNewCustomerEmail(e.target.value)} placeholder="customer@example.com" className="form-input" />
            <p className="mt-1 text-[10px] text-slate-500">Email will be saved on this invoice. TIN Library stores the customer's TIN, name, and address.</p>
          </div>
        </div>
      </Modal>
      <TemplateEditor open={editorOpen} onClose={() => setEditorOpen(false)} clientId={currentClientId!} docType="billing"
        editing={editingTpl}
        onSave={(tpl) => { if (!canBillingAction('edit')) { showToast('Your profile does not have permission to edit billing templates.'); return; } import('../../lib/invoiceTemplates').then(m => { m.saveTemplate(currentClientId!, tpl); setTemplateId(tpl.id); showToast('Template saved'); }); }}
        onDelete={(id) => { if (!canBillingAction('delete')) { showToast('Your profile does not have permission to delete billing templates.'); return; } import('../../lib/invoiceTemplates').then(m => { m.deleteTemplate(currentClientId!, id); setTemplateId('builtin-standard-blue'); }); }} />
          </div>

      {showAdvancesModal && (() => {
        const counts = {
          all: unbilledAdvances.length,
          bir: unbilledAdvances.filter((p: any) => p.advanceCategory === 'bir').length,
          statutory: unbilledAdvances.filter((p: any) => p.advanceCategory === 'statutory').length,
          other: unbilledAdvances.filter((p: any) => p.advanceCategory === 'other').length,
        };
        const visibleAdvances = unbilledAdvances.filter((p: any) => {
          if (advancesTab !== 'all' && p.advanceCategory !== advancesTab) return false;
          const q = advancesSearch.trim().toLowerCase();
          if (!q) return true;
          return `${p.date || ''} ${p.invoiceNo || ''} ${p.supplierName || ''} ${p.accountTitle || ''} ${p.transactionDetails || ''}`.toLowerCase().includes(q);
        });
        const allVisibleSelected = visibleAdvances.length > 0 && visibleAdvances.every((p: any) => selectedAdvancePurchaseIds.includes(String(p.id)));
        const toggleSelectAllVisible = () => {
          const visibleIds = visibleAdvances.map((p: any) => String(p.id));
          if (allVisibleSelected) {
            setSelectedAdvancePurchaseIds(prev => prev.filter(id => !visibleIds.includes(id)));
          } else {
            setSelectedAdvancePurchaseIds(prev => Array.from(new Set([...prev, ...visibleIds])));
          }
        };
        return (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">Pull Unbilled Client Advances</h3>
                <p className="text-xs text-slate-500">Filter by BIR Taxes, Statutory (SSS / PHIC / HDMF), or Other advances from Purchases / Cash Disbursements.</p>
              </div>
              <button type="button" onClick={() => setShowAdvancesModal(false)} className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-4 pt-3 pb-3 border-b border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1">
                  {([
                    { id: 'all', label: `All (${counts.all})` },
                    { id: 'bir', label: `BIR Taxes (${counts.bir})` },
                    { id: 'statutory', label: `Statutory · SSS / PHIC / HDMF (${counts.statutory})` },
                    { id: 'other', label: `Other (${counts.other})` },
                  ] as const).map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setAdvancesTab(tab.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                        advancesTab === tab.id
                          ? tab.id === 'bir'
                            ? 'bg-amber-500 text-slate-950 shadow-sm'
                            : tab.id === 'statutory'
                            ? 'bg-cyan-600 text-white shadow-sm'
                            : 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                {visibleAdvances.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSelectAllVisible}
                    className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    {allVisibleSelected ? 'Unselect visible' : `Select all visible (${visibleAdvances.length})`}
                  </button>
                )}
              </div>
              <input
                type="text"
                value={advancesSearch}
                onChange={e => setAdvancesSearch(e.target.value)}
                placeholder="Search by payee, BIR form, PRN / ref #, account, or details..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div className="overflow-y-auto flex-1 divide-y divide-slate-100 dark:divide-slate-800">
              {visibleAdvances.map((p: any) => {
                  const pid = String(p.id);
                  const checked = selectedAdvancePurchaseIds.includes(pid);
                  const cat: 'bir' | 'statutory' | 'other' = p.advanceCategory || 'other';
                  return (
                    <label key={pid} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer text-xs">
                      <div className="flex items-start gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setSelectedAdvancePurchaseIds(prev => checked ? prev.filter(x => x !== pid) : [...prev, pid])}
                          className="mt-0.5 rounded border-slate-300 text-indigo-600"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              cat === 'bir'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                : cat === 'statutory'
                                ? 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-300'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                            }`}>
                              {cat === 'bir' ? 'BIR Tax' : cat === 'statutory' ? 'Statutory' : 'Other'}
                            </span>
                            <span className="font-bold text-slate-900 dark:text-white truncate">
                              {p.supplierName || p.accountTitle || 'Client Advance'} {p.invoiceNo ? `· ${p.invoiceNo}` : ''}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {p.date} · {p.accountTitle}{p.transactionDetails ? ` · ${p.transactionDetails}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-white shrink-0">
                        {money(Number(p.amount || 0))}
                      </div>
                    </label>
                  );
                })}
              {visibleAdvances.length === 0 && (
                <div className="p-8 text-center text-xs text-slate-400">
                  {unbilledAdvances.length === 0
                    ? 'No unbilled client advances found in Purchases / Cash Disbursements. Record client SSS, HDMF, PhilHealth, or BIR disbursements under an Advances / Receivable account to pull them here automatically.'
                    : 'No unbilled advances match the selected category or search filter.'}
                </div>
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs text-slate-500">{selectedAdvancePurchaseIds.length} selected</span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setShowAdvancesModal(false)} className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
                <button
                  type="button"
                  disabled={selectedAdvancePurchaseIds.length === 0}
                  onClick={handleImportSelectedAdvances}
                  className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold"
                >
                  Add Selected to Bill
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}
      {canUseSoaExcelImport && (
        <SoaExcelImportModal open={soaExcelImportOpen} onClose={() => setSoaExcelImportOpen(false)} />
      )}
      <EditBillingInvoiceModal invoice={editingInvoice} onClose={() => setEditingInvoice(null)} />
    </div>
  );
}
