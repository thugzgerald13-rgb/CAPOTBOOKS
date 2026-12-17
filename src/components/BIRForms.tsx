import React, { useState, useMemo, useEffect, useRef } from 'react';
import { PageHeader } from './ui/PageHeader';
import { useAccounting } from '../context/AccountingContext';
import { useAuth } from '../context/AuthContext';
import { useEntitlements, hasPaidOnlyFeature } from '../lib/subscription';
import { usePermission } from '../lib/teamPermissions';
import { useGranularPermissions } from '../lib/useGranularPermissions';
import { 
  FileText, Printer, Sparkles, CheckCircle2, FileDown, ExternalLink, Monitor, Lock
} from 'lucide-react';
import { TaxDeadline, Client, BusinessProfile } from '../types';
import { adjustDeadlineForWeekend } from '../lib/complianceUtils';
import { generateWorkflowDeadlines } from '../lib/taxEngine';
import { supabase } from '../lib/supabase';
import { downloadBirFormPdf, validateBirForm } from '../lib/birFormPdf';
import { parseIsoDateParts, lastDayOfMonthUtc } from '../lib/accountingBalances';
import {
  downloadBir2307Pdf,
  printBir2307Html,
  downloadBir2316Pdf,
  printBir2316Html,
  buildProfileAddress,
} from '../lib/birCertificatePdf';
import { EBIR_FORMS, getApplicableEBirForms, computeEBirFormValues, downloadEBirFormXml, printEBirForm } from '../lib/eBirForms';
import { useNavigate } from 'react-router-dom';
import { OfflineEBirFormViewer } from './OfflineEBirFormViewer';
import {
  printBirRegistrationPackHtml,
  downloadBirRegistrationPackHtml,
  printAuditTrailReportHtml,
} from '../lib/birRegistrationPack';
import { fetchAuditLog, loadAuditLog } from '../lib/accessControl';
import packageJson from '../../package.json';
import type { PeriodLedgerInput, RecreatedFormDraftState, ComputedRecreatedTotals } from '../lib/offlineEBirFormCatalog';

// Standard & workflow-aware BIR filing deadlines generator for Philippines
export function generateStandardDeadlines(
  year: number,
  client?: Partial<Client & BusinessProfile> | null
): TaxDeadline[] {
  if (
    client &&
    (client.vatRegistrationType ||
      client.taxpayerClassification ||
      client.taxpayerSubClassification ||
      client.incomeTaxRegime)
  ) {
    return generateWorkflowDeadlines(year, client).map(d => ({
      ...d,
      dueDate: adjustDeadlineForWeekend(d.dueDate),
    }));
  }
  const deadlines: TaxDeadline[] = [];

  // 1. Form 2550Q (Quarterly Value-Added Tax)
  deadlines.push({
    id: `2550Q-${year}-Q1`,
    formType: '2550Q',
    title: 'BIR Form 2550Q (VAT)',
    period: `Q1 ${year}`,
    dueDate: `${year}-04-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2550Q-${year}-Q2`,
    formType: '2550Q',
    title: 'BIR Form 2550Q (VAT)',
    period: `Q2 ${year}`,
    dueDate: `${year}-07-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2550Q-${year}-Q3`,
    formType: '2550Q',
    title: 'BIR Form 2550Q (VAT)',
    period: `Q3 ${year}`,
    dueDate: `${year}-10-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2550Q-${year}-Q4`,
    formType: '2550Q',
    title: 'BIR Form 2550Q (VAT)',
    period: `Q4 ${year}`,
    dueDate: `${year + 1}-01-25`,
    status: 'Pending'
  });

  // 2. Form 1701Q (Quarterly Income Tax for Individuals)
  deadlines.push({
    id: `1701Q-${year}-Q1`,
    formType: '1701Q',
    title: 'BIR Form 1701Q (Income Tax)',
    period: `Q1 ${year}`,
    dueDate: `${year}-05-15`,
    status: 'Pending'
  });
  deadlines.push({
    id: `1701Q-${year}-Q2`,
    formType: '1701Q',
    title: 'BIR Form 1701Q (Income Tax)',
    period: `Q2 ${year}`,
    dueDate: `${year}-08-15`,
    status: 'Pending'
  });
  deadlines.push({
    id: `1701Q-${year}-Q3`,
    formType: '1701Q',
    title: 'BIR Form 1701Q (Income Tax)',
    period: `Q3 ${year}`,
    dueDate: `${year}-11-15`,
    status: 'Pending'
  });

  // 3. Form 2551Q (Quarterly Percentage Tax)
  deadlines.push({
    id: `2551Q-${year}-Q1`,
    formType: '2551Q',
    title: 'BIR Form 2551Q (Percentage Tax)',
    period: `Q1 ${year}`,
    dueDate: `${year}-04-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2551Q-${year}-Q2`,
    formType: '2551Q',
    title: 'BIR Form 2551Q (Percentage Tax)',
    period: `Q2 ${year}`,
    dueDate: `${year}-07-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2551Q-${year}-Q3`,
    formType: '2551Q',
    title: 'BIR Form 2551Q (Percentage Tax)',
    period: `Q3 ${year}`,
    dueDate: `${year}-10-25`,
    status: 'Pending'
  });
  deadlines.push({
    id: `2551Q-${year}-Q4`,
    formType: '2551Q',
    title: 'BIR Form 2551Q (Percentage Tax)',
    period: `Q4 ${year}`,
    dueDate: `${year + 1}-01-25`,
    status: 'Pending'
  });

  // 4. Form 1601-EQ (Quarterly EWT)
  deadlines.push({
    id: `1601-EQ-${year}-Q1`,
    formType: '1601-EQ',
    title: 'BIR Form 1601-EQ (Quarterly EWT)',
    period: `Q1 ${year}`,
    dueDate: `${year}-04-30`,
    status: 'Pending'
  });
  deadlines.push({
    id: `1601-EQ-${year}-Q2`,
    formType: '1601-EQ',
    title: 'BIR Form 1601-EQ (Quarterly EWT)',
    period: `Q2 ${year}`,
    dueDate: `${year}-07-31`,
    status: 'Pending'
  });
  deadlines.push({
    id: `1601-EQ-${year}-Q3`,
    formType: '1601-EQ',
    title: 'BIR Form 1601-EQ (Quarterly EWT)',
    period: `Q3 ${year}`,
    dueDate: `${year}-10-31`,
    status: 'Pending'
  });
  deadlines.push({
    id: `1601-EQ-${year}-Q4`,
    formType: '1601-EQ',
    title: 'BIR Form 1601-EQ (Quarterly EWT)',
    period: `Q4 ${year}`,
    dueDate: `${year + 1}-01-31`,
    status: 'Pending'
  });

  // 5. Monthly deadlines: 1601-C & 0619-E
  const months = [
    { num: 1, name: 'Jan' },
    { num: 2, name: 'Feb' },
    { num: 3, name: 'Mar' },
    { num: 4, name: 'Apr' },
    { num: 5, name: 'May' },
    { num: 6, name: 'Jun' },
    { num: 7, name: 'Jul' },
    { num: 8, name: 'Aug' },
    { num: 9, name: 'Sep' },
    { num: 10, name: 'Oct' },
    { num: 11, name: 'Nov' },
    { num: 12, name: 'Dec' }
  ];

  months.forEach(m => {
    // 1601-C
    deadlines.push({
      id: `1601-C-${year}-${m.num}`,
      formType: '1601-C',
      title: 'BIR Form 1601-C (Withholding)',
      period: `${m.name} ${year}`,
      dueDate: m.num === 12 ? `${year + 1}-01-15` : `${year}-${String(m.num + 1).padStart(2, '0')}-10`,
      status: 'Pending'
    });

    // 0619-E
    deadlines.push({
      id: `0619-E-${year}-${m.num}`,
      formType: '0619-E',
      title: 'BIR Form 0619-E (Monthly EWT)',
      period: `${m.name} ${year}`,
      dueDate: m.num === 12 ? `${year + 1}-01-10` : `${year}-${String(m.num + 1).padStart(2, '0')}-10`,
      status: 'Pending'
    });
  });

  return deadlines.map(d => ({ ...d, dueDate: adjustDeadlineForWeekend(d.dueDate) }));
}

export function BIRForms() {
  const [regPackBusy, setRegPackBusy] = useState<'print' | 'download' | 'audit' | null>(null);
  const canEdit = usePermission('edit_transactions');
  const { canAction: canBirAction, canDropdownOption: canBirDropdown } = useGranularPermissions('bir_forms');
  const navigate = useNavigate();
  const canExport = usePermission('export_data') && canBirAction('export');
  const canPrint = usePermission('view_reports') && canBirAction('print');

  const { currentClient, currentClientId, setCurrentClientId, clients, businessProfile, activePage, navigateToPage, birFormTab, ownerClientId, showToast } = useAccounting();
  const { isAdmin } = useAuth();
  const entitlements = useEntitlements();
  const canPaidExport = hasPaidOnlyFeature(entitlements, isAdmin);
  const requirePaidForExport = () => {
    if (canPaidExport) return true;
    showToast?.('BIR XML & PDF exports require an active paid plan (not available on Free Trial or Free Core). Upgrade in Plan & Billing.');
    navigate('/plan-billing');
    return false;
  };

  // Active form choice: '2550Q' | '1701Q' | '2551Q' | '1601-C' | '0619-E' | '1601-EQ'
  const [activeFormType, setActiveFormType] = useState<any>('ebirforms');
  // eBIRForms generator — Offline eBIRForms Package v7.9.6.2 integration.
  // Activated from the BIR sidebar dropdown ("eBIRForms" button).
  const [ebirForm, setEbirForm] = useState('2550Q');
  // eBIRForms dropdown filtered by the active business profile (VAT type,
  // income-tax regime, EOPT tier, employees, Top-WTA status, industry).
  const applicableEbirForms = useMemo(() => {
    // The selected client is the primary source for client-specific tax status.
    // BusinessProfile supplies missing settings, but must not override a selected
    // client's Individual/Non-Individual classification with the owner's profile.
    const client = (currentClient as any) || {};
    // BusinessProfile belongs to the signed-in account, not necessarily the
    // selected client. Only use it when no client is selected or the owner
    // client itself is selected; never mix the owner's tax regime into another client.
    const useBusinessFallback = !currentClientId || currentClientId === ownerClientId;
    const business = useBusinessFallback ? ((businessProfile as any) || {}) : {};
    const profile = {
      ...business,
      ...client,
      taxpayerClassification: String(client.taxpayerClassification || '').trim()
        ? client.taxpayerClassification
        : business.taxpayerClassification,
      taxpayerSubClassification: client.taxpayerSubClassification || business.taxpayerSubClassification,
      vatRegistrationType: client.vatRegistrationType || business.vatRegistrationType,
      vatType: client.vatType || business.vatType,
      incomeTaxRegime: client.incomeTaxRegime || business.incomeTaxRegime,
      deductionMethod: client.deductionMethod || business.deductionMethod,
      taxpayerTier: client.taxpayerTier || business.taxpayerTier,
      hasEmployees: client.hasEmployees ?? business.hasEmployees,
      isTopWithholdingAgent: client.isTopWithholdingAgent ?? business.isTopWithholdingAgent,
      industry: client.industry || business.industry,
      additionalBirForms: useBusinessFallback && Array.isArray(business.additionalBirForms)
        ? (Array.isArray(client.additionalBirForms) && client.additionalBirForms.length > 0
            ? client.additionalBirForms
            : business.additionalBirForms)
        : (client.additionalBirForms || []),
    };
    return getApplicableEBirForms(profile, { includeAdhoc: false });
  }, [businessProfile, currentClient, currentClientId, ownerClientId]);
  // Keep the selected form valid when the filter changes (e.g. user switches client).
  useEffect(() => {
    const all = [...applicableEbirForms.routine, ...applicableEbirForms.adhoc];
    if (all.length > 0 && !all.some(f => f.id === ebirForm)) {
      setEbirForm(all[0].id);
    }
  }, [applicableEbirForms, ebirForm]);
  const [ebirYear, setEbirYear] = useState(new Date().getFullYear());
  const [ebirMonth, setEbirMonth] = useState(new Date().getMonth() + 1);
  const [cert2316Form, setCert2316Form] = useState({
    employeeName: '',
    employeeTin: '',
    employeeAddress: '',
    grossCompensation: '',
    nonTaxable13thMonth: '',
    nonTaxableMandatoryContrib: '',
    taxWithheld: '',
  });
  const [ebirQuarter, setEbirQuarter] = useState(1);
  const birFormPermissionId: Record<string, string> = {
    '2550Q': '2550q',
    '1701Q': '1701q',
    '1701': '1701',
    '1701A': '1701a',
    '1702Q': '1702q',
    '1702RT': '1702rt',
    '2551Q': '2551q',
    '1601-C': '1601c',
    '0619-E': '0619e',
    '1601-EQ': '1601eq',
    'ebirforms': 'ebirforms',
  };
  const catalogDropdownForms = new Set(['2550Q', '1701Q', '2551Q', '1601-C', '0619-E', '1601-EQ']);
  const canOpenBirForm = (type: string): boolean => {
    if (catalogDropdownForms.has(type)) {
      return canBirDropdown('bir_form', birFormPermissionId[type]);
    }
    const mapped = birFormPermissionId[type];
    return (
      (Boolean(mapped) && canBirDropdown('bir_form', mapped)) ||
      canBirDropdown('bir_form', '1701q') ||
      canBirAction('view')
    );
  };
  // Applicable BIR forms are derived from the active client/business profile:
  // taxpayer classification, VAT registration type, income-tax regime, deduction
  // method, and any user-added additional BIR forms. Corporate & annual returns
  // plus eBIRForms are included so Non-VAT Corporations and GPPs are never locked out.
  const applicableIds = new Set([...applicableEbirForms.routine, ...applicableEbirForms.adhoc].map(f => f.id));
  const allowedBirFormTypes = [
    'ebirforms',
    '2550Q',
    '1701Q',
    '1701',
    '1701A',
    '1702Q',
    '1702RT',
    '2551Q',
    '1601-C',
    '0619-E',
    '1601-EQ',
  ]
    .filter(
      type =>
        type === 'ebirforms' ||
        applicableIds.has(type) ||
        (type === '1702RT' && (applicableIds.has('1702EX') || applicableIds.has('1702MX')))
    )
    .filter(type => canOpenBirForm(type));
  useEffect(() => {
    if ((!canOpenBirForm(activeFormType) || !allowedBirFormTypes.includes(activeFormType)) && allowedBirFormTypes.length > 0) {
      setActiveFormType(allowedBirFormTypes[0] as typeof activeFormType);
    }
  }, [activeFormType, canBirDropdown, canBirAction, allowedBirFormTypes.join('|')]);

  // Query configurations use the real device date; DAT no longer controls forms.
  const effectiveYear = new Date().getFullYear();
  const effectiveMonth = new Date().getMonth() + 1;
  const [selectedYear, setSelectedYear] = useState<number>(effectiveYear);
  const [selectedQuarter, setSelectedQuarter] = useState<number>(Math.ceil(effectiveMonth / 3));
  const [selectedMonth, setSelectedMonth] = useState<number>(effectiveMonth);


  // Manual Overrides / Inputs
  // 1. VAT General Form overrides (2550Q)
  const [manualVatSales, setManualVatSales] = useState<string>('');
  const [manualZeroSales, setManualZeroSales] = useState<string>('');
  const [manualExemptSales, setManualExemptSales] = useState<string>('');
  const [manualCarryOverInput, setManualCarryOverInput] = useState<string>('0');
  const [manualWithholdingCredits, setManualWithholdingCredits] = useState<string>('0');

  // 2. Income Tax Form overrides (1701Q)
  const [is8PercentRate, setIs8PercentRate] = useState<boolean>(true); // 8% option vs graduated
  const [manualOperatingCost, setManualOperatingCost] = useState<string>('');

  // 3. Percentage Tax Form overrides (2551Q)
  const [manualPercentageSales, setManualPercentageSales] = useState<string>('');

  // 4. Compensation Withholding overrides (1601-C)
  const [numEmployees, setNumEmployees] = useState<number>(2);
  const [manualTotalSalaries, setManualTotalSalaries] = useState<string>('50000');
  const [manualNonTaxableSalaries, setManualNonTaxableSalaries] = useState<string>('15000');

  // 5. Monthly Expanded Tax Overrides (0619-E)
  const [manual0619EAmount, setManual0619EAmount] = useState<string>('');
  const [manual0619EPrevRemitted, setManual0619EPrevRemitted] = useState<string>('0');
  const [manual0619ESurcharge, setManual0619ESurcharge] = useState<string>('0');
  const [manual0619EInterest, setManual0619EInterest] = useState<string>('0');
  const [manual0619ECompromise, setManual0619ECompromise] = useState<string>('0');

  // 6. Quarterly Expanded Tax Overrides (1601-EQ)
  const [manual1601EQMonth1, setManual1601EQMonth1] = useState<string>('');
  const [manual1601EQMonth2, setManual1601EQMonth2] = useState<string>('');
  const [manual1601EQPrevFiled, setManual1601EQPrevFiled] = useState<string>('0');
  const [manual1601EQOverRemit, setManual1601EQOverRemit] = useState<string>('0');
  const [manual1601EQOtherPayments, setManual1601EQOtherPayments] = useState<string>('0');
  const [manual1601EQSurcharge, setManual1601EQSurcharge] = useState<string>('0');
  const [manual1601EQInterest, setManual1601EQInterest] = useState<string>('0');
  const [manual1601EQCompromise, setManual1601EQCompromise] = useState<string>('0');

  // Load correct form type on activePage or birFormTab change if triggered from Sidebar
  useEffect(() => {
    if (birFormTab && ['2550Q', '1701Q', '2551Q', '1601-C', '0619-E', '1601-EQ'].includes(birFormTab)) {
      setActiveFormType(birFormTab as any);
    } else if (activePage && activePage.startsWith('bir-')) {
      const type = activePage.split('-')[1]?.toUpperCase() as any;
      if (['2550Q', '1701Q', '2551Q', '1601C', '0619E', '1601EQ'].includes(type)) {
        setActiveFormType(type === '1601C' ? '1601-C' : type === '0619E' ? '0619-E' : type === '1601EQ' ? '1601-EQ' : type);
      }
    }
  }, [activePage, birFormTab]);

  // Automatically select the user's own-business client if no active client is selected
  useEffect(() => {
    if ((activePage === 'bir-forms' || activePage?.startsWith('bir-')) && !currentClientId && ownerClientId) {
      setCurrentClientId(ownerClientId);
    }
  }, [activePage, currentClientId, setCurrentClientId, ownerClientId]);

  // Utility to determine date quarter (UTC-safe ISO parsing; avoids browser timezone shifts)
  const getQuarterNum = (dateStr: string) => {
    const parts = parseIsoDateParts(dateStr);
    if (!parts) return 1;
    if (parts.month <= 3) return 1;
    if (parts.month <= 6) return 2;
    if (parts.month <= 9) return 3;
    return 4;
  };

  const getMonthNum = (dateStr: string) => {
    const parts = parseIsoDateParts(dateStr);
    return parts ? parts.month : 1;
  };

  // BIR forms only need transactions for the selected filing period.
  // Fetch them directly from the normalized tables instead of hydrating the
  // client's entire sales/purchases/expenses/AP history into React.
  const [birSales, setBirSales] = useState<any[]>([]);
  const [birPurchases, setBirPurchases] = useState<any[]>([]);
  const [birPayrollCalcs, setBirPayrollCalcs] = useState<any[]>([]);
  const viewerActionsRef = useRef<{ printForm: () => void; saveXml: () => void } | null>(null);


  useEffect(() => {
    let cancelled = false;

    const loadBIRPeriod = async () => {
      if (!currentClientId) {
        setBirSales([]);
        setBirPurchases([]);
        return;
      }

      const isEbirTab = activeFormType === 'ebirforms';
      const ebirDef = isEbirTab ? (EBIR_FORMS.find(f => f.id === ebirForm) || EBIR_FORMS[0]) : null;
      const effYear = isEbirTab ? ebirYear : selectedYear;
      const effMonth = isEbirTab ? ebirMonth : selectedMonth;
      const effQuarter = isEbirTab ? ebirQuarter : selectedQuarter;
      const periodKind = isEbirTab
        ? (ebirDef?.period || 'quarterly')
        : (['1601-C', '0619-E'].includes(activeFormType) ? 'monthly' : 'quarterly');

      const isCumulativeYtdForm = isEbirTab
        ? (ebirForm === '1701Q' || ebirForm === '1702Q')
        : (activeFormType === '1701Q');
      const startMonth = periodKind === 'monthly'
        ? effMonth
        : isCumulativeYtdForm
          ? 1
          : periodKind === 'quarterly'
            ? (effQuarter - 1) * 3 + 1
            : 1;
      const endMonth = periodKind === 'monthly'
        ? effMonth
        : periodKind === 'quarterly'
          ? effQuarter * 3
          : 12;
      const startDate = `${effYear}-${String(startMonth).padStart(2, '0')}-01`;
      const endDay = lastDayOfMonthUtc(effYear, endMonth);
      const endDateString = `${effYear}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
      const needsPayroll = isEbirTab ? (ebirForm === '1601-C' || ebirForm === '1604-C') : activeFormType === '1601-C';

      const [salesRes, purchasesRes, payrollRes] = await Promise.all([
        supabase
          .from('sales')
          .select('id,date,amount,vat_type,net_of_vat,output_tax,customer_name,is_voided')
          .eq('client_id', currentClientId)
          .gte('date', startDate)
          .lte('date', endDateString),
        supabase
          .from('purchases')
          .select('id,date,amount,vat_type,input_tax,exempt_amount,zero_rated_amount,account_title,transaction_details,wht_amount,wht_rate,atc_code,supplier_name,is_voided')
          .eq('client_id', currentClientId)
          .gte('date', startDate)
          .lte('date', endDateString),
        needsPayroll
          ? supabase
              .from('payroll_records')
              .select('record_id,data')
              .eq('client_id', currentClientId)
              .eq('record_type', 'payroll')
          : Promise.resolve({ data: [], error: null } as any),
      ]);

      const firstError = [salesRes, purchasesRes].find(r => r.error)?.error;
      if (firstError) {
        console.error('Failed to load BIR filing period data:', firstError);
        if (!cancelled) {
          setBirSales([]);
          setBirPurchases([]);
          setBirPayrollCalcs([]);
        }
        return;
      }

      if (cancelled) return;

      setBirSales((salesRes.data || []).filter((s: any) => !s.is_voided).map((s: any) => ({
        id: s.id,
        date: s.date,
        amount: Number(s.amount || 0),
        vatType: s.vat_type,
        netOfVat: s.net_of_vat == null ? undefined : Number(s.net_of_vat),
        outputTax: s.output_tax == null ? undefined : Number(s.output_tax),
        customerName: s.customer_name || '',
      })));
      setBirPurchases((purchasesRes.data || []).filter((p: any) => !p.is_voided).map((p: any) => ({
        id: p.id,
        date: p.date,
        amount: Number(p.amount || 0),
        vatType: p.vat_type,
        inputTax: p.input_tax == null ? undefined : Number(p.input_tax),
        exemptAmount: p.exempt_amount == null ? 0 : Number(p.exempt_amount),
        zeroRatedAmount: p.zero_rated_amount == null ? 0 : Number(p.zero_rated_amount),
        category: p.account_title || '',
        description: p.transaction_details || p.supplier_name || '',
        whtAmount: p.wht_amount == null ? 0 : Number(p.wht_amount),
        whtRate: p.wht_rate == null ? 0 : Number(p.wht_rate),
        atcCode: p.atc_code || '',
      })));
      setBirPayrollCalcs((payrollRes?.data || []).map((r: any) => r?.data || r).filter(Boolean));
    };

    void loadBIRPeriod();
    return () => { cancelled = true; };
  }, [currentClientId, selectedYear, selectedQuarter, selectedMonth, activeFormType, ebirForm, ebirYear, ebirQuarter, ebirMonth]);

  // Compile active client statistics
  const compiledData = useMemo(() => {
    if (!currentClient) {
      return {
        salesTotal: 0,
        vatableNetSales: 0,
        zeroRatedSales: 0,
        exemptSales: 0,
        ytdSalesTotal: 0,
        ytdExpensesTotal: 0,
        purchasesTotal: 0,
        vatPurchasesTotal: 0,
        purchasesInputTax: 0,
        expensesTotal: 0,
        monthlyEwtTotal: 0,
        ewtMonth1: 0,
        ewtMonth2: 0,
        ewtMonth3: 0,
        quarterlyAtcList: [] as { atcCode: string; description: string; baseAmount: number; rate: number; taxWithheld: number }[],
        quarterlyTotalTaxesWithheld: 0,
        payrollGrossTotal: 0,
        payrollNonTaxableTotal: 0,
        payrollWithholdingTax: 0,
        payrollEmployeeCount: 0,
      };
    }

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const isNotVoided = (r: any) => !r?.isVoided && !r?.is_voided && !r?.voidedAt;
    const maxYtdMonth = selectedQuarter * 3;

    // Filter Sales (excluding non-revenue Client Advances & voided rows; UTC-safe ISO parsing)
    const salesList = birSales.filter(s => {
      if (!isNotVoided(s)) return false;
      if (String(s.vatType || '').toLowerCase() === 'advances') return false;
      const parts = parseIsoDateParts(s.date);
      if (!parts) return false;
      const isYear = parts.year === selectedYear;
      if (['1601-C', '0619-E'].includes(activeFormType)) {
        return isYear && parts.month === selectedMonth;
      } else {
        return isYear && Math.ceil(parts.month / 3) === selectedQuarter;
      }
    });

    // Cumulative YTD sales for 1701Q (Q1..selectedQuarter)
    const ytdSalesList = birSales.filter(s => {
      if (!isNotVoided(s)) return false;
      if (String(s.vatType || '').toLowerCase() === 'advances') return false;
      const parts = parseIsoDateParts(s.date);
      return Boolean(parts && parts.year === selectedYear && parts.month >= 1 && parts.month <= maxYtdMonth);
    });

    // Filter Purchases (UTC-safe ISO parsing, excluding voided rows)
    const purchasesList = birPurchases.filter(p => {
      if (!isNotVoided(p)) return false;
      const parts = parseIsoDateParts(p.date);
      if (!parts) return false;
      const isYear = parts.year === selectedYear;
      if (['1601-C', '0619-E'].includes(activeFormType)) {
        return isYear && parts.month === selectedMonth;
      } else {
        return isYear && Math.ceil(parts.month / 3) === selectedQuarter;
      }
    });

    // Cumulative YTD purchases/expenses for 1701Q (includes VATable, Non-VAT, Exempt, Other Payments, Zero-Rated)
    const ytdPurchasesList = birPurchases.filter(p => {
      if (!isNotVoided(p)) return false;
      const parts = parseIsoDateParts(p.date);
      return Boolean(parts && parts.year === selectedYear && parts.month >= 1 && parts.month <= maxYtdMonth);
    });

    const purchaseFullExpense = (p: any) =>
      (Number(p.amount) || 0) + (Number(p.exemptAmount) || 0) + (Number(p.zeroRatedAmount) || 0);

    const salesTotal = round2(salesList.reduce((sum, s) => sum + (Number(s.amount) || 0), 0));
    const ytdSalesTotal = round2(ytdSalesList.reduce((sum, s) => sum + (Number(s.amount) || 0), 0));
    const vatableNetSales = round2(
      salesList
        .filter(s => {
          const vt = String(s.vatType || '').toLowerCase();
          return !vt || vt === 'vatable';
        })
        .reduce((sum, s) => sum + (s.netOfVat !== undefined ? Number(s.netOfVat) : Number(s.amount || 0)), 0)
    );
    const zeroRatedSales = round2(
      salesList
        .filter(s => String(s.vatType || '').toLowerCase().includes('zero'))
        .reduce((sum, s) => sum + (Number(s.amount) || 0), 0)
    );
    const exemptSales = round2(
      salesList
        .filter(s => {
          const vt = String(s.vatType || '').toLowerCase();
          return vt.includes('exempt') || vt.includes('non-vat') || vt.includes('nonvat');
        })
        .reduce((sum, s) => sum + (Number(s.amount) || 0), 0)
    );
    const purchasesTotal = round2(purchasesList.reduce((sum, p) => sum + purchaseFullExpense(p), 0));
    const isVatPurchase = (p: any) => p.vatType === 'vat' || p.vatType === 'vat-nonvat';
    const vatPurchasesTotal = round2(
      purchasesList
        .filter(isVatPurchase)
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    );
    // `p.amount` is already stored net-of-VAT by Purchases.tsx; never divide by 1.12.
    const purchasesInputTax = round2(
      purchasesList
        .filter(isVatPurchase)
        .reduce((sum, p) => sum + (p.inputTax != null ? Number(p.inputTax) : round2((Number(p.amount) || 0) * 0.12)), 0)
    );
    const expensesTotal = purchasesTotal;
    const ytdExpensesTotal = round2(ytdPurchasesList.reduce((sum, p) => sum + purchaseFullExpense(p), 0));

    // Per-employee payroll aggregation for 1601-C (prevents single-employee bracket distortion)
    const monthPrefix = `PR-${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
    const monthPayrolls = birPayrollCalcs.filter((pr: any) => {
      const pid = String(pr.payrollId || pr.calcId || '');
      return pid.startsWith(monthPrefix);
    });
    const payrollGrossTotal = round2(monthPayrolls.reduce((s, pr) => s + (Number(pr.grossPay) || 0), 0));
    const payrollNonTaxableTotal = round2(monthPayrolls.reduce((s, pr) => {
      const statutory = Number(pr.totalStatutoryEe) || ((Number(pr.sssEe) || 0) + (Number(pr.philHealthEe) || 0) + (Number(pr.pagIbigEe) || 0));
      const mwePart = pr.isMwe ? (Number(pr.regularPay || pr.basicPay) || 0) + (Number(pr.overtimePay) || 0) + (Number(pr.nightDiffPay) || 0) + (Number(pr.restDayPay) || 0) + (Number(pr.holidayPay) || 0) : 0;
      return s + statutory + (Number(pr.nonTaxableEarningsInput) || 0) + mwePart;
    }, 0));
    const payrollWithholdingTax = round2(monthPayrolls.reduce((s, pr) => s + (Number(pr.withholdingTax) || 0), 0));
    const payrollEmployeeCount = monthPayrolls.length;

    // Monthly / quarterly Expanded Withholding Tax (EWT) is sourced from normalized purchases.
    const monthlyEwtTotal = purchasesList.reduce((sum, p) => sum + (p.whtAmount || 0), 0);

    const qMonths = [
      (selectedQuarter - 1) * 3 + 1,
      (selectedQuarter - 1) * 3 + 2,
      (selectedQuarter - 1) * 3 + 3
    ];

    const ewtMonth1 = purchasesList.filter(p => getMonthNum(p.date) === qMonths[0])
      .reduce((sum, p) => sum + (p.whtAmount || 0), 0);
    const ewtMonth2 = purchasesList.filter(p => getMonthNum(p.date) === qMonths[1])
      .reduce((sum, p) => sum + (p.whtAmount || 0), 0);
    const ewtMonth3 = purchasesList.filter(p => getMonthNum(p.date) === qMonths[2])
      .reduce((sum, p) => sum + (p.whtAmount || 0), 0);

    const quarterlyWhtPurchases = purchasesList.filter(p => getQuarterNum(p.date) === selectedQuarter && (p.whtAmount || 0) > 0);
    const quarterlyAtcGrid: Record<string, { atcCode: string; description: string; baseAmount: number; rate: number; taxWithheld: number }> = {};
    quarterlyWhtPurchases.forEach(p => {
      const atcCode = p.atcCode || 'UNCLASSIFIED';
      const description = p.category || p.description || 'Withholding tax';
      const whtRate = Number(p.whtRate || 0);
      const normalizedRate = whtRate > 1 ? whtRate / 100 : whtRate;
      if (!quarterlyAtcGrid[atcCode]) {
        quarterlyAtcGrid[atcCode] = { atcCode, description, baseAmount: 0, rate: normalizedRate, taxWithheld: 0 };
      }
      const netAmt = Number(p.amount || 0);
      const wht = Number(p.whtAmount || 0) || netAmt * normalizedRate;
      const baseAmount = normalizedRate > 0 && Number(p.whtAmount || 0) > 0 ? wht / normalizedRate : netAmt;
      quarterlyAtcGrid[atcCode].baseAmount += baseAmount;
      quarterlyAtcGrid[atcCode].taxWithheld += wht;
    });

    const quarterlyAtcList = Object.values(quarterlyAtcGrid);
    const quarterlyTotalTaxesWithheld = quarterlyAtcList.reduce((sum, item) => sum + item.taxWithheld, 0);

    return {
      salesTotal,
      vatableNetSales,
      zeroRatedSales,
      exemptSales,
      ytdSalesTotal,
      ytdExpensesTotal,
      purchasesTotal,
      vatPurchasesTotal,
      purchasesInputTax,
      expensesTotal,
      monthlyEwtTotal,
      ewtMonth1,
      ewtMonth2,
      ewtMonth3,
      quarterlyAtcList,
      quarterlyTotalTaxesWithheld,
      payrollGrossTotal,
      payrollNonTaxableTotal,
      payrollWithholdingTax,
      payrollEmployeeCount,
    };
  }, [currentClient, birSales, birPurchases, birPayrollCalcs, selectedYear, selectedQuarter, selectedMonth, activeFormType]);

  // Clean values combining manual overrides and compiled values.
  // Uses vatableNetSales (net-of-VAT, VATable entries only) rather than the gross
  // salesTotal, since output tax must be computed on the net taxable base, not gross.
  const activeVatSales = manualVatSales !== '' ? parseFloat(manualVatSales) || 0 : compiledData.vatableNetSales;
  const activeZeroSales = manualZeroSales !== '' ? parseFloat(manualZeroSales) || 0 : compiledData.zeroRatedSales;
  const activeExemptSales = manualExemptSales !== '' ? parseFloat(manualExemptSales) || 0 : compiledData.exemptSales;
  const activeTotalSalesLine = activeVatSales + activeZeroSales + activeExemptSales;
  const activeOutputTax = Math.round(activeVatSales * 0.12 * 100) / 100;

  const activeCarryOver = parseFloat(manualCarryOverInput) || 0;
  const activeInputTax = compiledData.purchasesInputTax;
  const totalAvailableInput = activeCarryOver + activeInputTax;
  const activeWithholding = parseFloat(manualWithholdingCredits) || 0;

  // Final Net VAT Payable / (Excess Input Tax Overpayment) — preserve signed negative carry-over
  const vatPayableValue = Math.round((activeOutputTax - totalAvailableInput - activeWithholding) * 100) / 100;

  // Form 1701Q calculations (Cumulative YTD per NIRC / BIR Form 1701Q)
  const grossIncome1701 = compiledData.ytdSalesTotal;
  const operatingCost1701 = manualOperatingCost !== '' ? parseFloat(manualOperatingCost) || 0 : compiledData.ytdExpensesTotal;

  // 1701Q Cumulative YTD Tax Due (before subtracting prior-quarter payments)
  const taxDue1701 = useMemo(() => {
    if (is8PercentRate) {
      // 8% flat rate on cumulative YTD gross sales/receipts in excess of ₱250,000 (applied once per year)
      const taxable = Math.max(0, grossIncome1701 - 250000);
      return Math.round(taxable * 0.08 * 100) / 100;
    } else {
      // Cumulative YTD Net Taxable Income under 2023+ TRAIN Graduated Table
      const ytdNet = Math.max(0, grossIncome1701 - operatingCost1701);
      let ytdTax = 0;
      if (ytdNet <= 250000) {
        ytdTax = 0;
      } else if (ytdNet <= 400000) {
        ytdTax = (ytdNet - 250000) * 0.15;
      } else if (ytdNet <= 800000) {
        ytdTax = 22500 + (ytdNet - 400000) * 0.20;
      } else if (ytdNet <= 2000000) {
        ytdTax = 102500 + (ytdNet - 800000) * 0.25;
      } else if (ytdNet <= 8000000) {
        ytdTax = 402500 + (ytdNet - 2000000) * 0.30;
      } else {
        ytdTax = 2202500 + (ytdNet - 8000000) * 0.35;
      }
      return Math.round(ytdTax * 100) / 100;
    }
  }, [grossIncome1701, operatingCost1701, is8PercentRate]);

  // Form 2551Q Percentage Tax calculations
  const grossIncome2551Q = manualPercentageSales !== '' ? parseFloat(manualPercentageSales) || 0 : compiledData.salesTotal;
  const rawPctRate = Number((currentClient as any)?.percentageTaxRate);
  const percentageTaxRate = Number.isFinite(rawPctRate) && rawPctRate > 0 ? (rawPctRate > 1 ? rawPctRate / 100 : rawPctRate) : 0.03;
  const percentageTaxDue = Math.round(grossIncome2551Q * percentageTaxRate * 100) / 100;

  // Form 1601-C Compensation Calculation — source from per-employee payroll runs when available
  const hasManualSalaries = manualTotalSalaries !== '' || manualNonTaxableSalaries !== '';
  const totalSalaries = manualTotalSalaries !== '' ? (parseFloat(manualTotalSalaries) || 0) : compiledData.payrollGrossTotal;
  const nonTaxableSalaries = manualNonTaxableSalaries !== '' ? (parseFloat(manualNonTaxableSalaries) || 0) : compiledData.payrollNonTaxableTotal;
  const taxableCompensation = Math.max(0, totalSalaries - nonTaxableSalaries);

  // Use actual per-employee withheld tax from payroll runs; only fall back to single-earner estimate on manual override
  const compensationTaxDue = useMemo(() => {
    if (!hasManualSalaries && compiledData.payrollEmployeeCount > 0) {
      return compiledData.payrollWithholdingTax;
    }
    if (taxableCompensation <= 0) return 0;
    const avgMonthlyComp = taxableCompensation;
    if (avgMonthlyComp <= 20833) return 0;
    if (avgMonthlyComp <= 33333) return Math.round((avgMonthlyComp - 20833) * 0.15 * 100) / 100;
    if (avgMonthlyComp <= 66667) return Math.round((1875 + (avgMonthlyComp - 33333) * 0.20) * 100) / 100;
    if (avgMonthlyComp <= 166667) return Math.round((8541.67 + (avgMonthlyComp - 66667) * 0.25) * 100) / 100;
    if (avgMonthlyComp <= 666667) return Math.round((33541.67 + (avgMonthlyComp - 166667) * 0.30) * 100) / 100;
    return Math.round((183541.67 + (avgMonthlyComp - 666667) * 0.35) * 100) / 100;
  }, [hasManualSalaries, compiledData.payrollEmployeeCount, compiledData.payrollWithholdingTax, taxableCompensation]);

  // Form 0619-E Calculations (Monthly Remittance Form of Creditable Income Taxes Withheld (Expanded))
  const active0619EAmount = manual0619EAmount !== '' ? parseFloat(manual0619EAmount) || 0 : compiledData.monthlyEwtTotal;
  const active0619EPrevRemitted = parseFloat(manual0619EPrevRemitted) || 0;
  const active0619ENetAmount = Math.max(0, active0619EAmount - active0619EPrevRemitted);
  const active0619ESurcharge = parseFloat(manual0619ESurcharge) || 0;
  const active0619EInterest = parseFloat(manual0619EInterest) || 0;
  const active0619ECompromise = parseFloat(manual0619ECompromise) || 0;
  const active0619ETotalPenalties = active0619ESurcharge + active0619EInterest + active0619ECompromise;
  const active0619ETotalDue = active0619ENetAmount + active0619ETotalPenalties;

  // Form 1601-EQ Calculations (Quarterly Remittance Return of Creditable Income Taxes Withheld (Expanded))
  const active1601EQMonth1 = manual1601EQMonth1 !== '' ? parseFloat(manual1601EQMonth1) || 0 : compiledData.ewtMonth1;
  const active1601EQMonth2 = manual1601EQMonth2 !== '' ? parseFloat(manual1601EQMonth2) || 0 : compiledData.ewtMonth2;
  const active1601EQPrevFiled = parseFloat(manual1601EQPrevFiled) || 0;
  const active1601EQOverRemit = parseFloat(manual1601EQOverRemit) || 0;
  const active1601EQOtherPayments = parseFloat(manual1601EQOtherPayments) || 0;
  const active1601EQTotalRemittances = active1601EQMonth1 + active1601EQMonth2 + active1601EQPrevFiled + active1601EQOverRemit + active1601EQOtherPayments;
  const active1601EQTaxStillDue = compiledData.quarterlyTotalTaxesWithheld - active1601EQTotalRemittances;
  const active1601EQSurcharge = parseFloat(manual1601EQSurcharge) || 0;
  const active1601EQInterest = parseFloat(manual1601EQInterest) || 0;
  const active1601EQCompromise = parseFloat(manual1601EQCompromise) || 0;
  const active1601EQTotalPenalties = active1601EQSurcharge + active1601EQInterest + active1601EQCompromise;
  const active1601EQTotalDue = active1601EQTaxStillDue + active1601EQTotalPenalties;

  // Format TIN
  const formattedTin = (tinString?: string) => {
    if (!tinString) return '—';
    const clean = tinString.replace(/\D/g, '');
    if (clean.length >= 9) {
      return `${clean.slice(0, 3)}-${clean.slice(3, 6)}-${clean.slice(6, 9)}-${clean.slice(9, 12) || '000'}`;
    }
    return tinString;
  };

  const handlePrint = () => {
    if (!canPrint || !canBirDropdown('bir_form', birFormPermissionId[activeFormType])) return;
    if (!requirePaidForExport()) return;
    window.print();
  };

  const yearsList = [2026, 2025, 2024, 2023];
  // ---- T013: validation + PDF export ----
  const birValidationErrors = validateBirForm(activeFormType, compiledData, businessProfile as any);
  const handleDownloadBirPdf = () => {
    if (!canExport || !canBirDropdown('bir_form', birFormPermissionId[activeFormType])) return;
    if (!requirePaidForExport()) return;
    downloadBirFormPdf(activeFormType, compiledData, { year: selectedYear, quarter: selectedQuarter, month: selectedMonth, profile: businessProfile as any });
  };
  const canViewActiveBirForm = canBirDropdown('bir_form', birFormPermissionId[activeFormType]);

  if (!canViewActiveBirForm || allowedBirFormTypes.length === 0) {
    return <div className="m-6 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800">You do not have permission to open this BIR form. Contact your account administrator to request access.</div>;
  }

  const handleRegistrationPackAction = async (mode: 'print' | 'download' | 'audit') => {
    if (regPackBusy) return;
    setRegPackBusy(mode);
    try {
      const useFallback = !currentClientId || currentClientId === ownerClientId;
      const mergedClient = {
        ...(useFallback ? ((businessProfile as any) || {}) : {}),
        ...((currentClient as any) || {}),
      } as Client;
      let entries = loadAuditLog();
      try {
        entries = await fetchAuditLog(currentClient?.id || undefined, 100);
      } catch {
        // Fall back to locally cached audit entries if offline
      }
      const appVersion = packageJson?.version || '1.0.0';
      if (mode === 'print') {
        printBirRegistrationPackHtml(mergedClient, entries, appVersion);
      } else if (mode === 'download') {
        downloadBirRegistrationPackHtml(mergedClient, entries, appVersion);
      } else {
        printAuditTrailReportHtml(entries, mergedClient);
      }
    } finally {
      setRegPackBusy(null);
    }
  };

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="Philippine BIR Tax Declarations" icon={<FileText className="text-blue-600 w-5 h-5" />} />
      <div className="px-4 md:px-6 pt-2 flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
        <span>BIR Tax Computation &amp; Certificates (Read-Only System Output)</span>
        <span>Run Date/Time: {new Date().toLocaleString('en-PH', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true })}</span>
      </div>
      <div className="p-4 md:p-6 flex-1">
      {/* BIR Books of Accounts / CAS / CBA ORUS Registration Pack (RMC No. 5-2021) */}
      <div className="no-print mb-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>Books of Accounts Registration Pack (ORUS / RDO · RMC No. 5-2021)</span>
          </div>
          <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
            Joint Sworn Statement (Annex C), System Description (Annex C-1 / A-3), BIR Annex B Compliance Matrix &amp; Append-Only Audit Trail.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={regPackBusy !== null}
            onClick={() => void handleRegistrationPackAction('print')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition-colors"
          >
            <Printer className="w-3.5 h-3.5" />
            {regPackBusy === 'print' ? 'Preparing…' : 'Print Pack'}
          </button>
          <button
            type="button"
            disabled={regPackBusy !== null}
            onClick={() => void handleRegistrationPackAction('download')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/30 disabled:opacity-50 text-xs font-bold transition-colors"
          >
            <FileDown className="w-3.5 h-3.5" />
            {regPackBusy === 'download' ? 'Preparing…' : 'Download HTML'}
          </button>
          <button
            type="button"
            disabled={regPackBusy !== null}
            onClick={() => void handleRegistrationPackAction('audit')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-bold transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            {regPackBusy === 'audit' ? 'Preparing…' : 'Print Audit Trail'}
          </button>
        </div>
      </div>
      {birValidationErrors.length > 0 && canViewActiveBirForm && (
        <div className="mb-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
          <div className="font-bold mb-1">Validation — please fix before filing:</div>
          <ul className="list-disc list-inside space-y-0.5">{birValidationErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}
      {/* eBIRForms Generator — activated from BIR dropdown > eBIRForms */}
      {(() => {
        try {
        const ebirFormDef = EBIR_FORMS.find(f => f.id === ebirForm) || EBIR_FORMS[0];
        const useBusinessFallback = !currentClientId || currentClientId === ownerClientId;
        const activeProfile = {
          ...(useBusinessFallback ? ((businessProfile as any) || {}) : {}),
          ...((currentClient as any) || {}),
        };
        const sourceSales = (birSales.length > 0 ? birSales : ((currentClient?.sales || []) as any[]));
        const sourcePurchases = (birPurchases.length > 0 ? birPurchases : ((currentClient?.purchases || []) as any[]));
        const inPeriod = (r: any) => {
          const parts = parseIsoDateParts(r.date);
          if (!parts || parts.year !== ebirYear) return false;
          if (ebirFormDef.period === 'monthly') return parts.month === ebirMonth;
          if (ebirFormDef.period === 'quarterly') {
            const qStart = (ebirQuarter - 1) * 3 + 1;
            return parts.month >= qStart && parts.month <= qStart + 2;
          }
          return true;
        };
        const perSales = sourceSales.filter(r => String(r.vatType || '').toLowerCase() !== 'advances' && inPeriod(r));
        const perPurchases = sourcePurchases.filter(inPeriod);
        const num = (v: any) => Number(v || 0);

        let vatableSales = 0;
        let zeroRatedSales = 0;
        let exemptSales = 0;
        let outputTax = 0;
        for (const s of perSales) {
          const vt = String(s.vatType || '').toLowerCase();
          const amt = num(s.amount);
          if (vt.includes('exempt') || vt.includes('non-vat') || vt.includes('nonvat')) {
            exemptSales += amt;
          } else if (vt.includes('zero')) {
            zeroRatedSales += amt;
          } else {
            const net = s.netOfVat !== undefined ? num(s.netOfVat) : amt;
            vatableSales += net;
            outputTax += s.outputTax !== undefined ? num(s.outputTax) : net * 0.12;
          }
        }
        const salesTotal = vatableSales + zeroRatedSales + exemptSales;

        let vatablePurchasesGoods = 0;
        let vatablePurchasesServices = 0;
        let vatablePurchasesCapital = 0;
        let nonVatOrExemptPurchases = 0;
        let inputTaxGoods = 0;
        let inputTaxServices = 0;
        let inputTaxCapital = 0;
        for (const p of perPurchases) {
          const vt = String(p.vatType || '').toLowerCase();
          const amt = num(p.amount);
          const acct = String(p.category || p.accountTitle || '').toLowerCase();
          if (vt.includes('exempt') || vt.includes('non-vat') || vt.includes('nonvat') || vt === '') {
            if (num(p.inputTax) <= 0 && vt !== 'vat') {
              nonVatOrExemptPurchases += amt;
              continue;
            }
          }
          const inTax = p.inputTax !== undefined ? num(p.inputTax) : amt * 0.12;
          if (acct.includes('capital') || acct.includes('equipment') || acct.includes('property')) {
            vatablePurchasesCapital += amt;
            inputTaxCapital += inTax;
          } else if (acct.includes('service') || acct.includes('professional') || acct.includes('rent')) {
            vatablePurchasesServices += amt;
            inputTaxServices += inTax;
          } else {
            vatablePurchasesGoods += amt;
            inputTaxGoods += inTax;
          }
        }
        const purchasesTotal = perPurchases.reduce((s, r) => s + num(r.amount), 0);
        const inputTax = inputTaxGoods + inputTaxServices + inputTaxCapital;

        const qMonths = [
          (ebirQuarter - 1) * 3 + 1,
          (ebirQuarter - 1) * 3 + 2,
          (ebirQuarter - 1) * 3 + 3,
        ];
        const ewtMonth1 = perPurchases.filter(p => getMonthNum(p.date) === qMonths[0]).reduce((s, p) => s + num(p.whtAmount), 0);
        const ewtMonth2 = perPurchases.filter(p => getMonthNum(p.date) === qMonths[1]).reduce((s, p) => s + num(p.whtAmount), 0);
        const ewtMonth3 = perPurchases.filter(p => getMonthNum(p.date) === qMonths[2]).reduce((s, p) => s + num(p.whtAmount), 0);
        const ewtPeriodTotal = perPurchases.reduce((s, p) => s + num(p.whtAmount), 0);

        const ewtByAtc: Array<{ atcCode: string; description: string; baseAmount: number; rate: number; taxWithheld: number }> = [];
        const ewtMap = new Map<string, { desc: string; base: number; wht: number; rateHint: number }>();
        for (const p of perPurchases) {
          const atc = String(p.atcCode || '').trim().toUpperCase();
          const wht = num(p.whtAmount);
          if (atc && wht > 0) {
            const cur = ewtMap.get(atc) || { desc: p.category || p.description || 'Expanded Withholding Tax', base: 0, wht: 0, rateHint: num(p.whtRate) };
            cur.base += num(p.amount);
            cur.wht += wht;
            ewtMap.set(atc, cur);
          }
        }
        for (const [atcCode, v] of ewtMap) {
          const derivedRate = v.rateHint > 0
            ? (v.rateHint < 1 ? v.rateHint * 100 : v.rateHint)
            : (v.base > 0 ? Math.round((v.wht / v.base) * 1000) / 10 : 0);
          ewtByAtc.push({ atcCode, description: v.desc, baseAmount: v.base, rate: derivedRate, taxWithheld: v.wht });
        }

        // Optional Payroll aggregation for 1601-C / 1604-C (matches PR-YYYY-MM-* payrollId prefix)
        const monthPrefix = `PR-${ebirYear}-${String(ebirMonth).padStart(2, '0')}`;
        const yearPrefix = `PR-${ebirYear}-`;
        const matchingPayrolls = birPayrollCalcs.filter((pr: any) => {
          const pid = String(pr.payrollId || pr.calcId || '');
          return ebirForm === '1604-C' ? pid.startsWith(yearPrefix) : pid.startsWith(monthPrefix);
        });
        let totalCompensation = 0;
        let mweBasicPay = 0;
        let mweHolidayOtNsdHazard = 0;
        let deMinimisBenefits = 0;
        let mandatoryContributionsEe = 0;
        let compensationWithholding = 0;
        for (const pr of matchingPayrolls) {
          totalCompensation += num(pr.grossPay);
          if (pr.isMwe) {
            mweBasicPay += num(pr.regularPay || pr.basicPay);
            mweHolidayOtNsdHazard += num(pr.overtimePay) + num(pr.nightDiffPay) + num(pr.restDayPay) + num(pr.holidayPay);
          }
          deMinimisBenefits += num(pr.nonTaxableEarningsInput);
          mandatoryContributionsEe += num(pr.totalStatutoryEe || (num(pr.sssEe) + num(pr.philHealthEe) + num(pr.pagIbigEe)));
          compensationWithholding += num(pr.withholdingTax);
        }

        const ledger = {
          salesTotal,
          vatableSales,
          zeroRatedSales,
          exemptSales,
          outputTax,
          purchasesTotal,
          vatablePurchases: vatablePurchasesGoods + vatablePurchasesServices + vatablePurchasesCapital,
          inputTax,
          capitalGoodsInputTax: inputTaxCapital,
          servicesInputTax: inputTaxServices,
          goodsInputTax: inputTaxGoods,
          ewtTotal: ewtPeriodTotal,
          ewtByAtc: ewtByAtc.map(({ atcCode, baseAmount, rate, taxWithheld }) => ({ atcCode, baseAmount, rate, taxWithheld })),
          compensationWithholding,
          expensesTotal: nonVatOrExemptPurchases,
        };
        const viewerLedger: PeriodLedgerInput = {
          salesTotal,
          vatableSales,
          governmentSales: 0,
          zeroRatedSales,
          exemptSales,
          outputTax,
          purchasesTotal,
          vatablePurchasesGoods,
          vatablePurchasesServices,
          vatablePurchasesCapital,
          nonVatOrExemptPurchases,
          inputTaxGoods,
          inputTaxServices,
          inputTaxCapital,
          inputTaxTotal: inputTax,
          expensesTotal: nonVatOrExemptPurchases,
          ewtMonth1,
          ewtMonth2,
          ewtMonth3,
          ewtPeriodTotal,
          ewtByAtc,
          totalCompensation,
          mweBasicPay,
          mweHolidayOtNsdHazard,
          thirteenthMonthAndOther: 0,
          deMinimisBenefits,
          mandatoryContributionsEe,
          otherNonTaxableComp: 0,
          compensationWithholding,
        };

        const periodArg = ebirFormDef.period === 'monthly' ? { year: ebirYear, month: ebirMonth }
          : ebirFormDef.period === 'quarterly' ? { year: ebirYear, quarter: ebirQuarter } : { year: ebirYear };
        const values = computeEBirFormValues(ebirForm, periodArg, activeProfile, ledger);

        const handleSaveRecreatedXml = (draftState?: RecreatedFormDraftState, computedTotals?: ComputedRecreatedTotals) => {
          if (!requirePaidForExport()) return;
          downloadEBirFormXml(values, ledger, activeProfile, draftState, computedTotals);
        };

        return (
          <div className="space-y-4">
            <div className="no-print rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-indigo-600 text-white text-xs font-black">eB</span>
                  <div>
                    <div className="text-sm font-black text-indigo-900 dark:text-indigo-100 uppercase tracking-wide">Offline eBIRForms Workspace</div>
                    <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold">
                      Official BIR form recreation pre-populated from {perSales.length} sale(s) &amp; {perPurchases.length} purchase(s) in period
                    </div>
                  </div>
                </div>
                <a href="https://www.bir.gov.ph/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:underline">
                  Official BIR Website <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-4">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 block mb-1">
                    BIR Form
                    <span className="ml-1 normal-case font-semibold text-indigo-500">
                      ({applicableEbirForms.routine.length} applicable)
                    </span>
                  </label>
                  <select value={ebirForm} onChange={e => setEbirForm(e.target.value)} className="w-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 rounded-xl outline-none">
                    {applicableEbirForms.routine.map(f => (
                      <option key={f.id} value={f.id}>{f.id} — {f.title.split('—')[1]?.trim() || f.title}</option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 block mb-1">Year</label>
                  <select value={ebirYear} onChange={e => setEbirYear(Number(e.target.value))} className="w-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 rounded-xl outline-none">
                    {[ebirYear - 2, ebirYear - 1, ebirYear, ebirYear + 1].map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                </div>
                {ebirFormDef.period === 'monthly' && (
                  <div className="md:col-span-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 block mb-1">Month</label>
                    <select value={ebirMonth} onChange={e => setEbirMonth(Number(e.target.value))} className="w-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 rounded-xl outline-none">
                      {Array.from({ length: 12 }, (_, i) => i + 1).map(m => <option key={m} value={m}>{String(m).padStart(2, '0')}</option>)}
                    </select>
                  </div>
                )}
                {ebirFormDef.period === 'quarterly' && (
                  <div className="md:col-span-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 block mb-1">Quarter</label>
                    <select value={ebirQuarter} onChange={e => setEbirQuarter(Number(e.target.value))} className="w-full text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 rounded-xl outline-none">
                      {[1, 2, 3, 4].map(q => <option key={q} value={q}>Q{q}</option>)}
                    </select>
                  </div>
                )}
                <div className="md:col-span-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => (viewerActionsRef.current ? viewerActionsRef.current.saveXml() : handleSaveRecreatedXml())}
                    className="flex-1 min-w-[130px] px-3 py-2 text-[11px] font-black uppercase rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
                  >
                    {!canPaidExport && <Lock className="w-3 h-3 inline mr-1 -mt-0.5" />}Download Return XML
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!requirePaidForExport()) return;
                      if (viewerActionsRef.current) viewerActionsRef.current.printForm();
                      else printEBirForm(values);
                    }}
                    className="flex-1 min-w-[105px] px-3 py-2 text-[11px] font-black uppercase rounded-xl bg-white dark:bg-slate-800 border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100"
                  >
                    {!canPaidExport && <Lock className="w-3 h-3 inline mr-1 -mt-0.5" />}Print Form
                  </button>
                  <a
                    href="capotbooks-ebirforms://open"
                    className="flex-1 min-w-[135px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-black uppercase rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white shadow-sm"
                    title="Requires the optional Windows launcher to be installed"
                  >
                    <Monitor className="w-3.5 h-3.5" /> Open eBIRForms <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            </div>

            {/* Interactive Offline eBIRForms Official Form Recreation */}
            <OfflineEBirFormViewer
              formId={ebirForm}
              year={ebirYear}
              month={ebirMonth}
              quarter={ebirQuarter}
              onChangeYear={setEbirYear}
              onChangeMonth={setEbirMonth}
              onChangeQuarter={setEbirQuarter}
              profile={activeProfile}
              ledger={viewerLedger}
              canEdit={canEdit}
              canPrint={canPrint}
              canExport={canExport}
              canPaidExport={canPaidExport}
              onSaveXml={(draftState, computedTotals) => handleSaveRecreatedXml(draftState, computedTotals)}
              onNotify={msg => showToast?.(msg)}
              actionsRef={viewerActionsRef}
            />
          </div>
        );
        } catch (e) { console.error('eBIRForms panel error:', e); return null; }
      })()}
          </div>
    </div>
  );
}
