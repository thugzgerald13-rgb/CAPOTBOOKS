import { useState, useEffect, useMemo, useRef } from 'react';
import { toast } from './ui/Toast';
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from './ui/PageHeader';
import { Modal } from './ui/Modal';
import { Combobox } from './ui/Combobox';
import { useAccounting } from '../context/AccountingContext';
import { formatTIN, MONTHS, getLocalTodayIso } from '../lib/utils';
import { ShoppingCart, Plus, Trash2, X, Paperclip, Upload, FileText, Image as ImageIcon, Pencil, AlertCircle, CheckCircle2, Lock, RefreshCw, FileSpreadsheet, Wallet, Coins } from 'lucide-react';
import { addIntervalISO, type RecurrenceFrequency } from '../lib/glPosting';
import { useEntitlements, isFreeTierOnly, hasPaidOnlyFeature } from '../lib/subscription';
import { PaidBulkTemplateImportModal } from './PaidBulkTemplateImportModal';
import { ApPaymentModal, computeOpenApBills } from './ApPaymentModal';
import { PettyCashReplenishmentModal, computeUnreplenishedPettyCash, getPurchasePcvNo, suggestNextPcvNo } from './PettyCashReplenishmentModal';
import { isFeatureExplicitlyEnabled, isFeatureVisible, useFeatureVisibility } from '../lib/featureVisibility';
import { getDefaultAccountsForIndustry, getPostableCoaAccounts, inferNormalSide } from '../lib/journalDefaults';
import { ATC_SCHEDULE } from '../lib/atcSchedule';
import { AtcSelect } from './AtcSelect';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { useAuth } from '../context/AuthContext';
import { modulePermissionKey, actionPermissionKey } from '../lib/granularPermissions';
import { YearDropdownDateInput } from './ui/YearDropdownDateInput';
import { extractYearMonth } from '../lib/periodBalanceAudit';

export type PurchasesEmbeddedProps = {
  embedded?: boolean;
  mode?: 'invoiced' | 'other-payments';
  editPurchase?: any | null;
  onSaved?: () => void;
  onClose?: () => void;
};

type PurchaseAttachment = {
  name: string;
  type: string;
  size: number;
  compressedSize: number;
  encoding?: 'optimized-image' | 'gzip' | 'raw';
  data?: string;
  storagePath?: string;
  originalType?: string;
  originalSize?: number;
  compression?: string;
};

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

const gzipBytes = async (bytes: Uint8Array) => {
  if (!('CompressionStream' in window)) return null;
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const optimizeImage = async (file: File): Promise<Blob | null> => {
  if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) return null;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const maxDimension = 1920;
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, width, height);
    const mime = file.type.toLowerCase();
    const quality = mime === 'image/png' ? undefined : 0.82;
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality));
  } finally {
    URL.revokeObjectURL(url);
  }
};

const prepareAttachment = async (file: File): Promise<PurchaseAttachment> => {
  const originalBytes = new Uint8Array(await file.arrayBuffer());

  const optimized = await optimizeImage(file);
  if (optimized && optimized.size < file.size) {
    return {
      name: file.name,
      type: file.type,
      size: file.size,
      compressedSize: optimized.size,
      encoding: 'optimized-image',
      data: await blobToDataUrl(optimized),
    };
  }

  const gzipped = await gzipBytes(originalBytes);
  if (gzipped && gzipped.length < originalBytes.length) {
    return {
      name: file.name,
      type: file.type,
      size: file.size,
      compressedSize: gzipped.length,
      encoding: 'gzip',
      data: bytesToBase64(gzipped),
    };
  }

  return {
    name: file.name,
    type: file.type,
    size: file.size,
    compressedSize: file.size,
    encoding: 'raw',
    data: await blobToDataUrl(file),
  };
};

// Supports both newly uploaded base64 attachments and existing Supabase storage-backed attachments.
const attachmentFromStored = (value: unknown): PurchaseAttachment | null => {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<PurchaseAttachment>;
  if (!v.name && !v.storagePath) return null;
  if (!v.data && !v.storagePath) return null;
  const origSize = Number(v.originalSize ?? v.size ?? 0);
  const storedSize = Number(v.compressedSize ?? v.size ?? origSize ?? 0);
  return {
    name: v.name || 'Attachment',
    type: v.type || v.originalType || 'application/octet-stream',
    originalType: v.originalType || v.type || '',
    size: origSize,
    originalSize: origSize,
    compressedSize: storedSize,
    encoding: v.encoding,
    compression: v.compression,
    data: v.data,
    storagePath: v.storagePath,
  };
};

const computePurchaseGross = (p: any): number =>
  (Number(p?.amount) || 0) +
  (Number(p?.inputTax) || 0) +
  (Number(p?.exemptAmount) || 0) +
  (Number(p?.zeroRatedAmount) || 0);

export function Purchases({ embedded = false, mode = 'invoiced', editPurchase = null, onSaved, onClose }: PurchasesEmbeddedProps = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const isOtherPayments = embedded ? mode === 'other-payments' : location.pathname === '/purchases/other-payments';
  const requestedPaymentParam = useMemo(() => new URLSearchParams(location.search).get('payment'), [location.search]);
  const activePermissionModule = isOtherPayments ? 'purchases_other_payments' : 'purchases_invoiced';
  const { canAction: canPurchaseSubmoduleAction } = useGranularPermissions(activePermissionModule);
  const { canAction: canParentPurchaseAction } = useGranularPermissions('purchases');
  const canPurchaseAction = (actionId: string) => canParentPurchaseAction(actionId) && canPurchaseSubmoduleAction(actionId);
  const { canDropdownOption: canPurchaseDropdown } = useGranularPermissions('purchases');
  const { hasPermission, isAdmin } = useAuth();
  const entitlements = useEntitlements();
  const freeTierOnly = isFreeTierOnly(entitlements, isAdmin);
  useFeatureVisibility();
  const bulkUploadVisible = isAdmin || isFeatureVisible('bulk-upload');
  const canBulkTemplateImport = bulkUploadVisible && (hasPaidOnlyFeature(entitlements, isAdmin) || isFeatureExplicitlyEnabled('bulk-upload'));
  const [templateImportOpen, setTemplateImportOpen] = useState(false);
  const canViewInvoiced = hasPermission(modulePermissionKey('purchases')) && hasPermission(actionPermissionKey('purchases', 'view'));
  const canViewOtherPayments = hasPermission(modulePermissionKey('purchases')) && hasPermission(modulePermissionKey('purchases_other_payments')) && hasPermission(actionPermissionKey('purchases_other_payments', 'view'));

  const paymentMethodOptions = [
    { value: 'Cash', label: 'Cash', permission: 'cash' },
    { value: 'Check', label: 'Check', permission: 'check' },
    { value: 'E-payments', label: 'E-payments / Bank Transfer', permission: 'bank_transfer' },
    { value: 'Petty Cash', label: 'Petty Cash', permission: 'cash' },
    { value: 'On Account', label: 'On Account (A/P)', permission: 'credit' },
  ].filter((option) => canPurchaseDropdown('payment_method', option.permission));


  const withholdingOptions = [
    { value: 'w/o', label: 'W/O Withholding Tax', permission: 'none' },
    { value: 'with', label: 'With Withholding Tax (EWT)', permission: 'withholding' },
  ].filter((option) => canPurchaseDropdown('withholding', option.permission));

  const { currentClient, currentClientId, businessProfile, currentDat, savePurchase, deletePurchase, showToast, setHistoryTab, navigateToPage } = useAccounting();
  const [apPaymentOpen, setApPaymentOpen] = useState(false);
  const [apPaymentBillId, setApPaymentBillId] = useState<string | number | null>(null);
  const openApBills = useMemo(() => computeOpenApBills(currentClient), [currentClient]);
  const openApById = useMemo(() => new Map(openApBills.map((item) => [item.billId, item])), [openApBills]);
  const [pettyCashOpen, setPettyCashOpen] = useState(false);
  const unreplenishedPettyCash = useMemo(() => computeUnreplenishedPettyCash(currentClient), [currentClient]);

  // Hide Withholding Tax (EWT) fields unless 0619-E / 1601-EQ is in Additional BIR Forms
  // OR Top Withholding Agent is enabled in Client / Business Profiles.
  const showPurchaseWithholding = useMemo(() => {
    const forms = [
      ...(Array.isArray(currentClient?.additionalBirForms) ? currentClient.additionalBirForms : []),
      ...(Array.isArray(businessProfile?.additionalBirForms) ? businessProfile.additionalBirForms : []),
    ].map((f) => String(f || '').trim().toUpperCase());
    const hasEwtForm = forms.some((f) => f === '0619-E' || f === '1601-EQ' || f === '0619E' || f === '1601EQ');
    const isTwa = Boolean(currentClient?.isTopWithholdingAgent || businessProfile?.isTopWithholdingAgent);
    return hasEwtForm || isTwa;
  }, [
    currentClient?.additionalBirForms,
    currentClient?.isTopWithholdingAgent,
    businessProfile?.additionalBirForms,
    businessProfile?.isTopWithholdingAgent,
  ]);

  const [date, setDate] = useState(getLocalTodayIso());
  const [paymentMethod, setPaymentMethod] = useState(() => {
    if (!embedded && !isOtherPayments && requestedPaymentParam === 'on-account' && paymentMethodOptions.some(o => o.value === 'On Account')) {
      return 'On Account';
    }
    return paymentMethodOptions[0]?.value || 'Cash';
  });
  const [bankName, setBankName] = useState('');
  const [checkNumber, setCheckNumber] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const transactionDateRef = useRef<HTMLSelectElement>(null);
  const transactionMonthRef = useRef<HTMLInputElement>(null);
  const highlightTransactionMonth = () => {
    window.setTimeout(() => {
      const el = transactionMonthRef.current;
      if (!el) return;
      el.focus();
      el.select();
    }, 50);
  };

  // Track the edited record by its real ID instead of a fragile list index.
  const [editingPurchaseId, setEditingPurchaseId] = useState<string | null>(null);
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<RecurrenceFrequency>('Monthly');
  const [saving, setSaving] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [supplierTin, setSupplierTin] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  const [amount, setAmount] = useState('');
  const [netAmount, setNetAmount] = useState(0);
  const buyerVatReg = String(currentClient?.vatRegistrationType || '').toLowerCase();
  const isNonVatOrExemptBuyer =
    buyerVatReg === 'non-vat' ||
    buyerVatReg === 'nonvat' ||
    buyerVatReg === 'exempt' ||
    buyerVatReg === 'vat-exempt' ||
    buyerVatReg === 'vat_exempt';
  const allPurchaseVatOptions = [
    { value: 'vat', label: 'VAT (12%)', permission: 'vat' },
    { value: 'non-vat', label: 'Non-VAT / Exempt', permission: 'non_vat' },
    { value: 'vat-nonvat', label: 'VAT & Non-VAT (Mixed)', permission: 'vat_nonvat' },
    { value: 'zero-rated', label: 'Zero-Rated (0%)', permission: 'zero_rated' },
  ].filter((option) => canPurchaseDropdown('vat_type', option.permission));
  const basePurchaseVatOptions = allPurchaseVatOptions.filter((option) =>
    isNonVatOrExemptBuyer ? (option.value !== 'vat' && option.value !== 'vat-nonvat') : true
  );
  const defaultPurchaseVatType = isNonVatOrExemptBuyer
    ? (basePurchaseVatOptions.find((o) => o.value === 'non-vat')?.value || basePurchaseVatOptions[0]?.value || 'non-vat')
    : (basePurchaseVatOptions[0]?.value || 'vat');
  const [vatType, setVatType] = useState(defaultPurchaseVatType);
  const isMixedOrEcozone =
    currentClient?.taxpayerSubClassification === 'non_profit_mixed' ||
    currentClient?.taxpayerSubClassification === 'ecozone' ||
    currentClient?.incomeTaxRegime === 'corp_special_5';
  const [taxRegimeBucket, setTaxRegimeBucket] = useState<'' | 'regular' | 'exempt' | 'special_gie'>('');
  const vatTypeOptions = allPurchaseVatOptions.filter((option) =>
    !isNonVatOrExemptBuyer ||
    (option.value !== 'vat' && option.value !== 'vat-nonvat') ||
    (Boolean(editingPurchaseId) && vatType === option.value)
  );

  useEffect(() => {
    if (!editingPurchaseId) {
      setVatType(defaultPurchaseVatType);
    }
  }, [defaultPurchaseVatType, editingPurchaseId]);
  const [exemptAmount, setExemptAmount] = useState('');
  const [zeroRatedAmount, setZeroRatedAmount] = useState('');
  const [withholdingOption, setWithholdingOption] = useState<'w/o' | 'with'>('w/o');
  const [atcCode, setAtcCode] = useState('');
  const [whtAmount, setWhtAmount] = useState(0);
  const [accountTitle, setAccountTitle] = useState('');
  const [extraAccounts, setExtraAccounts] = useState<Array<{ id: string; accountTitle: string; amount: string }>>([]);
  const [otherPaymentEntries, setOtherPaymentEntries] = useState<
    Array<{ id: string; accountTitle: string; amount: string }>
  >([{ id: `e${Date.now()}-0`, accountTitle: '', amount: '' }]);
  const [transactionDetails, setTransactionDetails] = useState('');
  const [inputTax, setInputTax] = useState(0);
  const [attachment, setAttachment] = useState<PurchaseAttachment | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);

  const coaAccounts = useMemo(() => {
    let accs = currentClient?.accounts || [];
    if (accs.length === 0) {
      accs = getDefaultAccountsForIndustry(
        currentClient?.industry,
        currentClient?.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
        {
          taxpayerClassification: currentClient?.taxpayerClassification,
          vatRegistrationType: currentClient?.vatRegistrationType,
        }
      );
    }
    return getPostableCoaAccounts(accs).filter(a => {
      const at = a.type.toLowerCase().trim();
      if (at === 'asset' || at === 'assets') {
        // Exclude credit-normal contra-assets (e.g. Accumulated Depreciation) from Purchases combobox.
        return (a.normalSide || inferNormalSide(a.type || '', a.name)) !== 'credit';
      }
      if (at === 'costs' || at === 'cost' || at === 'cost of sales' || at === 'expense' || at === 'expenses' || at === 'other expense' || at === 'other expenses') return true;
      if (isOtherPayments && (at === 'liability' || at === 'liabilities' || at === 'equity' || at === 'capital')) return true;
      return false;
    });
  }, [currentClient?.accounts, currentClient?.industry, currentClient?.coaFormat, currentClient?.taxpayerClassification, currentClient?.vatRegistrationType, currentDat, isOtherPayments]);

  useEffect(() => {
    if (editingPurchaseId) return;
    setAccountTitle(prev => (coaAccounts.find(a => a.name === prev) ? prev : ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDat, coaAccounts, editingPurchaseId]);

  const parseMoney = (v: string) => {
    const n = parseFloat(String(v || '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  };
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

  const allocatableTotal = round2(
    ((vatType === 'vat' || vatType === 'vat-nonvat') ? netAmount : 0)
    + ((vatType === 'non-vat' || vatType === 'vat-nonvat') ? parseMoney(exemptAmount) : 0)
    + (vatType === 'zero-rated' ? parseMoney(zeroRatedAmount) : 0)
  );
  const extraAccountsTotal = round2(extraAccounts.reduce((sum, e) => sum + parseMoney(e.amount), 0));
  const primaryAccountAmount = round2(allocatableTotal - extraAccountsTotal);
  const addExtraAccount = () => setExtraAccounts(prev => [...prev, { id: `x${Date.now()}-${prev.length}`, accountTitle: '', amount: '' }]);
  const removeExtraAccount = (id: string) => setExtraAccounts(prev => prev.filter(e => e.id !== id));
  const updateExtraAccount = (id: string, field: 'accountTitle' | 'amount', value: string) =>
    setExtraAccounts(prev => prev.map(e => (e.id === id ? { ...e, [field]: value } : e)));
  const formatPeso = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const otherPaymentTotal = round2(otherPaymentEntries.reduce((sum, e) => sum + parseMoney(e.amount), 0));
  const addOtherPaymentEntry = () => {
    setOtherPaymentEntries(prev => [...prev, { id: `e${Date.now()}-${prev.length}`, accountTitle: '', amount: '' }]);
  };
  const removeOtherPaymentEntry = (id: string) => {
    setOtherPaymentEntries(prev => (prev.length <= 1 ? prev : prev.filter(e => e.id !== id)));
  };
  const updateOtherPaymentEntry = (id: string, field: 'accountTitle' | 'amount', value: string) => {
    setOtherPaymentEntries(prev => prev.map(e => (e.id === id ? { ...e, [field]: value } : e)));
  };

  // Live summary numbers for the Purchase Summary Strip
  const activeGrossTotal = isOtherPayments
    ? otherPaymentTotal
    : round2(
        vatType === 'vat' || vatType === 'vat-nonvat'
          ? parseMoney(amount)
          : vatType === 'non-vat'
          ? parseMoney(exemptAmount)
          : parseMoney(zeroRatedAmount)
      );
  const activeInputVat = isOtherPayments ? 0 : round2(inputTax);
  useEffect(() => {
    if (!showPurchaseWithholding && withholdingOption !== 'w/o') {
      setWithholdingOption('w/o');
      setAtcCode('');
      setWhtAmount(0);
    }
  }, [showPurchaseWithholding, withholdingOption]);

  const activeWht = showPurchaseWithholding && withholdingOption === 'with' ? round2(whtAmount) : 0;
  const activeNetPayable = round2(Math.max(0, activeGrossTotal - activeWht));
  const mixedExemptExceedsGross = !isOtherPayments && vatType === 'vat-nonvat' && parseMoney(exemptAmount) > parseMoney(amount) + 0.004;

  // ---- Other Payments multiple-entries mode ----
  const [multipleEntries, setMultipleEntries] = useState(false);
  type MultiEntryRow = {
    id: string;
    date: string;
    supplierName: string;
    supplierTin: string;
    supplierAddress: string;
    invoiceNo: string;
    paymentMethod: string;
    bankName: string;
    checkNumber: string;
    withholdingOption: string;
    atcCode: string;
    whtAmount: number;
    transactionDetails: string;
    accountTitle: string;
    amount: string;
  };
  const emptyMultiRow = (): MultiEntryRow => ({
    id: `m${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    date: getLocalTodayIso(),
    supplierName: '', supplierTin: '', supplierAddress: '',
    invoiceNo: '', paymentMethod: paymentMethodOptions[0]?.value || 'Cash', bankName: '', checkNumber: '',
    withholdingOption: 'w/o', atcCode: '', whtAmount: 0,
    transactionDetails: '', accountTitle: '', amount: '',
  });
  const [multiEntries, setMultiEntries] = useState<MultiEntryRow[]>([emptyMultiRow()]);
  const addMultiRow = () => setMultiEntries(prev => [...prev, emptyMultiRow()]);
  const removeMultiRow = (id: string) => setMultiEntries(prev => (prev.length <= 1 ? prev : prev.filter(r => r.id !== id)));
  const updateMultiRow = (id: string, field: keyof MultiEntryRow, value: string | number) =>
    setMultiEntries(prev => prev.map(r => (r.id === id ? { ...r, [field]: value } : r)));

  const [dateWarning, setDateWarning] = useState<string | null>(null);
  const [sequenceNumber, setSequenceNumber] = useState(1);

  const isEditing = editingPurchaseId !== null;

  useEffect(() => {
    if (currentClient && !isEditing) {
      const list = currentClient.purchases || [];
      const count = currentDat ? list.filter(p => p.datMonthYear === currentDat.formatted).length : 0;
      setSequenceNumber(count + 1);
    }
  }, [currentClient?.purchases.length, currentDat?.formatted, isEditing]);

  const [autoLoadMsg, setAutoLoadMsg] = useState('');

  const periodPurchases = (() => {
    if (!currentClient) return [];
    const all = currentClient.purchases || [];
    if (currentDat) {
      return all.filter(p => p.datMonthYear === currentDat.formatted);
    }
    if (!date) return [];
    const ym = extractYearMonth(date);
    if (!ym) return [];
    const expected = `${MONTHS[ym.month - 1]} ${ym.year}`;
    return all.filter(p => p.datMonthYear === expected);
  })();

  const loadPurchaseRecord = (p: any, forceOtherPayments?: boolean) => {
    if (!p) return;
    const rawDate = String(p.date || '');
    const dateParts = rawDate.split('/');
    setDate(
      rawDate.match(/^\d{4}-\d{2}-\d{2}/)
        ? rawDate.slice(0, 10)
        : dateParts.length === 3
        ? `${dateParts[2]}-${dateParts[0].padStart(2, '0')}-${dateParts[1].padStart(2, '0')}`
        : rawDate
    );
    setPaymentMethod(p.paymentMethod || (paymentMethodOptions[0]?.value || 'Cash'));
    setBankName(p.bankName || '');
    setCheckNumber(p.checkNumber || '');
    setInvoiceNo(p.invoiceNo || '');
    setSupplierTin(p.supplierTin ? formatTIN(p.supplierTin) : '');
    setSupplierName(p.supplierName || '');
    setSupplierAddress(p.supplierAddress || '');

    const storedVatType = p.vatType || 'vat';
    setVatType(storedVatType);
    setTaxRegimeBucket((editPurchase.taxRegimeBucket as any) || '');
    const baseAmount = Number(p.amount ?? 0);
    const exempt = Number(p.exemptAmount ?? 0);
    const zeroRated = Number(p.zeroRatedAmount ?? 0);
    const effectiveExempt = storedVatType === 'non-vat' ? (exempt || baseAmount) : exempt;
    const effectiveZeroRated = storedVatType === 'zero-rated' ? (zeroRated || baseAmount) : zeroRated;
    setExemptAmount(effectiveExempt ? formatPeso(effectiveExempt) : '');
    setZeroRatedAmount(effectiveZeroRated ? formatPeso(effectiveZeroRated) : '');
    const storedInputTax = Number(p.inputTax ?? 0);
    const gross =
      storedVatType === 'vat'
        ? baseAmount + storedInputTax
        : storedVatType === 'vat-nonvat'
        ? baseAmount + storedInputTax + exempt
        : storedVatType === 'non-vat'
        ? exempt || baseAmount
        : zeroRated || baseAmount;
    setAmount(gross ? formatPeso(gross) : '');
    setWithholdingOption(p.withholdingOption === 'with' ? 'with' : 'w/o');
    setAtcCode(p.atcCode || '');
    setAccountTitle(p.accountTitle || '');

    const targetOther = forceOtherPayments ?? isOtherPayments;
    const storedSplit = p.paymentEntries;
    setExtraAccounts(
      !targetOther && Array.isArray(storedSplit) && storedSplit.length > 1
        ? storedSplit.slice(1).map((e: any, i: number) => ({
            id: `x${Date.now()}-${i}`,
            accountTitle: e.accountTitle || '',
            amount: e.amount ? formatPeso(Number(e.amount)) : '',
          }))
        : []
    );

    if (targetOther) {
      const stored = Array.isArray(p.otherPaymentEntries) && p.otherPaymentEntries.length > 0
        ? p.otherPaymentEntries
        : Array.isArray(p.paymentEntries) && p.paymentEntries.length > 0
        ? p.paymentEntries
        : null;
      if (stored) {
        setOtherPaymentEntries(
          stored.map((e: any, i: number) => ({
            id: `e${Date.now()}-${i}`,
            accountTitle: e.accountTitle || '',
            amount: e.amount ? formatPeso(Number(e.amount)) : '',
          }))
        );
      } else {
        const amtVal = exempt || baseAmount;
        setOtherPaymentEntries([{ id: `e${Date.now()}-0`, accountTitle: p.accountTitle || '', amount: amtVal ? formatPeso(amtVal) : '' }]);
      }
      setMultipleEntries(false);
    }

    setTransactionDetails(p.transactionDetails || '');
    setAttachment(attachmentFromStored(p.attachment));
    setSequenceNumber(p.sequenceNumber || 1);
    setIsRecurring(Boolean(p.isRecurring));
    setRecurrenceFrequency((p.recurrenceFrequency as RecurrenceFrequency) || 'Monthly');
    setEditingPurchaseId(String(p.id));
  };

  useEffect(() => {
    const editPurchaseId = (location.state as { editPurchaseId?: string | number } | null)?.editPurchaseId;
    if (editPurchaseId == null || !currentClient) return;
    const found = (currentClient.purchases || []).find(p => String(p.id) === String(editPurchaseId));
    if (found) {
      loadPurchaseRecord(found);
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, location.pathname, currentClient, navigate]);

  // Embedded mode (Expense History edit modal)
  useEffect(() => {
    if (!embedded || !editPurchase) return;
    loadPurchaseRecord(editPurchase, mode === 'other-payments');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, editPurchase, mode]);

  const resetForm = () => {
    setEditingPurchaseId(null);
    setDate(getLocalTodayIso());
    setPaymentMethod(
      !embedded && !isOtherPayments && requestedPaymentParam === 'on-account' && paymentMethodOptions.some(o => o.value === 'On Account')
        ? 'On Account'
        : (paymentMethodOptions[0]?.value || 'Cash')
    );
    setBankName('');
    setCheckNumber('');
    setInvoiceNo('');
    setSupplierTin('');
    setSupplierName('');
    setSupplierAddress('');
    setAmount('');
    setNetAmount(0);
    setVatType(defaultPurchaseVatType);
    setExemptAmount('');
    setZeroRatedAmount('');
    setWithholdingOption('w/o');
    setAtcCode('');
    setWhtAmount(0);
    setAccountTitle('');
    setExtraAccounts([]);
    setOtherPaymentEntries([{ id: `e${Date.now()}-0`, accountTitle: '', amount: '' }]);
    setMultipleEntries(false);
    setMultiEntries([emptyMultiRow()]);
    setTransactionDetails('');
    setInputTax(0);
    setAttachment(null);
    setAttachmentBusy(false);
    setIsRecurring(false);
    setRecurrenceFrequency('Monthly');
    setSequenceNumber(periodPurchases.length + 1);
  };

  // Reset active edit state when switching clients (non-embedded)
  const prevClientIdRef = useRef<string | null>(currentClientId || null);
  useEffect(() => {
    if (embedded) return;
    if (prevClientIdRef.current && prevClientIdRef.current !== currentClientId) {
      resetForm();
      setConfirmDeleteOpen(false);
    }
    prevClientIdRef.current = currentClientId || null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentClientId, embedded]);

  // Clear edit state & focus Transaction Date when switching between Invoiced / Other Payments
  useEffect(() => {
    if (embedded) return;
    const incomingEditId = (location.state as { editPurchaseId?: string | number } | null)?.editPurchaseId;
    if (incomingEditId == null) {
      setEditingPurchaseId(null);
      setMultipleEntries(false);
      setWithholdingOption('w/o');
      setAtcCode('');
    }
    if (!isOtherPayments && requestedPaymentParam === 'on-account' && paymentMethodOptions.some(o => o.value === 'On Account')) {
      setPaymentMethod('On Account');
    }
    highlightTransactionMonth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, isOtherPayments, requestedPaymentParam]);

  // Re-compute input tax and net amount on amount / exemptAmount / vatType change
  useEffect(() => {
    const gross = parseMoney(amount);
    const exempt = parseMoney(exemptAmount);
    if (vatType === 'vat') {
      const net = round2(gross / 1.12);
      setNetAmount(net);
      setInputTax(round2(gross - net));
    } else if (vatType === 'vat-nonvat') {
      const vatGross = Math.max(0, gross - exempt);
      const net = round2(vatGross / 1.12);
      setNetAmount(net);
      setInputTax(round2(vatGross - net));
    } else {
      setNetAmount(0);
      setInputTax(0);
    }
  }, [amount, exemptAmount, vatType]);

  // Default ATC when Withholding Tax is enabled
  useEffect(() => {
    if (withholdingOption === 'with' && !atcCode && ATC_SCHEDULE.length > 0) {
      const isGov = currentClient?.category === 'government';
      const isCorp = currentClient?.taxpayerClassification !== 'Individual';
      const preferredCodes = isGov
        ? (isCorp ? ['WC157', 'WC640', 'WI157', 'WI640'] : ['WI157', 'WI640', 'WC157', 'WC640'])
        : (isCorp ? ['WC158', 'WC160', 'WI158'] : ['WI158', 'WI160', 'WC158']);
      const match = preferredCodes
        .map(code => ATC_SCHEDULE.find(a => String(a.code || '').toUpperCase() === code))
        .find(Boolean);
      setAtcCode((match || ATC_SCHEDULE[0]).code);
    }
    if (withholdingOption === 'w/o' && atcCode) {
      setAtcCode('');
    }
  }, [withholdingOption, atcCode, currentClient?.category, currentClient?.taxpayerClassification]);

  // Re-compute EWT strictly from the active mode / VAT type's tax-exclusive base
  useEffect(() => {
    if (withholdingOption === 'with' && atcCode) {
      const entry = ATC_SCHEDULE.find(e => e.code === atcCode);
      const ewtBase = isOtherPayments
        ? otherPaymentTotal
        : vatType === 'vat'
        ? netAmount
        : vatType === 'vat-nonvat'
        ? netAmount + parseMoney(exemptAmount)
        : vatType === 'non-vat'
        ? parseMoney(exemptAmount)
        : parseMoney(zeroRatedAmount);
      setWhtAmount(entry ? round2(ewtBase * entry.rate) : 0);
    } else {
      setWhtAmount(0);
    }
  }, [withholdingOption, atcCode, isOtherPayments, otherPaymentTotal, vatType, netAmount, exemptAmount, zeroRatedAmount]);

  // Auto-fill from supplier TIN library using normalized 9-digit prefix (matches Sales.tsx)
  useEffect(() => {
    const digits = supplierTin.replace(/\D/g, '');
    const lib = currentClient?.tinLibrary?.suppliers || [];
    if (digits.length >= 9 && lib.length > 0) {
      const found = lib.find(s => String(s.tin || '').replace(/\D/g, '').slice(0, 9) === digits.slice(0, 9));
      if (found) {
        setSupplierName(prev => prev || found.name);
        if (found.address) setSupplierAddress(prev => prev || found.address);
        setAutoLoadMsg(`Loaded: ${found.name}`);
        const t = setTimeout(() => setAutoLoadMsg(''), 2000);
        return () => clearTimeout(t);
      }
    }
  }, [supplierTin, currentClient]);

  // Timezone-safe DAT period date validation
  useEffect(() => {
    if (!currentDat || !date) {
      setDateWarning(null);
      return;
    }
    const ym = extractYearMonth(date);
    if (!ym) {
      setDateWarning(null);
      return;
    }
    const { year: y, month: m } = ym;
    if (y > currentDat.year) {
      setDateWarning(`Transaction year (${y}) cannot be later than DAT year (${currentDat.year}).`);
    } else if (y < currentDat.year) {
      setDateWarning(`Transaction year (${y}) is earlier than DAT year (${currentDat.year}). Select a date within ${currentDat.formatted}.`);
    } else if (m > currentDat.month) {
      setDateWarning(`Transaction month cannot be later than DAT month (${currentDat.formatted}).`);
    } else if (m < currentDat.month) {
      setDateWarning(`Transaction month is earlier than DAT month. Select a date within ${currentDat.formatted}.`);
    } else {
      setDateWarning(null);
    }
  }, [date, currentDat]);

  const handleVatTypeChange = (nextVat: string) => {
    setVatType(nextVat);
    if (nextVat === 'vat') {
      setExemptAmount('');
      setZeroRatedAmount('');
    } else if (nextVat === 'non-vat') {
      setAmount('');
      setZeroRatedAmount('');
    } else if (nextVat === 'zero-rated') {
      setAmount('');
      setExemptAmount('');
    } else if (nextVat === 'vat-nonvat') {
      setZeroRatedAmount('');
    }
  };

  const handleAddPurchase = async () => {
    if (saving) return;
    const editingExisting = isEditing;
    if (!canPurchaseAction(editingExisting ? 'edit' : 'add')) {
      showToast(`Your profile does not have permission to ${editingExisting ? 'edit' : 'add'} purchases.`);
      return;
    }
    const effectivePaymentMethod = paymentMethod;
    const paymentPermission = paymentMethodOptions.find((option) => option.value === effectivePaymentMethod)?.permission;
    if (!isOtherPayments && (!paymentPermission || !canPurchaseDropdown('payment_method', paymentPermission))) {
      showToast('The selected payment method is not permitted for your profile.');
      return;
    }
    const vatPermission = vatTypeOptions.find((option) => option.value === vatType)?.permission;
    if (!isOtherPayments && (!vatPermission || !canPurchaseDropdown('vat_type', vatPermission))) {
      showToast('The selected VAT option is not permitted for your profile.');
      return;
    }
    const withholdingPermission = withholdingOptions.find((option) => option.value === withholdingOption)?.permission;
    if (!withholdingPermission || !canPurchaseDropdown('withholding', withholdingPermission)) {
      showToast('The selected withholding option is not permitted for your profile.');
      return;
    }
    if (!currentClient || !currentClientId) return;

    const existingToEdit = editingExisting
      ? ((currentClient.purchases || []).find(p => String(p.id) === editingPurchaseId) ?? editPurchase ?? undefined)
      : undefined;
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (editingExisting) {
      if ((existingToEdit as any)?.isVoided || (existingToEdit as any)?.is_voided) {
        showToast('Voided expenses cannot be modified.');
        return;
      }
      if (currentClient.booksMode === 'cas') {
        showToast('Posted expenses cannot be modified in place (CAS / BIR Annex B). Void this entry or record an adjusting entry instead.');
        return;
      }
      if (existingToEdit?.date && isDateInLockedPeriod(currentClientId, String(existingToEdit.date))) {
        showToast(`Edit blocked: original date (${existingToEdit.date}) is in a locked accounting period.`);
        return;
      }
      if (date && isDateInLockedPeriod(currentClientId, date)) {
        showToast(`Edit blocked: ${date} falls within a locked accounting period.`);
        return;
      }
    } else if (!(isOtherPayments && multipleEntries) && date && isDateInLockedPeriod(currentClientId, date)) {
      showToast(`Posting blocked: ${date} falls within a locked accounting period.`);
      return;
    }

    const savingMulti = isOtherPayments && multipleEntries;
    const resolveCoaId = (title: string) => {
      const target = String(title || '').trim().toLowerCase();
      if (!target) return undefined;
      return coaAccounts.find(a => String(a.name || '').trim().toLowerCase() === target)?.id;
    };

    if (savingMulti) {
      const validRows = multiEntries.filter(r => {
        const amt = parseMoney(r.amount);
        return Boolean(String(r.supplierName || '').trim()) && Boolean(String(r.accountTitle || '').trim()) && amt > 0;
      });
      if (validRows.length === 0) {
        toast.error('Enter at least one complete row (Supplier Name, Account Title, and Amount > ₱0.00).');
        return;
      }
      const badCheckRow = validRows.find(r => r.paymentMethod === 'Check' && (!r.bankName.trim() || !r.checkNumber.trim()));
      if (badCheckRow) {
        toast.error(`Check payment for "${badCheckRow.supplierName}" requires both Bank Name and Check Number.`);
        return;
      }
      const lockedBatchRow = validRows.find(r => r.date && isDateInLockedPeriod(currentClientId, r.date));
      if (lockedBatchRow) {
        toast.error(`Posting blocked: ${lockedBatchRow.date} for "${lockedBatchRow.supplierName}" falls within a locked accounting period.`);
        return;
      }
      setSaving(true);
      try {
        for (let i = 0; i < validRows.length; i++) {
          const r = validRows[i];
          const rowId = `multi-${r.id}`;
          const amt = round2(parseMoney(r.amount));
          const ym = extractYearMonth(r.date) || extractYearMonth(date);
          const rowDatMonthYear = currentDat
            ? currentDat.formatted
            : ym
            ? `${MONTHS[ym.month - 1]} ${ym.year}`
            : '';
          await savePurchase(rowId, {
            id: rowId,
            sequenceNumber: sequenceNumber + i,
            datMonthYear: rowDatMonthYear,
            date: r.date,
            paymentMethod: r.paymentMethod,
            bankName: r.paymentMethod === 'Check' ? r.bankName : null,
            checkNumber: (r.paymentMethod === 'Check' || r.paymentMethod === 'Petty Cash') ? (r.checkNumber.trim() || null) : null,
            invoiceNo: r.invoiceNo,
            supplierTin: r.supplierTin,
            supplierName: r.supplierName.trim(),
            supplierAddress: r.supplierAddress,
            amount: 0,
            vatType: 'non-vat',
            exemptAmount: amt,
            zeroRatedAmount: 0,
            withholdingOption: r.withholdingOption,
            atcCode: r.withholdingOption === 'with' ? r.atcCode : null,
            whtRate: r.withholdingOption === 'with' ? (ATC_SCHEDULE.find(e => e.code === r.atcCode)?.rate ?? null) : null,
            whtAmount: r.withholdingOption === 'with' ? r.whtAmount : 0,
            accountId: resolveCoaId(r.accountTitle),
            accountTitle: r.accountTitle,
            transactionDetails: r.transactionDetails,
            inputTax: 0,
            entrySource: r.paymentMethod === 'On Account' ? 'ap' : 'other-payments',
            otherPaymentEntries: [{ accountId: resolveCoaId(r.accountTitle), accountTitle: r.accountTitle, amount: amt }],
            attachment: null,
          });
        }
        showToast(`${validRows.length} entries added`);
        setMultiEntries([emptyMultiRow()]);
        if (embedded) { onSaved?.(); return; }
        highlightTransactionMonth();
      } catch (err) {
        console.error('Multiple purchase save failed:', err);
        const msg = err instanceof Error ? err.message : '';
        if (/Free Core|workspace|plan|Upgrade/i.test(msg)) {
          toast.error(msg);
        } else {
          toast.error('Unable to save entries. Please try again.');
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!isOtherPayments && String(accountTitle || '').trim() !== ''
      && !coaAccounts.some(account => account.name === accountTitle)
      && !(editingExisting && existingToEdit && existingToEdit.accountTitle === accountTitle)) {
      toast.error('Payment for must be selected from the available Chart of Accounts list, or left blank.');
      return;
    }

    const parsedAmount = parseMoney(amount);
    const parsedExemptAmount = parseMoney(exemptAmount);
    const parsedZeroRatedAmount = parseMoney(zeroRatedAmount);

    const hasDate = Boolean(String(date || '').trim());
    const hasSupplierName = Boolean(String(supplierName || '').trim());
    const hasInvoiceAndTin = isOtherPayments
      || (Boolean(String(invoiceNo || '').trim()) && Boolean(String(supplierTin || '').trim()));

    const hasPositiveAmount = isOtherPayments
      || (vatType === 'non-vat'
        ? parsedExemptAmount > 0
        : vatType === 'zero-rated'
        ? parsedZeroRatedAmount > 0
        : parsedAmount > 0);

    const validOtherPaymentEntries = isOtherPayments
      ? otherPaymentEntries.filter(e => Boolean(String(e.accountTitle || '').trim()) && parseMoney(e.amount) > 0)
      : [];

    if (!hasDate || !hasSupplierName || !hasInvoiceAndTin || !hasPositiveAmount || (isOtherPayments && validOtherPaymentEntries.length === 0)) {
      toast.error('Please fill out all required fields with valid amounts greater than ₱0.00.');
      return;
    }

    if (dateWarning) {
      toast.error('Please fix the transaction date warning before saving.');
      return;
    }

    if (effectivePaymentMethod === 'Check' && (!bankName.trim() || !checkNumber.trim())) {
      toast.error('Bank Name and Check Number are required for Check payments.');
      return;
    }

    if (mixedExemptExceedsGross) {
      toast.error('Exempt Amount cannot exceed Gross Amount on a mixed VAT & Non-VAT purchase.');
      return;
    }

    if (isNonVatOrExemptBuyer && !isOtherPayments && (vatType === 'vat' || vatType === 'vat-nonvat')) {
      toast.error('Non-VAT and VAT-Exempt taxpayers cannot claim Input VAT. Record this purchase as Non-VAT so the full VAT-inclusive cost is expensed/capitalized.');
      return;
    }

    const trimmedAddress = String(supplierAddress || '').trim();
    if (!isOtherPayments && (vatType === 'vat' || vatType === 'vat-nonvat') && !trimmedAddress) {
      toast.error('Supplier Address is required for VATable purchases (BIR Sec. 113 / RELIEF SLP).');
      return;
    }

    const splitActive = !isOtherPayments && extraAccounts.length > 0;
    if (splitActive) {
      if (!String(accountTitle || '').trim()) {
        toast.error('Please choose the main "Payment for" account.');
        return;
      }
      const incomplete = extraAccounts.some(e => !String(e.accountTitle || '').trim() || parseMoney(e.amount) <= 0);
      if (incomplete) {
        toast.error('Each additional account needs an account title and an amount greater than ₱0.00.');
        return;
      }
      if (primaryAccountAmount <= 0) {
        toast.error(`Additional account amounts (₱${formatPeso(extraAccountsTotal)}) must be less than the allocatable total (₱${formatPeso(allocatableTotal)}).`);
        return;
      }
    }

    const dateParts = String(date || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!dateParts) {
      toast.error('Please enter a valid transaction date (YYYY-MM-DD).');
      return;
    }
    const [, y, m, d] = dateParts;
    const formattedDate = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const existingRec = editingPurchaseId
      ? (currentClient.purchases || []).find(p => String(p.id) === editingPurchaseId)
      : undefined;
    const editId = editingPurchaseId || String(Date.now());
    const editSequence = existingRec?.sequenceNumber || editPurchase?.sequenceNumber || sequenceNumber;

    const purchaseData = {
      id: editId,
      sequenceNumber: editSequence,
      datMonthYear: currentDat ? currentDat.formatted : `${MONTHS[parseInt(m, 10) - 1]} ${y}`,
      date: formattedDate,
      paymentMethod: effectivePaymentMethod,
      bankName: effectivePaymentMethod === 'Check' ? bankName : null,
      checkNumber: (effectivePaymentMethod === 'Check' || effectivePaymentMethod === 'Petty Cash') ? (checkNumber.trim() || null) : null,
      invoiceNo: invoiceNo.trim(),
      supplierTin: supplierTin.trim(),
      supplierName: supplierName.trim(),
      supplierAddress: trimmedAddress,
      amount: isOtherPayments ? 0 : ((vatType === 'vat-nonvat' || vatType === 'vat') ? netAmount : 0),
      vatType: isOtherPayments ? 'non-vat' : vatType,
      ...(taxRegimeBucket ? { taxRegimeBucket } : {}),
      exemptAmount: isOtherPayments ? otherPaymentTotal : (vatType === 'non-vat' || vatType === 'vat-nonvat' ? parsedExemptAmount : 0),
      zeroRatedAmount: isOtherPayments ? 0 : (vatType === 'zero-rated' ? parsedZeroRatedAmount : 0),
      withholdingOption: showPurchaseWithholding ? withholdingOption : 'w/o',
      atcCode: showPurchaseWithholding && withholdingOption === 'with' ? atcCode : null,
      whtRate: showPurchaseWithholding && withholdingOption === 'with' ? (ATC_SCHEDULE.find(e => e.code === atcCode)?.rate ?? null) : null,
      whtAmount: showPurchaseWithholding && withholdingOption === 'with' ? whtAmount : 0,
      accountId: isOtherPayments
        ? (validOtherPaymentEntries.length === 1 ? resolveCoaId(validOtherPaymentEntries[0].accountTitle) : undefined)
        : resolveCoaId(accountTitle),
      accountTitle: isOtherPayments
        ? (validOtherPaymentEntries.length === 1
            ? validOtherPaymentEntries[0].accountTitle
            : `${validOtherPaymentEntries[0]?.accountTitle || 'Multiple'} +${validOtherPaymentEntries.length - 1} more`)
        : accountTitle,
      transactionDetails,
      entrySource: isOtherPayments ? 'other-payments' : effectivePaymentMethod === 'On Account' ? 'ap' : 'invoiced',
      paymentEntries: splitActive
        ? [
            { accountId: resolveCoaId(accountTitle), accountTitle, amount: primaryAccountAmount },
            ...extraAccounts.map(e => ({ accountId: resolveCoaId(e.accountTitle), accountTitle: e.accountTitle, amount: round2(parseMoney(e.amount)) })),
          ]
        : undefined,
      ...(isOtherPayments ? {
        otherPaymentEntries: validOtherPaymentEntries.map(e => ({
          accountId: resolveCoaId(e.accountTitle),
          accountTitle: e.accountTitle,
          amount: round2(parseMoney(e.amount)),
        })),
      } : {}),
      inputTax: isOtherPayments ? 0 : inputTax,
      attachment,
      ...(isRecurring
        ? { isRecurring: true, recurrenceFrequency, nextDate: addIntervalISO(formattedDate, recurrenceFrequency) }
        : { isRecurring: false, recurrenceFrequency: undefined, nextDate: undefined }),
    };

    const trimmedInvoice = String(invoiceNo || '').trim();
    const tinDigits = String(supplierTin || '').replace(/\D/g, '');
    if (trimmedInvoice) {
      const duplicate = (currentClient.purchases || []).find(p =>
        String(p.invoiceNo || '').trim().toLowerCase() === trimmedInvoice.toLowerCase()
        && String(p.supplierTin || '').replace(/\D/g, '') === tinDigits
        && String(p.id) !== String(purchaseData.id)
      );
      if (duplicate) {
        toast.error(`Duplicate invoice: Invoice #${trimmedInvoice} is already recorded for this supplier TIN.`);
        return;
      }
    }

    setSaving(true);
    try {
      await savePurchase(String(purchaseData.id), purchaseData);
      if (editingExisting && existingToEdit) {
        try {
          const { logAudit } = await import('../lib/accessControl');
          logAudit({
            userEmail: 'accountant',
            action: 'UPDATE_PURCHASE',
            entity: 'purchase',
            entityId: String(purchaseData.id),
            clientId: currentClientId,
            beforeData: { date: existingToEdit.date, invoiceNo: existingToEdit.invoiceNo, supplierName: existingToEdit.supplierName, grossAmount: computePurchaseGross(existingToEdit), accountTitle: existingToEdit.accountTitle },
            afterData: { date: purchaseData.date, invoiceNo: purchaseData.invoiceNo, supplierName: purchaseData.supplierName, grossAmount: computePurchaseGross(purchaseData), accountTitle: purchaseData.accountTitle },
            details: `Edited posted expense ${purchaseData.invoiceNo || purchaseData.id} (${purchaseData.date}) in Loose-Leaf mode`,
          });
        } catch {
          // Best-effort audit log
        }
      }
      showToast(editingExisting ? 'Expense entry updated' : 'Expense entry added');
      if (embedded) { onSaved?.(); return; }
      resetForm();
      highlightTransactionMonth();
    } catch (err) {
      console.error('Purchase save failed:', err);
      const msg = err instanceof Error ? err.message : '';
      if (/Free Core|workspace|plan|Upgrade/i.test(msg)) {
        toast.error(msg);
      } else {
        toast.error('Unable to save purchase entry. Please check your connection and try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateNextPurchase = async (row: any) => {
    if (!canPurchaseAction('add')) {
      showToast('Your profile does not have permission to add purchases.');
      return;
    }
    if (!currentClient || !currentClientId || saving) return;
    if (row.isVoided || row.is_voided) {
      showToast('Voided expenses cannot generate recurring entries.');
      return;
    }
    if (currentClient.booksMode === 'cas') {
      showToast('Recurring schedule updates on posted entries are blocked in CAS mode.');
      return;
    }
    const freq: RecurrenceFrequency = (row.recurrenceFrequency as RecurrenceFrequency) || 'Monthly';
    const nextRunDate = row.nextDate || addIntervalISO(String(row.date || getLocalTodayIso()).slice(0, 10), freq);
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isDateInLockedPeriod(currentClientId, nextRunDate)) {
      showToast(`Posting blocked: ${nextRunDate} falls within a locked accounting period.`);
      return;
    }
    const [ny, nm] = String(nextRunDate).split('-').map(Number);
    const nextDatMonthYear = ny && nm ? `${MONTHS[nm - 1] || MONTHS[0]} ${ny}` : (row.datMonthYear || '');
    const newId = String(Date.now());
    const generated = {
      ...row,
      id: newId,
      date: nextRunDate,
      datMonthYear: nextDatMonthYear,
      // Avoid duplicate invoice conflict with the parent invoice
      invoiceNo: row.invoiceNo ? `${row.invoiceNo}-${String(nextRunDate).slice(0, 7)}` : '',
      isRecurring: false,
      recurrenceFrequency: undefined,
      nextDate: undefined,
      parentPurchaseId: String(row.id),
      attachment: null,
    };
    const updatedParent = {
      ...row,
      isRecurring: true,
      recurrenceFrequency: freq,
      nextDate: addIntervalISO(nextRunDate, freq),
    };
    setSaving(true);
    try {
      await savePurchase(String(updatedParent.id), updatedParent);
      await savePurchase(newId, generated);
      showToast(`Generated recurring expense for ${nextRunDate}`);
      highlightTransactionMonth();
    } catch (err) {
      console.error('Recurring purchase generation failed:', err);
      toast.error('Unable to generate next recurring expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!editingPurchaseId || deleting) return;
    if (!canPurchaseAction('delete')) { showToast('Your profile does not have permission to delete purchases.'); return; }
    if (!currentClient || !currentClientId) return;
    if (currentClient.booksMode === 'cas') {
      showToast('Posted expenses cannot be deleted in CAS mode (BIR Annex B). Void this entry instead.');
      setConfirmDeleteOpen(false);
      return;
    }
    const targetPurchase = (currentClient.purchases || []).find(p => String(p.id) === editingPurchaseId) ?? editPurchase;
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (targetPurchase?.date && isDateInLockedPeriod(currentClientId, String(targetPurchase.date))) {
      showToast(`Delete blocked: ${targetPurchase.date} falls within a locked accounting period.`);
      setConfirmDeleteOpen(false);
      return;
    }
    setDeleting(true);
    try {
      await deletePurchase(editingPurchaseId);
      showToast('Expense deleted');
      setConfirmDeleteOpen(false);
      resetForm();
      highlightTransactionMonth();
    } catch (error) {
      console.error('Purchase delete failed:', error);
      toast.error('Unable to delete expense');
    } finally {
      setDeleting(false);
    }
  };

  const selectedAtcEntry = atcCode ? ATC_SCHEDULE.find(e => e.code === atcCode) : undefined;
  const recentEntries = [...(currentClient?.purchases || [])]
    .sort((a: any, b: any) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.id || '').localeCompare(String(a.id || '')))
    .slice(0, 5);

  return (
    <div className="w-full flex flex-col purchase-page-shell">
      {!embedded && (
        <PageHeader
          className="flex-wrap gap-y-3 gap-x-4"
          title={currentDat ? 'Purchases (DAT)' : isOtherPayments ? 'Other Payments & Vouchers' : 'Purchases (Invoiced)'}
          icon={<ShoppingCart className="w-5 h-5 text-amber-500" />}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {bulkUploadVisible && canPurchaseAction('add') && (
                <button
                  type="button"
                  onClick={() => setTemplateImportOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-cyan-300 dark:border-cyan-700 bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/30 dark:hover:bg-cyan-950/50 text-cyan-800 dark:text-cyan-200 shadow-sm transition-colors cursor-pointer"
                  title={canBulkTemplateImport ? 'Bulk import supplier bills & payables using the CAPOTBOOKS Excel/CSV template' : 'Paid plan required for Bulk Template Import'}
                >
                  {canBulkTemplateImport ? <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" /> : <Lock className="w-3.5 h-3.5 text-amber-500" />}
                  <span>Bulk Import (Template)</span>
                </button>
              )}
              {canPurchaseAction('add') && (
                <button
                  type="button"
                  onClick={() => {
                    setApPaymentBillId(null);
                    setApPaymentOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-emerald-300 dark:border-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                  title="Record payment for open Purchases A/P bills and JV payables"
                >
                  <Wallet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>AP Payment</span>
                  {openApBills.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-600 text-white leading-none">
                      {openApBills.length}
                    </span>
                  )}
                </button>
              )}
              {canPurchaseAction('add') && (
                <button
                  type="button"
                  onClick={() => setPettyCashOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-teal-300 dark:border-teal-700 bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/30 dark:hover:bg-teal-950/50 text-teal-800 dark:text-teal-200 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                  title="View Petty Cash Fund balance, establish/top up fund, or replenish unreplenished petty cash expenses"
                >
                  <Coins className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <span>Petty Cash</span>
                  {unreplenishedPettyCash.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-teal-600 text-white leading-none">
                      {unreplenishedPettyCash.length}
                    </span>
                  )}
                </button>
              )}
              {(canViewInvoiced || canViewOtherPayments) && (
                <div role="tablist" aria-label="Expense entry type" className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-900 p-1 border border-slate-200 dark:border-slate-700">
                  {canViewInvoiced && (
                    <button type="button" role="tab" aria-selected={!isOtherPayments} onClick={() => navigate('/purchases/invoiced')} className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${!isOtherPayments ? 'bg-amber-500 text-slate-950 shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'}`}>Invoiced</button>
                  )}
                  {canViewOtherPayments && (
                    <button type="button" role="tab" aria-selected={isOtherPayments} onClick={() => navigate('/purchases/other-payments')} className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${isOtherPayments ? 'bg-amber-500 text-slate-950 shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'}`}>Other Payments</button>
                  )}
                </div>
              )}
            </div>
          }
        />
      )}

      <div className={embedded ? 'w-full' : 'p-4 md:p-6 flex-1 w-full max-w-6xl mx-auto'}>
        {/* Active Editing Banner (non-embedded) */}
        {!embedded && isEditing && (
          <div className="mb-4 px-4 py-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-blue-800 dark:text-blue-200">
              <Pencil className="w-3.5 h-3.5" />
              Editing saved entry{invoiceNo ? ` · Invoice #${invoiceNo}` : ''}{supplierName ? ` · ${supplierName}` : ''}
            </div>
            <button
              type="button"
              onClick={resetForm}
              className="px-2.5 py-1 rounded-lg font-bold bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 text-blue-700 dark:text-blue-300 hover:bg-blue-100/60 dark:hover:bg-blue-900/40 cursor-pointer"
            >
              Cancel Edit / New Entry
            </button>
          </div>
        )}

        {/* Non-VAT / Exempt Buyer Notice */}
        {isNonVatOrExemptBuyer && !isOtherPayments && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>Non-VAT / Exempt Taxpayer:</strong> Input VAT cannot be claimed. Record purchases under <strong>Non-VAT / Exempt</strong> so the full VAT-inclusive cost is expensed or capitalized.
            </span>
          </div>
        )}

        {/* Main Form Card */}
        <div className="bg-white dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden mb-6">
          {/* Live Purchase Summary Strip */}
          {!(isOtherPayments && multipleEntries) && (
            <div className="px-5 py-3 bg-slate-50/90 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-700 grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Gross Invoice</div>
                <div className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white">₱{formatPeso(activeGrossTotal)}</div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Input VAT (12%)</div>
                <div className="text-sm font-black font-mono tabular-nums text-blue-600 dark:text-blue-400">₱{formatPeso(activeInputVat)}</div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Less EWT{selectedAtcEntry ? ` (${selectedAtcEntry.rateLabel})` : ''}</div>
                <div className="text-sm font-black font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  {activeWht > 0 ? `-₱${formatPeso(activeWht)}` : '₱0.00'}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{paymentMethod === 'On Account' ? 'Net A/P Payable' : 'Net Cash Out'}</div>
                <div className="text-sm font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-400">₱{formatPeso(activeNetPayable)}</div>
              </div>
            </div>
          )}

          <div className="p-5 md:p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-4">
            {/* Row 1: Date & Payment Method */}
            <div className="lg:col-span-3 pb-4 border-b border-slate-200/80 dark:border-slate-700/80 grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="form-label text-slate-700 dark:text-slate-200">
                  Transaction Date <span className="text-rose-500">*</span>
                </label>
                <YearDropdownDateInput
                  ref={transactionDateRef}
                  monthInputRef={transactionMonthRef}
                  value={date}
                  onChange={value => setDate(value)}
                  min={currentDat ? `${currentDat.year}-${String(currentDat.month).padStart(2, '0')}-01` : undefined}
                  max={currentDat ? `${currentDat.year}-${String(currentDat.month).padStart(2, '0')}-${String(new Date(currentDat.year, currentDat.month, 0).getDate()).padStart(2, '0')}` : undefined}
                  className="form-input"
                />
                {dateWarning && (
                  <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2.5 py-1.5 mt-1.5 rounded-lg">
                    {dateWarning}
                  </p>
                )}
              </div>

              <div className="md:col-span-2">
                <label className="form-label text-slate-700 dark:text-slate-200">Payment Method</label>
                <select
                  value={paymentMethod}
                  onChange={e => setPaymentMethod(e.target.value)}
                  className="form-input"
                  disabled={paymentMethodOptions.length === 0}
                >
                  {paymentMethodOptions.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                {paymentMethod === 'On Account' && (
                  <div className="mt-2 px-3 py-2 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>Posts to <strong>Accounts Payable</strong> and flows into <strong>Books → A/R &amp; A/P Aging Reports</strong>.</span>
                    </span>
                    {!embedded && (
                      <button
                        type="button"
                        onClick={() => navigate('/aging-reports?party=supplier')}
                        className="font-bold text-amber-700 dark:text-amber-300 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Open AP Aging →
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Check Details */}
            {paymentMethod === 'Check' && (
              <>
                <div>
                  <label className="form-label text-slate-700 dark:text-slate-200">
                    Bank Name <span className="text-rose-500">*</span>
                  </label>
                  <select value={bankName} onChange={e => setBankName(e.target.value)} className="form-input bg-amber-50/60 dark:bg-amber-900/10 border-amber-200 dark:border-amber-800">
                    <option value="">Select Bank…</option>
                    <option value="BDO">BDO</option>
                    <option value="BPI">BPI</option>
                    <option value="Metrobank">Metrobank</option>
                    <option value="Security Bank">Security Bank</option>
                    <option value="RCBC">RCBC</option>
                    <option value="UnionBank">UnionBank</option>
                    <option value="PNB">PNB</option>
                    <option value="Chinabank">Chinabank</option>
                    <option value="EastWest">EastWest</option>
                    <option value="AUB">AUB</option>
                    <option value="Landbank">Landbank</option>
                    <option value="Others">Others</option>
                  </select>
                </div>
                <div className="lg:col-span-2">
                  <label className="form-label text-slate-700 dark:text-slate-200">
                    Check Number <span className="text-rose-500">*</span>
                  </label>
                  <input type="text" value={checkNumber} onChange={e => setCheckNumber(e.target.value)} placeholder="e.g. 0001234" className="form-input font-mono bg-amber-50/60 dark:bg-amber-900/10 border-amber-200 dark:border-amber-800" />
                </div>
              </>
            )}

            {/* Petty Cash Voucher (PCV) Number */}
            {paymentMethod === 'Petty Cash' && (
              <div className="lg:col-span-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="form-label !mb-0 text-teal-800 dark:text-teal-300">
                    PCV No. (Petty Cash Voucher #)
                  </label>
                  <button
                    type="button"
                    onClick={() => setCheckNumber(suggestNextPcvNo(currentClient?.purchases || [], date))}
                    className="text-[11px] font-bold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                  >
                    Auto-fill next PCV #
                  </button>
                </div>
                <input
                  type="text"
                  value={checkNumber}
                  onChange={e => setCheckNumber(e.target.value)}
                  placeholder={`e.g. ${suggestNextPcvNo(currentClient?.purchases || [], date)}`}
                  className="form-input font-mono bg-teal-50/60 dark:bg-teal-950/20 border-teal-200 dark:border-teal-800"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Assign the same PCV # to group multiple receipts under one Petty Cash Voucher for replenishment tracking.
                </p>
              </div>
            )}

            {/* Supplier & Invoice Block (hidden when Multi-Entry grid is active on Other Payments) */}
            {!(isOtherPayments && multipleEntries) && (
              <>
                {!isOtherPayments && (
                  <div>
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      Invoice / SI # <span className="text-rose-500">*</span>
                    </label>
                    <input type="text" value={invoiceNo} onChange={e => setInvoiceNo(e.target.value)} placeholder="Supplier Invoice #" className="form-input font-mono" />
                  </div>
                )}

                {!isOtherPayments && (
                  <div className="relative">
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      Supplier TIN <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={supplierTin}
                      onChange={e => setSupplierTin(formatTIN(e.target.value))}
                      placeholder="000-000-000-000"
                      className="form-input font-mono"
                      maxLength={17}
                    />
                    {autoLoadMsg && (
                      <span className="absolute top-7 right-2.5 text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-md">
                        {autoLoadMsg}
                      </span>
                    )}
                  </div>
                )}

                <div>
                  <label className="form-label text-slate-700 dark:text-slate-200">
                    {isOtherPayments ? 'Payee / Supplier Name' : 'Supplier Name'} <span className="text-rose-500">*</span>
                  </label>
                  <input type="text" value={supplierName} onChange={e => setSupplierName(e.target.value)} placeholder="Registered / Trade Name" className="form-input" />
                </div>

                {!isOtherPayments && (
                  <div className="lg:col-span-2">
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      Supplier Address {(vatType === 'vat' || vatType === 'vat-nonvat') && <span className="text-rose-500">*</span>}
                    </label>
                    <input type="text" value={supplierAddress} onChange={e => setSupplierAddress(e.target.value)} placeholder="Street, City, Province" className="form-input" />
                  </div>
                )}

                {!isOtherPayments && (
                  <div>
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      VAT Type <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={vatType}
                      onChange={e => handleVatTypeChange(e.target.value)}
                      className="form-input bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700"
                      disabled={vatTypeOptions.length === 0}
                    >
                      {vatTypeOptions.map(opt => (
                        <option
                          key={opt.value}
                          value={opt.value}
                          disabled={isNonVatOrExemptBuyer && (opt.value === 'vat' || opt.value === 'vat-nonvat')}
                        >
                          {opt.label}{isNonVatOrExemptBuyer && (opt.value === 'vat' || opt.value === 'vat-nonvat') ? ' (VAT-Reg Only)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {isMixedOrEcozone && (
                  <div>
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      1702-MX Tax Regime
                    </label>
                    <select
                      value={taxRegimeBucket}
                      onChange={e => setTaxRegimeBucket(e.target.value as any)}
                      className="form-input bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700"
                    >
                      <option value="">Auto (from VAT Type)</option>
                      <option value="regular">Regular Taxable Deduction</option>
                      <option value="exempt">Exempt / Non-Profit / ITH Cost</option>
                      <option value="special_gie">Special 5% GIE Direct Cost</option>
                    </select>
                  </div>
                )}

                {/* Tax Amounts (Invoiced / AP) */}
                {!isOtherPayments && (vatType === 'vat' || vatType === 'vat-nonvat') && (
                  <>
                    <div>
                      <label className="form-label text-slate-700 dark:text-slate-200">
                        Gross Amount (₱) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={amount}
                        onChange={e => /^[0-9.,]*$/.test(e.target.value) && setAmount(e.target.value)}
                        onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) setAmount(formatPeso(parseFloat(raw))); }}
                        placeholder="0.00"
                        className="form-input font-mono tabular-nums text-right font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100"
                      />
                    </div>
                    <div>
                      <label className="form-label text-slate-500 dark:text-slate-400">Net of VAT (₱)</label>
                      <input type="text" readOnly value={formatPeso(netAmount)} className="form-input font-mono tabular-nums text-right bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 font-bold cursor-not-allowed" />
                    </div>
                    <div>
                      <label className="form-label text-slate-500 dark:text-slate-400">Input Tax 12% (₱)</label>
                      <input type="text" readOnly value={formatPeso(inputTax)} className="form-input font-mono tabular-nums text-right bg-blue-50 dark:bg-blue-900/15 border-blue-200 dark:border-blue-900/50 text-blue-700 dark:text-blue-300 font-bold cursor-not-allowed" />
                    </div>
                  </>
                )}

                {!isOtherPayments && (vatType === 'non-vat' || vatType === 'vat-nonvat') && (
                  <div>
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      Exempt Amount (₱) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={exemptAmount}
                      onChange={e => /^[0-9.,]*$/.test(e.target.value) && setExemptAmount(e.target.value)}
                      onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) setExemptAmount(formatPeso(parseFloat(raw))); }}
                      placeholder="0.00"
                      className={`form-input font-mono tabular-nums text-right font-bold ${mixedExemptExceedsGross ? 'border-rose-400 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300' : 'text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100'}`}
                    />
                    {mixedExemptExceedsGross && (
                      <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-1">Exempt amount cannot exceed Gross amount.</p>
                    )}
                  </div>
                )}

                {!isOtherPayments && vatType === 'zero-rated' && (
                  <div>
                    <label className="form-label text-slate-700 dark:text-slate-200">
                      Zero-Rated Amount (₱) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={zeroRatedAmount}
                      onChange={e => /^[0-9.,]*$/.test(e.target.value) && setZeroRatedAmount(e.target.value)}
                      onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) setZeroRatedAmount(formatPeso(parseFloat(raw))); }}
                      placeholder="0.00"
                      className="form-input font-mono tabular-nums text-right font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100"
                    />
                  </div>
                )}

                {/* Withholding Tax (shown only if 0619-E / 1601-EQ is enabled or Top Withholding Agent is selected) */}
                {showPurchaseWithholding && (
                  <>
                    <div>
                      <label className="form-label text-slate-700 dark:text-slate-200">Withholding Tax (EWT)</label>
                      <select
                        value={withholdingOption}
                        onChange={e => setWithholdingOption(e.target.value as 'w/o' | 'with')}
                        className="form-input bg-slate-50 dark:bg-slate-900 border-slate-300 dark:border-slate-700"
                        disabled={withholdingOptions.length === 0}
                      >
                        {withholdingOptions.map(opt => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>

                    {withholdingOption === 'with' && (
                      <>
                        <div className="lg:col-span-2">
                          <label className="form-label text-slate-700 dark:text-slate-200">
                            ATC / Nature of Income Payment <span className="text-rose-500">*</span>
                          </label>
                          <AtcSelect value={atcCode} onChange={setAtcCode} />
                          <p className="text-[11px] text-slate-400 mt-1">Rates per the BIR Schedule of Alphanumeric Tax Codes (ATC).</p>
                        </div>
                        <div>
                          <label className="form-label text-slate-500 dark:text-slate-400">
                            Withholding Tax (₱){selectedAtcEntry ? ` @ ${selectedAtcEntry.rateLabel}` : ''}
                          </label>
                          <input type="text" readOnly value={formatPeso(whtAmount)} className="form-input font-mono tabular-nums text-right bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 font-bold cursor-not-allowed" />
                        </div>
                      </>
                    )}
                  </>
                )}

                {/* Other Payments Line Items */}
                {isOtherPayments && (
                  <div className="lg:col-span-3 pt-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="form-label text-slate-700 dark:text-slate-200 mb-0">
                        Line Items — Account &amp; Amount <span className="text-rose-500">*</span>
                      </label>
                      <span className="text-xs font-bold font-mono tabular-nums text-amber-700 dark:text-amber-300">
                        Total: ₱{formatPeso(otherPaymentTotal)}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {otherPaymentEntries.map((entry, idx) => (
                        <div key={entry.id} className="flex items-start gap-2">
                          <div className="flex-1 min-w-0">
                            <Combobox
                              value={entry.accountTitle}
                              onChange={v => updateOtherPaymentEntry(entry.id, 'accountTitle', v)}
                              options={coaAccounts.map(a => ({ id: a.id, label: a.name }))}
                              placeholder={`Account #${idx + 1}`}
                              inputClassName="form-input bg-blue-50 dark:bg-blue-900/10 border-blue-200 dark:border-blue-900/50 font-bold text-blue-800 dark:text-blue-300 !py-2 text-sm"
                            />
                          </div>
                          <div className="w-36 shrink-0">
                            <input
                              type="text"
                              value={entry.amount}
                              onChange={e => { if (/^[0-9.,]*$/.test(e.target.value)) updateOtherPaymentEntry(entry.id, 'amount', e.target.value); }}
                              onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) updateOtherPaymentEntry(entry.id, 'amount', formatPeso(parseFloat(raw))); }}
                              placeholder="0.00"
                              className="form-input font-mono tabular-nums font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100 !py-2 text-sm text-right"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeOtherPaymentEntry(entry.id)}
                            disabled={otherPaymentEntries.length <= 1}
                            className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors shrink-0"
                            title="Remove line item"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={addOtherPaymentEntry}
                      className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Line Item
                    </button>
                  </div>
                )}

                {/* Invoiced / AP Account Allocation */}
                {!isOtherPayments && (
                  <div className="lg:col-span-2 md:col-span-2">
                    <div className="flex items-center justify-between">
                      <label className="form-label text-slate-700 dark:text-slate-200">{currentDat ? 'Account Title' : 'Payment for (COA Account)'}</label>
                      <button
                        type="button"
                        onClick={addExtraAccount}
                        className="mb-1.5 inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer"
                        title="Split this purchase across multiple accounts"
                      >
                        <Plus className="w-3.5 h-3.5" /> Split account
                      </button>
                    </div>
                    <Combobox
                      value={accountTitle}
                      onChange={setAccountTitle}
                      options={coaAccounts.map(a => ({ id: a.id, label: a.name }))}
                      placeholder="Type or choose an account…"
                      selectionOnly={true}
                      inputClassName="form-input bg-blue-50 dark:bg-blue-900/10 border-blue-200 dark:border-blue-900/50 font-bold text-blue-800 dark:text-blue-300"
                    />
                    {extraAccounts.length > 0 && (
                      <div className="mt-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 min-w-0 text-xs font-bold text-slate-600 dark:text-slate-300 truncate">
                            {accountTitle || 'Main account'}
                          </div>
                          <div className="w-36 shrink-0">
                            <input
                              type="text"
                              readOnly
                              value={formatPeso(primaryAccountAmount)}
                              title="Remaining amount after the additional accounts"
                              className={`form-input font-mono tabular-nums !py-2 text-sm text-right font-bold cursor-not-allowed bg-slate-100 dark:bg-slate-800/80 ${primaryAccountAmount <= 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-300'}`}
                            />
                          </div>
                          <span className="w-8 shrink-0" />
                        </div>
                        {extraAccounts.map((entry, idx) => (
                          <div key={entry.id} className="flex items-start gap-2">
                            <div className="flex-1 min-w-0">
                              <Combobox
                                value={entry.accountTitle}
                                onChange={v => updateExtraAccount(entry.id, 'accountTitle', v)}
                                options={coaAccounts.map(a => ({ id: a.id, label: a.name }))}
                                placeholder={`Additional account #${idx + 1}`}
                                selectionOnly={true}
                                inputClassName="form-input bg-blue-50 dark:bg-blue-900/10 border-blue-200 dark:border-blue-900/50 font-bold text-blue-800 dark:text-blue-300 !py-2 text-sm"
                              />
                            </div>
                            <div className="w-36 shrink-0">
                              <input
                                type="text"
                                value={entry.amount}
                                onChange={e => { if (/^[0-9.,]*$/.test(e.target.value)) updateExtraAccount(entry.id, 'amount', e.target.value); }}
                                onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) updateExtraAccount(entry.id, 'amount', formatPeso(parseFloat(raw))); }}
                                placeholder="0.00"
                                className="form-input font-mono tabular-nums font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100 !py-2 text-sm text-right"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => removeExtraAccount(entry.id)}
                              className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors shrink-0"
                              title="Remove account"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                        <div className="flex items-center justify-between pt-1 text-xs font-bold">
                          <span className="text-slate-500 dark:text-slate-400">Allocatable Net Total</span>
                          <span className="font-mono tabular-nums text-amber-700 dark:text-amber-300">₱{formatPeso(allocatableTotal)}</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Attachment Upload */}
                <div className="lg:col-span-1 md:col-span-2">
                  <label className="form-label text-slate-700 dark:text-slate-200 flex items-center gap-1">
                    <Paperclip className="w-3.5 h-3.5" /> Receipt / Invoice Attachment
                  </label>
                  {freeTierOnly ? (
                    <div className="flex items-center justify-between gap-2 form-input bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/60">
                      <div className="flex items-center gap-2 min-w-0">
                        <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span className="truncate text-xs text-slate-600 dark:text-slate-300">
                          {attachment ? `${attachment.name} (existing · upgrade to replace)` : 'Receipt uploads require a paid plan'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('/plan-billing')}
                        className="shrink-0 px-2.5 py-1 text-[11px] font-bold rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 transition-colors cursor-pointer"
                      >
                        Upgrade
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <label className={`flex-1 cursor-pointer form-input flex items-center gap-2 ${attachmentBusy ? 'opacity-60 pointer-events-none' : ''}`}>
                        {attachmentBusy ? <Upload className="w-4 h-4 animate-pulse" /> : attachment?.type.startsWith('image/') ? <ImageIcon className="w-4 h-4 text-emerald-600" /> : <FileText className="w-4 h-4 text-blue-600" />}
                        <span className="truncate text-xs">{attachmentBusy ? 'Optimizing…' : attachment ? attachment.name : 'Upload image or PDF'}</span>
                        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf" className="hidden" disabled={attachmentBusy} onChange={async e => {
                          const file = e.target.files?.[0];
                          e.currentTarget.value = '';
                          if (!file) return;
                          const allowedMime = /^image\/(jpeg|png|webp)$/i.test(file.type) || file.type === 'application/pdf';
                          const ext = file.name.split('.').pop()?.toLowerCase() || '';
                          const allowedExt = ['jpg', 'jpeg', 'png', 'webp', 'pdf'].includes(ext);
                          if (!allowedMime || !allowedExt) { toast.error('Please upload a JPG, PNG, WebP, or PDF file (SVG/HTML files are not allowed).'); return; }
                          if (file.size > 10 * 1024 * 1024) { toast.error('Attachment exceeds the 10 MB maximum file size.'); return; }
                          setAttachmentBusy(true);
                          try { setAttachment(await prepareAttachment(file)); showToast('Attachment optimized and attached.'); }
                          catch { toast.error('The attachment could not be processed. Please try another file.'); }
                          finally { setAttachmentBusy(false); }
                        }} />
                      </label>
                      {attachment && (
                        <button type="button" onClick={() => setAttachment(null)} className="p-2 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 cursor-pointer" title="Remove attachment">
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                  {attachment && (
                    <p className="text-[10px] text-slate-400 mt-1">
                      {attachment.storagePath && !attachment.data
                        ? `Stored in cloud${attachment.size ? ` · ${(attachment.size / 1024).toFixed(1)} KB` : ''}`
                        : `${(attachment.compressedSize / 1024).toFixed(1)} KB ready · original ${(attachment.size / 1024).toFixed(1)} KB`}
                    </p>
                  )}
                </div>

                {/* Transaction Details */}
                <div className="lg:col-span-3">
                  <label className="form-label text-slate-700 dark:text-slate-200">Transaction Details / Particulars</label>
                  <input
                    type="text"
                    value={transactionDetails}
                    onChange={e => setTransactionDetails(e.target.value)}
                    placeholder="Enter particulars, memo, or reference notes…"
                    className="form-input"
                  />
                </div>
              </>
            )}

            {/* Other Payments Batch Multi-Entry Mode */}
            {isOtherPayments && !isEditing && (
              <div className="lg:col-span-3 pt-1">
                <label className="flex items-center gap-2 mb-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={multipleEntries}
                    onChange={e => { setMultipleEntries(e.target.checked); if (e.target.checked) setMultiEntries([emptyMultiRow()]); }}
                    className="w-4 h-4 accent-amber-500"
                  />
                  <span className="text-sm font-bold text-slate-700 dark:text-slate-200">Batch Multiple Entries</span>
                  <span className="text-xs text-slate-400">— fill multiple payment vouchers and save all at once</span>
                </label>

                {multipleEntries && (
                  <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                            <th className="px-2 py-2 text-left font-bold">#</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[125px]">Date</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[160px]">Payee / Supplier *</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[130px]">TIN</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[110px]">Ref / Inv #</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[125px]">Payment</th>
                            <th className="px-2 py-2 text-left font-bold min-w-[180px]">Account Title *</th>
                            <th className="px-2 py-2 text-right font-bold min-w-[115px]">Amount (₱) *</th>
                            <th className="px-2 py-2 w-10"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {multiEntries.map((row, idx) => (
                            <tr key={row.id} className="border-t border-slate-100 dark:border-slate-800 align-top">
                              <td className="px-2 py-2 text-slate-400 font-mono font-bold">{idx + 1}</td>
                              <td className="px-2 py-1.5">
                                <YearDropdownDateInput value={row.date} onChange={value => updateMultiRow(row.id, 'date', value)} className="form-input !py-1 !text-xs !px-2" />
                              </td>
                              <td className="px-2 py-1.5">
                                <input type="text" value={row.supplierName} onChange={e => updateMultiRow(row.id, 'supplierName', e.target.value)} placeholder="Payee name" className="form-input !py-1 !text-xs !px-2" />
                              </td>
                              <td className="px-2 py-1.5">
                                <input type="text" value={row.supplierTin} onChange={e => updateMultiRow(row.id, 'supplierTin', formatTIN(e.target.value))} placeholder="000-000-000" maxLength={17} className="form-input font-mono !py-1 !text-xs !px-2" />
                              </td>
                              <td className="px-2 py-1.5">
                                <input type="text" value={row.invoiceNo} onChange={e => updateMultiRow(row.id, 'invoiceNo', e.target.value)} placeholder="Ref #" className="form-input font-mono !py-1 !text-xs !px-2" />
                              </td>
                              <td className="px-2 py-1.5 space-y-1">
                                <select value={row.paymentMethod} onChange={e => updateMultiRow(row.id, 'paymentMethod', e.target.value)} className="form-input !py-1 !text-xs !px-2">
                                  {paymentMethodOptions.map(opt => (
                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                  ))}
                                </select>
                                {row.paymentMethod === 'Check' && (
                                  <div className="flex gap-1">
                                    <input type="text" value={row.bankName} onChange={e => updateMultiRow(row.id, 'bankName', e.target.value)} placeholder="Bank *" className="form-input !py-1 !text-[11px] !px-1.5 w-1/2" />
                                    <input type="text" value={row.checkNumber} onChange={e => updateMultiRow(row.id, 'checkNumber', e.target.value)} placeholder="Chk # *" className="form-input font-mono !py-1 !text-[11px] !px-1.5 w-1/2" />
                                  </div>
                                )}
                                {row.paymentMethod === 'Petty Cash' && (
                                  <input
                                    type="text"
                                    value={row.checkNumber}
                                    onChange={e => updateMultiRow(row.id, 'checkNumber', e.target.value)}
                                    placeholder="PCV # (e.g. PCV-2026-001)"
                                    className="form-input font-mono !py-1 !text-[11px] !px-1.5 w-full bg-teal-50/60 dark:bg-teal-950/20 border-teal-200 dark:border-teal-800"
                                  />
                                )}
                              </td>
                              <td className="px-2 py-1.5">
                                <Combobox
                                  value={row.accountTitle}
                                  onChange={v => updateMultiRow(row.id, 'accountTitle', v)}
                                  options={coaAccounts.map(a => ({ id: a.id, label: a.name }))}
                                  placeholder="Account"
                                  inputClassName="form-input !py-1 !text-xs !px-2 min-w-[160px]"
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <input type="text" value={row.amount} onChange={e => { if (/^[0-9.,]*$/.test(e.target.value)) updateMultiRow(row.id, 'amount', e.target.value); }} onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) updateMultiRow(row.id, 'amount', formatPeso(parseFloat(raw))); }} placeholder="0.00" className="form-input font-mono tabular-nums !py-1 !text-xs !px-2 text-right font-bold text-amber-800 dark:text-amber-300" />
                              </td>
                              <td className="px-2 py-1.5">
                                <button type="button" onClick={() => removeMultiRow(row.id)} disabled={multiEntries.length <= 1} className="p-1 rounded text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-30" title="Remove row">
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-200 dark:border-slate-700">
                      <button type="button" onClick={addMultiRow} className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 cursor-pointer">
                        <Plus className="w-4 h-4" /> Add Row
                      </button>
                      <span className="text-xs font-bold font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {multiEntries.length} {multiEntries.length === 1 ? 'entry' : 'entries'} · Total ₱{formatPeso(multiEntries.reduce((s, r) => s + parseMoney(r.amount), 0))}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Recurring Expense Toggle */}
            {!(isOtherPayments && multipleEntries) && (
              <div className="lg:col-span-3 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 px-4 py-2.5">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded accent-amber-500"
                    checked={isRecurring}
                    onChange={e => setIsRecurring(e.target.checked)}
                  />
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                    <RefreshCw className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    Recurring expense
                  </span>
                </label>
                {isRecurring && (
                  <>
                    <select
                      value={recurrenceFrequency}
                      onChange={e => setRecurrenceFrequency(e.target.value as RecurrenceFrequency)}
                      className="form-input !w-auto !py-1 !text-xs"
                    >
                      <option value="Monthly">Monthly</option>
                      <option value="Quarterly">Quarterly</option>
                      <option value="Annually">Annually</option>
                    </select>
                    {date && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Next scheduled: <span className="font-mono font-semibold">{addIntervalISO(date, recurrenceFrequency)}</span>
                      </span>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Form Action Bar */}
            <div className="lg:col-span-3 flex flex-wrap justify-between items-center gap-3 mt-1 border-t border-slate-200 dark:border-slate-700 pt-4">
              <div className="text-[11px] text-slate-400">
                {!embedded && !isEditing && (
                  <span>Sequence #{sequenceNumber} · {currentDat ? currentDat.formatted : 'Live Period'}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2.5 ml-auto">
                {isEditing && !embedded && canPurchaseAction('delete') && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(true)}
                    disabled={saving}
                    className="bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/30 dark:hover:bg-rose-900/40 text-rose-700 dark:text-rose-300 font-bold px-4 py-2.5 rounded-xl transition-colors flex items-center gap-1.5 border border-rose-200 dark:border-rose-800 text-xs cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" /> Delete
                  </button>
                )}
                {embedded ? (
                  <button type="button" onClick={onClose} disabled={saving} className="bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold px-5 py-2.5 rounded-xl transition-colors text-xs cursor-pointer">
                    Cancel
                  </button>
                ) : (
                  <button type="button" onClick={resetForm} disabled={saving} className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold px-4 py-2.5 rounded-xl transition-colors text-xs cursor-pointer">
                    Clear
                  </button>
                )}
                {canPurchaseAction(isEditing ? 'edit' : 'add') && (
                  <button
                    type="button"
                    onClick={() => void handleAddPurchase()}
                    disabled={saving || attachmentBusy}
                    className="bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-slate-950 font-bold px-6 py-2.5 rounded-xl transition-colors shadow-sm shadow-amber-500/20 flex items-center gap-2 text-xs cursor-pointer"
                  >
                    {saving ? (
                      <span className="inline-block w-4 h-4 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <Plus className="w-4 h-4" />
                    )}
                    {saving ? 'Saving…' : isEditing ? 'Update Entry' : (isOtherPayments && multipleEntries ? 'Add Entries' : 'Add Entry')}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Delete Confirmation Modal */}
        <Modal
          open={confirmDeleteOpen}
          onClose={() => { if (!deleting) setConfirmDeleteOpen(false); }}
          size="sm"
          title="Delete Expense Entry?"
          description="This permanently removes the purchase entry and any attached receipt."
        >
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 text-xs space-y-1">
              <div className="font-bold text-slate-800 dark:text-slate-100">
                {supplierName || 'Unnamed Supplier'}{invoiceNo ? ` · Inv #${invoiceNo}` : ''}
              </div>
              <div className="font-mono font-bold text-rose-700 dark:text-rose-300">
                Gross Amount: ₱{formatPeso(activeGrossTotal)}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(false)}
                disabled={deleting}
                className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleting ? 'Deleting…' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </Modal>

        {/* Recent Expense Entries Table (with true Gross totals + click-to-edit) */}
        {!embedded && (
          <div className="mt-6 bg-white dark:bg-slate-900/40 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Recent Expense Entries (Last 5)
              </span>
              <button
                type="button"
                onClick={() => { setHistoryTab('expenses'); navigateToPage('history'); }}
                className="text-xs font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
              >
                Open Full Expense History →
              </button>
            </div>
            {recentEntries.length === 0 ? (
              <div className="px-4 py-6 text-xs text-slate-400 text-center">No expense entries recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-100 dark:border-slate-800">
                      <th className="px-4 py-2.5 text-left">Date</th>
                      <th className="px-4 py-2.5 text-left">Invoice #</th>
                      <th className="px-4 py-2.5 text-left">Supplier</th>
                      <th className="px-4 py-2.5 text-left">Type / Payment</th>
                      <th className="px-4 py-2.5 text-left">Account Title</th>
                      <th className="px-4 py-2.5 text-right">Gross Amount</th>
                      <th className="px-3 py-2.5 text-center w-16">Edit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {recentEntries.map((row: any) => {
                      const rowGross = computePurchaseGross(row);
                      const isRowActive = editingPurchaseId === String(row.id);
                      return (
                        <tr key={row.id} className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors ${isRowActive ? 'bg-blue-50/60 dark:bg-blue-950/25' : ''}`}>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">{row.date || '—'}</td>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">{row.invoiceNo || '—'}</td>
                          <td className="px-4 py-2.5 font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[180px]">{row.supplierName || '—'}</td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">{row.vatType || '—'}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${String(row.paymentMethod || '').toLowerCase() === 'on account' ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300' : String(row.paymentMethod || '').toLowerCase() === 'petty cash' ? 'bg-teal-100 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                                {String(row.paymentMethod || '').toLowerCase() === 'on account' ? 'On Account (A/P)' : (row.paymentMethod || '—')}
                              </span>
                              {getPurchasePcvNo(row) && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 border border-teal-200/70 dark:border-teal-800/70">
                                  {getPurchasePcvNo(row)}
                                </span>
                              )}
                              {row.isRecurring && (
                                <span
                                  title={row.nextDate ? `Next recurring expense: ${row.nextDate}` : 'Recurring expense'}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300"
                                >
                                  <RefreshCw className="w-2.5 h-2.5" />
                                  {row.recurrenceFrequency || 'Monthly'}{row.nextDate ? ` · ${row.nextDate}` : ''}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 truncate max-w-[200px]">{row.accountTitle || '—'}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            ₱{formatPeso(rowGross)}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <div className="inline-flex items-center justify-center gap-1">
                            {canPurchaseAction('add') && openApById.has(String(row.id)) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setApPaymentBillId(row.id);
                                  setApPaymentOpen(true);
                                }}
                                title={`Record AP Payment (Open balance: ₱${formatPeso(openApById.get(String(row.id))?.remaining || 0)})`}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 cursor-pointer whitespace-nowrap"
                              >
                                <Wallet className="w-3 h-3" />
                                <span>AP Payment</span>
                              </button>
                            )}
                            {row.isRecurring && canPurchaseAction('add') && (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleGenerateNextPurchase(row)}
                                title={row.nextDate ? `Generate next recurring expense (${row.nextDate})` : 'Generate next recurring expense'}
                                className="p-1.5 rounded-lg text-cyan-600 dark:text-cyan-400 hover:bg-cyan-50 dark:hover:bg-cyan-950/30 cursor-pointer disabled:opacity-40"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canPurchaseAction('edit') && currentClient.booksMode !== 'cas' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const isOtherRow = String(row.entrySource || '').toLowerCase() === 'other-payments' || (!row.entrySource && !row.invoiceNo && !row.supplierTin && Number(row.inputTax || 0) === 0);
                                  const targetPath = isOtherRow ? '/purchases/other-payments' : '/purchases/invoiced';
                                  if (location.pathname !== targetPath) {
                                    navigate(targetPath, { state: { editPurchaseId: row.id } });
                                  } else {
                                    loadPurchaseRecord(row, isOtherRow);
                                  }
                                }}
                                title="Load entry into form to edit"
                                className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      {!embedded && bulkUploadVisible && (
        <PaidBulkTemplateImportModal
          open={templateImportOpen}
          mode="purchases"
          onClose={() => setTemplateImportOpen(false)}
          onImported={() => {}}
        />
      )}
      {!embedded && (
        <ApPaymentModal
          open={apPaymentOpen}
          initialBillId={apPaymentBillId}
          onClose={() => {
            setApPaymentOpen(false);
            setApPaymentBillId(null);
          }}
          onPosted={(count) => {
            toast.success(
              count === 1
                ? 'AP Payment posted (DR Payable Account / CR Cash).'
                : `${count} AP Payments posted (DR Payable Account / CR Cash).`,
            );
          }}
        />
      )}
      {!embedded && (
        <PettyCashReplenishmentModal
          open={pettyCashOpen}
          onClose={() => setPettyCashOpen(false)}
          onPosted={() => {
            toast.success('Petty Cash replenishment posted (DR Petty Cash Fund / CR Cash).');
          }}
        />
      )}
    </div>
  );
}