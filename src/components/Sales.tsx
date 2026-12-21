import { useState, useEffect, useMemo } from 'react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { formatTIN, MONTHS, getMonthName, getLocalTodayIso } from '../lib/utils';
import { Receipt, Plus, RotateCcw, Paperclip, Upload, X, FileText, Image as ImageIcon, Lock, FileSpreadsheet, Sparkles } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useEntitlements, isFreeTierOnly, hasPaidOnlyFeature } from '../lib/subscription';
import { supabase } from '../lib/supabase';

import { useGranularPermissions } from '../lib/useGranularPermissions';
import { ATC_SCHEDULE } from '../lib/atcSchedule';
import { AtcSelect } from './AtcSelect';
import { YearDropdownDateInput } from './ui/YearDropdownDateInput';
import { SalesExcelImportModal } from './SalesExcelImportModal';
import { PaidBulkTemplateImportModal } from './PaidBulkTemplateImportModal';
import { isFeatureExplicitlyEnabled, isFeatureVisible, useFeatureVisibility } from '../lib/featureVisibility';
import { getRevenueCoaAccounts, findVatSeparatedRevenueAccounts, resolveVatAwareRevenueAccount } from '../lib/glPosting';

type SaleAttachment = {
  name: string;
  type: string;
  originalType?: string;
  size: number;
  compressedSize: number;
  encoding: 'optimized-image' | 'gzip' | 'raw';
  compression?: string;
  data?: string;
  storagePath?: string;
};

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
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
    const scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type.toLowerCase(), file.type.toLowerCase() === 'image/png' ? undefined : 0.82));
  } finally { URL.revokeObjectURL(url); }
};

const prepareSaleAttachment = async (file: File): Promise<SaleAttachment> => {
  const originalBytes = new Uint8Array(await file.arrayBuffer());
  const optimized = await optimizeImage(file);
  if (optimized && optimized.size < file.size) {
    return { name: file.name, type: file.type, originalType: file.type, size: file.size, compressedSize: optimized.size, encoding: 'optimized-image', data: await blobToDataUrl(optimized) };
  }
  const gzipped = await gzipBytes(originalBytes);
  if (gzipped && gzipped.length < originalBytes.length) {
    return { name: file.name, type: file.type, originalType: file.type, size: file.size, compressedSize: gzipped.length, encoding: 'gzip', data: bytesToBase64(gzipped) };
  }
  return { name: file.name, type: file.type, originalType: file.type, size: file.size, compressedSize: file.size, encoding: 'raw', data: await blobToDataUrl(file) };
};

const saleAttachmentFromStored = (value: unknown): SaleAttachment | null => {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SaleAttachment> & { originalSize?: number };
  if (!v.name || !v.type) return null;
  return {
    name: v.name, type: v.type, originalType: v.originalType || v.type,
    size: Number(v.size || v.originalSize || 0), compressedSize: Number(v.compressedSize || v.size || 0),
    encoding: v.encoding || (v.compression === 'gzip' ? 'gzip' : 'raw'),
    compression: v.compression, data: v.data, storagePath: v.storagePath,
  };
};

const CASH_RECEIPT_PAYMENT_TYPES = ['Cash', 'Check', 'E-Payment', 'Bank Transfer'];
const SALES_JOURNAL_PAYMENT_TYPES = ['Credit Card', 'On Account'];

interface SalesEmbeddedProps { embedded?: boolean; editSale?: any | null; onSaved?: () => void; onClose?: () => void; }
export function Sales({ embedded = false, editSale = null, onSaved, onClose }: SalesEmbeddedProps = {}) {
  const { currentClient, currentClientId, saveSale, autoCorrectSalesIncomeCategories, saveTinEntry, showToast, setHistoryTab, navigateToPage } = useAccounting();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const entitlements = useEntitlements();
  const freeTierOnly = isFreeTierOnly(entitlements, isAdmin);
  const { canAction: canSalesAction, canDropdownOption: canSalesDropdown } = useGranularPermissions('sales');
  const paymentTypeOptions = [
    { value: 'Cash', label: 'Cash', permission: 'cash' },
    { value: 'Check', label: 'Check', permission: 'check' },
    { value: 'E-Payment', label: 'E-Payment', permission: 'bank' },
    { value: 'Bank Transfer', label: 'Bank Transfer', permission: 'bank' },
    { value: 'Credit Card', label: 'Credit Card', permission: 'credit' },
    { value: 'On Account', label: 'On Account', permission: 'credit' },
  ].filter((option) => canSalesDropdown('payment_type', option.permission));
  const sellerVatReg = String(currentClient?.vatRegistrationType || '').toLowerCase();
  const isNonVatOrExemptSeller =
    sellerVatReg === 'non-vat' ||
    sellerVatReg === 'nonvat' ||
    sellerVatReg === 'exempt' ||
    sellerVatReg === 'vat-exempt' ||
    sellerVatReg === 'vat_exempt';
  const allSaleVatOptions = [
    { value: 'VATable', label: 'VATable', permission: 'vatable' },
    { value: 'Non-VAT', label: 'Non-VAT', permission: 'vat_exempt' },
    { value: 'VAT Exempt', label: 'VAT Exempt', permission: 'vat_exempt' },
    { value: 'Zero-Rated', label: 'Zero-Rated', permission: 'zero_rated' },
  ];
  const orderedSaleVatValues = (() => {
    if (sellerVatReg === 'non-vat' || sellerVatReg === 'nonvat') {
      return ['Non-VAT', 'VAT Exempt'];
    }
    if (sellerVatReg === 'exempt' || sellerVatReg === 'vat-exempt' || sellerVatReg === 'vat_exempt') {
      return ['VAT Exempt'];
    }
    if (sellerVatReg === 'zero-rated' || sellerVatReg === 'zero_rated') {
      return ['Zero-Rated', 'VATable', 'VAT Exempt'];
    }
    if (sellerVatReg === 'vat') {
      return ['VATable', 'VAT Exempt', 'Zero-Rated'];
    }
    return ['VATable', 'Non-VAT', 'VAT Exempt', 'Zero-Rated'];
  })();
  const vatTypeOptions = orderedSaleVatValues
    .concat(editSale?.vatType && !orderedSaleVatValues.includes(editSale.vatType) ? [editSale.vatType] : [])
    .map((val) => allSaleVatOptions.find((o) => o.value === val))
    .filter((option): option is (typeof allSaleVatOptions)[number] => Boolean(option))
    .filter((option) => canSalesDropdown('vat_type', option.permission));
  const coaRevenueAccounts = useMemo(() => getRevenueCoaAccounts(currentClient), [currentClient]);
  const vatSplitAccounts = useMemo(
    () => findVatSeparatedRevenueAccounts(coaRevenueAccounts),
    [coaRevenueAccounts],
  );
  const coaRevenueNames = useMemo(
    () => new Set(coaRevenueAccounts.map((a) => a.name)),
    [coaRevenueAccounts],
  );
  const incomeTypeOptions = useMemo(() => {
    if (coaRevenueAccounts.length > 0) {
      return coaRevenueAccounts.map((acct) => ({
        value: acct.name,
        label: `${acct.id} — ${acct.name}`,
      }));
    }
    return [
      { value: 'Service Income', label: 'Service Income', permission: 'services' },
      { value: 'Sale of Goods', label: 'Sale of Goods', permission: 'goods' },
    ]
      .filter((option) => canSalesDropdown('income_type', option.permission))
      .map(({ value, label }) => ({ value, label }));
  }, [coaRevenueAccounts, canSalesDropdown]);
  const PAGE_SIZE = 50;
  const [salesPage, setSalesPage] = useState(0);
  const [salesTotal, setSalesTotal] = useState(0);
  const [salesRows, setSalesRows] = useState<any[]>([]);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [salesRefresh, setSalesRefresh] = useState(0);

  
  // Server-side paginated sales history. The entry form remains lightweight
  // while the list below retrieves only 50 rows at a time.
  useEffect(() => {
    if (!currentClientId) { setSalesRows([]); setSalesTotal(0); return; }
    let cancelled = false;
    const loadSales = async () => {
      setSalesLoading(true); setSalesError(null);
      const from = salesPage * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data, count, error } = await supabase
        .from('sales')
        .select('id,dat_month_year,date,ref,payment_type,buyer_tin,buyer_name,buyer_address,vat_type,amount,net_of_vat,output_tax,income_type,description,exempt_amount,zero_rated_amount,withholding_option,atc_code,wht_rate,wht_amount,attachment_name,attachment_type,attachment_original_type,attachment_size,attachment_original_size,attachment_compression,attachment_storage_path', { count: 'planned' })
        .eq('client_id', currentClientId)
        .order('date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to);
      if (cancelled) return;
      if (error) { setSalesError(error.message); setSalesRows([]); }
      else { setSalesRows((data || []).map((r:any) => ({ id:Number(r.id)||r.id, datMonthYear:r.dat_month_year||'', date:r.date ? String(r.date).slice(0,10) : '', ref:r.ref||'', paymentType:r.payment_type||'', buyerTin:r.buyer_tin||'', buyerName:r.buyer_name||'', buyerAddress:r.buyer_address||'', vatType:r.vat_type||'', amount:Number(r.amount||0), netOfVat:Number(r.net_of_vat||0), outputTax:Number(r.output_tax||0), incomeType:r.income_type||'', desc:r.description||'', exemptAmount:Number(r.exempt_amount||0), zeroRatedAmount:Number(r.zero_rated_amount||0), withholdingOption:r.withholding_option||'', atcCode:r.atc_code||'', whtRate:r.wht_rate==null?null:Number(r.wht_rate), whtAmount:Number(r.wht_amount||0), attachment:r.attachment_storage_path ? { name:r.attachment_name||'', type:r.attachment_type||'', originalType:r.attachment_original_type||r.attachment_type||'', size:Number(r.attachment_size||0), originalSize:Number(r.attachment_original_size||r.attachment_size||0), compression:r.attachment_compression||null, storagePath:r.attachment_storage_path } : undefined }))); setSalesTotal(count || 0); }
      setSalesLoading(false);
    };
    loadSales();
    return () => { cancelled = true; };
  }, [currentClientId, salesPage, salesRefresh]);

  useEffect(() => { setSalesPage(0); }, [currentClientId]);

  // Form State
  const [date, setDate] = useState(getLocalTodayIso());
  const [paymentType, setPaymentType] = useState('Cash');
  const [ref, setRef] = useState('');
  const [buyerTin, setBuyerTin] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [buyerAddress, setBuyerAddress] = useState('');
  const defaultSaleVatType = (() => {
    if (sellerVatReg === 'non-vat' || sellerVatReg === 'nonvat') return 'Non-VAT';
    if (sellerVatReg === 'exempt' || sellerVatReg === 'vat-exempt' || sellerVatReg === 'vat_exempt') return 'VAT Exempt';
    if (sellerVatReg === 'zero-rated' || sellerVatReg === 'zero_rated') return 'Zero-Rated';
    return 'VATable';
  })();
  const [vatType, setVatType] = useState(defaultSaleVatType);
  const isMixedOrEcozone =
    currentClient?.taxpayerSubClassification === 'non_profit_mixed' ||
    currentClient?.taxpayerSubClassification === 'ecozone' ||
    currentClient?.incomeTaxRegime === 'corp_special_5';
  const [taxRegimeBucket, setTaxRegimeBucket] = useState<'' | 'regular' | 'exempt' | 'special_gie'>('');

  // Sync default VAT type whenever the active client's VAT registration changes
  useEffect(() => {
    if (editSale) return;
    const preferred = vatTypeOptions.some((o) => o.value === defaultSaleVatType)
      ? defaultSaleVatType
      : (vatTypeOptions[0]?.value || defaultSaleVatType);
    setVatType(preferred);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultSaleVatType, editSale]);

  useEffect(() => {
    if (editSale || vatTypeOptions.length === 0) return;
    if (!vatTypeOptions.some((o) => o.value === vatType)) {
      setVatType(vatTypeOptions[0].value);
    }
  }, [vatType, vatTypeOptions, editSale]);
  const [amount, setAmount] = useState('');
  const [incomeType, setIncomeType] = useState('');
  const vatMatchedRevenueAccount = useMemo(
    () => resolveVatAwareRevenueAccount(vatType, coaRevenueAccounts, incomeType),
    [vatType, coaRevenueAccounts, incomeType],
  );
  useEffect(() => {
    if (editSale) return;
    if (vatMatchedRevenueAccount && incomeType !== vatMatchedRevenueAccount.name) {
      setIncomeType(vatMatchedRevenueAccount.name);
      return;
    }
    if (!incomeType && incomeTypeOptions.length > 0) {
      setIncomeType(incomeTypeOptions[0].value);
    }
  }, [vatMatchedRevenueAccount, incomeTypeOptions, incomeType, editSale]);
  const [desc, setDesc] = useState('');
  const [autoLoadMsg, setAutoLoadMsg] = useState('');
  const [creditNote, setCreditNote] = useState(false);
  // Income-side VAT breakdown + creditable withholding tax (mirrors the
  // invoiced Purchases form). Exempt / 0-Rated amounts are captured when the
  // corresponding VAT type is selected; withholding uses the BIR ATC schedule.
  const [exemptAmount, setExemptAmount] = useState('');
  const [zeroRatedAmount, setZeroRatedAmount] = useState('');
  const [withholdingOption, setWithholdingOption] = useState<'w/o' | 'with'>('w/o');
  const [atcCode, setAtcCode] = useState('');
  const [whtAmount, setWhtAmount] = useState(0);
  const [attachment, setAttachment] = useState<SaleAttachment | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [excelImportOpen, setExcelImportOpen] = useState(false);
  const [templateImportOpen, setTemplateImportOpen] = useState(false);
  useFeatureVisibility();
  const bulkUploadVisible = isAdmin || isFeatureVisible('bulk-upload');
  const canBulkTemplateImport = bulkUploadVisible && (hasPaidOnlyFeature(entitlements, isAdmin) || isFeatureExplicitlyEnabled('bulk-upload'));
  const [autoCorrectingCoa, setAutoCorrectingCoa] = useState(false);

  const handleAutoCorrectCoa = async () => {
    if (autoCorrectingCoa || !currentClientId) return;
    setAutoCorrectingCoa(true);
    try {
      const res = await autoCorrectSalesIncomeCategories({ clientId: currentClientId, silent: false });
      if (res.updated > 0) {
        setSalesRefresh((k) => k + 1);
      }
    } catch {
      // Error toast already shown inside autoCorrectSalesIncomeCategories
    } finally {
      setAutoCorrectingCoa(false);
    }
  };
  // Embedded edit mode: pre-fill the form from the income row being edited.
  useEffect(() => {
    if (embedded && editSale) {
      const s = editSale;
      setDate(s.date ? String(s.date).slice(0, 10) : getLocalTodayIso());
      setPaymentType(s.paymentType || 'Cash');
      setRef(s.ref || '');
      setBuyerTin(s.buyerTin || '');
      setBuyerName(s.buyerName || '');
      setBuyerAddress(s.buyerAddress || '');
      setVatType(s.vatType || 'VATable');
      setTaxRegimeBucket((s.taxRegimeBucket as any) || '');
      setAmount(s.amount != null ? String(Math.abs(Number(s.amount) || 0)) : '');
      setIncomeType(s.incomeType || '');
      setDesc(s.desc || '');
      setCreditNote(Number(s.amount || 0) < 0);
      const ex = Number(s.exemptAmount || 0);
      const zr = Number(s.zeroRatedAmount || 0);
      setExemptAmount(ex ? ex.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
      setZeroRatedAmount(zr ? zr.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
      setWithholdingOption(s.withholdingOption || 'w/o');
      setAtcCode(s.atcCode || '');
      setWhtAmount(Number(s.whtAmount || 0));
      setAttachment(saleAttachmentFromStored(s.attachment));
    }
  }, [embedded, editSale]);



  // Auto-fill buyer name + address from TIN library (digits-normalized match).
  useEffect(() => {
    const digits = buyerTin.replace(/\D/g, '');
    const lib = currentClient?.tinLibrary?.customers || [];
    if (digits.length >= 9 && lib.length > 0) {
      const found = lib.find(c => (c.tin || '').replace(/\D/g, '').slice(0, 9) === digits.slice(0, 9));
      if (found) {
        setBuyerName(found.name);
        if (found.address) setBuyerAddress(found.address);
        setAutoLoadMsg(`Loaded: ${found.name}`);
        const t = setTimeout(() => setAutoLoadMsg(''), 2000);
        return () => clearTimeout(t);
      }
    }
  }, [buyerTin, currentClient]);

  // Computed VAT breakdown (rounded to centavos to match GL/RELIEF/2550Q)
  const grossAmount = Math.round((parseFloat(amount) || 0) * 100) / 100;
  const isVatable = vatType === 'VATable';
  const netOfVat = isVatable ? Math.round((grossAmount / 1.12) * 100) / 100 : grossAmount;
  const outputTax = isVatable ? Math.round((grossAmount - netOfVat) * 100) / 100 : 0;

  // Default ATC based on Taxpayer Classification, Sub-Classification, and Counterparty Category:
  // - Government counterparty -> GMP services/goods (WC157 / WI157)
  // - Non-Individual (Corporation) -> WC*
  // - Individual Sole Proprietor -> WI158/WI160 (trading/services) rather than WI010 (professional)
  // - Individual Professional -> WI010
  useEffect(() => {
    if (withholdingOption === 'with' && !atcCode && ATC_SCHEDULE.length > 0) {
      const isCorp = currentClient?.taxpayerClassification === 'Non-Individual';
      const isGov = currentClient?.category === 'government';
      const isSoleProp = currentClient?.taxpayerSubClassification === 'sole_proprietor';
      const preferredCodes = isGov
        ? (isCorp ? ['WC157', 'WC640', 'WV020'] : ['WI157', 'WI640', 'WV020'])
        : isCorp
          ? ['WC160', 'WC158', 'WC010']
          : isSoleProp
            ? ['WI158', 'WI160', 'WI157']
            : ['WI010', 'WI011'];
      const preferredPrefix = isCorp ? 'WC' : 'WI';
      const match =
        preferredCodes
          .map(code => ATC_SCHEDULE.find(a => String(a.code || '').toUpperCase() === code))
          .find(Boolean) ||
        ATC_SCHEDULE.find(a => String(a.code || '').toUpperCase().startsWith(preferredPrefix));
      setAtcCode((match || ATC_SCHEDULE[0]).code);
      return;
    }
    if (withholdingOption === 'w/o' && atcCode) {
      setAtcCode('');
    }
  }, [withholdingOption, atcCode, currentClient?.taxpayerClassification, currentClient?.category, currentClient?.taxpayerSubClassification]);

  // Re-compute creditable withholding tax amount (per the BIR ATC schedule)
  // whenever the income base, withholding option, or selected ATC changes.
  // Withholding base = net of VAT + exempt + zero-rated (mirrors purchases).
  useEffect(() => {
    if (withholdingOption === 'with' && atcCode) {
      const entry = ATC_SCHEDULE.find(e => e.code === atcCode);
      const exempt = parseFloat(String(exemptAmount).replace(/,/g, '')) || 0;
      const zeroRated = parseFloat(String(zeroRatedAmount).replace(/,/g, '')) || 0;
      // Compute EWT base strictly from the active VAT classification so VAT Exempt / Zero-Rated never double-counts grossAmount.
      const ewtBase = vatType === 'VAT Exempt' || vatType === 'Non-VAT'
        ? (exempt > 0 ? exempt : Math.abs(grossAmount))
        : vatType === 'Zero-Rated'
          ? (zeroRated > 0 ? zeroRated : Math.abs(grossAmount))
          : vatType === 'Advances'
            ? 0
            : Math.abs(netOfVat) + exempt + zeroRated;
      const rate = entry?.rate ?? 0;
      setWhtAmount(Math.round(ewtBase * rate * 100) / 100);
    } else {
      setWhtAmount(0);
    }
  }, [withholdingOption, atcCode, vatType, grossAmount, netOfVat, exemptAmount, zeroRatedAmount]);

  const handleAddSale = async () => {
    if (saving) return;
    const isEditing = embedded && !!editSale;
    if (isEditing ? !canSalesAction('edit') : !canSalesAction('add')) {
      showToast(isEditing ? 'Your profile does not have permission to edit income entries.' : 'Your profile does not have permission to add income entries.');
      return;
    }
    const paymentPermission = paymentTypeOptions.find((option) => option.value === paymentType)?.permission;
    const vatPermission = vatTypeOptions.find((option) => option.value === vatType)?.permission;
    if (!paymentPermission || !canSalesDropdown('payment_type', paymentPermission) || !vatPermission || !canSalesDropdown('vat_type', vatPermission)) {
      showToast('The selected payment or VAT option is not permitted for your profile.'); return;
    }
    // When the COA already separates VATable and VAT-Exempt/Non-VAT revenue into
    // distinct account titles, the matching VAT-separated account title prevails.
    const prevailingIncomeType =
      resolveVatAwareRevenueAccount(vatType, coaRevenueAccounts, incomeType)?.name || incomeType;

    if (
      prevailingIncomeType &&
      !coaRevenueNames.has(prevailingIncomeType) &&
      (prevailingIncomeType === 'Service Income' || prevailingIncomeType === 'Sale of Goods') &&
      !canSalesDropdown('income_type', prevailingIncomeType === 'Service Income' ? 'services' : 'goods')
    ) {
      showToast('The selected account title is not permitted for your profile.'); return;
    }
    if (!currentClient || !currentClientId) return;
    if (!date || !Number.isFinite(grossAmount) || grossAmount <= 0) {
      showToast('Enter a valid date and an amount greater than ₱0.00.');
      return;
    }
    if (!ref.trim() || !buyerName.trim()) {
      showToast('Invoice # and Customer Name are required.');
      return;
    }

    // Loose-Leaf vs CAS/CBA edit policy:
    // - Voided entries are always immutable.
    // - CAS / CBA mode enforces strict BIR Annex B no-in-place-edit immutability.
    // - Loose-Leaf mode allows editing posted sales in unlocked (open) periods with audit logging.
    const isEditingPostedSale = Boolean(embedded && editSale && editSale.id);
    const { isDateInLockedPeriod } = await import('../lib/specialJournals');
    if (isEditingPostedSale) {
      if (editSale.isVoided || editSale.is_voided) {
        showToast('Voided sales cannot be modified.');
        return;
      }
      if (currentClient.booksMode === 'cas') {
        showToast('Posted sales cannot be modified in place (CAS / BIR Annex B). Void this entry or issue a Credit/Debit Memo instead.');
        return;
      }
      if (editSale.date && isDateInLockedPeriod(currentClientId, String(editSale.date))) {
        showToast(`Edit blocked: original date (${editSale.date}) is in a locked accounting period.`);
        return;
      }
      if (isDateInLockedPeriod(currentClientId, date)) {
        showToast(`Edit blocked: ${date} falls within a locked accounting period.`);
        return;
      }
    } else if (isDateInLockedPeriod(currentClientId, date)) {
      showToast(`Posting blocked: ${date} falls within a locked accounting period.`);
      return;
    }

    // UTC-safe ISO date parsing (prevents timezone month shifts on the 1st of the month)
    const isoParts = String(date || '').slice(0, 10).split('-').map(Number);
    const y = isoParts.length === 3 && isoParts[0] > 1900 ? isoParts[0] : new Date().getFullYear();
    const m = isoParts.length === 3 && isoParts[1] >= 1 && isoParts[1] <= 12 ? isoParts[1] : (new Date().getMonth() + 1);

    const newSale = {
      id: embedded && editSale ? editSale.id : Date.now(),
      datMonthYear: `${getMonthName(m)} ${y}`,
      date,
      ref,
      paymentType,
      buyerTin,
      buyerName,
      buyerAddress,
      vatType,
      ...(taxRegimeBucket ? { taxRegimeBucket } : {}),
      amount: creditNote ? -grossAmount : grossAmount,
      netOfVat: creditNote ? -netOfVat : netOfVat,
      outputTax: creditNote ? -outputTax : outputTax,
      incomeType: prevailingIncomeType,
      desc: creditNote ? `Credit Note: ${desc || ref}` : desc,
      exemptAmount: (() => { const v = parseFloat(String(exemptAmount).replace(/,/g, '')) || 0; return creditNote ? -Math.abs(v) : v; })(),
      zeroRatedAmount: (() => { const v = parseFloat(String(zeroRatedAmount).replace(/,/g, '')) || 0; return creditNote ? -Math.abs(v) : v; })(),
      withholdingOption,
      atcCode: withholdingOption === 'with' ? atcCode : null,
      whtRate: withholdingOption === 'with' ? (ATC_SCHEDULE.find(e => e.code === atcCode)?.rate ?? null) : null,
      whtAmount: withholdingOption === 'with' ? (creditNote ? -Math.abs(whtAmount) : whtAmount) : 0,
      attachment,
      _previousAttachmentStoragePath: embedded && editSale?.attachment?.storagePath ? editSale.attachment.storagePath : null,
    };

    const persistSale = async () => {
      setSaving(true);
      try {
        // Duplicate guard: same Invoice # + Customer TIN already saved.
        // When editing an existing entry, exclude the record being edited so
        // the guard never blocks a legitimate update (mirrors Purchases.tsx).
        const editingId = embedded && editSale ? String(editSale.id) : null;
        const tinDigits = buyerTin.replace(/\D/g, '');
        const refKey = ref.trim();
        const dupInMemory = salesRows.some(r =>
          String(r.id) !== editingId &&
          (r.ref || '').trim() === refKey &&
          (r.buyerTin || '').replace(/\D/g, '') === tinDigits
        );
        if (dupInMemory) {
          showToast('Duplicate entry: this Invoice # is already saved for this Customer TIN.');
          return;
        }
        let dupQuery = supabase
          .from('sales')
          .select('id,buyer_tin')
          .eq('client_id', currentClientId)
          .eq('ref', refKey);
        if (editingId) dupQuery = dupQuery.neq('id', editingId);
        const { data: dupRows } = await dupQuery.limit(50);
        const dupRemote = (dupRows || []).some(r => (r.buyer_tin || '').replace(/\D/g, '') === tinDigits);
        if (dupRemote) {
          showToast('Duplicate entry: this Invoice # is already saved for this Customer TIN.');
          return;
        }

        await saveSale(String(newSale.id), newSale);
        if (isEditingPostedSale && editSale) {
          try {
            const { logAudit } = await import('../lib/accessControl');
            logAudit({
              userEmail: 'accountant',
              action: 'UPDATE_SALE',
              entity: 'sale',
              entityId: String(newSale.id),
              clientId: currentClientId,
              beforeData: { date: editSale.date, ref: editSale.ref, buyerName: editSale.buyerName, amount: editSale.amount, vatType: editSale.vatType, incomeType: editSale.incomeType },
              afterData: { date: newSale.date, ref: newSale.ref, buyerName: newSale.buyerName, amount: newSale.amount, vatType: newSale.vatType, incomeType: newSale.incomeType },
              details: `Edited posted sale ${newSale.ref} (${newSale.date}) in Loose-Leaf mode`,
            });
          } catch {
            // Best-effort audit log
          }
        }

        // Auto-save / update this customer in the TIN library (TIN + name + address).
        // `tinDigits` is already declared above — reuse it (a second `const`
        // declaration in this block would be a SyntaxError and break the save).
        if (tinDigits && buyerName.trim() && saveTinEntry) {
          try {
            await saveTinEntry({
              id: `tin_customer_${tinDigits}`,
              tin: buyerTin,
              name: buyerName.trim(),
              address: buyerAddress.trim() || null,
            }, 'customer');
          } catch (e) {
            console.warn('TIN library customer upsert failed:', e);
          }
        }

        // Income History is the single source of truth for both subsidiary journals.
        // CRJ/SJ read the saved sale by payment type, so no separate journal copy is created here.
        setSalesRefresh(v => v + 1);
        if (CASH_RECEIPT_PAYMENT_TYPES.includes(paymentType)) {
          showToast('Income entry added and will appear in Cash Receipts Journal');
        } else if (SALES_JOURNAL_PAYMENT_TYPES.includes(paymentType)) {
          showToast('Income entry added and will appear in Sales Journal');
        } else {
          showToast('Income entry added');
        }
        // Reset form only on successful save (blocked duplicates keep the entry for editing).
        setRef('');
        setBuyerName('');
        setBuyerTin('');
        setBuyerAddress('');
        setAmount('');
        setDesc('');
        setAttachment(null);
        setCreditNote(false);
        setExemptAmount('');
        setZeroRatedAmount('');
        setWithholdingOption('w/o');
        setAtcCode('');
        if (embedded) onSaved?.();
      } catch (error) {
        console.error('Saving sale failed:', error);
        const msg = error instanceof Error ? error.message : '';
        if (/Free Core|workspace|plan|Upgrade/i.test(msg)) {
          showToast(msg);
        } else {
          showToast('Unable to save income entry');
        }
      } finally {
        setSaving(false);
      }
    };
    void persistSale();
  };

  return (
    <div className="w-full flex flex-col">
      {!embedded && (
        <PageHeader
          title="Income"
          icon={<Receipt className="w-5 h-5 text-emerald-500" />}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={autoCorrectingCoa || !currentClientId}
                onClick={() => void handleAutoCorrectCoa()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                title="Auto-correct already posted income categories to match the active client's Chart of Accounts"
              >
                <Sparkles className={`w-3.5 h-3.5 text-emerald-500 ${autoCorrectingCoa ? 'animate-spin' : ''}`} />
                <span>{autoCorrectingCoa ? 'Auto-Correcting...' : 'Auto-Correct to COA'}</span>
              </button>
              {bulkUploadVisible && canSalesAction('add') && (
                <button
                  type="button"
                  disabled={!currentClientId}
                  onClick={() => setTemplateImportOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-cyan-300 dark:border-cyan-700 bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/30 dark:hover:bg-cyan-950/50 text-cyan-800 dark:text-cyan-200 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                  title={canBulkTemplateImport ? 'Bulk import issued invoices & receivables using the CAPOTBOOKS Excel/CSV template' : 'Paid plan required for Bulk Template Import'}
                >
                  {canBulkTemplateImport ? <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" /> : <Lock className="w-3.5 h-3.5 text-amber-500" />}
                  <span>Bulk Import (Template)</span>
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setExcelImportOpen(true)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white shadow-sm transition-colors cursor-pointer"
                  title="Developer-only bulk Excel upload (posts per Invoice No. per sheet)"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400 dark:text-white" />
                  <span>Upload Excel Book</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-amber-400 text-slate-950">
                    Dev
                  </span>
                </button>
              )}
            </div>
          }
        />
      )}
      <div className={embedded ? '' : "p-4 md:p-6 flex-1"}>

      {(embedded && editSale ? canSalesAction('edit') : canSalesAction('add')) && <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6 bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-100 dark:border-slate-700">
        <div>
          <label className="form-label">Date</label>
          <YearDropdownDateInput value={date} onChange={value => setDate(value)} className="form-input" />
        </div>
        <div>
          <label className="form-label">Payment Type</label>
          <select value={paymentType} onChange={e => setPaymentType(e.target.value)} className="form-input" disabled={paymentTypeOptions.length === 0}>
            {paymentTypeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div>
          <label className="form-label">Invoice # <span className="text-rose-500">*</span></label>
          <input type="text" value={ref} onChange={e => setRef(e.target.value)} placeholder="INV-001" required className="form-input" />
        </div>
        <div className="relative">
          <div className="flex items-center justify-between gap-2 mb-1">
            <label className="form-label !mb-0">Customer TIN</label>
            {autoLoadMsg && (
              <span className="text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded truncate max-w-[180px]" title={autoLoadMsg}>
                {autoLoadMsg}
              </span>
            )}
          </div>
          <input 
            type="text" 
            value={buyerTin} 
            onChange={e => setBuyerTin(formatTIN(e.target.value))} 
            placeholder="000-000-000"
            className="form-input font-mono" 
            maxLength={11}
          />
        </div>
        <div className="lg:col-span-2">
          <label className="form-label">Customer Name <span className="text-rose-500">*</span></label>
          <input type="text" value={buyerName} onChange={e => setBuyerName(e.target.value)} placeholder="Company / Full Name" required className="form-input" />
        </div>
        <div className="lg:col-span-2">
          <label className="form-label">Customer Address</label>
          <input type="text" value={buyerAddress} onChange={e => setBuyerAddress(e.target.value)} placeholder="Business / Residential Address" className="form-input" />
        </div>
        <div>
          <label className="form-label">VAT / Exempt / 0-Rated</label>
          <select value={vatType} onChange={e => { const next = e.target.value; setVatType(next); if (next !== 'VAT Exempt' && next !== 'Non-VAT') setExemptAmount(''); if (next !== 'Zero-Rated') setZeroRatedAmount(''); const matched = resolveVatAwareRevenueAccount(next, coaRevenueAccounts, incomeType); if (matched) setIncomeType(matched.name); }} className="form-input" disabled={vatTypeOptions.length === 0}>
            {vatTypeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        {isMixedOrEcozone && (
          <div>
            <label className="form-label">1702-MX Tax Regime</label>
            <select value={taxRegimeBucket} onChange={e => setTaxRegimeBucket(e.target.value as any)} className="form-input">
              <option value="">Auto (from VAT Type)</option>
              <option value="regular">Regular Taxable (20% / 25% CIT)</option>
              <option value="exempt">Exempt / Non-Profit / ITH (0%)</option>
              <option value="special_gie">Special 5% GIE (PEZA / SBMA)</option>
            </select>
          </div>
        )}
        <div>
          <label className="form-label">Amount (₱)</label>
          <input type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" className="form-input" />
        </div>
        <div>
          <label className="form-label">Net of VAT</label>
          <input type="text" readOnly value={netOfVat.toLocaleString(undefined, { minimumFractionDigits: 2 })} className="form-input bg-slate-100 dark:bg-slate-900/60 text-slate-500 cursor-not-allowed" />
        </div>
        <div>
          <label className="form-label">VAT</label>
          <input type="text" readOnly value={outputTax.toLocaleString(undefined, { minimumFractionDigits: 2 })} className="form-input bg-slate-100 dark:bg-slate-900/60 text-slate-500 cursor-not-allowed" />
        </div>
        <div>
          <label className="form-label">Creditable Withholding Tax</label>
          <select value={withholdingOption} onChange={e => setWithholdingOption(e.target.value as 'w/o' | 'with')} className="form-input">
            <option value="w/o">W/O Withholdings</option>
            <option value="with">With Withholdings</option>
          </select>
        </div>
        {withholdingOption === 'with' && (
          <div className="lg:col-span-2">
            <label className="form-label">ATC / Nature of Income</label>
            <AtcSelect value={atcCode} onChange={setAtcCode} />
            <p className="text-[11px] text-slate-400 mt-1">Rates per the BIR Schedule of Alphanumeric Tax Codes (ATC).</p>
          </div>
        )}
        {withholdingOption === 'with' && (
          <div>
            <label className="form-label text-slate-500">Withholding Tax (₱){atcCode && ATC_SCHEDULE.find(e => e.code === atcCode) ? ` @ ${ATC_SCHEDULE.find(e => e.code === atcCode)?.rateLabel}` : ''}</label>
            <input type="text" readOnly value={whtAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} className="form-input bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 font-bold cursor-not-allowed" />
          </div>
        )}
        {vatType === 'VAT Exempt' && (
          <div>
            <label className="form-label text-rose-500">Exempt (₱) *</label>
            <input type="text" value={exemptAmount} onChange={e => /^[0-9.,]*$/.test(e.target.value) && setExemptAmount(e.target.value)} onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) setExemptAmount(parseFloat(raw).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })); }} placeholder="0.00" className="form-input font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100" />
          </div>
        )}
        {vatType === 'Zero-Rated' && (
          <div>
            <label className="form-label text-rose-500">0-Rated (₱) *</label>
            <input type="text" value={zeroRatedAmount} onChange={e => /^[0-9.,]*$/.test(e.target.value) && setZeroRatedAmount(e.target.value)} onBlur={e => { const raw = e.target.value.replace(/,/g, ''); if (raw && !isNaN(parseFloat(raw))) setZeroRatedAmount(parseFloat(raw).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })); }} placeholder="0.00" className="form-input font-bold text-amber-900 border-amber-300 dark:bg-amber-900/20 dark:text-amber-100" />
          </div>
        )}
        <div className="lg:col-span-3">
          <label className="form-label">Account Title (Chart of Accounts)</label>
          <select value={incomeType} onChange={e => setIncomeType(e.target.value)} className="form-input" disabled={incomeTypeOptions.length === 0}>
            <option value="">Select revenue account...</option>
            {incomeType && !incomeTypeOptions.some(o => o.value === incomeType) && (
              <option value={incomeType}>{incomeType}</option>
            )}
            {incomeTypeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          {vatSplitAccounts.hasSplit && vatMatchedRevenueAccount && (
            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-1">
              Auto-matched to {vatType} COA account ({vatMatchedRevenueAccount.name})
            </p>
          )}
        </div>
        <div className="lg:col-span-4">
          <label className="form-label">Description</label>
          <input type="text" value={desc} onChange={e => setDesc(e.target.value)} placeholder="Optional notes about this transaction" className="form-input" />
        </div>
        <div className="lg:col-span-4">
          <label className="form-label flex items-center gap-1.5"><Paperclip className="w-3.5 h-3.5 shrink-0" /><span>Attachment</span></label>
          {freeTierOnly ? (
            <div className="flex items-center justify-between gap-2 form-input bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/60">
              <div className="flex items-center gap-2 min-w-0">
                <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate text-xs text-slate-600 dark:text-slate-300">
                  {attachment ? `${attachment.name} (existing · upgrade to replace)` : 'Receipt attachments require a paid plan'}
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
                {attachmentBusy ? <Upload className="w-4 h-4 animate-pulse" /> : attachment?.type.startsWith('image/') ? <ImageIcon className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                <span className="truncate text-xs">{attachmentBusy ? 'Optimizing...' : attachment ? attachment.name : 'Upload image or PDF'}</span>
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf" className="hidden" disabled={attachmentBusy} onChange={async e => {
                  const file = e.target.files?.[0];
                  e.currentTarget.value = '';
                  if (!file) return;
                  const allowedMime = /^image\/(jpeg|png|webp)$/i.test(file.type) || file.type === 'application/pdf';
                  const ext = file.name.split('.').pop()?.toLowerCase() || '';
                  const allowedExt = ['jpg', 'jpeg', 'png', 'webp', 'pdf'].includes(ext);
                  if (!allowedMime || !allowedExt) { showToast('Please upload a JPG, PNG, WebP, or PDF file (SVG/HTML files are not allowed).'); return; }
                  if (file.size > 10 * 1024 * 1024) { showToast('Attachment exceeds the 10 MB maximum file size.'); return; }
                  setAttachmentBusy(true);
                  try { setAttachment(await prepareSaleAttachment(file)); showToast('Attachment optimized and ready to save with the income entry.'); }
                  catch { showToast('The attachment could not be processed. Please try another file.'); }
                  finally { setAttachmentBusy(false); }
                }} />
              </label>
              {attachment && <button type="button" onClick={() => setAttachment(null)} className="p-2 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove attachment"><X className="w-4 h-4" /></button>}
            </div>
          )}
          {attachment && <p className="text-[10px] text-slate-400 mt-1">{(attachment.compressedSize / 1024).toFixed(1)} KB stored · original {(attachment.size / 1024).toFixed(1)} KB</p>}
        </div>
        <div className="lg:col-span-4 flex items-center gap-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" className="w-4 h-4 rounded accent-rose-500" checked={creditNote} onChange={e => setCreditNote(e.target.checked)} />
            <span className="text-xs font-bold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1.5"><RotateCcw className="w-3.5 h-3.5" /> Credit note (records as negative income / reverses VAT)</span>
          </label>
        </div>
        <div className="lg:col-span-4 mt-2 flex gap-3">
          <button onClick={handleAddSale} disabled={attachmentBusy || saving} className="flex-1 bg-emerald-500 hover:bg-emerald-600 text-white font-bold py-3 rounded-xl transition-colors shadow-sm shadow-emerald-500/20 flex justify-center items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
            {saving ? 'Saving…' : embedded ? 'Update Entry' : (<><Plus className="w-5 h-5" /> Add Income Entry</>)}
          </button>
          {embedded && (
            <button type="button" onClick={() => onClose?.()} className="px-6 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-200 font-bold py-3 rounded-xl transition-colors">
              Cancel
            </button>
          )}
        </div>
      </div>}

      {!embedded && (
        <div className="mt-6 bg-white dark:bg-slate-900/40 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Recent Income Entries (Last 5)
            </span>
            <button
              type="button"
              onClick={() => { setHistoryTab('income'); navigateToPage('history'); }}
              className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Open Full Income History →
            </button>
          </div>
          {(() => {
            const recent = [...(currentClient?.sales || [])]
              .sort((a: any, b: any) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.id || 0) - Number(a.id || 0))
              .slice(0, 5);
            if (recent.length === 0) {
              return <div className="px-4 py-5 text-xs text-slate-400 text-center">No income entries recorded yet.</div>;
            }
            return (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 font-bold border-b border-slate-100 dark:border-slate-800">
                      <th className="px-4 py-2 text-left">Date</th>
                      <th className="px-4 py-2 text-left">Ref #</th>
                      <th className="px-4 py-2 text-left">Customer</th>
                      <th className="px-4 py-2 text-left">Category</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {recent.map((row: any) => (
                      <tr key={row.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="px-4 py-2 font-mono whitespace-nowrap">{row.date || '—'}</td>
                        <td className="px-4 py-2 font-mono whitespace-nowrap">{row.ref || '—'}</td>
                        <td className="px-4 py-2 font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[200px]">{row.buyerName || 'Walk-in'}</td>
                        <td className="px-4 py-2 text-slate-500 truncate max-w-[180px]">{row.incomeType || row.vatType || '—'}</td>
                        <td className="px-4 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                          ₱{Number(row.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      )}

      </div>

      {!embedded && isAdmin && (
        <SalesExcelImportModal
          open={excelImportOpen}
          onClose={() => setExcelImportOpen(false)}
          onImported={() => setSalesRefresh(v => v + 1)}
        />
      )}
      {!embedded && bulkUploadVisible && (
        <PaidBulkTemplateImportModal
          open={templateImportOpen}
          mode="sales"
          onClose={() => setTemplateImportOpen(false)}
          onImported={() => setSalesRefresh(v => v + 1)}
        />
      )}
    </div>
  );
}

