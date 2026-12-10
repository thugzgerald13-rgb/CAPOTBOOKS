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
import { EBIR_FORMS, getApplicableEBirForms, computeEBirFormValues, downloadEBirFormXml, downloadEBirProfileXml, printEBirForm } from '../lib/eBirForms';
import { OfflineEBirFormViewer } from './OfflineEBirFormViewer';
import type { PeriodLedgerInput, RecreatedFormDraftState, ComputedRecreatedTotals } from '../lib/offlineEBirFormCatalog';
import { useNavigate } from 'react-router-dom';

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
      additionalBirForms: client.additionalBirForms || business.additionalBirForms || [],
    };
    return getApplicableEBirForms(profile, { includeAdhoc: false });
  }, [businessProfile, currentClient]);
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
    if (!canOpenBirForm(activeFormType) && allowedBirFormTypes.length > 0) {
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
      setEbirForm(birFormTab);
    } else if (activePage && activePage.startsWith('bir-')) {
      const type = activePage.split('-')[1]?.toUpperCase() as any;
      if (['2550Q', '1701Q', '2551Q', '1601C', '0619E', '1601EQ'].includes(type)) {
        const normalized = type === '1601C' ? '1601-C' : type === '0619E' ? '0619-E' : type === '1601EQ' ? '1601-EQ' : type;
        setActiveFormType(normalized);
        setEbirForm(normalized);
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
        setBirPayrollCalcs([]);
        return;
      }

      const formDef = EBIR_FORMS.find(f => f.id === ebirForm);
      const periodKind = formDef?.period || 'quarterly';
      const startMonth =
        periodKind === 'monthly'
          ? ebirMonth
          : periodKind === 'quarterly'
            ? (ebirQuarter - 1) * 3 + 1
            : 1;
      const endMonth =
        periodKind === 'monthly'
          ? ebirMonth
          : periodKind === 'quarterly'
            ? startMonth + 2
            : 12;
      const startDate = `${ebirYear}-${String(startMonth).padStart(2, '0')}-01`;
      const endDay = lastDayOfMonthUtc(ebirYear, endMonth);
      const endDateString = `${ebirYear}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;

      const [salesRes, purchasesRes, payrollRes] = await Promise.all([
        supabase
          .from('sales')
          .select('id,date,amount,vat_type,net_of_vat,output_tax,customer_name')
          .eq('client_id', currentClientId)
          .gte('date', startDate)
          .lte('date', endDateString),
        supabase
          .from('purchases')
          .select('id,date,amount,vat_type,input_tax,exempt_amount,zero_rated_amount,account_title,transaction_details,wht_amount,wht_rate,atc_code,supplier_name')
          .eq('client_id', currentClientId)
          .gte('date', startDate)
          .lte('date', endDateString),
        ebirForm === '1601-C' || ebirForm === '1604-C'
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
        }
        return;
      }

      if (cancelled) return;

      setBirSales((salesRes.data || []).map((s: any) => ({
        id: s.id,
        date: s.date,
        amount: Number(s.amount || 0),
        vatType: s.vat_type,
        netOfVat: s.net_of_vat == null ? undefined : Number(s.net_of_vat),
        outputTax: s.output_tax == null ? undefined : Number(s.output_tax),
        customerName: s.customer_name || '',
      })));
      setBirPurchases((purchasesRes.data || []).map((p: any) => ({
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
      setBirPayrollCalcs(
        !payrollRes?.error && Array.isArray(payrollRes?.data)
          ? payrollRes.data.map((row: any) => row?.data || {}).filter(Boolean)
          : []
      );
    };

    void loadBIRPeriod();
    return () => { cancelled = true; };
  }, [currentClientId, ebirYear, ebirQuarter, ebirMonth, ebirForm]);

  // Compile active client statistics
  const compiledData = useMemo(() => {
    if (!currentClient) {
      return {
        salesTotal: 0,
        purchasesTotal: 0,
        vatPurchasesTotal: 0,
        purchasesInputTax: 0,
        expensesTotal: 0,
        monthlyEwtTotal: 0,
        ewtMonth1: 0,
        ewtMonth2: 0,
        ewtMonth3: 0,
        quarterlyAtcList: [] as { atcCode: string; description: string; baseAmount: number; rate: number; taxWithheld: number }[],
        quarterlyTotalTaxesWithheld: 0
      };
    }

    // Filter Sales (excluding non-revenue Client Advances reimbursements; UTC-safe ISO parsing)
    const salesList = birSales.filter(s => {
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

    // Filter Purchases (UTC-safe ISO parsing)
    const purchasesList = birPurchases.filter(p => {
      const parts = parseIsoDateParts(p.date);
      if (!parts) return false;
      const isYear = parts.year === selectedYear;
      if (['1601-C', '0619-E'].includes(activeFormType)) {
        return isYear && parts.month === selectedMonth;
      } else {
        return isYear && Math.ceil(parts.month / 3) === selectedQuarter;
      }
    });

    // Expenses are derived from normalized purchases; there is no standalone expenses table.
    const expensesList = purchasesList.map(p => ({ id: p.id, date: p.date, amount: p.amount }));

    const salesTotal = salesList.reduce((sum, s) => sum + s.amount, 0);
    // VAT-taxable base for 2550Q: net-of-VAT amount for VATable entries only (excludes
    // VAT Exempt / Zero-Rated). Legacy entries (saved before per-entry VAT breakdown existed)
    // stored `amount` as already-net with a flat 12% assumed, so they fall back to their
    // full amount here, matching prior behavior for that data.
    const vatableNetSales = salesList
      .filter(s => !s.vatType || s.vatType === 'VATable')
      .reduce((sum, s) => sum + (s.netOfVat !== undefined ? s.netOfVat : s.amount), 0);
    const purchasesTotal = purchasesList.reduce((sum, p) => sum + p.amount, 0);
    const vatPurchasesTotal = purchasesList
      .filter(p => p.vatType === 'vat')
      .reduce((sum, p) => sum + p.amount, 0);
    const purchasesInputTax = purchasesList
      .filter(p => p.vatType === 'vat')
      .reduce((sum, p) => sum + (p.inputTax || p.amount * 0.12), 0);
    const expensesTotal = expensesList.reduce((sum, e) => sum + e.amount, 0);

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
      purchasesTotal,
      vatPurchasesTotal,
      purchasesInputTax,
      expensesTotal,
      monthlyEwtTotal,
      ewtMonth1,
      ewtMonth2,
      ewtMonth3,
      quarterlyAtcList,
      quarterlyTotalTaxesWithheld
    };
  }, [currentClient, birSales, birPurchases, selectedYear, selectedQuarter, selectedMonth, activeFormType]);

  // Clean values combining manual overrides and compiled values.
  // Uses vatableNetSales (net-of-VAT, VATable entries only) rather than the gross
  // salesTotal, since output tax must be computed on the net taxable base, not gross.
  const activeVatSales = manualVatSales !== '' ? parseFloat(manualVatSales) || 0 : compiledData.vatableNetSales;
  const activeZeroSales = parseFloat(manualZeroSales) || 0;
  const activeExemptSales = parseFloat(manualExemptSales) || 0;
  const activeTotalSalesLine = activeVatSales + activeZeroSales + activeExemptSales;
  const activeOutputTax = activeVatSales * 0.12;

  const activeCarryOver = parseFloat(manualCarryOverInput) || 0;
  const activeInputTax = compiledData.purchasesInputTax;
  const totalAvailableInput = activeCarryOver + activeInputTax;
  const activeWithholding = parseFloat(manualWithholdingCredits) || 0;

  // Final VAT Payable
  const vatPayableValue = Math.max(0, activeOutputTax - totalAvailableInput - activeWithholding);

  // Form 1701Q calculations (Quarterly Income)
  const grossIncome1701 = compiledData.salesTotal;
  const operatingCost1701 = manualOperatingCost !== '' ? parseFloat(manualOperatingCost) || 0 : compiledData.expensesTotal;
  
  // 1701Q Tax computed
  const taxDue1701 = useMemo(() => {
    if (is8PercentRate) {
      // 8% tax rate option on gross revenues over 250k
      const taxable = Math.max(0, grossIncome1701 - 250000);
      return taxable * 0.08;
    } else {
      // Graduated Income Tax Rates (simplification based on 2026 TRAIN Law Graduated Rates)
      // Annualized/Quarterly threshold:
      // - Under 250k: 0
      // - 250k to 400k: 15% of excess over 250k
      // - 400k to 800k: 22,500 + 20% of excess over 400k
      // - 800k to 2M: 102,500 + 25% of excess over 800k
      // - 2M to 8M: 402,500 + 30% of excess over 2M
      // - Over 8M: 2,202,500 + 35% of excess over 8M
      // (Quarterly amounts scaled to quarter since it is quarterly return)
      const quarterlyNet = Math.max(0, grossIncome1701 - operatingCost1701);
      const annualEquiv = quarterlyNet * 4;
      let annualTax = 0;
      if (annualEquiv <= 250000) {
        annualTax = 0;
      } else if (annualEquiv <= 400000) {
        annualTax = (annualEquiv - 250000) * 0.15;
      } else if (annualEquiv <= 800000) {
        annualTax = 22500 + (annualEquiv - 400000) * 0.20;
      } else if (annualEquiv <= 2000000) {
        annualTax = 102500 + (annualEquiv - 800000) * 0.25;
      } else if (annualEquiv <= 8000000) {
        annualTax = 402500 + (annualEquiv - 2000000) * 0.30;
      } else {
        annualTax = 2202500 + (annualEquiv - 8000000) * 0.35;
      }
      return annualTax / 4;
    }
  }, [grossIncome1701, operatingCost1701, is8PercentRate]);

  // Form 2551Q Percentage Tax calculations
  const grossIncome2551Q = manualPercentageSales !== '' ? parseFloat(manualPercentageSales) || 0 : compiledData.salesTotal;
  const percentageTaxRate = 0.03; // Standard 3% Percentage tax
  const percentageTaxDue = grossIncome2551Q * percentageTaxRate;

  // Form 1601-C Compensation Calculation
  const totalSalaries = parseFloat(manualTotalSalaries) || 0;
  const nonTaxableSalaries = parseFloat(manualNonTaxableSalaries) || 0;
  const taxableCompensation = Math.max(0, totalSalaries - nonTaxableSalaries);
  
  // Tax withheld estimate (graduated table for payroll)
  const compensationTaxDue = useMemo(() => {
    if (taxableCompensation <= 0) return 0;
    // Average monthly withholding estimate
    const avgMonthlyComp = taxableCompensation;
    if (avgMonthlyComp <= 20833) return 0;
    if (avgMonthlyComp <= 33333) return (avgMonthlyComp - 20833) * 0.15;
    if (avgMonthlyComp <= 66667) return 1875 + (avgMonthlyComp - 33333) * 0.20;
    if (avgMonthlyComp <= 166667) return 8541.67 + (avgMonthlyComp - 66667) * 0.25;
    if (avgMonthlyComp <= 666667) return 33541.67 + (avgMonthlyComp - 166667) * 0.30;
    return 183541.67 + (avgMonthlyComp - 666667) * 0.35;
  }, [taxableCompensation]);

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

  return (
    <div className="w-full flex flex-col">
      <PageHeader title="Philippine BIR Tax Declarations" icon={<FileText className="text-blue-600 w-5 h-5" />} />
      <div className="px-4 md:px-6 pt-2 flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
        <span>BIR Tax Computation &amp; Certificates (Read-Only System Output)</span>
        <span>Run Date/Time: {new Date().toLocaleString('en-PH', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true })}</span>
      </div>
      <div className="p-4 md:p-6 flex-1">
      {birValidationErrors.length > 0 && canViewActiveBirForm && (
        <div className="mb-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
          <div className="font-bold mb-1">Validation — please fix before filing:</div>
          <ul className="list-disc list-inside space-y-0.5">{birValidationErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}
      {/* Offline eBIRForms Recreation & XML Generator — activated from BIR dropdown > eBIRForms */}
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
                    onClick={() => { if (!requirePaidForExport()) return; downloadEBirProfileXml(activeProfile, ebirForm); }}
                    disabled={!activeProfile?.tin}
                    title="Requires a TIN in the active Business/Client Information profile"
                    className="flex-1 min-w-[125px] px-3 py-2 text-[11px] font-black uppercase rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm disabled:opacity-50"
                  >
                    Profile XML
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
              onDownloadProfileXml={() => {
                if (!requirePaidForExport()) return;
                downloadEBirProfileXml(activeProfile, ebirForm);
              }}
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
