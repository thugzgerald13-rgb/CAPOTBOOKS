import { printReportPage } from '../lib/reportPrint';
import { useState, useEffect, useMemo, useRef } from 'react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { usePermission } from '../lib/teamPermissions';
import { useAuth } from '../context/AuthContext';
import { Users, TrendingUp, Key, Lightbulb, BookOpen, BookText, LineChart, Scale, Plus, Building2, Save, X, RotateCcw, Library, FileText, Receipt, ShoppingCart, Banknote, Wallet, CreditCard, Trash2, Pencil, Upload, Download, Lock, Loader2, CheckCircle2, AlertTriangle, FileImage, Clock3, Search, ArrowRight, ChevronDown, ChevronUp } from 'lucide-react';
import { Client, BusinessProfile, ClientIndustry, VatRegistrationType, BooksRegistrationMode, TaxpayerSubClassification, TaxpayerSizeTier, IncomeTaxRegime, DeductionMethod } from '../types';
import { RDO_CODES , generateCSV } from '../lib/utils';
import { resolveBusinessWorkflow, computeBusinessTax, computeIncomeTaxByRegime } from '../lib/taxEngine';
import { supabase } from '../lib/supabase';
import { storageBucket } from '../lib/r2Storage';
import { formatAccountAmount, getClientLegalDisplayName } from '../lib/accountingBalances';
import { AccountDrilldownModal, type DrilldownTarget } from './ui/AccountDrilldownModal';
import { syncGeneralLedger } from '../lib/glPosting';
import { DEFAULT_INDUSTRY, INDUSTRY_OPTIONS, getDefaultAccountsForIndustry } from '../lib/journalDefaults';
import { INDUSTRY_FORMAT_LABELS, buildSeededPlData } from '../lib/incomeStatementTemplates';
import { buildSeededBsData } from '../lib/balanceSheetTemplates';
import { buildCleanTrialBalance, diagnoseTrialBalance, getAvailableTrialBalanceYears, type TbFixActionTarget } from '../lib/trialBalanceDiagnostics';
import { parseBirCorDocument, BirCorExtractionResult } from '../lib/birCorParser';
import { isFeatureVisible, useFeatureVisibility } from '../lib/featureVisibility';
import { TaxpayerComplianceBlueprintCard } from './TaxpayerComplianceBlueprintCard';
import { saveShowAllPages } from '../lib/workspaceVisibility';
import { getOptionalAdditionalBirFormOptions, OPTIONAL_ADDITIONAL_BIR_FORMS, downloadEBirProfileXml, getApplicableEBirForms } from '../lib/eBirForms';
import { useEntitlements, hasPaidOnlyFeature, getStorageLimitBytes } from '../lib/subscription';
import { resolveTaxpayerComplianceBlueprint } from '../lib/taxpayerComplianceMatrix';
import { Modal } from './ui/Modal';
import imageCompression from 'browser-image-compression';

export function Extras() {
  useFeatureVisibility();
  const canManageSettings = usePermission('manage_settings');
  const canExportData = usePermission('export_data');

  const { 
    clients, 
    currentClientId, 
    setCurrentClientId, 
    navigateToPage, 
    setHistoryTab,
    currentClient, 
    activePage, 
    deleteClient,
    businessProfile,
    saveBusinessProfile,
    saveClientProfile,
    ownerClientId,
    showToast,
    saveFile,
    saveFolder,
  } = useAccounting();
  const { userRole, isSubuser, isAdmin } = useAuth();
  const entitlements = useEntitlements();
  const canPaidExport = hasPaidOnlyFeature(entitlements, isAdmin);
  const handleDownloadProfileXml = (profile: Partial<Client & BusinessProfile> | null | undefined) => {
    if (!canPaidExport) {
      showToast('BIR Profile XML export requires an active paid plan (not available on Free Trial or Free Core). Upgrade in Plan & Billing.', 'info');
      navigateToPage('plan-billing');
      return;
    }
    if (!profile?.tin) {
      showToast('Enter a TIN first before downloading the eBIRForms Profile XML.', 'error');
      return;
    }
    const primaryForm = getApplicableEBirForms(profile as any, { includeAdhoc: false }).routine[0]?.id || '1701Q';
    downloadEBirProfileXml(profile as any, primaryForm);
    showToast('eBIRForms Profile XML downloaded.', 'success');
  };
  // Standalone Accountant/Bookkeeper accounts own their workspace and must be
  // able to maintain the Business Owner client profile created by an accepted
  // professional invitation. Team subusers remain subject to their granted
  // permissions.
  const canManageClientProfiles = canManageSettings || (!isSubuser && (userRole === 'owner' || userRole === 'business' || userRole === 'accountant' || userRole === 'bookkeeper' || userRole === 'accounting_firm'));
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [tbDrilldown, setTbDrilldown] = useState<DrilldownTarget | null>(null);
  const [tbMode, setTbMode] = useState<'qbd' | 'standard' | 'working6'>('qbd');
  const [tbCollapsedParents, setTbCollapsedParents] = useState<Record<string, boolean>>({});
  const [tbShowZero, setTbShowZero] = useState<boolean>(false);
  const [tbPreset, setTbPreset] = useState<'full_year' | 'q1' | 'q2' | 'q3' | 'q4' | 'custom'>('full_year');
  const [trialBalanceYear, setTrialBalanceYear] = useState<number>(() => new Date().getFullYear());
  const [tbCustomStart, setTbCustomStart] = useState<string>(`${new Date().getFullYear()}-01-01`);
  const [tbCustomEnd, setTbCustomEnd] = useState<string>(`${new Date().getFullYear()}-12-31`);
  const [showTbDiagnostics, setShowTbDiagnostics] = useState<boolean>(false);
  const [expandedTbCauses, setExpandedTbCauses] = useState<Record<string, boolean>>({});
  // Rebuild the General Ledger (auto-postings from all journals) once per
  // client so the Trial Balance and its Root-Cause Diagnostics read from one
  // consistent double-entry ledger snapshot.
  const glClientTb = useMemo(
    () => (currentClient ? syncGeneralLedger(currentClient) : null),
    [currentClient]
  );
  // Once a profile is saved, its fields lock (gray out/disabled) until the
  // Edit button is pressed again.
  const [isClientLocked, setIsClientLocked] = useState(false);
  const [isNewClient, setIsNewClient] = useState(false);
  const [birCorFile, setBirCorFile] = useState<File | null>(null);
  const [birCorExtraction, setBirCorExtraction] = useState<BirCorExtractionResult | null>(null);
  const [birFormInput, setBirFormInput] = useState('');
  const [birCorStatus, setBirCorStatus] = useState<string | null>(null);
  const [birCorError, setBirCorError] = useState<string | null>(null);
  const isBirCorBusy = !!birCorStatus && (birCorStatus.includes('Starting') || birCorStatus.includes('Reading') || birCorStatus.includes('Preparing') || birCorStatus.includes('%') || birCorStatus.includes('switching to OCR'));
  const birCorInputRef = useRef<HTMLInputElement | null>(null);

  // Dedicated management state for own business profile
  const [editingBusiness, setEditingBusiness] = useState<BusinessProfile | null>(null);
  const [newBusinessName, setNewBusinessName] = useState('');
  const [isBusinessLocked, setIsBusinessLocked] = useState(false);
  const [pendingIndustrySwitch, setPendingIndustrySwitch] = useState<{ target: 'client' | 'business'; industry: ClientIndustry } | null>(null);
  const [pendingBusinessFsReset, setPendingBusinessFsReset] = useState<ClientIndustry | null>(null);

  const validateTaxpayerProfile = (profile: Partial<Client & BusinessProfile>, requireTin: boolean): string | null => {
    const rawTin = String(profile.tin || '').trim();
    if (requireTin && !rawTin) return 'TIN is required.';
    if (rawTin) {
      const parts = rawTin.split('-').map(p => p.trim()).filter((_, idx, arr) => idx < 3 || arr[idx] !== '');
      if (rawTin.includes('-')) {
        const mainOk = parts.length >= 3 && parts.length <= 4 && /^\d{3}$/.test(parts[0]) && /^\d{3}$/.test(parts[1]) && /^\d{3}$/.test(parts[2]);
        const branchOk = parts.length <= 3 || /^\d{3}(\d{2})?$/.test(parts[3]);
        if (!mainOk || !branchOk) {
          return 'Invalid TIN format. Use 9 digits (XXX-XXX-XXX) with an optional 3- or 5-digit BIR branch code (e.g., 123-456-789-000).';
        }
      } else {
        const digits = rawTin.replace(/\D/g, '');
        if (![9, 12, 14].includes(digits.length)) {
          return 'Invalid TIN format. Enter 9 digits (plus optional 3- or 5-digit branch code).';
        }
      }
      const tinDigits = rawTin.replace(/\D/g, '').slice(0, 9);
      if (!isAdmin && (/^(\d)\1{8}$/.test(tinDigits) || tinDigits === '123456789' || tinDigits === '987654321' || tinDigits === '012345678')) {
        return 'Please enter your actual BIR-issued 9-digit TIN (placeholder TINs like 123-456-789 or 000-000-000 are not allowed).';
      }
    }
    const blueprint = resolveTaxpayerComplianceBlueprint(profile);
    const blockingErrors = blueprint.guardrails.filter(g => g.severity === 'error');
    if (blockingErrors.length > 0) {
      return `Compliance conflict: ${blockingErrors[0].title} — ${blockingErrors[0].detail}`;
    }
    return null;
  };

  // Onboarding gate: TIN, Taxpayer Classification, Trade Name, Address (any
  // address line) and RDO Code are required before the user can start.
  const missingBusinessFields = (p: BusinessProfile | null): string[] => {
    if (!p) return ['Business profile'];
    const missing: string[] = [];
    if (!String(p.tin || '').trim()) missing.push('TIN');
    if (!String(p.taxpayerClassification || '').trim()) missing.push('Taxpayer Classification');
    const hasBusinessName = String(p.taxpayerClassification || '') === 'Non-Individual'
      ? Boolean(String(p.registeredName || '').trim() || String(p.tradeName || '').trim())
      : Boolean(String(p.tradeName || '').trim());
    if (!hasBusinessName) missing.push(String(p.taxpayerClassification || '') === 'Non-Individual' ? 'Registered Name or Trade Name' : 'Trade Name');
    if (![p.substreet, p.street, p.barangay, p.district, p.city].some(v => String(v || '').trim())) missing.push('Address');
    if (!String(p.rdoCode || '').trim()) missing.push('RDO Code');
    return missing;
  };
  const missingBusinessRequired = missingBusinessFields(editingBusiness);

  // Synchronize when the business profile page opens/updates
  useEffect(() => {
    if (activePage === 'business') {
      if (businessProfile) {
        setEditingBusiness({ ...businessProfile });
        // Lock the form only once the required onboarding fields are filled.
        // A fresh (default) profile has empty TIN / Trade Name / Address /
        // RDO Code and must open in edit mode so the new user can complete
        // it immediately instead of being shown a read-only form.
        setIsBusinessLocked(missingBusinessFields(businessProfile).length === 0);
      } else {
        setEditingBusiness(null);
        setIsBusinessLocked(false);
      }
    }
  }, [activePage, businessProfile]);

  useEffect(() => {
    if (activePage === null) {
      setEditingClient(null);
      setEditingBusiness(null);
      setIsClientLocked(false);
      setIsNewClient(false);
      setIsBusinessLocked(false);
      setPendingBusinessFsReset(null);
      setBirCorFile(null);
      setBirCorExtraction(null);
      setBirCorStatus(null);
      setBirCorError(null);
    }
  }, [activePage]);

  const handleEditClient = (client: Client) => {
    setEditingClient({ ...client });
    setIsNewClient(false);
    setBirCorFile(null);
    setBirCorExtraction(null);
    setBirCorStatus(null);
    setBirCorError(null);
    // Existing profiles open read-only; the accountant must press Edit to change them.
    setIsClientLocked(true);
  };

  const countExtractedFields = (fields: BirCorExtractionResult['fields']) =>
    Object.values(fields).filter((value) => String(value || '').trim()).length;

  const handleBirCorUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!isNewClient) return;

    const ALLOWED_COR_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp']);
    const ALLOWED_COR_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const mimeOk = !file.type || ALLOWED_COR_MIMES.has(file.type.toLowerCase());
    if (!ALLOWED_COR_EXTS.has(ext) || !mimeOk) {
      setBirCorError('COR / 2303 must be a PDF, PNG, JPG, or WEBP file.');
      setBirCorStatus(null);
      return;
    }

    setBirCorFile(file);
    setBirCorExtraction(null);
    setBirCorError(null);
    setBirCorStatus('Starting document extraction…');

    try {
      const result = await parseBirCorDocument(file, (message) => setBirCorStatus(message));
      const extractedCount = countExtractedFields(result.fields);
      setBirCorExtraction(result);

      setEditingClient((current) => {
        if (!current) return current;
        const next = { ...current } as Client;
        const fields = result.fields;
        for (const [key, value] of Object.entries(fields)) {
          if (value && String(value).trim()) {
            (next as any)[key] = value;
          }
        }
        next.name = fields.registeredName || fields.tradeName || fields.name || next.name;
        return next;
      });

      setBirCorStatus(
        extractedCount > 0
          ? `Extracted ${extractedCount} field(s). Please review them before saving.`
          : 'The document was read, but no client fields were detected. Please review the form manually.'
      );
      showToast(extractedCount > 0 ? 'COR / 2303 data populated into the client form.' : 'COR / 2303 uploaded, but fields could not be detected automatically.');
    } catch (error: any) {
      console.error('BIR COR extraction failed:', error);
      setBirCorExtraction(null);
      setBirCorStatus(null);
      setBirCorError(error?.message || 'Unable to read this document. Please try another PDF or image.');
      showToast('Unable to extract the COR / 2303 data. You can still enter the details manually.');
    }
  };

  const uploadBirCorAttachment = async (clientId: string, file: File, folderId?: string) => {
    const ALLOWED_COR_MIME_BY_EXT: Record<string, string> = {
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
    };
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const expectedMime = ALLOWED_COR_MIME_BY_EXT[ext];
    const allowedMimes = new Set(Object.values(ALLOWED_COR_MIME_BY_EXT));
    if (!expectedMime || (file.type && !allowedMimes.has(file.type.toLowerCase()))) {
      throw new Error('COR / 2303 must be a PDF, PNG, JPG, or WEBP file.');
    }
    let fileToUpload: File = file;
    if (file.type.startsWith('image/') && file.size > 250 * 1024) {
      try {
        fileToUpload = await imageCompression(file, {
          maxSizeMB: 0.25,
          maxWidthOrHeight: 1600,
          useWebWorker: true,
        });
      } catch {
        // fallback to original size check
      }
    }
    const MAX_COR_BYTES = 800 * 1024;
    if (fileToUpload.size > MAX_COR_BYTES) {
      throw new Error('COR / 2303 file exceeds the 800 KB upload limit.');
    }
    const storageLimitBytes = getStorageLimitBytes(entitlements, isAdmin);
    if (storageLimitBytes !== null) {
      const usedStorageBytes = (Object.values(clients) as Client[]).reduce(
        (total, c) => total + (c.files || []).reduce((sum, f) => sum + (Number(f.size) || 0), 0),
        0,
      );
      if (storageLimitBytes <= 0 || usedStorageBytes + fileToUpload.size > storageLimitBytes) {
        throw new Error('Account storage quota reached. Upgrade your plan or add a +10 GB Storage Pack to attach files.');
      }
    }

    const id = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const safeName = (fileToUpload.name.trim() || 'BIR-COR-2303').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${clientId}/registration/${id}/${safeName}`;

    const { error: uploadError } = await storageBucket('client-files').upload(storagePath, fileToUpload, {
      contentType: expectedMime,
      cacheControl: 'public, max-age=31536000, immutable',
      upsert: false,
    });
    if (uploadError) throw uploadError;

    try {
      await saveFile({
        id,
        name: fileToUpload.name,
        type: expectedMime,
        size: fileToUpload.size,
        uploadedAt: new Date().toISOString(),
        folderId: folderId || '',
        storagePath,
        description: 'BIR Certificate of Registration (COR / BIR Form 2303) used to populate client profile',
      }, clientId);
    } catch (error) {
      try {
        await storageBucket('client-files').remove([storagePath]);
      } catch {
        // ignore rollback cleanup failure so original save error surfaces
      }
      throw error;
    }
  };

  const handleSaveProfile = async () => {
    if (!editingClient) return;
    const validationErr = validateTaxpayerProfile(editingClient, false);
    if (validationErr) {
      showToast(validationErr, 'error');
      return;
    }
    const wasNewClient = isNewClient;
    const fileToAttach = birCorFile;
    const personFullName = [editingClient.firstName, editingClient.middleName, editingClient.lastName]
      .map(v => String(v || '').trim())
      .filter(Boolean)
      .join(' ');
    const resolvedDisplayName =
      editingClient.taxpayerClassification === 'Individual'
        ? (personFullName || String(editingClient.tradeName || '').trim() || String(editingClient.registeredName || '').trim())
        : (String(editingClient.registeredName || '').trim() || String(editingClient.tradeName || '').trim() || personFullName);
    const clientToSave: Client = resolvedDisplayName
      ? { ...editingClient, name: resolvedDisplayName }
      : editingClient;
    try {
      await saveClientProfile(clientToSave.id, clientToSave);
      if (wasNewClient && fileToAttach) {
        setBirCorStatus('Saving the COR / 2303 with the client record…');
        try {
          // The BIR Registration folder is no longer a default folder. It is
          // created only for the client that actually has a COR / 2303 file,
          // as a regular (deletable) folder under "Other Files".
          const registrationFolder = {
            id: `${editingClient.id}_registration`,
            name: 'BIR Registration',
            isDefault: false,
            type: 'custom:other' as const,
          };
          await saveFolder(registrationFolder, editingClient.id);
          await uploadBirCorAttachment(editingClient.id, fileToAttach, registrationFolder.id);
          setBirCorStatus('COR / 2303 saved with this client.');
        } catch (attachmentError) {
          console.error('BIR COR attachment upload failed:', attachmentError);
          setBirCorError('Client was saved, but the COR / 2303 file could not be attached.');
          setBirCorStatus(null);
          showToast('Client saved, but the COR / 2303 attachment failed to upload.');
        }
      }
      // Stay on the form (grayed out) only after Supabase confirms the save.
      setIsNewClient(false);
      setIsClientLocked(true);
    } catch (error: any) {
      console.error('Client profile save failed:', error);
      const detail = error?.message ? ` (${error.message})` : '';
      showToast(`Could not update client profile${detail}. Please try again.`);
    }
  };

  const handleSaveBusinessProfile = async () => {
    if (!editingBusiness) return;
    const missing = missingBusinessFields(editingBusiness);
    if (missing.length > 0) {
      showToast(`Please complete required fields first: ${missing.join(', ')}.`, 'error');
      return;
    }
    const validationErr = validateTaxpayerProfile(editingBusiness, true);
    if (validationErr) {
      showToast(validationErr, 'error');
      return;
    }
    const wasAlreadySetup = Boolean(
      businessProfile?.tin
      && (businessProfile?.tradeName || (businessProfile?.taxpayerClassification === 'Non-Individual' && businessProfile?.registeredName))
      && businessProfile?.rdoCode
    );
    try {
      await saveBusinessProfile(editingBusiness);
      if (pendingBusinessFsReset) {
        const ownerClient = (ownerClientId ? clients[ownerClientId] : undefined) || currentClient;
        if (ownerClient) {
          const updatedClient = { ...ownerClient, industry: pendingBusinessFsReset };
          updatedClient.plData = buildSeededPlData(updatedClient, { existing: ownerClient.plData, forceReset: true });
          updatedClient.bsData = buildSeededBsData(updatedClient, { existing: ownerClient.bsData, forceReset: true });
          await saveClientProfile(ownerClient.id, updatedClient);
        }
        setPendingBusinessFsReset(null);
      }
      setIsBusinessLocked(true);
      if (wasAlreadySetup) {
        showToast('Business profile updated.');
      } else {
        showToast('Business profile saved. Welcome aboard!');
        navigateToPage(null);
      }
    } catch (error: any) {
      console.error('Business profile save failed:', error);
      const detail = error?.message ? ` (${error.message})` : '';
      showToast(`Could not save business profile${detail}. Please try again.`, 'error');
    }
  };

  const handleCreateBusinessProfile = async () => {
    if (newBusinessName.trim()) {
      const newBiz: BusinessProfile = {
        id: 'biz_' + Date.now(),
        name: newBusinessName.trim(),
        tin: '',
        taxpayerClassification: '',
        registeredName: newBusinessName.trim(),
        lastName: '',
        firstName: '',
        middleName: '',
        tradeName: '',
        substreet: '',
        street: '',
        barangay: '',
        district: '',
        city: '',
        zipCode: '',
        rdoCode: '',
        accountingType: 'Calendar',
        fiscalMonthEnd: 12,
        vatRegistrationType: 'vat',
      };
      try {
        await saveBusinessProfile(newBiz);
        setEditingBusiness(newBiz);
        setIsBusinessLocked(false);
        setNewBusinessName('');
      } catch (error: any) {
        console.error('Business profile creation failed:', error);
        showToast('Could not create business profile. Please try again.', 'error');
      }
    }
  };

  const handleAddClient = () => {
    const existingCount = (Object.values(clients) as Client[]).filter((client: Client) => client.id !== ownerClientId).length;
    const nextName = `New Client ${existingCount + 1}`;
    const draftId = 'client_draft_' + Date.now();

    // Keep the new client entirely in the form until Save is clicked.
    // No database write or client-map entry is created here.
    const draftBase: Partial<Client> = {
      id: draftId,
      name: nextName,
      userId: undefined,
      vatRegistrationType: 'vat',
      industry: DEFAULT_INDUSTRY,
      coaFormat: 'numeric',
      accounts: getDefaultAccountsForIndustry(DEFAULT_INDUSTRY, 'numeric', {
        taxpayerClassification: 'Non-Individual',
        vatRegistrationType: 'vat',
      }),
      tinLibrary: { customers: [], suppliers: [] },
      sales: [],
      purchases: [],
      expenses: [],
      folders: [
        { id: `${draftId}_folder_revenue`, name: 'Revenue', isDefault: true, type: 'revenue' },
        { id: `${draftId}_folder_expense`, name: 'Expense', isDefault: true, type: 'expense' },
      ],
      files: [],
    };
    const draft: Client = {
      ...draftBase,
      plData: buildSeededPlData(draftBase),
      bsData: buildSeededBsData(draftBase),
    } as Client;

    setEditingClient(draft);
    setIsNewClient(true);
    setIsClientLocked(false);
    setBirCorFile(null);
    setBirCorExtraction(null);
    setBirCorStatus(null);
    setBirCorError(null);
  };

  const activeSales = (currentClient?.sales || []).filter(i => !i.isVoided && !(i as any).is_voided);
  const activePurchases = (currentClient?.purchases || []).filter(i => !i.isVoided && !(i as any).is_voided);
  const salesTotal = activeSales.reduce((s,i)=>s+i.amount,0);
  const purchasesTotal = activePurchases.reduce((s,i)=>s+i.amount,0);
  const totalIpTax = activePurchases.reduce((s,i)=>s+(i.inputTax||0),0);
  const gp = salesTotal - purchasesTotal;
  const gm = salesTotal ? ((gp/salesTotal)*100).toFixed(2) : 0;

  // Sales Journal: income entries posted with Credit Card or On Account payment types
  const creditSalesEntries = activeSales.filter(
    s => s.paymentType === 'Credit Card' || s.paymentType === 'On Account'
  );
  const creditSalesTotal = creditSalesEntries.reduce((s, i) => s + i.amount, 0);
  
  return (
    <>
      {activePage === 'clients' && (
        <div className="w-full flex flex-col">
          <PageHeader
            title="Client Profiles"
            icon={<Users className="text-blue-500" />}
            actions={
              !editingClient ? (
                <button onClick={handleAddClient} className="bg-blue-600 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 hover:bg-blue-700 text-sm">
                  <Plus className="w-4 h-4" /> Add New Client
                </button>
              ) : undefined
            }
          />
          <div className="p-4 md:p-6 flex-1">
        {editingClient ? (
          <div className="bg-slate-100 dark:bg-slate-900 -m-6 p-6 h-full min-h-[600px] flex flex-col font-sans">
            {/* Form Header */}
            <div className="bg-slate-300 dark:bg-slate-800 p-2 border-b border-slate-400 dark:border-slate-700 flex justify-between items-center mb-4">
              <span className="text-sm font-bold text-slate-700 dark:text-slate-300">Client's Information</span>
              <button 
                onClick={() => {
                  setEditingClient(null);
                  setIsNewClient(false);
                  setBirCorFile(null);
                  setBirCorExtraction(null);
                  setBirCorStatus(null);
                  setBirCorError(null);
                }}
                className="hover:bg-slate-400 dark:hover:bg-slate-700 rounded p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isNewClient && (
              <div className="mx-4 mb-4 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/20 p-4">
                <input
                  ref={birCorInputRef}
                  type="file"
                  className="hidden"
                  accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
                  onChange={(e) => {
                    const target = e.target as HTMLInputElement;
                    const file = target.files?.[0];
                    void handleBirCorUpload(file);
                    target.value = '';
                  }}
                />
                <div className="flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                      <FileText className="w-4 h-4 text-blue-600" />
                      BIR Certificate of Registration (COR / 2303)
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      Upload a PDF or any image. The document is read locally and detected details are placed into the form for review.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => birCorInputRef.current?.click()}
                    disabled={isBirCorBusy}
                    className="shrink-0 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white font-bold px-4 py-2 rounded-lg flex items-center justify-center gap-2 text-sm"
                  >
                    {isBirCorBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                    Upload COR / 2303
                  </button>
                </div>

                {birCorFile && (
                  <div className="mt-3 flex items-center gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2">
                    <div className="w-8 h-8 rounded-md bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                      {birCorFile.type.startsWith('image/') ? <FileImage className="w-4 h-4 text-slate-600" /> : <FileText className="w-4 h-4 text-slate-600" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold truncate text-slate-800 dark:text-slate-200">{birCorFile.name}</div>
                      <div className="text-[10px] text-slate-500">{Math.max(1, Math.round(birCorFile.size / 1024))} KB</div>
                    </div>
                    {birCorExtraction ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {countExtractedFields(birCorExtraction.fields)} fields found
                      </span>
                    ) : null}
                  </div>
                )}

                {birCorStatus && (
                  <div className="mt-3 text-xs font-medium text-blue-700 dark:text-blue-300 flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{birCorStatus}</span>
                  </div>
                )}
                {birCorError && (
                  <div className="mt-3 text-xs font-medium text-amber-700 dark:text-amber-300 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{birCorError}</span>
                  </div>
                )}
              </div>
            )}

            <fieldset disabled={isClientLocked} className="flex-1 overflow-y-auto px-4 border-0 m-0 p-0 disabled:opacity-60 transition-opacity">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-5">
                  <label className="form-label">Tin:</label>
                  <div className="flex items-center gap-1">
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingClient.tin || '').split('-')[0] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingClient.tin || '').split('-');
                        parts[0] = val;
                        setEditingClient({...editingClient, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingClient.tin || '').split('-')[1] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingClient.tin || '').split('-');
                        parts[1] = val;
                        setEditingClient({...editingClient, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingClient.tin || '').split('-')[2] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingClient.tin || '').split('-');
                        parts[2] = val;
                        setEditingClient({...editingClient, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={5}
                      value={(editingClient.tin || '').split('-')[3] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingClient.tin || '').split('-');
                        while (parts.length < 4) parts.push('');
                        parts[3] = val;
                        setEditingClient({...editingClient, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                  </div>
                </div>
                <div className="sm:col-span-7">
                  <label className="form-label">Taxpayer Classification:</label>
                  <select 
                    value={editingClient.taxpayerClassification || ''}
                    onChange={e => {
                      const cls = e.target.value;
                      setEditingClient(current => {
                        if (!current) return current;
                        const next = { ...current, taxpayerClassification: cls };
                        if (cls === 'Individual') {
                          // Registered Name is not applicable for individuals — always blank.
                          next.registeredName = '';
                        } else if (cls === 'Non-Individual') {
                          // Taxpayer Name (last/first/middle) is not applicable for corporations — always blank.
                          next.lastName = ''; next.firstName = ''; next.middleName = '';
                        }
                        // Sub-classification, income-tax regime and deduction method options differ by classification.
                        next.taxpayerSubClassification = undefined;
                        next.incomeTaxRegime = undefined;
                        next.deductionMethod = undefined;
                        return next;
                      });
                    }}
                    className="form-input"
                  >
                    <option value="">Select Classification</option>
                    <option value="Individual">Individual</option>
                    <option value="Non-Individual">Non-Individual</option>
                  </select>
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">VAT Registration Type:</label>
                <select
                  value={editingClient.vatRegistrationType || ''}
                  onChange={e => {
                    const vat = e.target.value as VatRegistrationType;
                    setEditingClient(current => {
                      if (!current) return current;
                      const next = { ...current, vatRegistrationType: vat };
                      if (vat !== 'non-vat') {
                        // Percentage tax (2551Q) and 8% flat are only for Non-VAT taxpayers.
                        next.percentageTaxRate = undefined;
                        if (next.incomeTaxRegime === '8_percent_flat') next.incomeTaxRegime = undefined;
                        if (next.deductionMethod === 'none_8_percent') next.deductionMethod = undefined;
                      }
                      return next;
                    });
                  }}
                  className="form-input"
                >
                  <option value="">Select VAT Registration Type</option>
                  <option value="vat">VAT Registered (12% Output VAT — Form 2550Q + RELIEF)</option>
                  <option value="non-vat">Non-VAT (Percentage Tax Form 2551Q or 8% Flat Option)</option>
                  <option value="exempt">VAT Exempt (0% VAT Exempt — Sec. 109 NIRC)</option>
                  <option value="zero-rated">Zero-Rated (0% Output VAT + Input VAT Credit — Form 2550Q + RELIEF)</option>
                </select>
                <p className="text-[10px] text-slate-400 mt-1">RELIEF (SLSP) filing is available only for VAT-Registered and Zero-Rated taxpayers. Selecting Non-VAT or VAT Exempt will hide and lock the RELIEF module.</p>
              </div>

              <div className="mb-4">
                <label className="form-label">Books of Accounts Mode (BIR):</label>
                <select
                  value={editingClient.booksMode || 'loose-leaf'}
                  onChange={e => {
                    const mode = e.target.value as BooksRegistrationMode;
                    setEditingClient(current => current ? { ...current, booksMode: mode } : current);
                  }}
                  className="form-input"
                >
                  <option value="loose-leaf">Loose-Leaf / Manual Books (Allow editing Income, Expenses &amp; JV in open periods)</option>
                  <option value="cas">CAS / CBA — BIR Annex B Strict Immutability (Void or Credit/Debit Memo only)</option>
                </select>
                <p className="text-[10px] text-slate-400 mt-1">Loose-Leaf mode lets authorized users edit posted Income, Expenses, and Journal Vouchers in unlocked periods with full audit logging. Switch to CAS / CBA for strict BIR Annex B no-edit immutability.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-6">
                  <label className="form-label">Taxpayer Sub-Classification:</label>
                  <select
                    value={editingClient.taxpayerSubClassification || ''}
                    onChange={e => setEditingClient({ ...editingClient, taxpayerSubClassification: (e.target.value || undefined) as TaxpayerSubClassification | undefined })}
                    className="form-input"
                  >
                    <option value="">Auto / Default by Classification</option>
                    {editingClient.taxpayerClassification !== 'Non-Individual' ? (
                      <>
                        <option value="sole_proprietor">Sole Proprietor (Single Proprietorship)</option>
                        <option value="professional">Licensed / Freelance Professional</option>
                        <option value="mixed_income">Mixed Income Earner (Compensation + Business/Profession)</option>
                      </>
                    ) : (
                      <>
                        <option value="corporation_msme">Domestic MSME Corporation (20% CREATE Rate)</option>
                        <option value="corporation_regular">Domestic Regular Corporation (25% RCIT)</option>
                        <option value="opc">One Person Corporation (OPC)</option>
                        <option value="partnership">Taxable General Partnership</option>
                        <option value="gpp">General Professional Partnership (GPP — Tax Exempt 1702-EX)</option>
                        <option value="cooperative">Exempt Cooperative / Non-Stock Non-Profit (1702-EX)</option>
                        <option value="non_profit_mixed">Exempt / Non-Profit Corp with Regular Income (Mixed — 1702-MX)</option>
                        <option value="ecozone">PEZA / SBMA / BOI / Ecozone Corp (5% GIE — 1702-MX)</option>
                      </>
                    )}
                  </select>
                  {(editingClient.taxpayerSubClassification === 'non_profit_mixed' || editingClient.taxpayerSubClassification === 'ecozone') && (
                    <div className="mt-2.5 p-2.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30">
                      <label className="form-label !mb-1 text-indigo-800 dark:text-indigo-200">
                        Regular Income Business Tax (Mixed Corp — 1702-MX):
                      </label>
                      <select
                        value={editingClient.regularIncomeBusinessTax || ''}
                        onChange={e => {
                          const val = (e.target.value || undefined) as 'vat' | 'percentage_tax' | undefined;
                          setEditingClient(current => {
                            if (!current) return current;
                            return {
                              ...current,
                              regularIncomeBusinessTax: val,
                              percentageTaxRate: val === 'percentage_tax' ? (current.percentageTaxRate ?? 0.03) : current.percentageTaxRate,
                            };
                          });
                        }}
                        className="form-input"
                      >
                        <option value="">Follow VAT Registration Type above</option>
                        <option value="vat">VATable — 12% Output VAT on Regular Income (Form 2550Q + RELIEF)</option>
                        <option value="percentage_tax">Non-VAT / Percentage Tax on Regular Income (Form 2551Q)</option>
                      </select>
                      <p className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 mt-1">
                        Applies to the Regular / Taxable Income stream only. Exempt / 5% GIE activities remain exempt from VAT/Percentage Tax.
                      </p>
                    </div>
                  )}
                </div>
                <div className="sm:col-span-6">
                  <label className="form-label">EOPT Taxpayer Size Tier (RA 11976):</label>
                  <select
                    value={editingClient.taxpayerTier || ''}
                    onChange={e => {
                      const nextTier = (e.target.value || undefined) as TaxpayerSizeTier | undefined;
                      setEditingClient(current => {
                        if (!current) return current;
                        const next = { ...current, taxpayerTier: nextTier };
                        if (nextTier && nextTier !== 'micro' && next.incomeTaxRegime === '8_percent_flat') {
                          next.incomeTaxRegime = 'graduated_itemized';
                          next.deductionMethod = 'itemized';
                        }
                        return next;
                      });
                    }}
                    className="form-input"
                  >
                    <option value="">Auto-detect from Gross Sales</option>
                    <option value="micro">Micro Taxpayer (&lt; ₱3M Gross Sales — 10% Reduced Surcharge)</option>
                    <option value="small">Small Taxpayer (₱3M to &lt; ₱20M — 10% Reduced Surcharge)</option>
                    <option value="medium">Medium Taxpayer (₱20M to &lt; ₱1B — 25% Standard Surcharge)</option>
                    <option value="large">Large Taxpayer (≥ ₱1B — 25% Standard Surcharge)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-4">
                  <label className="form-label">Income Tax Regime / Rate Option:</label>
                  <select
                    value={editingClient.incomeTaxRegime || ''}
                    onChange={e => setEditingClient({ ...editingClient, incomeTaxRegime: (e.target.value || undefined) as IncomeTaxRegime | undefined })}
                    className="form-input"
                  >
                    <option value="">Auto / Default for Classification</option>
                    {editingClient.taxpayerClassification !== 'Non-Individual' ? (
                      <>
                        {(((editingClient.vatRegistrationType === 'non-vat' || editingClient.vatRegistrationType === 'exempt') &&
                          (!editingClient.taxpayerTier || editingClient.taxpayerTier === 'micro')) ||
                          editingClient.incomeTaxRegime === '8_percent_flat') && (
                          <option
                            value="8_percent_flat"
                            disabled={
                              (editingClient.vatRegistrationType !== 'non-vat' && editingClient.vatRegistrationType !== 'exempt') ||
                              Boolean(editingClient.taxpayerTier && editingClient.taxpayerTier !== 'micro')
                            }
                          >
                            8% Flat Income Tax (Non-VAT &amp; Micro &lt; ₱3M, Exempt from 2551Q)
                          </option>
                        )}
                        <option value="graduated_itemized">Graduated TRAIN (0%–35%) + Itemized Deductions</option>
                        <option value="graduated_osd">Graduated TRAIN (0%–35%) + 40% OSD on Gross Sales</option>
                      </>
                    ) : (
                      <>
                        <option value="corp_20_msme">20% CREATE MSME Corporate Tax + Itemized Deductions</option>
                        <option value="corp_20_osd">20% CREATE MSME Corporate Tax + 40% OSD on Gross Income</option>
                        <option value="corp_25_regular">25% Regular Corporate Income Tax (RCIT) + Itemized</option>
                        <option value="corp_25_osd">25% Regular Corporate Income Tax (RCIT) + 40% OSD</option>
                        <option value="corp_gpp_exempt">0% Tax Exempt (GPP / Exempt Cooperative — Form 1702-EX)</option>
                        <option value="corp_special_5">5% Special Rate on Gross Income Earned (PEZA / SBMA / Ecozone — Form 1702-MX)</option>
                      </>
                    )}
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Deduction Method:</label>
                  <select
                    value={editingClient.deductionMethod || ''}
                    onChange={e => setEditingClient({ ...editingClient, deductionMethod: (e.target.value || undefined) as DeductionMethod | undefined })}
                    className="form-input"
                  >
                    <option value="">Follow Selected Regime</option>
                    <option value="itemized">Itemized Deductions</option>
                    <option value="osd_40">40% Optional Standard Deduction (OSD)</option>
                    {editingClient.incomeTaxRegime === '8_percent_flat' && editingClient.vatRegistrationType === 'non-vat' && (
                      <option value="none_8_percent">No Deduction (8% Flat Gross Tax Base)</option>
                    )}
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Percentage Tax Rate (2551Q):</label>
                  <select
                    value={editingClient.percentageTaxRate !== undefined ? String(editingClient.percentageTaxRate) : ''}
                    onChange={e => setEditingClient({ ...editingClient, percentageTaxRate: e.target.value === '' ? undefined : Number(e.target.value) })}
                    disabled={editingClient.vatRegistrationType !== 'non-vat' && editingClient.regularIncomeBusinessTax !== 'percentage_tax'}
                    className="form-input w-full disabled:opacity-50"
                  >
                    <option value="">Default (3% / 0% if 8% Flat)</option>
                    <option value="0.03">3% Standard Non-VAT (Sec. 116)</option>
                    <option value="0.01">1% Concessional Rate (CREATE)</option>
                    <option value="0.02">2% Special Percentage Tax</option>
                    <option value="0.05">5% Gross Receipts Tax</option>
                    <option value="0">0% Exempt (8% Flat / Exempt)</option>
                  </select>
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">Additional BIR / eBIR Forms (optional):</label>
                {(() => {
                  const availableOptions = getOptionalAdditionalBirFormOptions(
                    editingClient.taxpayerClassification,
                    editingClient.additionalBirForms || [],
                  );
                  const groups = ['Withholding Tax', 'DST, Excise, Transfer & Special Forms'] as const;
                  const addSelectedForm = (selectedCode: string) => {
                    const code = selectedCode.trim().toUpperCase();
                    if (!code || code === '1601-C' || code === '1601C') return;
                    setEditingClient(current => {
                      if (!current) return current;
                      const prev = current.additionalBirForms || [];
                      if (prev.some(c => c.trim().toUpperCase() === code)) return current;
                      return { ...current, additionalBirForms: [...prev, code] };
                    });
                    setBirFormInput('');
                  };
                  return (
                    <div className="flex gap-2 mb-2">
                      <select
                        value={birFormInput}
                        onChange={e => setBirFormInput(e.target.value)}
                        className="form-input flex-1 text-xs"
                      >
                        <option value="">Select additional BIR / eBIR form…</option>
                        {groups.map(group => {
                          const items = availableOptions.filter(item => item.group === group);
                          if (!items.length) return null;
                          return (
                            <optgroup key={group} label={group}>
                              {items.map(item => (
                                <option key={item.code} value={item.code}>{item.label}</option>
                              ))}
                            </optgroup>
                          );
                        })}
                      </select>
                      <button
                        type="button"
                        disabled={!birFormInput}
                        onClick={() => addSelectedForm(birFormInput)}
                        className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded shrink-0"
                      >
                        Add
                      </button>
                    </div>
                  );
                })()}
                {(editingClient.additionalBirForms || []).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {(editingClient.additionalBirForms || []).map(code => {
                      const matched = OPTIONAL_ADDITIONAL_BIR_FORMS.find(f => f.code.toUpperCase() === code.trim().toUpperCase());
                      return (
                        <span key={code} title={matched?.label || code} className="inline-flex items-center gap-1 px-2 py-1 bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 rounded text-xs font-mono font-bold">
                          {code}
                          <button type="button" onClick={() => setEditingClient(current => current ? { ...current, additionalBirForms: (current.additionalBirForms || []).filter(c => c !== code) } : current)} className="hover:text-red-600 leading-none">×</button>
                        </span>
                      );
                    })}
                  </div>
                )}
                <p className="text-[10px] text-slate-400 mt-1">Forms added here always appear as applicable in the eBIRForms page, alongside the forms auto-detected from your taxpayer classification, VAT type, and income-tax regime. (1601-C is managed via the With Employees option.)</p>
              </div>

              <div className="mb-4">
                <label className="form-label">Industry / Business Type:</label>
                <select
                  value={editingClient.industry || DEFAULT_INDUSTRY}
                  onChange={e => {
                    const industry = e.target.value as ClientIndustry;
                    const hadCustomPl = Boolean(editingClient.plData?.layout?.customized);
                    const hadCustomBs = Boolean(editingClient.bsData?.layout?.customized);
                    const hadCustomLayout = hadCustomPl || hadCustomBs;
                    if (!isNewClient && hadCustomLayout) {
                      setPendingIndustrySwitch({ target: 'client', industry });
                      return;
                    }
                    setEditingClient(current => {
                      if (!current) return current;
                      const next = { ...current, industry };
                      if (isNewClient) {
                        next.accounts = getDefaultAccountsForIndustry(
                          industry,
                          next.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric',
                          {
                            taxpayerClassification: next.taxpayerClassification,
                            vatRegistrationType: next.vatRegistrationType,
                          }
                        );
                      }
                      next.plData = buildSeededPlData(next, { existing: current.plData, forceReset: true });
                      next.bsData = buildSeededBsData(next, { existing: current.bsData, forceReset: true });
                      return next;
                    });
                  }}
                  disabled={!isNewClient && isClientLocked}
                  className="form-input"
                >
                  {INDUSTRY_OPTIONS.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Sets the starter Chart of Accounts, default Income Statement ({editingClient.industry === 'retail' ? 'Sales & Cost of Sales' : editingClient.industry === 'manufacturing' ? 'Sales & Cost of Goods Manufactured and Sold' : editingClient.industry === 'construction' ? 'Contract Revenue & Cost of Contracts' : 'Service Revenue & Cost of Services'}), and default Balance Sheet ({editingClient.industry === 'retail' ? 'Merchandise Inventory & Current/Non-Current' : editingClient.industry === 'manufacturing' ? 'Raw Materials, WIP & Finished Goods' : editingClient.industry === 'construction' ? 'Contract Assets, Retentions & Subcontractor Payables' : 'Service Receivables, Equipment & Payables'}). Users can customize both layouts anytime on their respective report pages.
                </p>
              </div>

              <div className="mb-4">
                <label className="form-label">Registered Name:</label>
                <input 
                  type="text" 
                  disabled={editingClient.taxpayerClassification === 'Individual'}
                  value={editingClient.registeredName || ''} 
                  onChange={e => {
                    const val = e.target.value;
                    setEditingClient({...editingClient, registeredName: val, name: val || editingClient.name});
                  }}
                  className="form-input border-slate-400 dark:border-slate-600 disabled:opacity-50"
                />
              </div>

              <div className="mb-4">
                <label className="form-label">Taxpayer Name:</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="flex flex-col items-center">
                    <input 
                      type="text" 
                      disabled={editingClient.taxpayerClassification === 'Non-Individual'}
                      value={editingClient.lastName || ''} 
                      onChange={e => setEditingClient({...editingClient, lastName: e.target.value})}
                      className="form-input border-slate-400 dark:border-slate-600 disabled:opacity-50"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">Last Name</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      type="text" 
                      disabled={editingClient.taxpayerClassification === 'Non-Individual'}
                      value={editingClient.firstName || ''} 
                      onChange={e => setEditingClient({...editingClient, firstName: e.target.value})}
                      className="form-input border-slate-400 dark:border-slate-600 disabled:opacity-50"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">First Name</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      type="text" 
                      disabled={editingClient.taxpayerClassification === 'Non-Individual'}
                      value={editingClient.middleName || ''} 
                      onChange={e => setEditingClient({...editingClient, middleName: e.target.value})}
                      className="form-input border-slate-400 dark:border-slate-600 disabled:opacity-50"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">Middle Name</span>
                  </div>
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">Trade Name:</label>
                <input 
                  type="text" 
                  value={editingClient.tradeName || ''} 
                  onChange={e => setEditingClient({...editingClient, tradeName: e.target.value})}
                  className="form-input border-slate-400 dark:border-slate-600"
                />
              </div>

              <div className="bg-slate-200 dark:bg-slate-800/80 p-4 rounded border border-slate-300 dark:border-slate-700 mb-4">
                <label className="form-label text-slate-800 dark:text-slate-300 mb-3 font-bold">Registered/Business Address:</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-4">
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.substreet || ''} 
                      onChange={e => setEditingClient({...editingClient, substreet: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Substreet</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.street || ''} 
                      onChange={e => setEditingClient({...editingClient, street: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Street</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.barangay || ''} 
                      onChange={e => setEditingClient({...editingClient, barangay: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Barangay</span>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.district || ''} 
                      onChange={e => setEditingClient({...editingClient, district: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center leading-tight">District/Municipality</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.city || ''} 
                      onChange={e => setEditingClient({...editingClient, city: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center leading-tight">City/Province</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingClient.zipCode || ''} 
                      onChange={e => setEditingClient({...editingClient, zipCode: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Zip Code</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end mb-6">
                <div className="sm:col-span-4">
                  <label className="form-label">Contact Number:</label>
                  <input
                    type="text"
                    value={editingClient.phone || ''}
                    onChange={e => setEditingClient({...editingClient, phone: e.target.value})}
                    className="form-input border-slate-400 dark:border-slate-600"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="form-label">Registered Email Address:</label>
                  <input
                    type="email"
                    value={editingClient.email || ''}
                    onChange={e => setEditingClient({...editingClient, email: e.target.value})}
                    className="form-input border-slate-400 dark:border-slate-600"
                  />
                </div>
                <div className="sm:col-span-3 flex items-center gap-4 py-3">
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="radio"
                      className="w-4 h-4"
                      name="clientCategory"
                      checked={(editingClient.category || 'private') === 'private'}
                      onChange={() => setEditingClient({...editingClient, category: 'private'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Private</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="radio"
                      className="w-4 h-4"
                      name="clientCategory"
                      checked={editingClient.category === 'government'}
                      onChange={() => setEditingClient({...editingClient, category: 'government'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Government</span>
                  </label>
                </div>
                <div className="sm:col-span-12 -mt-2 mb-2 flex flex-wrap gap-x-6 gap-y-2">
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={editingClient.hasMultipleBusinessLines || false}
                      onChange={e => setEditingClient({...editingClient, hasMultipleBusinessLines: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Multiple lines of business (e.g. sale of goods and services)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={editingClient.hasEmployees !== false}
                      onChange={e => setEditingClient({...editingClient, hasEmployees: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">With Employees (enables Payroll, Form 1601-C, 1604-C &amp; Form 2316)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={Boolean(editingClient.isTopWithholdingAgent ?? (editingClient.taxpayerTier === 'medium' || editingClient.taxpayerTier === 'large'))}
                      onChange={e => setEditingClient({...editingClient, isTopWithholdingAgent: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Top Withholding Agent (mandatory EWT 0619-E / 1601-EQ / 1604-E)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end mb-6">
                <div className="sm:col-span-3">
                  <label className="form-label">RDO Code:</label>
                  <select 
                    value={editingClient.rdoCode || ''}
                    onChange={e => setEditingClient({...editingClient, rdoCode: e.target.value})}
                    className="form-input border-slate-400"
                  >
                    <option value="">Select RDO</option>
                    {RDO_CODES.map(code => (
                      <option key={code} value={code.split(' - ')[0]}>{code}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-5 flex items-center gap-6 py-3 px-2">
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input 
                      type="radio" 
                      className="w-4 h-4"
                      name="accountingType" 
                      checked={editingClient.accountingType === 'Calendar'}
                      onChange={() => setEditingClient({...editingClient, accountingType: 'Calendar'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Calendar</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input 
                      type="radio" 
                      className="w-4 h-4"
                      name="accountingType" 
                      checked={editingClient.accountingType === 'Fiscal'}
                      onChange={() => setEditingClient({...editingClient, accountingType: 'Fiscal'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Fiscal</span>
                  </label>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Fiscal Month End:</label>
                  <select 
                    disabled={editingClient.accountingType !== 'Fiscal'}
                    value={editingClient.fiscalMonthEnd || 12}
                    onChange={e => setEditingClient({...editingClient, fiscalMonthEnd: parseInt(e.target.value)})}
                    className="form-input disabled:opacity-50 border-slate-400"
                  >
                    {Array.from({length: 12}, (_, i) => (
                      <option key={i+1} value={i+1}>{i+1}</option>
                    ))}
                  </select>
                </div>
              </div>
            </fieldset>

            <div className="px-4 mt-2">
              <TaxpayerComplianceBlueprintCard entity={editingClient} userRole={userRole} isAdmin={isAdmin} />
            </div>

            {/* Form Footer */}
            <div className="border-t border-slate-300 dark:border-slate-700 pt-4 flex flex-wrap justify-end gap-3 px-4">
              <button
                type="button"
                onClick={() => handleDownloadProfileXml(editingClient)}
                disabled={!editingClient?.tin}
                title={editingClient?.tin ? 'Download eBIRForms Taxpayer Profile XML' : 'Requires a TIN in this Client Profile'}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-5 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {!canPaidExport ? <Lock className="w-4 h-4" /> : <Download className="w-4 h-4" />} Download Profile XML
              </button>
              <button 
                onClick={handleSaveProfile}
                disabled={isClientLocked}
                className="bg-slate-200 dark:bg-slate-700 font-bold px-6 py-2 rounded border border-slate-400 dark:border-slate-600 shadow-sm hover:bg-slate-300 dark:hover:bg-slate-600 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="w-4 h-4" /> Save
              </button>
              <button
                onClick={() => setIsClientLocked(false)}
                disabled={!isClientLocked}
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:dark:bg-slate-700 disabled:text-slate-700 disabled:dark:text-slate-300"
              >
                <Pencil className="w-4 h-4" /> Edit
              </button>
              <button 
                onClick={() => {
                  if (isNewClient) {
                    setEditingClient(null);
                    setIsNewClient(false);
                    setIsClientLocked(false);
                    setBirCorFile(null);
                    setBirCorExtraction(null);
                    setBirCorStatus(null);
                    setBirCorError(null);
                    return;
                  }
                  setEditingClient({...clients[editingClient.id]});
                  setIsClientLocked(true);
                }}
                disabled={isClientLocked}
                className="bg-slate-200 dark:bg-slate-700 font-bold px-6 py-2 rounded border border-slate-400 dark:border-slate-600 shadow-sm hover:bg-slate-300 dark:hover:bg-slate-600 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <RotateCcw className="w-4 h-4" /> {isNewClient ? 'Discard' : 'Revert'}
              </button>
              <button 
                onClick={() => {
                  setEditingClient(null);
                  setIsNewClient(false);
                  setIsClientLocked(false);
                  setBirCorFile(null);
                  setBirCorExtraction(null);
                  setBirCorStatus(null);
                  setBirCorError(null);
                }}
                className="bg-slate-200 dark:bg-slate-700 font-bold px-6 py-2 rounded border border-slate-400 dark:border-slate-600 shadow-sm hover:bg-slate-300 dark:hover:bg-slate-600 flex items-center gap-2"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          <>
             <div className="grid grid-cols-1 gap-4">
              {(Object.values(clients) as Client[])
                .filter((client: Client) => {
                  if (client.id === ownerClientId) return false;
                  // Defensive guard: also hide any stray entry that duplicates the
                  // accountant's own business profile by name, in case cleanup hasn't
                  // synced yet.
                  const bizName = businessProfile?.name?.trim().toLowerCase();
                  if (bizName && client.name?.trim().toLowerCase() === bizName) return false;
                  return true;
                })
                .map((client: Client) => (
                <div
                  key={client.id}
                  className={`p-4 rounded-xl border text-left transition-all ${currentClientId === client.id ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 shadow-md ring-2 ring-blue-500/20' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-400'}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="font-bold text-slate-800 dark:text-slate-100 truncate">{client.tradeName || client.registeredName || client.name}</span>
                        <button 
                          onClick={() => handleEditClient(client)}
                          className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg text-blue-600 dark:text-blue-400 shrink-0"
                          title="Edit Profile"
                        >
                          <Building2 className="w-4 h-4" />
                        </button>
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 font-medium shrink-0">
                        {client.sales.length} Sales | {client.purchases.length} Purchases
                      </span>
                      <button
                        onClick={() => {
                          if (ownerClientId && client.id !== ownerClientId) saveShowAllPages(false);
                          setCurrentClientId(client.id);
                          navigateToPage(null);
                        }}
                        className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                      >
                        Select as Active
                      </button>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {deleteConfirmId === client.id ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button 
                            onClick={async () => {
                              await deleteClient(client.id);
                              setDeleteConfirmId(null);
                            }}
                            className="bg-red-600 hover:bg-red-700 text-white text-[10px] px-1.5 py-1 rounded font-bold uppercase transition"
                            title="Confirm delete"
                          >
                            Delete
                          </button>
                          <button 
                            onClick={() => setDeleteConfirmId(null)}
                            className="bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-[10px] px-1.5 py-1 rounded font-bold uppercase"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button 
                          onClick={() => setDeleteConfirmId(client.id)}
                          disabled={!canManageClientProfiles}
                          className="p-1.5 hover:bg-red-50 dark:hover:bg-red-950/25 rounded-lg text-red-500 hover:text-red-700 transition disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed"
                          title={canManageClientProfiles ? 'Delete Profile' : 'Manage client profiles permission not granted'}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
        </div>
      )}

      {activePage === 'business' && (
        <div className="w-full flex flex-col">
          <PageHeader
            title="Business Profiles"
            icon={<Building2 className="text-blue-500" />}
            actions={
              editingBusiness ? (
                ownerClientId && currentClientId === ownerClientId ? (
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                    Currently Active
                  </span>
                ) : (
                  <button
                    onClick={() => {
                      if (ownerClientId) {
                        setCurrentClientId(ownerClientId);
                        navigateToPage(null);
                      }
                    }}
                    disabled={!ownerClientId}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed text-sm"
                    title="Make this business profile the active working context"
                  >
                    Set as Active
                  </button>
                )
              ) : undefined
            }
          />
          <div className="p-4 md:p-6 flex-1">
        {editingBusiness ? (
          <div className="bg-slate-100 dark:bg-slate-900 -m-6 p-6 h-full min-h-[600px] flex flex-col font-sans">
            <fieldset disabled={isBusinessLocked} className="flex-1 overflow-y-auto px-4 border-0 m-0 p-0 disabled:opacity-60 transition-opacity">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-5">
                  <label className="form-label">Tin:</label>
                  <div className="flex items-center gap-1">
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingBusiness.tin || '').split('-')[0] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingBusiness.tin || '').split('-');
                        parts[0] = val;
                        setEditingBusiness({...editingBusiness, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingBusiness.tin || '').split('-')[1] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingBusiness.tin || '').split('-');
                        parts[1] = val;
                        setEditingBusiness({...editingBusiness, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={3}
                      value={(editingBusiness.tin || '').split('-')[2] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingBusiness.tin || '').split('-');
                        parts[2] = val;
                        setEditingBusiness({...editingBusiness, tin: parts.join('-')});
                      }}
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                    <span>-</span>
                    <input 
                      type="text" 
                      maxLength={5}
                      value={(editingBusiness.tin || '').split('-')[3] || ''} 
                      onChange={e => {
                        const val = e.target.value.replace(/\D/g, '');
                        const parts = (editingBusiness.tin || '').split('-');
                        while (parts.length < 4) parts.push('');
                        parts[3] = val;
                        setEditingBusiness({...editingBusiness, tin: parts.join('-')});
                      }}
                      placeholder="000"
                      className="w-16 px-2 py-1.5 border border-slate-400 dark:border-slate-600 rounded bg-white dark:bg-slate-800 text-center font-mono"
                    />
                  </div>
                </div>
                <div className="sm:col-span-7">
                  <label className="form-label">Taxpayer Classification:</label>
                  <select 
                    value={editingBusiness.taxpayerClassification || ''}
                    onChange={e => {
                      const cls = e.target.value;
                      setEditingBusiness(current => {
                        if (!current) return current;
                        const next = { ...current, taxpayerClassification: cls };
                        if (cls === 'Individual') {
                          next.registeredName = '';
                        } else if (cls === 'Non-Individual') {
                          next.lastName = ''; next.firstName = ''; next.middleName = '';
                        }
                        next.taxpayerSubClassification = undefined;
                        next.incomeTaxRegime = undefined;
                        next.deductionMethod = undefined;
                        return next;
                      });
                    }}
                    className="form-input"
                  >
                    <option value="">Select Classification</option>
                    <option value="Individual">Individual</option>
                    <option value="Non-Individual">Non-Individual</option>
                  </select>
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">VAT Registration Type:</label>
                <select
                  value={editingBusiness.vatRegistrationType || ''}
                  onChange={e => {
                    const vat = e.target.value as VatRegistrationType;
                    setEditingBusiness(current => {
                      if (!current) return current;
                      const next = { ...current, vatRegistrationType: vat };
                      if (vat !== 'non-vat') {
                        next.percentageTaxRate = undefined;
                        if (next.incomeTaxRegime === '8_percent_flat') next.incomeTaxRegime = undefined;
                        if (next.deductionMethod === 'none_8_percent') next.deductionMethod = undefined;
                      }
                      return next;
                    });
                  }}
                  className="form-input"
                >
                  <option value="">Select VAT Registration Type</option>
                  <option value="vat">VAT Registered (12% Output VAT — Form 2550Q + RELIEF)</option>
                  <option value="non-vat">{editingBusiness.taxpayerClassification === 'Non-Individual' ? 'Non-VAT (3% Percentage Tax — Form 2551Q)' : 'Non-VAT (Percentage Tax Form 2551Q or 8% Flat Option)'}</option>
                  <option value="exempt">VAT Exempt (0% VAT Exempt — Sec. 109 NIRC)</option>
                  <option value="zero-rated">Zero-Rated (0% Output VAT + Input VAT Credit — Form 2550Q + RELIEF)</option>
                </select>
                <p className="text-[10px] text-slate-400 mt-1">RELIEF (SLSP) filing is available only for VAT-Registered and Zero-Rated taxpayers. Selecting Non-VAT or VAT Exempt will hide and lock the RELIEF module.</p>
              </div>

              <div className="mb-4">
                <label className="form-label">Books of Accounts Mode (BIR):</label>
                <select
                  value={editingBusiness.booksMode || 'loose-leaf'}
                  onChange={e => {
                    const mode = e.target.value as BooksRegistrationMode;
                    setEditingBusiness(current => current ? { ...current, booksMode: mode } : current);
                  }}
                  className="form-input"
                >
                  <option value="loose-leaf">Loose-Leaf / Manual Books (Allow editing Income, Expenses &amp; JV in open periods)</option>
                  <option value="cas">CAS / CBA — BIR Annex B Strict Immutability (Void or Credit/Debit Memo only)</option>
                </select>
                <p className="text-[10px] text-slate-400 mt-1">Loose-Leaf mode allows editing posted Income, Expenses, and Journal Vouchers in open periods (with audit trail). Select CAS / CBA for strict BIR Annex B immutability.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-4">
                  <label className="form-label">Industry / Business Type:</label>
                  <select
                    value={editingBusiness.industry || DEFAULT_INDUSTRY}
                    onChange={e => {
                      const industry = e.target.value as ClientIndustry;
                      const ownerClient = (ownerClientId ? clients[ownerClientId] : undefined) || currentClient;
                      const hadCustomLayout = Boolean(ownerClient?.plData?.layout?.customized || ownerClient?.bsData?.layout?.customized);
                      if (hadCustomLayout) {
                        setPendingIndustrySwitch({ target: 'business', industry });
                        return;
                      }
                      setEditingBusiness(current => current ? { ...current, industry } : current);
                      setPendingBusinessFsReset(industry);
                    }}
                    className="form-input"
                  >
                    {INDUSTRY_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                    Seeds default COA &amp; Income Statement format (editable anytime on Income Statement).
                  </p>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Taxpayer Sub-Classification:</label>
                  <select
                    value={editingBusiness.taxpayerSubClassification || ''}
                    onChange={e => setEditingBusiness({ ...editingBusiness, taxpayerSubClassification: (e.target.value || undefined) as TaxpayerSubClassification | undefined })}
                    className="form-input"
                  >
                    <option value="">Auto / Default by Classification</option>
                    {editingBusiness.taxpayerClassification !== 'Non-Individual' ? (
                      <>
                        <option value="sole_proprietor">Sole Proprietor</option>
                        <option value="professional">Licensed / Freelance Professional</option>
                        <option value="mixed_income">Mixed Income Earner</option>
                      </>
                    ) : (
                      <>
                        <option value="corporation_msme">Domestic MSME Corp (20% CREATE)</option>
                        <option value="corporation_regular">Domestic Regular Corp (25% RCIT)</option>
                        <option value="opc">One Person Corporation (OPC)</option>
                        <option value="partnership">Taxable Partnership</option>
                        <option value="gpp">General Professional Partnership (GPP)</option>
                        <option value="cooperative">Exempt Cooperative / Non-Stock Non-Profit (1702-EX)</option>
                        <option value="non_profit_mixed">Exempt / Non-Profit Corp with Regular Income (Mixed — 1702-MX)</option>
                        <option value="ecozone">PEZA / SBMA / BOI / Ecozone Corp (5% GIE — 1702-MX)</option>
                      </>
                    )}
                  </select>
                  {(editingBusiness.taxpayerSubClassification === 'non_profit_mixed' || editingBusiness.taxpayerSubClassification === 'ecozone') && (
                    <div className="mt-2.5 p-2.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30">
                      <label className="form-label !mb-1 text-indigo-800 dark:text-indigo-200">
                        Regular Income Business Tax (Mixed Corp — 1702-MX):
                      </label>
                      <select
                        value={editingBusiness.regularIncomeBusinessTax || ''}
                        onChange={e => {
                          const val = (e.target.value || undefined) as 'vat' | 'percentage_tax' | undefined;
                          setEditingBusiness(current => ({
                            ...current,
                            regularIncomeBusinessTax: val,
                            percentageTaxRate: val === 'percentage_tax' ? (current.percentageTaxRate ?? 0.03) : current.percentageTaxRate,
                          }));
                        }}
                        className="form-input"
                      >
                        <option value="">Follow VAT Registration Type above</option>
                        <option value="vat">VATable — 12% Output VAT on Regular Income (Form 2550Q + RELIEF)</option>
                        <option value="percentage_tax">Non-VAT / Percentage Tax on Regular Income (Form 2551Q)</option>
                      </select>
                      <p className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 mt-1">
                        Applies to the Regular / Taxable Income stream only. Exempt / 5% GIE activities remain exempt from VAT/Percentage Tax.
                      </p>
                    </div>
                  )}
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Income Tax Regime / Rate:</label>
                  <select
                    value={editingBusiness.incomeTaxRegime || ''}
                    onChange={e => {
                      const nextRegime = (e.target.value || undefined) as IncomeTaxRegime | undefined;
                      const syncedDeduction =
                        nextRegime === '8_percent_flat' ? 'none_8_percent'
                        : nextRegime === 'graduated_osd' || nextRegime === 'corp_20_osd' || nextRegime === 'corp_25_osd' ? 'osd_40'
                        : nextRegime === 'graduated_itemized' || nextRegime === 'corp_20_msme' || nextRegime === 'corp_25_regular' ? 'itemized'
                        : editingBusiness.deductionMethod;
                      const syncedPct = nextRegime === '8_percent_flat' ? 0 : editingBusiness.percentageTaxRate;
                      setEditingBusiness({
                        ...editingBusiness,
                        incomeTaxRegime: nextRegime,
                        deductionMethod: syncedDeduction as any,
                        percentageTaxRate: syncedPct,
                      });
                    }}
                    className="form-input"
                  >
                    <option value="">Auto / Default for Classification</option>
                    {editingBusiness.taxpayerClassification !== 'Non-Individual' ? (
                      <>
                        {(((editingBusiness.vatRegistrationType === 'non-vat' || editingBusiness.vatRegistrationType === 'exempt') &&
                          (!editingBusiness.taxpayerTier || editingBusiness.taxpayerTier === 'micro')) ||
                          editingBusiness.incomeTaxRegime === '8_percent_flat') && (
                          <option
                            value="8_percent_flat"
                            disabled={
                              (editingBusiness.vatRegistrationType !== 'non-vat' && editingBusiness.vatRegistrationType !== 'exempt') ||
                              Boolean(editingBusiness.taxpayerTier && editingBusiness.taxpayerTier !== 'micro')
                            }
                          >
                            8% Flat Income Tax (Micro &lt; ₱3M, in lieu of Graduated + 2551Q)
                          </option>
                        )}
                        <option value="graduated_itemized">Graduated TRAIN + Itemized</option>
                        <option value="graduated_osd">Graduated TRAIN + 40% OSD</option>
                      </>
                    ) : editingBusiness.taxpayerSubClassification === 'gpp' ? (
                      <option value="corp_gpp_exempt">0% Tax Exempt — GPP (BIR Form 1702-EX)</option>
                    ) : (
                      <>
                        <option value="corp_20_msme">20% CREATE MSME + Itemized (Form 1702-RT)</option>
                        <option value="corp_20_osd">20% CREATE MSME + 40% OSD (Form 1702-RT)</option>
                        <option value="corp_25_regular">25% Regular RCIT + Itemized (Form 1702-RT)</option>
                        <option value="corp_25_osd">25% Regular RCIT + 40% OSD (Form 1702-RT)</option>
                        <option value="corp_gpp_exempt">0% Tax Exempt — GPP / Coop (BIR Form 1702-EX)</option>
                        <option value="corp_special_5">5% Special Rate — PEZA / SBMA / Ecozone GIE (BIR Form 1702-MX)</option>
                      </>
                    )}
                  </select>
                </div>
              </div>
              {editingBusiness.taxpayerSubClassification === 'mixed_income' && editingBusiness.incomeTaxRegime === '8_percent_flat' && (
                <div className="mb-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <strong>BIR TRAIN Law Notice (Mixed-Income Earner):</strong> Electing the 8% flat rate applies only to business/professional gross sales/receipts and is <strong>not</strong> eligible for the ₱250,000 exemption (already applied to compensation income under Form 2316). Compensation income remains subject to graduated rates.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 mb-4">
                <div className="sm:col-span-4">
                  <label className="form-label">EOPT Taxpayer Size Tier (RA 11976):</label>
                  <select
                    value={editingBusiness.taxpayerTier || ''}
                    onChange={e => {
                      const nextTier = (e.target.value || undefined) as TaxpayerSizeTier | undefined;
                      setEditingBusiness(current => {
                        if (!current) return current;
                        const next = { ...current, taxpayerTier: nextTier };
                        if (nextTier && nextTier !== 'micro' && next.incomeTaxRegime === '8_percent_flat') {
                          next.incomeTaxRegime = 'graduated_itemized';
                          next.deductionMethod = 'itemized';
                        }
                        return next;
                      });
                    }}
                    className="form-input"
                  >
                    <option value="">Auto-detect from Gross Sales</option>
                    <option value="micro">Micro Taxpayer (&lt; ₱3M)</option>
                    <option value="small">Small Taxpayer (₱3M to &lt; ₱20M)</option>
                    <option value="medium">Medium Taxpayer (₱20M to &lt; ₱1B)</option>
                    <option value="large">Large Taxpayer (≥ ₱1B)</option>
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Deduction Method:</label>
                  <select value={editingBusiness.deductionMethod || ''} onChange={e => setEditingBusiness({ ...editingBusiness, deductionMethod: (e.target.value || undefined) as any })} className="form-input">
                    <option value="">Follow Selected Regime</option>
                    <option value="itemized">Itemized Deductions</option>
                    <option value="osd_40">40% Optional Standard Deduction (OSD)</option>
                    {editingBusiness.incomeTaxRegime === '8_percent_flat' && editingBusiness.vatRegistrationType === 'non-vat' && (
                      <option value="none_8_percent">No Deduction (8% Flat Gross Tax Base)</option>
                    )}
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Percentage Tax Rate (2551Q):</label>
                  <select
                    value={editingBusiness.incomeTaxRegime === '8_percent_flat' ? '0' : (editingBusiness.percentageTaxRate !== undefined ? String(editingBusiness.percentageTaxRate) : '')}
                    onChange={e => setEditingBusiness({ ...editingBusiness, percentageTaxRate: e.target.value === '' ? undefined : Number(e.target.value) })}
                    disabled={(editingBusiness.vatRegistrationType !== 'non-vat' && editingBusiness.regularIncomeBusinessTax !== 'percentage_tax') || editingBusiness.incomeTaxRegime === '8_percent_flat' || editingBusiness.taxpayerSubClassification === 'gpp'}
                    className="form-input disabled:opacity-50"
                  >
                    <option value="">Default (3% Sec. 116)</option>
                    <option value="0.03">3% Standard Non-VAT (Sec. 116)</option>
                    <option value="0.01">1% Concessional Rate (Historical CREATE 2020–Jun 2023)</option>
                    <option value="0.02">2% Special Percentage Tax</option>
                    <option value="0.05">5% Gross Receipts Tax</option>
                    <option value="0">0% Exempt (8% Flat / Exempt)</option>
                  </select>
                </div>
              </div>

              <div className="mb-4">
                <label className="form-label">Additional BIR / eBIR Forms (optional):</label>
                {(() => {
                  const availableOptions = getOptionalAdditionalBirFormOptions(
                    editingBusiness.taxpayerClassification,
                    editingBusiness.additionalBirForms || [],
                  );
                  const groups = ['Withholding Tax', 'DST, Excise, Transfer & Special Forms'] as const;
                  const addSelectedForm = (selectedCode: string) => {
                    const code = selectedCode.trim().toUpperCase();
                    if (!code || code === '1601-C' || code === '1601C') return;
                    setEditingBusiness(current => {
                      if (!current) return current;
                      const prev = current.additionalBirForms || [];
                      if (prev.some(c => c.trim().toUpperCase() === code)) return current;
                      return { ...current, additionalBirForms: [...prev, code] };
                    });
                    setBirFormInput('');
                  };
                  return (
                    <div className="flex gap-2 mb-2">
                      <select
                        value={birFormInput}
                        onChange={e => setBirFormInput(e.target.value)}
                        className="form-input flex-1 text-xs"
                      >
                        <option value="">Select additional BIR / eBIR form…</option>
                        {groups.map(group => {
                          const items = availableOptions.filter(item => item.group === group);
                          if (!items.length) return null;
                          return (
                            <optgroup key={group} label={group}>
                              {items.map(item => (
                                <option key={item.code} value={item.code}>{item.label}</option>
                              ))}
                            </optgroup>
                          );
                        })}
                      </select>
                      <button
                        type="button"
                        disabled={!birFormInput}
                        onClick={() => addSelectedForm(birFormInput)}
                        className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded shrink-0"
                      >
                        Add
                      </button>
                    </div>
                  );
                })()}
                {(editingBusiness.additionalBirForms || []).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {(editingBusiness.additionalBirForms || []).map(code => {
                      const matched = OPTIONAL_ADDITIONAL_BIR_FORMS.find(f => f.code.toUpperCase() === code.trim().toUpperCase());
                      return (
                        <span key={code} title={matched?.label || code} className="inline-flex items-center gap-1 px-2 py-1 bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 rounded text-xs font-mono font-bold">
                          {code}
                          <button type="button" onClick={() => setEditingBusiness(current => current ? { ...current, additionalBirForms: (current.additionalBirForms || []).filter(c => c !== code) } : current)} className="hover:text-red-600 leading-none">×</button>
                        </span>
                      );
                    })}
                  </div>
                )}
                <p className="text-[10px] text-slate-400 mt-1">Forms added here always appear as applicable in the eBIRForms page, alongside the forms auto-detected from your taxpayer classification, VAT type, and income-tax regime. (1601-C is managed via the With Employees option.)</p>
              </div>

              <div className="mb-4">
                <label className="form-label">Registered Name:</label>
                <input 
                  type="text" 
                  disabled={editingBusiness.taxpayerClassification === 'Individual'}
                  value={editingBusiness.registeredName || ''} 
                  onChange={e => {
                    const val = e.target.value;
                    setEditingBusiness({...editingBusiness, registeredName: val, name: val || editingBusiness.name});
                  }}
                  className="form-input border-slate-400 dark:border-slate-600 disabled:opacity-50"
                />
              </div>

              {editingBusiness.taxpayerClassification !== 'Non-Individual' ? (
                <div className="mb-4">
                  <label className="form-label">Taxpayer Name (Individual):</label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="flex flex-col items-center">
                      <input
                        type="text"
                        value={editingBusiness.lastName || ''}
                        onChange={e => setEditingBusiness({ ...editingBusiness, lastName: e.target.value })}
                        className="form-input border-slate-400 dark:border-slate-600"
                      />
                      <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">Last Name</span>
                    </div>
                    <div className="flex flex-col items-center">
                      <input
                        type="text"
                        value={editingBusiness.firstName || ''}
                        onChange={e => setEditingBusiness({ ...editingBusiness, firstName: e.target.value })}
                        className="form-input border-slate-400 dark:border-slate-600"
                      />
                      <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">First Name</span>
                    </div>
                    <div className="flex flex-col items-center">
                      <input
                        type="text"
                        value={editingBusiness.middleName || ''}
                        onChange={e => setEditingBusiness({ ...editingBusiness, middleName: e.target.value })}
                        className="form-input border-slate-400 dark:border-slate-600"
                      />
                      <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold">Middle Name</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                  <div>
                    <label className="form-label">Total Assets Excluding Land (₱ — CREATE 20% MSME Test):</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="e.g. 50000000 (≤ ₱100M for 20% MSME)"
                      value={(editingBusiness as any).totalAssetsExcludingLand ?? ''}
                      onChange={e => setEditingBusiness({ ...editingBusiness, totalAssetsExcludingLand: e.target.value === '' ? undefined : Number(e.target.value) } as any)}
                      className="form-input border-slate-400 dark:border-slate-600"
                    />
                  </div>
                  <div>
                    <label className="form-label">Date of Incorporation / Registration (4th-Yr MCIT):</label>
                    <input
                      type="date"
                      value={(editingBusiness as any).incorporationDate || ''}
                      onChange={e => setEditingBusiness({ ...editingBusiness, incorporationDate: e.target.value || undefined } as any)}
                      className="form-input border-slate-400 dark:border-slate-600"
                    />
                  </div>
                </div>
              )}

              <div className="mb-4">
                <label className="form-label">Trade Name:</label>
                <input 
                  type="text" 
                  value={editingBusiness.tradeName || ''} 
                  onChange={e => setEditingBusiness({...editingBusiness, tradeName: e.target.value})}
                  className="form-input border-slate-400 dark:border-slate-600"
                />
              </div>

              <div className="bg-slate-200 dark:bg-slate-800/80 p-4 rounded border border-slate-300 dark:border-slate-700 mb-4">
                <label className="form-label text-slate-800 dark:text-slate-300 mb-3 font-bold">Registered/Business Address:</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-4">
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.substreet || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, substreet: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Substreet</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.street || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, street: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Street</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.barangay || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, barangay: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Barangay</span>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.district || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, district: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center leading-tight">District/Municipality</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.city || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, city: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center leading-tight">City/Province</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input 
                      value={editingBusiness.zipCode || ''} 
                      onChange={e => setEditingBusiness({...editingBusiness, zipCode: e.target.value})}
                      className="form-input border-slate-400"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 uppercase font-bold text-center">Zip Code</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end mb-6">
                <div className="sm:col-span-4">
                  <label className="form-label">Contact Number:</label>
                  <input
                    type="text"
                    value={editingBusiness.phone || ''}
                    onChange={e => setEditingBusiness({...editingBusiness, phone: e.target.value})}
                    className="form-input border-slate-400 dark:border-slate-600"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="form-label">Registered Email Address:</label>
                  <input
                    type="email"
                    value={editingBusiness.email || ''}
                    onChange={e => setEditingBusiness({...editingBusiness, email: e.target.value})}
                    className="form-input border-slate-400 dark:border-slate-600"
                  />
                </div>
                <div className="sm:col-span-3 flex items-center gap-4 py-3">
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="radio"
                      className="w-4 h-4"
                      name="businessCategory"
                      checked={(editingBusiness.category || 'private') === 'private'}
                      onChange={() => setEditingBusiness({...editingBusiness, category: 'private'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Private</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="radio"
                      className="w-4 h-4"
                      name="businessCategory"
                      checked={editingBusiness.category === 'government'}
                      onChange={() => setEditingBusiness({...editingBusiness, category: 'government'})}
                    />
                    <span className="text-xs font-bold uppercase tracking-tight">Government</span>
                  </label>
                </div>
                <div className="sm:col-span-12 -mt-2 mb-2 flex flex-wrap gap-x-6 gap-y-2">
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={editingBusiness.hasMultipleBusinessLines || false}
                      onChange={e => setEditingBusiness({...editingBusiness, hasMultipleBusinessLines: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Multiple lines of business (e.g. sale of goods and services)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={editingBusiness.hasEmployees !== false}
                      onChange={e => setEditingBusiness({...editingBusiness, hasEmployees: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">With Employees (enables Payroll, Form 1601-C, 1604-C &amp; Form 2316)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group w-max">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded"
                      checked={Boolean(editingBusiness.isTopWithholdingAgent ?? (editingBusiness.taxpayerTier === 'medium' || editingBusiness.taxpayerTier === 'large'))}
                      onChange={e => setEditingBusiness({...editingBusiness, isTopWithholdingAgent: e.target.checked})}
                    />
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Top Withholding Agent (mandatory EWT 0619-E / 1601-EQ / 1604-E)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end mb-6">
                <div className="sm:col-span-3">
                  <label className="form-label">RDO Code:</label>
                  <select 
                    value={editingBusiness.rdoCode || ''}
                    onChange={e => setEditingBusiness({...editingBusiness, rdoCode: e.target.value})}
                    className="form-input border-slate-400"
                  >
                    <option value="">Select RDO</option>
                    {RDO_CODES.map(code => (
                      <option key={code} value={code.split(' - ')[0]}>{code}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-5 flex items-center gap-6 py-3 px-2">
                  <label className="flex items-center gap-2 cursor-pointer group">
                     <input 
                       type="radio" 
                       className="w-4 h-4"
                       name="accountingTypeBusinessMode" 
                       checked={editingBusiness.accountingType === 'Calendar'}
                       onChange={() => setEditingBusiness({...editingBusiness, accountingType: 'Calendar'})}
                     />
                     <span className="text-xs font-bold uppercase tracking-tight">Calendar</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                     <input 
                       type="radio" 
                       className="w-4 h-4"
                       name="accountingTypeBusinessMode" 
                       checked={editingBusiness.accountingType === 'Fiscal'}
                       onChange={() => setEditingBusiness({...editingBusiness, accountingType: 'Fiscal'})}
                     />
                     <span className="text-xs font-bold uppercase tracking-tight">Fiscal</span>
                  </label>
                </div>
                <div className="sm:col-span-4">
                  <label className="form-label">Fiscal Month End:</label>
                  <select 
                    disabled={editingBusiness.accountingType !== 'Fiscal'}
                    value={editingBusiness.fiscalMonthEnd || 12}
                    onChange={e => setEditingBusiness({...editingBusiness, fiscalMonthEnd: parseInt(e.target.value)})}
                    className="form-input disabled:opacity-50 border-slate-400"
                  >
                    {Array.from({length: 12}, (_, i) => (
                      <option key={i+1} value={i+1}>{i+1}</option>
                    ))}
                  </select>
                </div>
              </div>
            </fieldset>

            <div className="px-4 mt-2">
              <TaxpayerComplianceBlueprintCard entity={editingBusiness} userRole={userRole} isAdmin={isAdmin} />
            </div>

            {/* Form Footer */}
            {!isBusinessLocked && missingBusinessRequired.length > 0 && (
              <p className="px-4 pb-2 text-xs font-semibold text-red-500">
                Complete all required fields to start: {missingBusinessRequired.join(', ')}.
              </p>
            )}
            <div className="border-t border-slate-300 dark:border-slate-700 pt-4 flex flex-wrap justify-end items-center gap-3 px-4">
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => handleDownloadProfileXml(editingBusiness)}
                  disabled={!editingBusiness?.tin}
                  title={editingBusiness?.tin ? 'Download eBIRForms Taxpayer Profile XML' : 'Requires a TIN in your Business / Owner Profile'}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-5 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {!canPaidExport ? <Lock className="w-4 h-4" /> : <Download className="w-4 h-4" />} Download Profile XML
                </button>
                <button 
                  onClick={handleSaveBusinessProfile}
                  disabled={isBusinessLocked || missingBusinessRequired.length > 0}
                  title={missingBusinessRequired.length > 0 ? `Missing: ${missingBusinessRequired.join(', ')}` : 'Save business profile'}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Save className="w-4 h-4" /> Save
                </button>
                <button
                  onClick={() => setIsBusinessLocked(false)}
                  disabled={!isBusinessLocked}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2 rounded shadow-sm flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:dark:bg-slate-700 disabled:text-slate-700 disabled:dark:text-slate-300"
                >
                  <Pencil className="w-4 h-4" /> Edit
                </button>
                <button 
                  onClick={() => {
                    if (businessProfile) {
                      setEditingBusiness({ ...businessProfile });
                      setPendingBusinessFsReset(null);
                      setIsBusinessLocked(true);
                    }
                  }}
                  disabled={isBusinessLocked}
                  className="bg-slate-200 dark:bg-slate-700 font-bold px-6 py-2 rounded border border-slate-400 dark:border-slate-600 shadow-sm hover:bg-slate-300 dark:hover:bg-slate-600 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RotateCcw className="w-4 h-4" /> Revert
                </button>
                <button 
                  onClick={() => {
                    setPendingBusinessFsReset(null);
                    navigateToPage(null);
                    setIsBusinessLocked(false);
                  }}
                  className="bg-slate-200 dark:bg-slate-700 font-bold px-6 py-2 rounded border border-slate-400 dark:border-slate-600 shadow-sm hover:bg-slate-300 dark:hover:bg-slate-600 flex items-center gap-2"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 px-4 text-center bg-white dark:bg-slate-800 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm">
            <Building2 className="w-16 h-16 text-slate-300 mb-4" />
            <h2 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mb-2">My Business Profile</h2>
            <p className="text-slate-500 dark:text-slate-400 max-w-sm mb-6">Create your own business/firm profile to track your corporate identity, configuration, and tax info separately from your client profiles.</p>
            
            <div className="flex flex-col sm:flex-row gap-2 w-full max-w-md bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-100 dark:border-slate-800">
              <input 
                type="text" 
                placeholder="Business / Firm Name" 
                value={newBusinessName}
                onChange={e => setNewBusinessName(e.target.value)}
                className="form-input flex-1"
              />
              <button 
                onClick={handleCreateBusinessProfile} 
                className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-xl font-bold flex items-center justify-center gap-2 transition active:scale-95 shrink-0 shadow-md"
              >
                <Plus className="w-5 h-5" /> Let's Go
              </button>
            </div>
          </div>
        )}
      </div>
        </div>
      )}

      {activePage === 'reports' && (
        <div className="w-full flex flex-col">
          <PageHeader title="Accounting Reports" icon={<TrendingUp className="text-indigo-500" />} />
          <div className="p-4 md:p-6 flex-1">
         <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
           <button 
             onClick={() => navigateToPage('pl')}
             className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-100 dark:border-indigo-800 p-6 rounded-2xl text-left hover:bg-indigo-100 transition-colors"
           >
             <div className="flex items-center gap-3 mb-2">
               <TrendingUp className="text-indigo-600 w-5 h-5" />
               <div className="text-sm font-bold text-indigo-500 uppercase tracking-wide">Profit & Loss</div>
             </div>
             <p className="text-xs text-slate-600 dark:text-slate-400">View your income, expenses, and net profit results for a specific period.</p>
           </button>
           <button 
             onClick={() => navigateToPage('trialbalance')}
             className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-6 rounded-2xl text-left hover:bg-slate-100 transition-colors"
           >
             <div className="flex items-center gap-3 mb-2">
               <Scale className="text-slate-600 w-5 h-5" />
               <div className="text-sm font-bold text-slate-500 uppercase tracking-wide">Trial Balance</div>
             </div>
             <p className="text-xs text-slate-600 dark:text-slate-400">Check the equality of your debits and credits across all accounts.</p>
           </button>
           <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-800 p-6 rounded-2xl opacity-50">
             <div className="text-sm font-bold text-amber-600 mb-2 uppercase tracking-wide">Balance Sheet</div>
             <p className="text-xs text-slate-600 dark:text-slate-400 italic">Coming soon: View your assets, liabilities, and equity status.</p>
           </div>
           <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800 p-6 rounded-2xl opacity-50">
             <div className="text-sm font-bold text-blue-600 mb-2 uppercase tracking-wide">Cash Flow</div>
             <p className="text-xs text-slate-600 dark:text-slate-400 italic">Coming soon: Track the flow of cash in and out of your business.</p>
           </div>
         </div>
      </div>
        </div>
      )}

      {activePage === 'books' && (
        <div className="w-full flex flex-col">
          <PageHeader title="Accounting Books" icon={<Library className="text-cyan-500" />} />
          <div className="p-4 md:p-6 flex-1">
         <div className="grid grid-cols-1 gap-4">
           <button 
             onClick={() => navigateToPage('journal')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-cyan-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-cyan-50 dark:bg-cyan-900/30 rounded-lg">
                 <BookText className="text-cyan-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">General Journal</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Book of Original Entry</div>
               </div>
             </div>
             <span className="text-cyan-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

           <button 
             onClick={() => navigateToPage('ledger')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-cyan-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-indigo-50 dark:bg-indigo-900/30 rounded-lg">
                 <LineChart className="text-indigo-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">General Ledger</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Book of Final Entry</div>
               </div>
             </div>
             <span className="text-indigo-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>
           <button 
             onClick={() => navigateToPage('ar-ledger')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-violet-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-violet-50 dark:bg-violet-900/30 rounded-lg">
                 <Users className="text-violet-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Accounts Receivable Ledger</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Customer Receivables &amp; Balances</div>
               </div>
             </div>
             <span className="text-violet-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>
           <button 
             onClick={() => navigateToPage('ap-ledger')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-amber-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-amber-50 dark:bg-amber-900/30 rounded-lg">
                 <Building2 className="text-amber-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Accounts Payable Ledger</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Supplier Payables &amp; Balances</div>
               </div>
             </div>
             <span className="text-amber-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

           {(isAdmin || isFeatureVisible('aging-reports')) && <button 
             onClick={() => navigateToPage('aging-reports')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-cyan-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-cyan-50 dark:bg-cyan-900/30 rounded-lg">
                 <Clock3 className="text-cyan-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">A/R &amp; A/P Aging Reports</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Current, 31–60, 61–90 &amp; 90+ days</div>
               </div>
             </div>
             <span className="text-cyan-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>}

           <button 
             onClick={() => navigateToPage('sales-journal')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-emerald-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-emerald-50 dark:bg-emerald-900/30 rounded-lg">
                 <Receipt className="text-emerald-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Sales Journal</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Special Journal — Credit/On-Account Sales</div>
               </div>
             </div>
             <span className="text-emerald-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

           <button 
             onClick={() => navigateToPage('purchase-journal')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-orange-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-orange-50 dark:bg-orange-900/30 rounded-lg">
                 <ShoppingCart className="text-orange-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Purchases Journal</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Special Journal — Purchases on Account</div>
               </div>
             </div>
             <span className="text-orange-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

           <button 
             onClick={() => navigateToPage('cash-receipt')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-blue-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-blue-50 dark:bg-blue-900/30 rounded-lg">
                 <Wallet className="text-blue-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Cash Receipts Journal</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Special Journal — Cash Inflows</div>
               </div>
             </div>
             <span className="text-blue-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

           <button 
             onClick={() => navigateToPage('cash-disbursement')}
             className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl hover:border-rose-500 transition-all group"
           >
             <div className="flex items-center gap-4">
               <div className="p-2 bg-rose-50 dark:bg-rose-900/30 rounded-lg">
                 <CreditCard className="text-rose-600 w-5 h-5" />
               </div>
               <div className="text-left">
                 <div className="font-bold text-slate-800 dark:text-slate-200">Cash Disbursements Journal</div>
                 <div className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">Special Journal — Cash Outflows</div>
               </div>
             </div>
             <span className="text-rose-600 opacity-0 group-hover:opacity-100 transition-opacity">Open →</span>
           </button>

         </div>
      </div>
        </div>
      )}

      {activePage === 'taxnotes' && (() => {
        const wf = resolveBusinessWorkflow(currentClient || businessProfile);
        const busTax = computeBusinessTax({
          grossSales: salesTotal,
          grossPurchases: purchasesTotal,
          vatRegistrationType: wf.vatRegistrationType,
          incomeTaxRegime: wf.incomeTaxRegime,
          percentageTaxRate: wf.percentageTaxRate,
        });
        const itr = computeIncomeTaxByRegime({
          grossSalesOrReceipts: salesTotal,
          costOfSalesOrServices: purchasesTotal,
          itemizedOperatingExpenses: (currentClient?.expenses || []).filter(e => !(e as any).isVoided && !(e as any).is_voided).reduce((s, e) => s + (Number(e.amount) || 0), 0),
          taxpayerClassification: wf.classification,
          taxpayerSubClassification: wf.subClassification,
          vatRegistrationType: wf.vatRegistrationType,
          incomeTaxRegime: wf.incomeTaxRegime,
          deductionMethod: wf.deductionMethod,
          totalAssetsExcludingLand: currentClient?.totalAssetsExcludingLand,
          yearsOfOperation: currentClient?.yearsOfOperation,
        });
        return (
          <div className="w-full flex flex-col">
            <PageHeader title="Tax Notes & Workflow Estimates" icon={<Lightbulb className="text-yellow-500" />} />
            <div className="p-4 md:p-6 flex-1">
              <div className="bg-yellow-50 dark:bg-yellow-900/10 border border-yellow-200 dark:border-yellow-800 p-6 rounded-2xl flex flex-col gap-4">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl shadow-sm">
                    <div className="text-[10px] font-black uppercase text-slate-400">Taxpayer Classification</div>
                    <div className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-0.5">{wf.classification} ({wf.subClassification.replace(/_/g, ' ')})</div>
                    <div className="text-[10px] text-slate-500 uppercase mt-0.5">EOPT Tier: {wf.sizeTier}</div>
                  </div>
                  <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl shadow-sm">
                    <div className="text-[10px] font-black uppercase text-slate-400">VAT / Business Tax Type</div>
                    <div className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-0.5">{wf.vatLabel}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Form: {wf.businessTaxForm || 'Exempt (None)'}</div>
                  </div>
                  <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl shadow-sm">
                    <div className="text-[10px] font-black uppercase text-slate-400">Income Tax Regime</div>
                    <div className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-0.5">{itr.regime.replace(/_/g, ' ').toUpperCase()}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Forms: {wf.quarterlyItrForm} / {wf.annualItrForm}</div>
                  </div>
                  <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl shadow-sm">
                    <div className="text-[10px] font-black uppercase text-slate-400">Industry & Cost Structure</div>
                    <div className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-0.5 uppercase">{wf.industry} ({wf.category})</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{wf.costSectionLabel}</div>
                  </div>
                </div>
                <div className="flex justify-between items-center bg-white dark:bg-slate-800 p-4 rounded-xl shadow-sm">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    Estimated Income Tax ({itr.regime.replace(/_/g, ' ')} — Net Taxable ₱{itr.netTaxableIncome.toLocaleString(undefined, { minimumFractionDigits: 2 })})
                  </span>
                  <span className="font-extrabold text-lg text-red-600">₱{itr.netIncomeTaxPayable.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center bg-white dark:bg-slate-800 p-4 rounded-xl shadow-sm">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    Estimated Business Tax ({busTax.applicableForm === '2550Q' ? 'Net VAT Payable (2550Q)' : busTax.applicableForm === '2551Q' ? `Percentage Tax (${(busTax.percentageTaxRate * 100).toFixed(0)}% — 2551Q)` : 'Exempt from Business Tax'})
                  </span>
                  <span className="font-extrabold text-lg text-amber-600">₱{busTax.totalBusinessTaxPayable.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center bg-white dark:bg-slate-800 p-4 rounded-xl shadow-sm">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Available Input VAT (Creditable on VAT / Zero-Rated)</span>
                  <span className="font-extrabold text-lg text-blue-600">₱{(wf.isReliefApplicable ? totalIpTax : 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Placeholders for deep accounting features that were blank in the original HTML */}
      {activePage === 'trialbalance' && (
        <div className="w-full flex flex-col">
          <div className="p-4 md:p-6 flex-1">
            {currentClient ? (() => {
              const glClient = glClientTb ?? currentClient;
              const availableYears = getAvailableTrialBalanceYears(glClient);

              const tbStart = tbPreset === 'q1' ? `${trialBalanceYear}-01-01`
                : tbPreset === 'q2' ? `${trialBalanceYear}-04-01`
                : tbPreset === 'q3' ? `${trialBalanceYear}-07-01`
                : tbPreset === 'q4' ? `${trialBalanceYear}-10-01`
                : tbPreset === 'custom' ? (tbCustomStart || `${trialBalanceYear}-01-01`)
                : `${trialBalanceYear}-01-01`;
              const tbEnd = tbPreset === 'q1' ? `${trialBalanceYear}-03-31`
                : tbPreset === 'q2' ? `${trialBalanceYear}-06-30`
                : tbPreset === 'q3' ? `${trialBalanceYear}-09-30`
                : tbPreset === 'q4' ? `${trialBalanceYear}-12-31`
                : tbPreset === 'custom' ? (tbCustomEnd || `${trialBalanceYear}-12-31`)
                : `${trialBalanceYear}-12-31`;

              const tbClean = buildCleanTrialBalance(currentClient, glClient, tbStart, tbEnd);
              const diag = diagnoseTrialBalance(currentClient, glClient, tbClean, tbStart, tbEnd);
              const tbRows = tbClean.rows;
              const coaById = tbClean.coaById;

              const sumOf = (fn: (r: typeof tbRows[number]) => number) => tbRows.reduce((s, r) => s + fn(r), 0);
              const tBeg = sumOf(r => r.beginningBalance);
              const tDr = sumOf(r => r.debit);
              const tCr = sumOf(r => r.credit);
              const tEnd = tBeg + tDr - tCr;

              const qbdTotalDr = sumOf(r => (r.endingBalance > 0 ? r.endingBalance : 0));
              const qbdTotalCr = sumOf(r => (r.endingBalance < 0 ? -r.endingBalance : 0));

              const sumUnadjDr = sumOf(r => r.unadjDr);
              const sumUnadjCr = sumOf(r => r.unadjCr);
              const sumAdjDr = sumOf(r => r.adjDr);
              const sumAdjCr = sumOf(r => r.adjCr);
              const sumFinalDr = sumOf(r => r.finalDr);
              const sumFinalCr = sumOf(r => r.finalCr);

              // Mode-accurate balance check so the table footer and status banner never contradict each other
              const activeDiff = tbMode === 'qbd'
                ? (qbdTotalDr - qbdTotalCr)
                : tbMode === 'working6'
                ? (sumFinalDr - sumFinalCr)
                : (Math.abs(tEnd) >= 0.01 ? tEnd : (tDr - tCr));

              const isModeBalanced = tbMode === 'qbd'
                ? Math.abs(qbdTotalDr - qbdTotalCr) < 0.01
                : tbMode === 'working6'
                ? (Math.abs(sumFinalDr - sumFinalCr) < 0.01 && Math.abs(sumUnadjDr - sumUnadjCr) < 0.01 && Math.abs(sumAdjDr - sumAdjCr) < 0.01)
                : (Math.abs(tDr - tCr) < 0.01 && Math.abs(tEnd) < 0.01);

              const hasIssuesOrWarnings = !isModeBalanced || diag.causes.length > 0;
              const isDiagnosticsExpanded = hasIssuesOrWarnings || showTbDiagnostics;

              const periodSubtitle = tbPreset === 'full_year'
                ? `Trial Balance — Fiscal Year ${trialBalanceYear}`
                : `Trial Balance — ${tbStart} to ${tbEnd}`;
              const qbdAsOfLabel = tbPreset === 'full_year'
                ? `As of December 31, ${trialBalanceYear}`
                : `For the period ${tbStart} to ${tbEnd}`;

              // Build Parent -> Subaccount hierarchy for ALL Trial Balance formats
              const defaultIndustryCoa = getDefaultAccountsForIndustry(
                currentClient.industry,
                currentClient.coaFormat === 'alphanumeric' ? 'alphanumeric' : 'numeric'
              );
              const defaultCoaById = new Map(defaultIndustryCoa.map(a => [String(a.id), a]));
              const lookupAcc = (code: string) => coaById.get(code) || defaultCoaById.get(code);
              const rowByCode = new Map(tbRows.map(r => [r.accountCode, r]));

              const resolveParentCode = (code: string): string | null => {
                const leaf = rowByCode.get(code);
                if (leaf?.isSuspense || leaf?.isSyntheticRetainedEarnings || leaf?.isOrphanGl) return null;
                const ownAcc = coaById.get(code);
                if (ownAcc?.parentId && String(ownAcc.parentId) !== code) {
                  return String(ownAcc.parentId);
                }
                const defAcc = defaultCoaById.get(code);
                if (defAcc?.parentId && String(defAcc.parentId) !== code) {
                  return String(defAcc.parentId);
                }
                if (/^\d{4,8}$/.test(code)) {
                  for (let z = 1; z <= 3; z++) {
                    if (code.endsWith('0'.repeat(z))) continue;
                    const cand = code.slice(0, code.length - z) + '0'.repeat(z);
                    if (cand !== code && lookupAcc(cand)) return cand;
                  }
                }
                return null;
              };

              const visibleLeafRows = tbShowZero
                ? tbRows
                : tbRows.filter(r =>
                    r.isSuspense ||
                    (tbMode === 'qbd'
                      ? Math.abs(r.endingBalance) >= 0.005
                      : (Math.abs(r.beginningBalance) >= 0.005 || Math.abs(r.debit) >= 0.005 || Math.abs(r.credit) >= 0.005 || Math.abs(r.endingBalance) >= 0.005))
                  );

              const activeCoaIds = new Set<string>(visibleLeafRows.map(r => r.accountCode));
              visibleLeafRows.forEach(r => {
                let curCode: string | null = r.accountCode;
                let guard = 0;
                while (curCode && guard++ < 6) {
                  const pid = resolveParentCode(curCode);
                  if (!pid) break;
                  const parentAcc = lookupAcc(pid);
                  if (!parentAcc) break;
                  if (!parentAcc.isHeader) activeCoaIds.add(pid);
                  curCode = pid;
                }
              });

              const childrenMap = new Map<string, string[]>();
              const hasParentInSet = new Set<string>();
              activeCoaIds.forEach(code => {
                let pid = resolveParentCode(code);
                let guard = 0;
                while (pid && !activeCoaIds.has(pid) && guard++ < 4) {
                  pid = resolveParentCode(pid);
                }
                if (pid && activeCoaIds.has(pid) && pid !== code) {
                  const arr = childrenMap.get(pid) || [];
                  arr.push(code);
                  childrenMap.set(pid, arr);
                  hasParentInSet.add(code);
                }
              });
              childrenMap.forEach((arr, k) => {
                arr.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
                childrenMap.set(k, arr);
              });

              const rootCodes = Array.from(activeCoaIds)
                .filter(c => !hasParentInSet.has(c))
                .sort((a, b) => {
                  const ra = rowByCode.get(a);
                  const rb = rowByCode.get(b);
                  if (ra?.isSuspense && !rb?.isSuspense) return -1;
                  if (!ra?.isSuspense && rb?.isSuspense) return 1;
                  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
                });

              type TbRollup = {
                beginningBalance: number;
                debit: number;
                credit: number;
                endingBalance: number;
                unadjBal: number;
                adjDr: number;
                adjCr: number;
              };

              const subtreeRollup = (code: string, depth = 0): TbRollup => {
                if (depth > 6) return { beginningBalance: 0, debit: 0, credit: 0, endingBalance: 0, unadjBal: 0, adjDr: 0, adjCr: 0 };
                const r = rowByCode.get(code);
                const base: TbRollup = {
                  beginningBalance: r?.beginningBalance || 0,
                  debit: r?.debit || 0,
                  credit: r?.credit || 0,
                  endingBalance: r?.endingBalance || 0,
                  unadjBal: (r?.unadjDr || 0) - (r?.unadjCr || 0),
                  adjDr: r?.adjDr || 0,
                  adjCr: r?.adjCr || 0,
                };
                const kids = childrenMap.get(code) || [];
                return kids.reduce((acc, k) => {
                  const sub = subtreeRollup(k, depth + 1);
                  return {
                    beginningBalance: acc.beginningBalance + sub.beginningBalance,
                    debit: acc.debit + sub.debit,
                    credit: acc.credit + sub.credit,
                    endingBalance: acc.endingBalance + sub.endingBalance,
                    unadjBal: acc.unadjBal + sub.unadjBal,
                    adjDr: acc.adjDr + sub.adjDr,
                    adjCr: acc.adjCr + sub.adjCr,
                  };
                }, base);
              };

              interface TbTreeNode {
                code: string;
                displayCode: string;
                title: string;
                depth: number;
                hasChildren: boolean;
                isCollapsed: boolean;
                isSuspense: boolean;
                isHidden: boolean;
                priorNominalRollIn: number;
                own: TbRollup;
                rollup: TbRollup;
              }
              const treeNodes: TbTreeNode[] = [];
              const walkTree = (code: string, depth: number) => {
                if (depth > 6) return;
                const kids = childrenMap.get(code) || [];
                const hasChildren = kids.length > 0;
                const isCollapsed = Boolean(tbCollapsedParents[code]);
                const acc = lookupAcc(code);
                const r = rowByCode.get(code);
                const own: TbRollup = {
                  beginningBalance: r?.beginningBalance || 0,
                  debit: r?.debit || 0,
                  credit: r?.credit || 0,
                  endingBalance: r?.endingBalance || 0,
                  unadjBal: (r?.unadjDr || 0) - (r?.unadjCr || 0),
                  adjDr: r?.adjDr || 0,
                  adjCr: r?.adjCr || 0,
                };
                const rollup = subtreeRollup(code);
                treeNodes.push({
                  code,
                  displayCode: r?.displayCode || code,
                  title: acc?.name || r?.accountTitle || code,
                  depth,
                  hasChildren,
                  isCollapsed,
                  isSuspense: Boolean(r?.isSuspense),
                  isHidden: Boolean(r?.isHidden),
                  priorNominalRollIn: r?.priorNominalRollIn || 0,
                  own,
                  rollup,
                });
                if (hasChildren && !isCollapsed) {
                  kids.forEach(k => walkTree(k, depth + 1));
                }
              };
              rootCodes.forEach(c => walkTree(c, 0));

              const allParentCodes = Array.from(childrenMap.keys());
              const allCollapsed = allParentCodes.length > 0 && allParentCodes.every(k => tbCollapsedParents[k]);
              const toggleAllParents = () => {
                if (allCollapsed) {
                  setTbCollapsedParents({});
                } else {
                  const next: Record<string, boolean> = {};
                  allParentCodes.forEach(k => { next[k] = true; });
                  setTbCollapsedParents(next);
                }
              };

              const handleTbFixAction = (action: TbFixActionTarget) => {
                if (action.drilldownAccountId) {
                  setTbDrilldown({
                    accountId: action.drilldownAccountId,
                    accountName: action.drilldownAccountName || action.drilldownAccountId,
                    year: trialBalanceYear,
                    mode: 'asof',
                  });
                  return;
                }
                if (action.historyTab) {
                  setHistoryTab(action.historyTab);
                }
                navigateToPage(action.page);
              };

              const renderTreeAccountCell = (n: TbTreeNode, extraCls = '') => (
                <td className={`px-3 py-2 ${extraCls}`} style={{ paddingLeft: `${12 + n.depth * 20}px` }}>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {n.hasChildren ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setTbCollapsedParents(prev => ({ ...prev, [n.code]: !prev[n.code] }));
                        }}
                        className="no-print inline-flex items-center justify-center w-5 h-5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold shrink-0"
                        aria-label={n.isCollapsed ? `Expand ${n.title}` : `Collapse ${n.title}`}
                      >
                        {n.isCollapsed ? '▸' : '▾'}
                      </button>
                    ) : n.isSuspense ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    ) : (
                      <span className="inline-block w-5 shrink-0" />
                    )}
                    <span className="group-hover:text-cyan-700 dark:group-hover:text-cyan-300 group-hover:underline underline-offset-2">
                      {n.displayCode} · {n.title}
                    </span>
                    {n.isSuspense && (
                      <span className="no-print text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                        Needs Account Title
                      </span>
                    )}
                    {n.isHidden && (
                      <span className="no-print text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                        Hidden COA
                      </span>
                    )}
                    {Math.abs(n.priorNominalRollIn) >= 0.01 && (
                      <span
                        className="no-print text-[10px] font-medium px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300"
                        title="Includes cumulative prior-period Revenue minus Expenses closed into Retained Earnings"
                      >
                        incl. prior-period P&amp;L
                      </span>
                    )}
                  </div>
                </td>
              );

              const handleNodeRowClick = (n: TbTreeNode, drillMode: 'asof' | 'ytd') => {
                if (n.hasChildren && Math.abs(n.own.endingBalance) < 0.005 && Math.abs(n.own.debit) < 0.005 && Math.abs(n.own.credit) < 0.005) {
                  setTbCollapsedParents(prev => ({ ...prev, [n.code]: !prev[n.code] }));
                } else {
                  setTbDrilldown({ accountId: n.code, accountName: n.title, year: trialBalanceYear, mode: drillMode });
                }
              };

              const sanitizeCsvCell = (value: unknown): string => {
                const s = String(value ?? '');
                return /^[=+\-@\t\r]/.test(s.trimStart()) ? `'${s}` : s;
              };

              const handleExportTbCsv = () => {
                if (!canExportData) {
                  showToast('You do not have permission to export Trial Balance data.', 'error');
                  return;
                }
                if (!canPaidExport) {
                  showToast('Trial Balance CSV export requires an active paid plan. Upgrade in Plan & Billing.', 'info');
                  navigateToPage('plan-billing');
                  return;
                }
                const legal = sanitizeCsvCell(getClientLegalDisplayName(currentClient));
                if (tbMode === 'qbd') {
                  generateCSV(`trial-balance-${tbEnd}.csv`, [
                    [legal], ['Trial Balance'], [qbdAsOfLabel], ['Accrual Basis'], [],
                    ['Account', 'Debit', 'Credit'],
                    ...treeNodes.map(n => {
                      const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                      const indent = '  '.repeat(n.depth);
                      return [
                        sanitizeCsvCell(`${indent}${n.displayCode} · ${n.title}`),
                        vals.endingBalance > 0.004 ? vals.endingBalance.toFixed(2) : '',
                        vals.endingBalance < -0.004 ? Math.abs(vals.endingBalance).toFixed(2) : '',
                      ];
                    }),
                    ['TOTAL', qbdTotalDr.toFixed(2), qbdTotalCr.toFixed(2)],
                  ]);
                } else if (tbMode === 'working6') {
                  generateCSV(`working-trial-balance-${tbStart}-to-${tbEnd}.csv`, [
                    [legal], [periodSubtitle + ' (6-Column Working TB)'], [],
                    ['Account', 'Unadjusted Dr', 'Unadjusted Cr', 'Adjustments Dr', 'Adjustments Cr', 'Adjusted Dr', 'Adjusted Cr'],
                    ...treeNodes.map(n => {
                      const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                      const indent = '  '.repeat(n.depth);
                      return [
                        sanitizeCsvCell(`${indent}${n.displayCode} · ${n.title}`),
                        vals.unadjBal > 0.004 ? vals.unadjBal.toFixed(2) : '',
                        vals.unadjBal < -0.004 ? Math.abs(vals.unadjBal).toFixed(2) : '',
                        vals.adjDr ? vals.adjDr.toFixed(2) : '',
                        vals.adjCr ? vals.adjCr.toFixed(2) : '',
                        vals.endingBalance > 0.004 ? vals.endingBalance.toFixed(2) : '',
                        vals.endingBalance < -0.004 ? Math.abs(vals.endingBalance).toFixed(2) : '',
                      ];
                    }),
                    ['TOTAL', sumUnadjDr.toFixed(2), sumUnadjCr.toFixed(2), sumAdjDr.toFixed(2), sumAdjCr.toFixed(2), sumFinalDr.toFixed(2), sumFinalCr.toFixed(2)],
                  ]);
                } else {
                  generateCSV(`trial-balance-activity-${tbStart}-to-${tbEnd}.csv`, [
                    [legal], [periodSubtitle], [],
                    ['Account', 'Beginning Balance', 'Debit', 'Credit', 'Ending Balance'],
                    ...treeNodes.map(n => {
                      const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                      const indent = '  '.repeat(n.depth);
                      return [
                        sanitizeCsvCell(`${indent}${n.displayCode} · ${n.title}`),
                        vals.beginningBalance ? vals.beginningBalance.toFixed(2) : '',
                        vals.debit ? vals.debit.toFixed(2) : '',
                        vals.credit ? vals.credit.toFixed(2) : '',
                        vals.endingBalance ? vals.endingBalance.toFixed(2) : '',
                      ];
                    }),
                    ['TOTAL', tBeg.toFixed(2), tDr.toFixed(2), tCr.toFixed(2), tEnd.toFixed(2)],
                  ]);
                }
              };

              return (
                <div className="max-w-5xl mx-auto">
                  {/* Toolbar */}
                  <div className="no-print flex flex-wrap items-center justify-between gap-2 mb-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                    <div className="flex flex-wrap items-center gap-2">
                      {tbPreset !== 'custom' && (
                        <select
                          aria-label="Trial Balance Year"
                          value={trialBalanceYear}
                          onChange={e => {
                            const yr = Number(e.target.value);
                            setTrialBalanceYear(yr);
                            setTbCustomStart(`${yr}-01-01`);
                            setTbCustomEnd(`${yr}-12-31`);
                          }}
                          className="px-2.5 py-1.5 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100"
                        >
                          {availableYears.map(yr => (
                            <option key={yr} value={yr}>FY {yr}</option>
                          ))}
                        </select>
                      )}
                      <select
                        value={tbPreset}
                        onChange={e => setTbPreset(e.target.value as any)}
                        className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="full_year">Full Year {trialBalanceYear}</option>
                        <option value="q1">Q1 (Jan – Mar {trialBalanceYear})</option>
                        <option value="q2">Q2 (Apr – Jun {trialBalanceYear})</option>
                        <option value="q3">Q3 (Jul – Sep {trialBalanceYear})</option>
                        <option value="q4">Q4 (Oct – Dec {trialBalanceYear})</option>
                        <option value="custom">Custom Date Range</option>
                      </select>
                      {tbPreset === 'custom' && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <input type="date" value={tbCustomStart} onChange={e => setTbCustomStart(e.target.value)} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
                          <span className="text-slate-400">to</span>
                          <input type="date" value={tbCustomEnd} onChange={e => setTbCustomEnd(e.target.value)} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
                        </div>
                      )}
                      <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-white dark:bg-slate-900">
                        <button type="button" onClick={() => setTbMode('qbd')} className={`px-2.5 py-1 text-xs font-bold rounded-md ${tbMode === 'qbd' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-500'}`}>Default</button>
                        <button type="button" onClick={() => setTbMode('standard')} className={`px-2.5 py-1 text-xs font-bold rounded-md ${tbMode === 'standard' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-500'}`}>5-Col Activity</button>
                        <button type="button" onClick={() => setTbMode('working6')} className={`px-2.5 py-1 text-xs font-bold rounded-md ${tbMode === 'working6' ? 'bg-blue-600 text-white' : 'text-slate-500'}`}>6-Col Working TB</button>
                      </div>
                      {allParentCodes.length > 0 && (
                        <button type="button" onClick={toggleAllParents} className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100">
                          {allCollapsed ? 'Expand Subaccounts' : 'Collapse Subaccounts'}
                        </button>
                      )}
                      <button type="button" onClick={() => setTbShowZero(v => !v)} className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border ${tbShowZero ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'}`}>
                        Show Zero
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={handleExportTbCsv} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">
                        Export CSV
                      </button>
                      <button type="button" onClick={() => printReportPage('Trial Balance', { orientation: tbMode === 'working6' ? 'landscape' : 'portrait', subtitle: tbMode === 'qbd' ? qbdAsOfLabel : periodSubtitle })} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:opacity-90">
                        Print
                      </button>
                    </div>
                  </div>

                  {/* User-Facing Trial Balance Health & Root-Cause Finder */}
                  <div className="no-print mb-5">
                    {!hasIssuesOrWarnings ? (
                      <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25 px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-semibold">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span>
                              Trial Balance is Balanced — Total Debits (<span className="font-mono tabular-nums">₱{formatAccountAmount(qbdTotalDr)}</span>) equal Total Credits (<span className="font-mono tabular-nums">₱{formatAccountAmount(qbdTotalCr)}</span>) with zero unmapped accounts.
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowTbDiagnostics(v => !v)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold border border-emerald-300 dark:border-emerald-700 bg-white/80 dark:bg-slate-900/70 text-emerald-800 dark:text-emerald-200 hover:bg-white dark:hover:bg-slate-900"
                          >
                            <Search className="w-3.5 h-3.5" />
                            {showTbDiagnostics ? 'Hide Balance Check' : 'View Balance Check'}
                          </button>
                        </div>

                        {showTbDiagnostics && (
                          <div className="mt-3 pt-3 border-t border-emerald-200/80 dark:border-emerald-800/60 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">Opening &amp; Roll-Forward Net</div>
                              <div className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                {Math.abs(diag.beginningNet) < 0.01 ? '₱0.00 ✓' : `₱${formatAccountAmount(diag.beginningNet)}`}
                              </div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">Period Postings (Dr − Cr)</div>
                              <div className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                {Math.abs(diag.periodDiff) < 0.01 ? '₱0.00 ✓' : `₱${formatAccountAmount(diag.periodDiff)}`}
                              </div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">Adjusting JVs (Dr − Cr)</div>
                              <div className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                {Math.abs(diag.adjDiff) < 0.01 ? '₱0.00 ✓' : `₱${formatAccountAmount(diag.adjDiff)}`}
                              </div>
                            </div>
                            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                              <div className="text-[11px] text-slate-500">Unmapped / Suspense</div>
                              <div className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                0 items ✓
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        className={`rounded-xl border p-4 ${
                          !isModeBalanced
                            ? 'border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/25'
                            : 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle
                              className={`w-5 h-5 mt-0.5 shrink-0 ${
                                !isModeBalanced ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'
                              }`}
                            />
                            <div>
                              <h3
                                className={`text-sm font-bold ${
                                  !isModeBalanced ? 'text-rose-900 dark:text-rose-100' : 'text-amber-900 dark:text-amber-100'
                                }`}
                              >
                                {!isModeBalanced
                                  ? `Trial Balance is Out of Balance by ₱${formatAccountAmount(Math.abs(activeDiff))} (${activeDiff > 0 ? 'Debits exceed Credits' : 'Credits exceed Debits'})`
                                  : `Trial Balance Totals Match, but ${diag.causes.length} Account Mapping / Breakdown Issue${diag.causes.length === 1 ? ' Needs' : 's Need'} Review`}
                              </h3>
                              <p
                                className={`text-xs mt-0.5 ${
                                  !isModeBalanced ? 'text-rose-800/90 dark:text-rose-200/90' : 'text-amber-800/90 dark:text-amber-200/90'
                                }`}
                              >
                                We scanned your Chart of Accounts Opening Balances, Expense &amp; Income History, Journals, Journal Vouchers, and General Ledger entries to pinpoint the exact cause{diag.causes.length === 1 ? '' : 's'} below.
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* 4-Layer Balance Equation Summary */}
                        <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500">Opening Balances Δ</div>
                            <div className={`font-mono tabular-nums font-bold mt-0.5 ${Math.abs(diag.beginningNet) >= 0.01 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                              {Math.abs(diag.beginningNet) < 0.01
                                ? 'Balanced (₱0.00)'
                                : `${diag.beginningNet > 0 ? 'Dr +' : 'Cr +'}₱${formatAccountAmount(Math.abs(diag.beginningNet))}`}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500">Period Postings Δ</div>
                            <div className={`font-mono tabular-nums font-bold mt-0.5 ${Math.abs(diag.periodDiff) >= 0.01 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                              {Math.abs(diag.periodDiff) < 0.01
                                ? 'Balanced (₱0.00)'
                                : `${diag.periodDiff > 0 ? 'Dr +' : 'Cr +'}₱${formatAccountAmount(Math.abs(diag.periodDiff))}`}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500">Adjusting JVs Δ</div>
                            <div className={`font-mono tabular-nums font-bold mt-0.5 ${Math.abs(diag.adjDiff) >= 0.01 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                              {Math.abs(diag.adjDiff) < 0.01
                                ? 'Balanced (₱0.00)'
                                : `${diag.adjDiff > 0 ? 'Dr +' : 'Cr +'}₱${formatAccountAmount(Math.abs(diag.adjDiff))}`}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                            <div className="text-[11px] text-slate-500">Unmapped / Suspense</div>
                            <div className={`font-mono tabular-nums font-bold mt-0.5 ${diag.suspenseEntryCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                              {diag.suspenseEntryCount === 0
                                ? '0 items'
                                : `${diag.suspenseEntryCount} item${diag.suspenseEntryCount === 1 ? '' : 's'}`}
                            </div>
                          </div>
                        </div>

                        {/* Root Cause Cards */}
                        {isDiagnosticsExpanded && diag.causes.length > 0 && (
                          <div className="mt-3 space-y-3">
                            {diag.causes.map((cause, idx) => {
                              const isCauseOpen = expandedTbCauses[cause.id] ?? (idx === 0 || cause.severity === 'error');
                              return (
                                <div
                                  key={cause.id}
                                  className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden"
                                >
                                  <div className="p-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                                    <div className="space-y-1 flex-1">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span
                                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                            cause.severity === 'error'
                                              ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                              : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                          }`}
                                        >
                                          {cause.severity === 'error' ? 'Root Cause of Imbalance' : 'Needs Mapping / Review'}
                                        </span>
                                        {Math.abs(cause.variance) >= 0.01 && (
                                          <span className="text-xs font-mono tabular-nums font-bold text-rose-700 dark:text-rose-300">
                                            Variance: {cause.variance > 0 ? 'Dr +' : 'Cr +'}₱{formatAccountAmount(Math.abs(cause.variance))}
                                          </span>
                                        )}
                                      </div>
                                      <div className="font-bold text-sm text-slate-900 dark:text-white">{cause.title}</div>
                                      <p className="text-xs text-slate-600 dark:text-slate-300">{cause.summary}</p>
                                      <p className="text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5 rounded-lg border border-slate-200/70 dark:border-slate-700/70">
                                        <strong>How to fix:</strong> {cause.howToFix}
                                      </p>
                                    </div>

                                    <div className="flex flex-wrap sm:flex-col items-stretch sm:items-end gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => handleTbFixAction(cause.primaryAction)}
                                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500 text-white text-xs font-bold"
                                      >
                                        <span>{cause.primaryAction.label}</span>
                                        <ArrowRight className="w-3.5 h-3.5" />
                                      </button>
                                      {cause.secondaryAction && (
                                        <button
                                          type="button"
                                          onClick={() => handleTbFixAction(cause.secondaryAction!)}
                                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold"
                                        >
                                          {cause.secondaryAction.label}
                                        </button>
                                      )}
                                      {cause.items.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => setExpandedTbCauses(prev => ({ ...prev, [cause.id]: !isCauseOpen }))}
                                          className="inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                        >
                                          <span>{isCauseOpen ? 'Hide' : 'Show'} {cause.items.length} item{cause.items.length === 1 ? '' : 's'}</span>
                                          {isCauseOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {isCauseOpen && cause.items.length > 0 && (
                                    <div className="border-t border-slate-200 dark:border-slate-800 overflow-x-auto max-h-64 overflow-y-auto">
                                      <table className="w-full text-xs">
                                        <thead className="bg-slate-50 dark:bg-slate-800/80 text-[11px] uppercase text-slate-500 sticky top-0">
                                          <tr>
                                            <th className="px-3 py-1.5 text-left">Ref / Code</th>
                                            <th className="px-3 py-1.5 text-left">Account / Transaction Detail</th>
                                            <th className="px-3 py-1.5 text-right">Debit</th>
                                            <th className="px-3 py-1.5 text-right">Credit</th>
                                            <th className="px-3 py-1.5 text-right">Action</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                          {cause.items.map(item => (
                                            <tr key={item.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                                              <td className="px-3 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                                {item.date ? <span className="text-slate-400 mr-1.5">{item.date}</span> : null}
                                                <span className="font-semibold">{item.codeOrRef}</span>
                                              </td>
                                              <td className="px-3 py-1.5">
                                                <div className="font-medium text-slate-800 dark:text-slate-100">{item.title}</div>
                                                {item.subtitle && (
                                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md">{item.subtitle}</div>
                                                )}
                                              </td>
                                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                                {item.debit > 0.004 ? formatAccountAmount(item.debit) : '—'}
                                              </td>
                                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                                                {item.credit > 0.004 ? formatAccountAmount(item.credit) : '—'}
                                              </td>
                                              <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                                {item.action && (
                                                  <button
                                                    type="button"
                                                    onClick={() => handleTbFixAction(item.action!)}
                                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/50 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-100 dark:hover:bg-cyan-900/60 font-semibold text-[11px]"
                                                  >
                                                    <span>{item.action.label}</span>
                                                    <ArrowRight className="w-3 h-3" />
                                                  </button>
                                                )}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Report Title Header */}
                  {tbMode === 'qbd' ? (
                    <div className="mb-6">
                      <div className="text-[11px] text-slate-400 font-medium mb-1">Accrual Basis</div>
                      <div className="text-center">
                        <h2 className="font-bold text-lg uppercase">{getClientLegalDisplayName(currentClient)}</h2>
                        <div className="font-semibold text-sm uppercase tracking-wide mt-0.5">Trial Balance</div>
                        <p className="text-xs text-slate-500 mt-0.5">{qbdAsOfLabel}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center mb-6">
                      <h2 className="font-bold text-lg uppercase">{getClientLegalDisplayName(currentClient)}</h2>
                      <p className="text-sm text-slate-500">{periodSubtitle}{tbMode === 'working6' ? ' (6-Column Working Trial Balance)' : ''}</p>
                    </div>
                  )}

                  {/* Trial Balance Table */}
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                    {tbMode === 'qbd' ? (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-slate-800/60 border-b-2 border-slate-300 dark:border-slate-600 font-bold text-xs uppercase text-slate-600 dark:text-slate-300">
                            <th className="px-4 py-2.5 text-left">Account</th>
                            <th className="px-4 py-2.5 text-right w-36">Debit</th>
                            <th className="px-4 py-2.5 text-right w-36">Credit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {treeNodes.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="px-4 py-8 text-center text-slate-400 text-sm">
                                No non-zero account balances for this period. Click &ldquo;Show Zero&rdquo; above to view all Chart of Accounts entries.
                              </td>
                            </tr>
                          ) : (
                            treeNodes.map(n => {
                              const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                              const dr = vals.endingBalance > 0.004 ? vals.endingBalance : 0;
                              const cr = vals.endingBalance < -0.004 ? -vals.endingBalance : 0;
                              return (
                                <tr
                                  key={n.code}
                                  onClick={() => handleNodeRowClick(n, 'asof')}
                                  title={n.hasChildren ? 'Click arrow to expand/collapse subaccounts' : 'Click to inspect General Ledger transactions'}
                                  className={`border-t border-slate-100 dark:border-slate-800 cursor-pointer transition-colors group ${
                                    n.isSuspense
                                      ? 'bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-950/50 font-semibold text-amber-950 dark:text-amber-100'
                                      : n.hasChildren
                                      ? 'font-semibold bg-slate-50/40 dark:bg-slate-800/20 hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                      : 'hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                  }`}
                                >
                                  {renderTreeAccountCell(n)}
                                  <td className="px-4 py-2 text-right font-mono tabular-nums">{dr ? formatAccountAmount(dr) : ''}</td>
                                  <td className="px-4 py-2 text-right font-mono tabular-nums">{cr ? formatAccountAmount(cr) : ''}</td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2 border-slate-800 dark:border-slate-200 border-b-4 border-double">
                            <td className="px-4 py-3 uppercase">TOTAL</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(qbdTotalDr)}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(qbdTotalCr)}</td>
                          </tr>
                          {Math.abs(qbdTotalDr - qbdTotalCr) >= 0.01 && (
                            <tr className="bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold text-xs border-t border-rose-200 dark:border-rose-800">
                              <td className="px-4 py-2.5 uppercase">
                                Out of Balance Variance ({qbdTotalDr > qbdTotalCr ? 'Debits exceed Credits' : 'Credits exceed Debits'})
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                {qbdTotalDr > qbdTotalCr ? formatAccountAmount(qbdTotalDr - qbdTotalCr) : ''}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                                {qbdTotalCr > qbdTotalDr ? formatAccountAmount(qbdTotalCr - qbdTotalDr) : ''}
                              </td>
                            </tr>
                          )}
                        </tfoot>
                      </table>
                    ) : tbMode === 'standard' ? (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold">
                            <th className="px-4 py-3 text-left">Account</th>
                            <th className="px-4 py-3 text-right">Beginning Balance</th>
                            <th className="px-4 py-3 text-right">Debit</th>
                            <th className="px-4 py-3 text-right">Credit</th>
                            <th className="px-4 py-3 text-right">Ending Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {treeNodes.map(n => {
                            const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                            return (
                              <tr
                                key={n.code}
                                onClick={() => handleNodeRowClick(n, 'ytd')}
                                title={n.hasChildren ? 'Click arrow to expand/collapse subaccounts' : 'Click to inspect General Ledger transactions'}
                                className={`border-t border-slate-100 dark:border-slate-800 cursor-pointer transition-colors group ${
                                  n.isSuspense
                                    ? 'bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-950/50 font-semibold text-amber-950 dark:text-amber-100'
                                    : n.hasChildren
                                    ? 'font-semibold bg-slate-50/40 dark:bg-slate-800/20 hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                    : 'hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                }`}
                              >
                                {renderTreeAccountCell(n)}
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{vals.beginningBalance ? formatAccountAmount(vals.beginningBalance) : ''}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{vals.debit ? formatAccountAmount(vals.debit) : ''}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{vals.credit ? formatAccountAmount(vals.credit) : ''}</td>
                                <td className="px-4 py-2 text-right font-mono tabular-nums">{vals.endingBalance ? formatAccountAmount(vals.endingBalance) : ''}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2">
                            <td className="px-4 py-3">TOTAL</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(tBeg)}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(tDr)}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(tCr)}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatAccountAmount(tEnd)}</td>
                          </tr>
                          {!isModeBalanced && (
                            <tr className="bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold text-xs border-t border-rose-200 dark:border-rose-800">
                              <td className="px-4 py-2.5 uppercase">Out of Balance Variance (Dr − Cr)</td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Math.abs(tBeg) >= 0.01 ? formatAccountAmount(tBeg) : '0.00'}</td>
                              <td colSpan={2} className="px-4 py-2.5 text-center font-mono tabular-nums">
                                Period Δ: {formatAccountAmount(tDr - tCr)}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatAccountAmount(tEnd)}</td>
                            </tr>
                          )}
                        </tfoot>
                      </table>
                    ) : (
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-100 dark:bg-slate-800/80 font-bold text-[11px] uppercase text-slate-500">
                            <th rowSpan={2} className="px-3 py-2 text-left border-r border-slate-200 dark:border-slate-700">Account</th>
                            <th colSpan={2} className="px-3 py-1.5 text-center border-r border-slate-200 dark:border-slate-700">Unadjusted TB</th>
                            <th colSpan={2} className="px-3 py-1.5 text-center border-r border-slate-200 dark:border-slate-700">Adjustments (JVs)</th>
                            <th colSpan={2} className="px-3 py-1.5 text-center">Adjusted TB</th>
                          </tr>
                          <tr className="bg-slate-50 dark:bg-slate-800/60 font-bold">
                            <th className="px-3 py-2 text-right">Debit</th>
                            <th className="px-3 py-2 text-right border-r border-slate-200 dark:border-slate-700">Credit</th>
                            <th className="px-3 py-2 text-right">Debit</th>
                            <th className="px-3 py-2 text-right border-r border-slate-200 dark:border-slate-700">Credit</th>
                            <th className="px-3 py-2 text-right">Debit</th>
                            <th className="px-3 py-2 text-right">Credit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {treeNodes.map(n => {
                            const vals = n.hasChildren ? (n.isCollapsed ? n.rollup : n.own) : n.own;
                            const uDr = vals.unadjBal > 0.004 ? vals.unadjBal : 0;
                            const uCr = vals.unadjBal < -0.004 ? -vals.unadjBal : 0;
                            const fDr = vals.endingBalance > 0.004 ? vals.endingBalance : 0;
                            const fCr = vals.endingBalance < -0.004 ? -vals.endingBalance : 0;
                            return (
                              <tr
                                key={n.code}
                                onClick={() => handleNodeRowClick(n, 'ytd')}
                                title={n.hasChildren ? 'Click arrow to expand/collapse subaccounts' : 'Click to inspect General Ledger transactions'}
                                className={`border-t border-slate-100 dark:border-slate-800 cursor-pointer transition-colors group ${
                                  n.isSuspense
                                    ? 'bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-950/50 font-semibold text-amber-950 dark:text-amber-100'
                                    : n.hasChildren
                                    ? 'font-semibold bg-slate-50/40 dark:bg-slate-800/20 hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                    : 'hover:bg-cyan-50/60 dark:hover:bg-cyan-950/20'
                                }`}
                              >
                                {renderTreeAccountCell(n, 'border-r border-slate-100 dark:border-slate-800')}
                                <td className="px-3 py-2 text-right font-mono tabular-nums">{uDr ? formatAccountAmount(uDr) : ''}</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums border-r border-slate-100 dark:border-slate-800">{uCr ? formatAccountAmount(uCr) : ''}</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">{vals.adjDr ? formatAccountAmount(vals.adjDr) : ''}</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400 border-r border-slate-100 dark:border-slate-800">{vals.adjCr ? formatAccountAmount(vals.adjCr) : ''}</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold">{fDr ? formatAccountAmount(fDr) : ''}</td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold">{fCr ? formatAccountAmount(fCr) : ''}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2">
                            <td className="px-3 py-2.5 border-r border-slate-200 dark:border-slate-700">TOTAL</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatAccountAmount(sumUnadjDr)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700">{formatAccountAmount(sumUnadjCr)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400">{formatAccountAmount(sumAdjDr)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-600 dark:text-blue-400 border-r border-slate-200 dark:border-slate-700">{formatAccountAmount(sumAdjCr)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatAccountAmount(sumFinalDr)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatAccountAmount(sumFinalCr)}</td>
                          </tr>
                          {!isModeBalanced && (
                            <tr className="bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold border-t border-rose-200 dark:border-rose-800">
                              <td className="px-3 py-2 border-r border-rose-200 dark:border-rose-800 uppercase">Variance (Dr − Cr)</td>
                              <td colSpan={2} className="px-3 py-2 text-center font-mono tabular-nums border-r border-rose-200 dark:border-rose-800">
                                {formatAccountAmount(sumUnadjDr - sumUnadjCr)}
                              </td>
                              <td colSpan={2} className="px-3 py-2 text-center font-mono tabular-nums border-r border-rose-200 dark:border-rose-800">
                                {formatAccountAmount(sumAdjDr - sumAdjCr)}
                              </td>
                              <td colSpan={2} className="px-3 py-2 text-center font-mono tabular-nums">
                                {formatAccountAmount(sumFinalDr - sumFinalCr)}
                              </td>
                            </tr>
                          )}
                        </tfoot>
                      </table>
                    )}
                  </div>

                  <AccountDrilldownModal client={glClient} target={tbDrilldown} onClose={() => setTbDrilldown(null)} />

                  {/* Mode-Consistent Bottom Balance Banner */}
                  <div
                    className={`mt-4 p-3 rounded-xl text-center font-bold text-sm border ${
                      isModeBalanced && diag.suspenseEntryCount === 0
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : isModeBalanced && diag.suspenseEntryCount > 0
                        ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                        : 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                    }`}
                  >
                    {isModeBalanced && diag.suspenseEntryCount === 0
                      ? 'BALANCED'
                      : isModeBalanced && diag.suspenseEntryCount > 0
                      ? `BALANCED WITH ${diag.suspenseEntryCount} UNMAPPED SUSPENSE ITEM${diag.suspenseEntryCount === 1 ? '' : 'S'} — Assign Account Titles above`
                      : `OUT OF BALANCE — Difference: ₱${formatAccountAmount(Math.abs(activeDiff))} (${activeDiff > 0 ? 'Debits exceed Credits' : 'Credits exceed Debits'})`}
                  </div>
                </div>
              );
            })() : (
              <p className="text-center p-8 text-slate-500">Select a client to view the trial balance.</p>
            )}
          </div>
        </div>
      )}

      {activePage === 'sales-journal' && (
        <div className="w-full flex flex-col">
          <PageHeader title="Sales Journal" icon={<Receipt className="text-emerald-500" />} />
          <div className="p-4 md:p-6 flex-1">
         <div className="p-2">
            <p className="text-sm text-slate-500 mb-4">Income entries posted here automatically when Payment Type is Credit Card or On Account (recorded in Cash Receipts Journal instead).</p>

            {creditSalesEntries.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400">
                <Receipt className="w-10 h-10 mx-auto mb-3 opacity-20" />
                <p className="font-medium">No Credit Card / On Account income entries yet.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Invoice #</th>
                      <th>Customer</th>
                      <th>Payment Type</th>
                      <th>VAT Class</th>
                      <th className="text-right">Net of VAT</th>
                      <th className="text-right">VAT</th>
                      <th className="text-right">Gross Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {creditSalesEntries.map(s => (
                      <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors">
                        <td>{s.date}</td>
                        <td>{s.ref || '—'}</td>
                        <td className="font-medium">{s.buyerName}</td>
                        <td>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-xs font-medium">{s.paymentType}</span>
                        </td>
                        <td>
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-50 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400 font-semibold uppercase">{s.vatType || '—'}</span>
                        </td>
                        <td className="text-right font-mono">₱{(s.netOfVat ?? s.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                        <td className="text-right font-mono text-blue-600 dark:text-blue-400">₱{(s.outputTax ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                        <td className="text-right font-bold">₱{s.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="mt-6 bg-emerald-50 dark:bg-emerald-900/20 p-4 rounded-xl border border-emerald-100 dark:border-emerald-800 flex justify-between items-center">
               <span className="font-bold text-emerald-700 dark:text-emerald-400">Total Sales Journal (Credit Card / On Account)</span>
               <span className="text-xl font-extrabold text-emerald-600 dark:text-emerald-400">₱{creditSalesTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
            </div>
         </div>
      </div>
        </div>
      )}
      <Modal
        open={Boolean(pendingIndustrySwitch)}
        onClose={() => setPendingIndustrySwitch(null)}
        title="Switch Financial Statement Format?"
        size="sm"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                if (!pendingIndustrySwitch) return;
                const { target, industry } = pendingIndustrySwitch;
                if (target === 'client') {
                  setEditingClient(current => current ? { ...current, industry } : current);
                } else {
                  setEditingBusiness(current => current ? { ...current, industry } : current);
                }
                setPendingIndustrySwitch(null);
              }}
              className="px-4 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Keep Customized Format(s)
            </button>
            <button
              type="button"
              onClick={() => {
                if (!pendingIndustrySwitch) return;
                const { target, industry } = pendingIndustrySwitch;
                if (target === 'client') {
                  setEditingClient(current => {
                    if (!current) return current;
                    const next = { ...current, industry };
                    next.plData = buildSeededPlData(next, { existing: current.plData, forceReset: true });
                    next.bsData = buildSeededBsData(next, { existing: current.bsData, forceReset: true });
                    return next;
                  });
                } else {
                  setEditingBusiness(current => current ? { ...current, industry } : current);
                  setPendingBusinessFsReset(industry);
                }
                setPendingIndustrySwitch(null);
              }}
              className="px-4 py-2 text-xs font-bold rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white"
            >
              Reset to Industry Default
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {pendingIndustrySwitch
            ? `Switch this entity's financial statement format(s) to the ${INDUSTRY_FORMAT_LABELS[pendingIndustrySwitch.industry]} default, or keep your customized Income Statement / Balance Sheet layout(s)?`
            : ''}
        </p>
      </Modal>
    </>
  );
}

