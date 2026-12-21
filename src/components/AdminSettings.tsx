import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ShieldAlert, Download, Users, RefreshCw, Mail, Calendar, LineChart, CheckCircle2, XCircle, Copy, Check, Ban, Trash2, FlaskConical, Play, AlertTriangle, Unlock, Clock, X, Shield, Wrench, Scale, ChevronRight } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { Modal } from './ui/Modal';
import { toast } from './ui/Toast';
import { getLocalTodayIso } from '../lib/utils';
import { resolveTaxpayerComplianceBlueprint } from '../lib/taxpayerComplianceMatrix';
import { useAccounting } from '../context/AccountingContext';
import { getEgressMetrics } from '../db/localDb';
import { Client } from '../types';
import { useAuth } from '../context/AuthContext';
import { loadAuditLog, fetchAuditLog, type AuditLogEntry, ALL_PERMISSIONS, ROLES, can } from '../lib/accessControl';
import { FEATURE_FLAGS, getFlags, setFeatureFlag, buildBackup, parseBackup } from '../lib/featureFlags';
import { VariantAssignmentsPanel } from './VariantAssignmentsPanel';
import { FEATURE_VISIBILITY_ITEMS, loadGlobalFeatureVisibility, saveFeatureVisibility, useFeatureVisibility, loadDeveloperFeatureRules, saveDeveloperFeatureRule, type FeatureAccessRule, type FeatureRuleScope } from '../lib/featureVisibility';
import { supabase } from '../lib/supabase';
import packageJson from '../../package.json';
import { AccountHealthMonitor } from './AccountHealthMonitor';
import { computeBusinessTax, computeIncomeTaxByRegime, resolveBusinessWorkflow } from '../lib/taxEngine';
import { getDefaultAccountsForIndustry } from '../lib/journalDefaults';

interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  userRole?: string;
  lastLogin?: any;
  updatedAt?: any;
  approved?: boolean;
  blocked?: boolean;
  subscriptionPlan?: string;
}

const DEV_ADMIN_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL || 'thugz.gerald13@gmail.com').trim().toLowerCase();

type TaxpayerProfile = {
  id: string; user_id: string; owner_email: string | null; owner_name: string | null; name: string;
  taxpayer_classification: string; taxpayer_sub_classification: string | null;
  vat_registration_type: string; income_tax_regime: string | null; deduction_method: string | null;
  percentage_tax_rate: number | null; taxpayer_tier: string; industry: string;
  category?: string | null; has_employees?: boolean | null; is_top_withholding_agent?: boolean | null;
};

const TAXPAYER_FIELDS = [
  { key: 'taxpayer_classification', label: 'Taxpayer classification', options: [['Individual','Individual'],['Non-Individual','Non-Individual']] },
  { key: 'taxpayer_sub_classification', label: 'Sub-classification', options: [['sole_proprietor','Sole Proprietor'],['professional','Professional'],['mixed_income','Mixed Income'],['corporation_regular','Regular Corporation'],['corporation_msme','MSME Corporation'],['domestic_corp','Domestic Corporation'],['msme_corp','MSME Corporation'],['opc','One Person Corporation'],['partnership','Partnership'],['gpp','General Professional Partnership'],['cooperative','Cooperative'],['non_profit_mixed','Exempt / Non-Profit Corp (Mixed — 1702-MX)'],['ecozone','PEZA / SBMA / Ecozone Corp (5% GIE — 1702-MX)']] },
  { key: 'vat_registration_type', label: 'VAT / business tax registration', options: [['vat','VAT Registered'],['non-vat','Non-VAT'],['exempt','VAT Exempt'],['zero-rated','Zero-Rated']] },
  { key: 'income_tax_regime', label: 'Income tax rate / regime', options: [['8_percent_flat','8% Flat Rate'],['graduated_itemized','Graduated – Itemized'],['graduated_osd','Graduated – 40% OSD'],['corp_20_msme','20% Corporate – MSME'],['corp_20_osd','20% Corporate – MSME OSD'],['corp_25_regular','25% Regular Corporate'],['corp_25_osd','25% Corporate – OSD'],['corp_gpp_exempt','GPP / Cooperative Exempt'],['corp_special_5','5% Special GIE (PEZA / SBMA / Ecozone)']] },
  { key: 'deduction_method', label: 'Deduction method', options: [['itemized','Itemized'],['osd','OSD'],['osd_40','40% OSD'],['none','None'],['none_8_percent','None – 8% Flat']] },
  { key: 'taxpayer_tier', label: 'Taxpayer tier', options: [['micro','Micro'],['small','Small'],['medium','Medium'],['large','Large']] },
  { key: 'industry', label: 'Industry type', options: [['retail','Retail / Trading'],['general-services','General Services'],['manufacturing','Manufacturing'],['construction','Construction']] },
] as const;

type TaxpayerTestInputs = {
  grossSales: number;
  grossPurchases: number;
  operatingExpenses: number;
  totalAssets: number;
  yearsOfOperation: number;
};

type TaxpayerTestResult = {
  category: string;
  option: string;
  passed: boolean;
  explanation: string;
  classification: string;
  subClassification: string;
  vat: string;
  incomeRegime: string;
  deductionMethod: string;
  tier: string;
  businessTax: number;
  businessTaxForm: string;
  incomeTax: number;
  incomeTaxForm: string;
  costSection: string;
  coaAccounts: number;
  withholdingDefaults: string;
  requiredForms: string;
};

const TAXPAYER_TEST_DIMENSIONS: Array<{ key: string; label: string; options: ReadonlyArray<readonly [string, string]> }> = [
  { key: 'taxpayer_classification', label: 'Taxpayer classification', options: [['Individual', 'Individual'], ['Non-Individual', 'Non-Individual']] },
  { key: 'taxpayer_sub_classification', label: 'Taxpayer sub-classification', options: [...TAXPAYER_FIELDS[1].options] },
  { key: 'vat_registration_type', label: 'VAT / business tax registration', options: [...TAXPAYER_FIELDS[2].options] },
  { key: 'income_tax_regime', label: 'Income tax rate / regime', options: [...TAXPAYER_FIELDS[3].options] },
  { key: 'deduction_method', label: 'Deduction method', options: [...TAXPAYER_FIELDS[4].options] },
  { key: 'percentage_tax_rate', label: 'Percentage tax rate', options: [['0', '0%'], ['0.01', '1%'], ['0.02', '2%'], ['0.03', '3%'], ['0.05', '5%']] },
  { key: 'taxpayer_tier', label: 'Taxpayer tier', options: [...TAXPAYER_FIELDS[5].options] },
  { key: 'industry', label: 'Industry type', options: [...TAXPAYER_FIELDS[6].options] },
  { key: 'category', label: 'Business / customer category', options: [['private', 'Private'], ['government', 'Government']] },
  { key: 'has_employees', label: 'Has employees', options: [['true', 'With employees'], ['false', 'Without employees']] },
  { key: 'is_top_withholding_agent', label: 'Top withholding agent status', options: [['true', 'Top withholding agent'], ['false', 'Not a top withholding agent']] },
];

const TEST_CATEGORY_OPTIONS = [
  { value: 'all', label: 'All categories' },
  ...TAXPAYER_TEST_DIMENSIONS.map(dimension => ({ value: dimension.key, label: dimension.label })),
];

function buildTaxpayerTestCandidate(base: TaxpayerProfile, fieldKey: string, value: string, inputs: TaxpayerTestInputs): Record<string, any> {
  const candidate: Record<string, any> = {
    taxpayerClassification: base.taxpayer_classification || 'Individual',
    taxpayerSubClassification: base.taxpayer_sub_classification || 'sole_proprietor',
    vatRegistrationType: base.vat_registration_type || 'non-vat',
    incomeTaxRegime: base.income_tax_regime || 'graduated_itemized',
    deductionMethod: base.deduction_method || 'itemized',
    percentageTaxRate: base.percentage_tax_rate ?? 0.03,
    taxpayerTier: base.taxpayer_tier || 'micro',
    industry: base.industry || 'general-services',
    category: 'private',
    hasEmployees: false,
    totalAssetsExcludingLand: inputs.totalAssets,
    yearsOfOperation: inputs.yearsOfOperation,
    sales: [{ amount: inputs.grossSales }],
  };

  const individualSubClasses = ['sole_proprietor', 'professional', 'mixed_income'];
  const corporateSubClasses = ['corporation_regular', 'corporation_msme', 'domestic_corp', 'msme_corp', 'opc', 'partnership', 'gpp', 'cooperative', 'non_profit_mixed', 'ecozone'];

  switch (fieldKey) {
    case 'taxpayer_classification':
      candidate.taxpayerClassification = value;
      candidate.taxpayerSubClassification = value === 'Individual' ? 'sole_proprietor' : 'corporation_msme';
      candidate.incomeTaxRegime = value === 'Individual' ? 'graduated_itemized' : 'corp_20_msme';
      break;
    case 'taxpayer_sub_classification':
      candidate.taxpayerSubClassification = value;
      candidate.taxpayerClassification = individualSubClasses.includes(value) ? 'Individual' : 'Non-Individual';
      candidate.incomeTaxRegime = individualSubClasses.includes(value)
        ? 'graduated_itemized'
        : value === 'gpp' || value === 'cooperative'
          ? 'corp_gpp_exempt'
          : value === 'ecozone'
            ? 'corp_special_5'
            : value === 'corporation_regular'
              ? 'corp_25_regular'
              : 'corp_20_msme';
      break;
    case 'vat_registration_type':
      candidate.vatRegistrationType = value;
      if (value === 'vat' && candidate.incomeTaxRegime === '8_percent_flat') candidate.incomeTaxRegime = 'graduated_itemized';
      break;
    case 'income_tax_regime':
      candidate.incomeTaxRegime = value;
      if (value.startsWith('corp_')) {
        candidate.taxpayerClassification = 'Non-Individual';
        candidate.taxpayerSubClassification = value === 'corp_gpp_exempt'
          ? 'gpp'
          : value === 'corp_special_5'
            ? 'ecozone'
            : value.startsWith('corp_25')
              ? 'corporation_regular'
              : 'corporation_msme';
      } else {
        candidate.taxpayerClassification = 'Individual';
        candidate.taxpayerSubClassification = 'sole_proprietor';
        if (value === '8_percent_flat') candidate.vatRegistrationType = 'non-vat';
      }
      break;
    case 'deduction_method':
      // Test the method independently. The production resolver derives the
      // regime from the method only when no explicit regime is supplied.
      delete candidate.incomeTaxRegime;
      candidate.deductionMethod = value;
      if (candidate.taxpayerClassification === 'Individual' && value === 'none_8_percent') {
        candidate.vatRegistrationType = 'non-vat';
      }
      if (!individualSubClasses.includes(candidate.taxpayerSubClassification) && !corporateSubClasses.includes(candidate.taxpayerSubClassification)) {
        candidate.taxpayerSubClassification = candidate.taxpayerClassification === 'Individual' ? 'sole_proprietor' : 'corporation_msme';
      }
      break;
    case 'percentage_tax_rate':
      // A percentage-tax scenario must be Non-VAT and not using a regime that
      // legally suppresses the percentage-tax workflow in this app.
      candidate.taxpayerClassification = 'Individual';
      candidate.taxpayerSubClassification = 'sole_proprietor';
      candidate.vatRegistrationType = 'non-vat';
      candidate.incomeTaxRegime = 'graduated_itemized';
      candidate.deductionMethod = 'itemized';
      candidate.percentageTaxRate = Number(value);
      break;
    case 'taxpayer_tier':
      candidate.taxpayerTier = value;
      break;
    case 'industry':
      candidate.industry = value;
      break;
    case 'category':
      candidate.category = value;
      break;
    case 'has_employees':
      candidate.hasEmployees = value === 'true';
      break;
    case 'is_top_withholding_agent':
      candidate.isTopWithholdingAgent = value === 'true';
      break;
  }

  return candidate;
}

function runTaxpayerCategoryTest(
  base: TaxpayerProfile,
  fieldKey: string,
  categoryLabel: string,
  optionValue: string,
  optionLabel: string,
  inputs: TaxpayerTestInputs,
): TaxpayerTestResult {
  const entity = buildTaxpayerTestCandidate(base, fieldKey, optionValue, inputs);
  const workflow = resolveBusinessWorkflow(entity);
  const businessTax = computeBusinessTax({
    grossSales: inputs.grossSales,
    grossPurchases: inputs.grossPurchases,
    vatRegistrationType: workflow.vatRegistrationType,
    incomeTaxRegime: workflow.incomeTaxRegime,
    percentageTaxRate: workflow.percentageTaxRate,
  });
  const incomeTax = computeIncomeTaxByRegime({
    grossSalesOrReceipts: inputs.grossSales,
    costOfSalesOrServices: inputs.grossPurchases,
    itemizedOperatingExpenses: inputs.operatingExpenses,
    taxpayerClassification: workflow.classification,
    taxpayerSubClassification: workflow.subClassification,
    vatRegistrationType: workflow.vatRegistrationType,
    incomeTaxRegime: workflow.incomeTaxRegime,
    deductionMethod: workflow.deductionMethod,
    totalAssetsExcludingLand: inputs.totalAssets,
    yearsOfOperation: inputs.yearsOfOperation,
  });
  const coaAccounts = getDefaultAccountsForIndustry(workflow.industry, 'numeric');

  let passed = true;
  let explanation = 'The selected option flowed through the workflow and computation engines.';
  switch (fieldKey) {
    case 'taxpayer_classification':
      passed = workflow.classification === optionValue && incomeTax.classification === optionValue;
      break;
    case 'taxpayer_sub_classification':
      passed = workflow.subClassification === optionValue && incomeTax.subClassification === optionValue;
      if (!passed) explanation = `The workflow resolved ${workflow.subClassification}, while the income-tax engine resolved ${incomeTax.subClassification}.`;
      break;
    case 'vat_registration_type':
      passed = workflow.vatRegistrationType === optionValue && businessTax.vatRegistrationType === optionValue;
      break;
    case 'income_tax_regime':
      passed = workflow.incomeTaxRegime === optionValue && incomeTax.regime === optionValue;
      if (!passed) explanation = `Requested ${optionValue}; effective workflow is ${workflow.incomeTaxRegime} and income-tax engine is ${incomeTax.regime}.`;
      break;
    case 'deduction_method': {
      const expectedMethod = optionValue === 'none_8_percent' ? 'none_8_percent' : optionValue === 'osd_40' ? 'osd_40' : 'itemized';
      passed = workflow.deductionMethod === expectedMethod && incomeTax.deductionMethod === expectedMethod;
      if (!passed || (optionValue === 'osd' || optionValue === 'none')) {
        passed = false;
        explanation = `The engine applies ${workflow.deductionMethod}; the selected value “${optionValue}” is not handled as a distinct method by the workflow resolver.`;
      }
      break;
    }
    case 'percentage_tax_rate':
      passed = Math.abs(workflow.percentageTaxRate - Number(optionValue)) < 0.000001
        && Math.abs(businessTax.percentageTaxRate - Number(optionValue)) < 0.000001;
      if (!passed) explanation = `Requested ${(Number(optionValue) * 100).toFixed(2)}%, but effective percentage tax is ${(workflow.percentageTaxRate * 100).toFixed(2)}%.`;
      break;
    case 'taxpayer_tier':
      passed = workflow.sizeTier === optionValue;
      break;
    case 'industry':
      passed = workflow.industry === optionValue && coaAccounts.length > 0 && Boolean(workflow.costSectionLabel);
      break;
    case 'category':
      passed = workflow.category === optionValue
        && (optionValue === 'government' ? workflow.requiredForms.includes('1600-VT') : !workflow.requiredForms.includes('1600-VT'));
      break;
    case 'has_employees':
      passed = workflow.hasEmployees === (optionValue === 'true')
        && workflow.requiredForms.includes('1601-C') === (optionValue === 'true');
      break;
    case 'is_top_withholding_agent':
      passed = workflow.isTopWithholdingAgent === (optionValue === 'true');
      break;
  }

  return {
    category: categoryLabel,
    option: optionLabel,
    passed,
    explanation,
    classification: incomeTax.classification,
    subClassification: incomeTax.subClassification,
    vat: workflow.vatLabel,
    incomeRegime: incomeTax.regime,
    deductionMethod: incomeTax.deductionMethod,
    tier: workflow.sizeTier,
    businessTax: businessTax.totalBusinessTaxPayable,
    businessTaxForm: businessTax.applicableForm,
    incomeTax: incomeTax.netIncomeTaxPayable,
    incomeTaxForm: incomeTax.applicableAnnualForm,
    costSection: workflow.costSectionLabel,
    coaAccounts: coaAccounts.length,
    withholdingDefaults: `${workflow.defaultPurchaseWhtAtc} / ${workflow.defaultServiceWhtAtc}${workflow.isTopWithholdingAgent ? ' · TWA' : ''}`,
    requiredForms: workflow.requiredForms.join(', '),
  };
}

function formatTestCurrency(value: number): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 2 }).format(value || 0);
}

// Masks a Supabase project URL down to just the host, e.g.
// "https://abcdefgh.supabase.co" -> "abcdefgh.supabase.co", so nothing
// beyond what's already visible in network requests gets shown/copied.
function maskSupabaseUrl(url: string | undefined): string {
  if (!url) return 'Not set';
  try {
    return new URL(url).host;
  } catch {
    return 'Invalid URL';
  }
}

function DiagSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-slate-800 rounded-xl overflow-hidden mb-6 page-panel">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40">
        <h4 className="text-sm font-bold text-slate-700 dark:text-slate-200">{title}</h4>
      </div>
      <div className="divide-y divide-slate-100 dark:divide-slate-700/60">{children}</div>
    </div>
  );
}

function DiagRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
      <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
      <span className="text-slate-800 dark:text-slate-100 font-mono text-xs text-right break-all">{value}</span>
    </div>
  );
}

function DiagStatusRow({
  label,
  ok,
  okText,
  failText,
  pending,
}: {
  label: string;
  ok: boolean | null;
  okText: string;
  failText: string;
  pending?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
      <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
      {pending || ok === null ? (
        <span className="flex items-center gap-1.5 text-slate-400 text-xs font-medium">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Checking...
        </span>
      ) : ok ? (
        <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs font-bold">
          <CheckCircle2 className="w-3.5 h-3.5" /> {okText}
        </span>
      ) : (
        <span className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400 text-xs font-bold">
          <XCircle className="w-3.5 h-3.5" /> {failText}
        </span>
      )}
    </div>
  );
}

function DiagnosticsTab() {
  const { clients, isSyncing, syncError } = useAccounting();
  const { user, isAdmin } = useAuth();

  const [dbReadOk, setDbReadOk] = useState<boolean | null>(null);
  const [dbLatencyMs, setDbLatencyMs] = useState<number | null>(null);
  const [supabaseOk, setSupabaseOk] = useState<boolean | null>(null);
  const [supabaseLatencyMs, setSupabaseLatencyMs] = useState<number | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [copied, setCopied] = useState(false);

  const runChecks = async () => {
    setSupabaseOk(null);
    setSupabaseLatencyMs(null);
    setDbReadOk(null);
    setDbLatencyMs(null);

    // Supabase reachability + round-trip latency via a minimal auth call
    // (doesn't touch any table, so it still works when signed out).
    const start = performance.now();
    try {
      const { error } = await supabase.auth.getSession();
      setSupabaseLatencyMs(Math.round(performance.now() - start));
      setSupabaseOk(!error);
    } catch {
      setSupabaseLatencyMs(Math.round(performance.now() - start));
      setSupabaseOk(false);
    }

    // Database read probe: a lightweight, non-destructive query against the
    // clients table to confirm the DB connection and RLS policies are working.
    const dbStart = performance.now();
    try {
      const { error } = await supabase.from('clients').select('id').limit(1);
      setDbLatencyMs(Math.round(performance.now() - dbStart));
      setDbReadOk(!error);
    } catch {
      setDbLatencyMs(Math.round(performance.now() - dbStart));
      setDbReadOk(false);
    }

    setCheckedAt(new Date());
  };

  useEffect(() => {
    runChecks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const recordCounts = useMemo(() => {
    const list = Object.values(clients) as Client[];
    return {
      clients: list.length,
      sales: list.reduce((sum, c) => sum + (c.sales?.length || 0), 0),
      purchases: list.reduce((sum, c) => sum + (c.purchases?.length || 0), 0),
      glEntries: list.reduce(
        (sum, c) => sum + (c.glAccounts || []).reduce((s, g) => s + (g.entries?.length || 0), 0),
        0
      ),
      files: list.reduce((sum, c) => sum + (c.files?.length || 0), 0),
    };
  }, [clients]);

  // Approximate size of the currently loaded client data (in-memory, sourced
  // entirely from Supabase) rather than any on-device browser storage.
  const dataUsageKb = useMemo(() => {
    try {
      const bytes = new Blob([JSON.stringify(clients)]).size;
      return (bytes / 1024).toFixed(1);
    } catch {
      return 'N/A';
    }
  }, [clients]);

  const envReport = useMemo(() => {
    return [
      `CapotBooks Diagnostics — ${new Date().toISOString()}`,
      `App version: ${packageJson.version}`,
      `Supabase project: ${maskSupabaseUrl(import.meta.env.VITE_SUPABASE_URL as string)}`,
      `Build mode: ${import.meta.env.MODE}`,
      `User: ${user?.email || 'signed out'}`,
      `Admin: ${isAdmin}`,
      `Browser: ${navigator.userAgent}`,
      `Screen: ${window.screen.width}x${window.screen.height}`,
      `Viewport: ${window.innerWidth}x${window.innerHeight}`,
      `Online: ${navigator.onLine}`,
      `Local cache hit ratio: ${(getEgressMetrics().hitRatio * 100).toFixed(1)}%`,
      `Bytes served locally (rows): ${(getEgressMetrics().cacheHitBytes / 1024).toFixed(0)} KB`,
      `Bytes fetched from network: ${(getEgressMetrics().networkBytes / 1024).toFixed(0)} KB`,
      `Blob cache hits (attachments): ${(getEgressMetrics().blobCacheHitBytes / 1024).toFixed(0)} KB`,
      `Supabase reachable: ${supabaseOk} (${supabaseLatencyMs ?? '—'} ms)`,
      `Database read OK: ${dbReadOk} (${dbLatencyMs ?? '—'} ms)`,
      `Loaded client data size: ${dataUsageKb} KB`,
      `Clients: ${recordCounts.clients}, Sales: ${recordCounts.sales}, Purchases: ${recordCounts.purchases}, GL entries: ${recordCounts.glEntries}, Files: ${recordCounts.files}`,
      `Last sync error: ${syncError || 'none'}`,
    ].join('\n');
  }, [supabaseOk, supabaseLatencyMs, dbReadOk, dbLatencyMs, dataUsageKb, recordCounts, syncError, user, isAdmin]);

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(envReport);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable — report is still visible on screen either way.
    }
  };

  return (
    <div>
      <div className="flex justify-between items-center mb-6">
        <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">System &amp; Environment</h3>
        <div className="flex items-center gap-2">
          <button
            onClick={handleCopyReport}
            className="flex items-center gap-2 px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold transition-all active:scale-95"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy Report'}
          </button>
          <button
            onClick={runChecks}
            className="flex items-center gap-2 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-md transition-all active:scale-95"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Re-run Checks
          </button>
        </div>
      </div>

      <DiagSection title="Connection Status">
        <DiagStatusRow
          label="Supabase API"
          ok={supabaseOk}
          okText={`Reachable (${supabaseLatencyMs ?? '—'} ms)`}
          failText="Unreachable"
        />
        <DiagStatusRow
          label="Database read (clients table)"
          ok={dbReadOk}
          okText={`Reachable (${dbLatencyMs ?? '—'} ms)`}
          failText="Unavailable"
        />
        <DiagStatusRow
          label="Last cloud sync"
          ok={!syncError}
          okText={isSyncing ? 'Syncing...' : 'OK'}
          failText={syncError || 'Error'}
          pending={isSyncing}
        />
        <DiagRow label="Checked at" value={checkedAt ? checkedAt.toLocaleTimeString() : '—'} />
      </DiagSection>

      <DiagSection title="App">
        <DiagRow label="Version" value={packageJson.version} />
        <DiagRow label="Build mode" value={import.meta.env.MODE} />
        <DiagRow label="Supabase project" value={maskSupabaseUrl(import.meta.env.VITE_SUPABASE_URL as string)} />
      </DiagSection>

      <DiagSection title="Session">
        <DiagRow label="Signed in as" value={user?.email || 'Signed out'} />
        <DiagRow label="Admin (developer) access" value={isAdmin ? 'Yes' : 'No'} />
      </DiagSection>

      <DiagSection title="Data">
        <DiagRow label="Clients loaded" value={String(recordCounts.clients)} />
        <DiagRow label="Sales records" value={String(recordCounts.sales)} />
        <DiagRow label="Purchase records" value={String(recordCounts.purchases)} />
        <DiagRow label="GL entries" value={String(recordCounts.glEntries)} />
        <DiagRow label="Files stored" value={String(recordCounts.files)} />
        <DiagRow label="Loaded data size" value={`${dataUsageKb} KB`} />
      </DiagSection>

      <DiagSection title="Browser / Environment">
        <DiagRow label="User agent" value={navigator.userAgent} />
        <DiagRow label="Screen size" value={`${window.screen.width} x ${window.screen.height}`} />
        <DiagRow label="Viewport size" value={`${window.innerWidth} x ${window.innerHeight}`} />
        <DiagRow label="Online" value={navigator.onLine ? 'Yes' : 'No'} />
      </DiagSection>
    </div>
  );
}

function TaxpayerTestBench({ profile }: { profile: TaxpayerProfile | null }) {
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [inputs, setInputs] = useState<TaxpayerTestInputs>({
    grossSales: 2400000,
    grossPurchases: 900000,
    operatingExpenses: 450000,
    totalAssets: 50000000,
    yearsOfOperation: 5,
  });
  const [results, setResults] = useState<TaxpayerTestResult[]>([]);
  const [testedAt, setTestedAt] = useState<Date | null>(null);
  const [testError, setTestError] = useState('');

  const runTests = () => {
    if (!profile) {
      setTestError('Select a taxpayer workspace before running the tests.');
      return;
    }

    setTestError('');
    const dimensions = selectedCategory === 'all'
      ? TAXPAYER_TEST_DIMENSIONS
      : TAXPAYER_TEST_DIMENSIONS.filter(dimension => dimension.key === selectedCategory);
    const nextResults: TaxpayerTestResult[] = [];

    dimensions.forEach(dimension => {
      dimension.options.forEach(([value, label]) => {
        try {
          nextResults.push(runTaxpayerCategoryTest(profile, dimension.key, dimension.label, value, label, inputs));
        } catch (error) {
          nextResults.push({
            category: dimension.label,
            option: label,
            passed: false,
            explanation: error instanceof Error ? error.message : String(error),
            classification: '—',
            subClassification: '—',
            vat: '—',
            incomeRegime: '—',
            deductionMethod: '—',
            tier: '—',
            businessTax: 0,
            businessTaxForm: 'ERROR',
            incomeTax: 0,
            incomeTaxForm: 'ERROR',
            costSection: '—',
            coaAccounts: 0,
            withholdingDefaults: '—',
            requiredForms: '—',
          });
        }
      });
    });

    setResults(nextResults);
    setTestedAt(new Date());
  };

  const passedCount = results.filter(result => result.passed).length;
  const failedCount = results.length - passedCount;
  const totalAllOptions = TAXPAYER_TEST_DIMENSIONS.reduce((sum, dimension) => sum + dimension.options.length, 0);

  return (
    <section className="mb-8 rounded-2xl border border-cyan-200 dark:border-cyan-900 bg-white dark:bg-slate-900 p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-cyan-50 dark:bg-cyan-950/50 p-2 text-cyan-700 dark:text-cyan-300"><FlaskConical className="w-5 h-5" /></div>
          <div>
            <h4 className="font-bold text-slate-800 dark:text-slate-100">Taxpayer Category Test Bench</h4>
            <p className="text-xs text-slate-500 mt-1">Test every option against the live tax workflow and computation functions using sample transactions. Tests never save or modify a client workspace.</p>
          </div>
        </div>
        <span className="text-[10px] rounded-full px-2.5 py-1 bg-cyan-50 dark:bg-cyan-950 text-cyan-700 dark:text-cyan-300 font-bold">{totalAllOptions} available option tests</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Category to test
          <select className="form-input w-full mt-1" value={selectedCategory} onChange={event => setSelectedCategory(event.target.value)}>
            {TEST_CATEGORY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Sample gross sales / receipts (₱)
          <input className="form-input w-full mt-1" type="number" min="0" step="1000" value={inputs.grossSales} onChange={event => setInputs(current => ({ ...current, grossSales: Math.max(0, Number(event.target.value) || 0) }))} />
        </label>
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Sample gross purchases / cost (₱)
          <input className="form-input w-full mt-1" type="number" min="0" step="1000" value={inputs.grossPurchases} onChange={event => setInputs(current => ({ ...current, grossPurchases: Math.max(0, Number(event.target.value) || 0) }))} />
        </label>
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Sample operating expenses (₱)
          <input className="form-input w-full mt-1" type="number" min="0" step="1000" value={inputs.operatingExpenses} onChange={event => setInputs(current => ({ ...current, operatingExpenses: Math.max(0, Number(event.target.value) || 0) }))} />
        </label>
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Sample assets excluding land (₱)
          <input className="form-input w-full mt-1" type="number" min="0" step="100000" value={inputs.totalAssets} onChange={event => setInputs(current => ({ ...current, totalAssets: Math.max(0, Number(event.target.value) || 0) }))} />
        </label>
        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Years of operation
          <input className="form-input w-full mt-1" type="number" min="1" step="1" value={inputs.yearsOfOperation} onChange={event => setInputs(current => ({ ...current, yearsOfOperation: Math.max(1, Number(event.target.value) || 1) }))} />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <button type="button" onClick={runTests} disabled={!profile} className="inline-flex items-center gap-2 rounded-lg bg-cyan-700 hover:bg-cyan-800 text-white px-4 py-2.5 text-xs font-bold disabled:opacity-50">
          <Play className="w-3.5 h-3.5" /> Run {selectedCategory === 'all' ? `all ${totalAllOptions} tests` : 'category tests'}
        </button>
        <button type="button" onClick={() => { setResults([]); setTestedAt(null); setTestError(''); }} disabled={!results.length} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300 disabled:opacity-40">Clear results</button>
        {testedAt && <span className="text-[10px] text-slate-400">Last run: {testedAt.toLocaleString()}</span>}
      </div>

      {testError && <div className="mb-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 p-3 text-xs text-rose-700 dark:text-rose-300">{testError}</div>}

      {results.length > 0 && <>
        <div className="flex flex-wrap items-center gap-3 mb-3 text-xs">
          <span className="font-bold text-slate-700 dark:text-slate-200">{results.length} scenarios executed</span>
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="w-3.5 h-3.5" /> {passedCount} passed</span>
          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="w-3.5 h-3.5" /> {failedCount} need review</span>
        </div>
        <div className="max-h-[560px] overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
          <table className="min-w-[1120px] w-full text-[11px]">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-300">
              <tr>
                <th className="text-left p-2.5">Category / option</th>
                <th className="text-left p-2.5">Result</th>
                <th className="text-left p-2.5">Effective taxpayer</th>
                <th className="text-left p-2.5">VAT / income tax</th>
                <th className="text-right p-2.5">Business tax</th>
                <th className="text-right p-2.5">Income tax payable</th>
                <th className="text-left p-2.5">BIR forms</th>
                <th className="text-left p-2.5">Industry / COA</th>
                <th className="text-left p-2.5">Withholding defaults</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {results.map((result, index) => <tr key={`${result.category}-${result.option}-${index}`} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                <td className="p-2.5"><div className="font-bold text-slate-700 dark:text-slate-200">{result.category}</div><div className="text-slate-500 mt-0.5">{result.option}</div></td>
                <td className="p-2.5">
                  <span className={`inline-flex items-center gap-1 font-bold ${result.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {result.passed ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}{result.passed ? 'PASS' : 'REVIEW'}
                  </span>
                  {!result.passed && <div className="max-w-[230px] whitespace-normal text-[10px] text-amber-700 dark:text-amber-300 mt-1">{result.explanation}</div>}
                </td>
                <td className="p-2.5"><div>{result.classification}</div><div className="text-slate-500">{result.subClassification}</div><div className="text-slate-500">Tier: {result.tier}</div></td>
                <td className="p-2.5"><div>{result.vat}</div><div className="text-slate-500">{result.incomeRegime}</div><div className="text-slate-500">Deduction: {result.deductionMethod}</div></td>
                <td className="p-2.5 text-right tabular-nums">{formatTestCurrency(result.businessTax)}<div className="text-slate-500">{result.businessTaxForm}</div></td>
                <td className="p-2.5 text-right tabular-nums">{formatTestCurrency(result.incomeTax)}<div className="text-slate-500">{result.incomeTaxForm}</div></td>
                <td className="p-2.5"><div>{result.businessTaxForm}</div><div className="text-slate-500">{result.incomeTaxForm}</div><div className="max-w-[220px] whitespace-normal text-slate-400 mt-1">{result.requiredForms}</div></td>
                <td className="p-2.5"><div>{result.costSection}</div><div className="text-slate-500">{result.coaAccounts} default accounts</div></td>
                <td className="p-2.5">{result.withholdingDefaults}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[10px] text-slate-400">PASS means the selected value is reflected in the tested workflow and calculation output. REVIEW means the option is normalized, unsupported, or behaves differently across engines; inspect the explanation before using it.</p>
      </>}
      {!results.length && <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center text-xs text-slate-400">Choose a category or “All categories,” adjust the sample amounts, then run the tests to see how each option affects tax calculations, BIR forms, and industry account presets.</div>}
    </section>
  );
}

export type AdminConfigSection =
  | 'overview'
  | 'taxpayer-config'
  | 'users'
  | 'access-controls'
  | 'tools'
  | 'diagnostics';

const ADMIN_SECTION_NAV: Array<{
  id: AdminConfigSection;
  path: string;
  shortLabel: string;
  title: string;
  description: string;
}> = [
  {
    id: 'overview',
    path: '/developertools/systemconfig',
    shortLabel: 'Overview',
    title: 'Developer System Config',
    description: 'Central index for taxpayer setup, users & audit, access controls, developer tools, and diagnostics.',
  },
  {
    id: 'taxpayer-config',
    path: '/developertools/systemconfig/taxpayer-config',
    shortLabel: 'Taxpayer Config',
    title: 'Taxpayer Config & Test Bench',
    description: 'Manage cross-account taxpayer classifications and run compliance matrix tests.',
  },
  {
    id: 'users',
    path: '/developertools/systemconfig/users',
    shortLabel: 'Users, Health & Audit',
    title: 'Users, Health & Audit',
    description: 'Manage registered accounts, approvals, temporary unlocks, account health, permissions, and audit trail.',
  },
  {
    id: 'access-controls',
    path: '/developertools/systemconfig/access-controls',
    shortLabel: 'Access Controls',
    title: 'Access Controls & UI Variants',
    description: 'Configure global feature visibility, plan/user feature access overrides, and UI variant assignments.',
  },
  {
    id: 'tools',
    path: '/developertools/systemconfig/tools',
    shortLabel: 'Dev Tools & Status',
    title: 'Developer Tools & System Status',
    description: 'Switch active role views, toggle local feature flags, run backups/restores, and check live system status.',
  },
  {
    id: 'diagnostics',
    path: '/developertools/diagnostics',
    shortLabel: 'Diagnostics',
    title: 'Developer Diagnostics',
    description: 'Inspect runtime environment, Supabase egress metrics, and client connectivity diagnostics.',
  },
];

function resolveAdminSection(pathname: string, explicit?: AdminConfigSection): AdminConfigSection {
  if (explicit) return explicit;
  const norm = pathname.replace(/\/+$/, '');
  if (norm.endsWith('/diagnostics')) return 'diagnostics';
  if (norm.endsWith('/systemconfig/taxpayer-config')) return 'taxpayer-config';
  if (norm.endsWith('/systemconfig/users')) return 'users';
  if (norm.endsWith('/systemconfig/access-controls')) return 'access-controls';
  if (norm.endsWith('/systemconfig/tools')) return 'tools';
  return 'overview';
}

export function AdminSettings({ section }: { section?: AdminConfigSection } = {}) {
  const { currentClient } = useAccounting();
  const { isAdmin, userRole, setUserRole } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const activeSection = resolveAdminSection(location.pathname, section);
  const sectionMeta = ADMIN_SECTION_NAV.find((item) => item.id === activeSection) || ADMIN_SECTION_NAV[0];

  const needsUsers = activeSection === 'overview' || activeSection === 'users' || activeSection === 'access-controls' || activeSection === 'tools';
  const needsTaxpayers = activeSection === 'overview' || activeSection === 'taxpayer-config';
  const needsTempUnlocks = activeSection === 'overview' || activeSection === 'users';
  const needsAudit = activeSection === 'users';
  const needsAccessControls = activeSection === 'overview' || activeSection === 'access-controls';
  const needsDbCheck = activeSection === 'overview' || activeSection === 'tools' || activeSection === 'diagnostics';

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [taxpayerProfiles, setTaxpayerProfiles] = useState<TaxpayerProfile[]>([]);
  const [selectedTaxpayerId, setSelectedTaxpayerId] = useState('');
  const [taxpayerDraft, setTaxpayerDraft] = useState<TaxpayerProfile | null>(null);
  const [taxpayerLoading, setTaxpayerLoading] = useState(false);
  const [taxpayerSaving, setTaxpayerSaving] = useState(false);

  // ---- T025: feature visibility & targeted access rules ----
  useFeatureVisibility();
  const [featureVisibility, setFeatureVisibility] = useState<Record<string, boolean>>({});
  const [featureVisibilitySaving, setFeatureVisibilitySaving] = useState(false);
  const [featureAccessRules, setFeatureAccessRules] = useState<FeatureAccessRule[]>([]);
  const [featureAccessRulesLoading, setFeatureAccessRulesLoading] = useState(false);
  const [featureAccessRulesSaving, setFeatureAccessRulesSaving] = useState(false);
  const [featureAccessRulesError, setFeatureAccessRulesError] = useState('');
  const [featureRuleScope, setFeatureRuleScope] = useState<FeatureRuleScope>('plan');
  const [selectedFeaturePlan, setSelectedFeaturePlan] = useState('free');
  const [selectedFeatureUser, setSelectedFeatureUser] = useState('');

  useEffect(() => {
    if (!isAdmin || !needsAccessControls) return;
    let active = true;
    loadGlobalFeatureVisibility()
      .then(settings => { if (active) setFeatureVisibility(settings); })
      .catch(error => console.warn('[Feature visibility] Could not load global settings:', error));
    return () => { active = false; };
  }, [isAdmin, needsAccessControls]);

  const toggleVisibleFeature = async (id: string) => {
    const next = { ...featureVisibility, [id]: featureVisibility[id] === false };
    setFeatureVisibilitySaving(true);
    try { await saveFeatureVisibility(next); setFeatureVisibility(next); }
    catch (error) { toast.error(`Could not save feature visibility: ${error instanceof Error ? error.message : String(error)}`); }
    finally { setFeatureVisibilitySaving(false); }
  };

  useEffect(() => {
    if (!isAdmin || !needsAccessControls) return;
    let active = true;
    setFeatureAccessRulesLoading(true);
    loadDeveloperFeatureRules()
      .then(rows => { if (active) { setFeatureAccessRules(rows); setFeatureAccessRulesError(''); } })
      .catch(error => { if (active) setFeatureAccessRulesError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (active) setFeatureAccessRulesLoading(false); });
    return () => { active = false; };
  }, [isAdmin, needsAccessControls]);

  const featurePlanOptions = useMemo(() => {
    const labels: Record<string, string> = {
      free: 'Free / Trial',
      essentials: 'Business Essentials',
      retail: 'Retail & Trading',
      business_pro: 'Business Pro',
      practice_starter: 'Practice Starter (10 Clients)',
      practice_pro: 'Practice Pro (30 Clients)',
      firm_unlimited: 'Firm Unlimited',
      practice: 'Accountant Practice (Legacy)',
      starter: 'Starter (Legacy)',
      pro: 'Pro (Legacy)',
      enterprise: 'Enterprise (Legacy)',
    };
    const keys = new Set(['free', 'essentials', 'retail', 'business_pro', 'practice_starter', 'practice_pro', 'firm_unlimited']);
    users.forEach(user => { if (user.subscriptionPlan) keys.add(user.subscriptionPlan.trim().toLowerCase()); });
    return [...keys].filter(Boolean).sort((a, b) => a === 'free' ? -1 : b === 'free' ? 1 : a.localeCompare(b)).map(value => ({
      value,
      label: labels[value] || value.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()),
    }));
  }, [users]);

  const selectedFeatureTarget = featureRuleScope === 'plan'
    ? selectedFeaturePlan
    : selectedFeatureUser;
  const selectedFeatureUserProfile = users.find(user => user.uid === selectedFeatureUser);
  const getFeatureRule = (scope: FeatureRuleScope, key: string, featureId: string) =>
    featureAccessRules.find(rule => rule.scope_type === scope && rule.scope_key === key && rule.feature_id === featureId);

  const changeTargetedFeatureRule = async (featureId: string, value: string) => {
    if (!selectedFeatureTarget) return;
    const enabled = value === 'inherit' ? null : value === 'enabled';
    setFeatureAccessRulesSaving(true);
    setFeatureAccessRulesError('');
    try {
      await saveDeveloperFeatureRule(featureRuleScope, selectedFeatureTarget, featureId, enabled);
      setFeatureAccessRules(current => [
        ...current.filter(rule => !(rule.scope_type === featureRuleScope && rule.scope_key === selectedFeatureTarget && rule.feature_id === featureId)),
        ...(enabled === null ? [] : [{ scope_type: featureRuleScope, scope_key: selectedFeatureTarget, feature_id: featureId, enabled } as FeatureAccessRule]),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFeatureAccessRulesError(message);
      toast.error(`Could not save targeted feature access: ${message}`);
    } finally {
      setFeatureAccessRulesSaving(false);
    }
  };

  const [flags, setFlags] = useState<Record<string, boolean>>(() => getFlags());
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>(() => loadAuditLog());
  const [auditLoading, setAuditLoading] = useState(false);

  const refreshAuditLogs = async () => {
    setAuditLoading(true);
    try {
      const rows = await fetchAuditLog(currentClient?.id || undefined, 50);
      setAuditEntries(rows);
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    if (!isAdmin || !needsAudit) return;
    void refreshAuditLogs();
  }, [isAdmin, needsAudit, currentClient?.id]);

  const toggleFlag = (key: string) => { const v = !flags[key]; setFeatureFlag(key, v); setFlags(getFlags()); };
  const handleFullBackup = () => {
    const blob = new Blob([buildBackup({ users, localStorage: Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('capot.'))) })], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = `capot-backup-${getLocalTodayIso()}.json`; a.click(); URL.revokeObjectURL(url);
  };

  const [loading, setLoading] = useState(false);
  const [actionUserId, setActionUserId] = useState<string | null>(null);
  const [tempUnlocks, setTempUnlocks] = useState<Array<{ user_id: string; email: string | null; display_name: string | null; module: string; expires_at: string; annual_expires_at: string | null; billing_cycle: string | null }>>([]);
  const [tempUnlockModalUser, setTempUnlockModalUser] = useState<UserProfile | null>(null);
  const [tempUnlockHours, setTempUnlockHours] = useState<number>(24);
  const [tempUnlockModules, setTempUnlockModules] = useState<string[]>(['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance']);
  const [tempUnlockIncludeAnnual, setTempUnlockIncludeAnnual] = useState<boolean>(true);
  const [tempUnlockNotes, setTempUnlockNotes] = useState<string>('Temporary unlock for customization');
  const [tempUnlockSaving, setTempUnlockSaving] = useState<boolean>(false);
  const [confirmAction, setConfirmAction] = useState<{ kind: 'revoke_unlock' | 'delete_user'; user: UserProfile } | null>(null);
  const [healthMonitorUid, setHealthMonitorUid] = useState<string>('');
  const [dbConnectionOk, setDbConnectionOk] = useState<boolean | null>(null);

  // Verify the Supabase database connection is live when needed.
  useEffect(() => {
    if (!isAdmin || !needsDbCheck) return;
    let active = true;
    (async () => {
      try {
        const { error } = await supabase.from('clients').select('id').limit(1);
        if (active) setDbConnectionOk(!error);
      } catch {
        if (active) setDbConnectionOk(false);
      }
    })();
    return () => { active = false; };
  }, [isAdmin, needsDbCheck]);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, display_name, user_role, last_login, updated_at, approved, blocked, subscription_plan')
        .order('updated_at', { ascending: false });
      if (error) throw error;
      const userList = (data || []).map((row) => ({
        uid: row.id,
        email: row.email,
        displayName: row.display_name,
        userRole: row.user_role,
        lastLogin: row.last_login,
        updatedAt: row.updated_at,
        approved: !!row.approved,
        blocked: !!row.blocked,
        subscriptionPlan: row.subscription_plan || 'free',
      })) as UserProfile[];
      setUsers(userList);
      setSelectedFeatureUser(current => current || userList[0]?.uid || '');
    } catch (err) {
      console.error("Error fetching users:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin && needsUsers) {
      fetchUsers();
    }
  }, [isAdmin, needsUsers]);

  const fetchTaxpayerProfiles = async () => {
    setTaxpayerLoading(true);
    try {
      const { data, error } = await supabase.rpc('developer_list_taxpayer_profiles');
      if (error) throw error;
      const rows = (Array.isArray(data) ? data : []) as TaxpayerProfile[];
      setTaxpayerProfiles(rows);
      setSelectedTaxpayerId(current => current && rows.some(row => row.id === current) ? current : (rows[0]?.id || ''));
      setTaxpayerDraft(current => {
        const selected = rows.find(row => row.id === selectedTaxpayerId) || rows[0];
        return selected ? { ...selected } : current;
      });
    } catch (err) {
      console.error('Unable to load taxpayer profiles:', err);
      toast.error(`Unable to load taxpayer profiles. Apply scripts/developer_taxpayer_controls.sql first. ${err instanceof Error ? err.message : String(err)}`);
    } finally { setTaxpayerLoading(false); }
  };

  const fetchTempUnlocks = async () => {
    try {
      const { data, error } = await supabase.rpc('developer_list_temp_unlocks');
      if (!error && Array.isArray(data)) setTempUnlocks(data);
    } catch { /* ignore if migration not applied yet */ }
  };

  useEffect(() => {
    if (!isAdmin) return;
    if (needsTaxpayers) fetchTaxpayerProfiles();
    if (needsTempUnlocks) fetchTempUnlocks();
  }, [isAdmin, needsTaxpayers, needsTempUnlocks]);

  useEffect(() => {
    const selected = taxpayerProfiles.find(row => row.id === selectedTaxpayerId);
    setTaxpayerDraft(selected ? { ...selected } : null);
  }, [selectedTaxpayerId, taxpayerProfiles]);

  const saveTaxpayerProfile = async () => {
    if (!taxpayerDraft) return;
    const blueprint = resolveTaxpayerComplianceBlueprint({
      taxpayerClassification: taxpayerDraft.taxpayer_classification as any,
      taxpayerSubClassification: (taxpayerDraft.taxpayer_sub_classification || undefined) as any,
      vatRegistrationType: taxpayerDraft.vat_registration_type as any,
      incomeTaxRegime: (taxpayerDraft.income_tax_regime || undefined) as any,
      deductionMethod: (taxpayerDraft.deduction_method || undefined) as any,
      percentageTaxRate: taxpayerDraft.percentage_tax_rate ?? undefined,
      taxpayerTier: taxpayerDraft.taxpayer_tier as any,
      industry: taxpayerDraft.industry as any,
      category: (taxpayerDraft.category || 'private') as any,
      hasEmployees: taxpayerDraft.has_employees ?? true,
      isTopWithholdingAgent: taxpayerDraft.is_top_withholding_agent ?? false,
    });
    const blockingError = blueprint.guardrails.find((g) => g.severity === 'error');
    if (blockingError) {
      toast.error(`${blockingError.title}: ${blockingError.detail}`);
      return;
    }

    setTaxpayerSaving(true);
    try {
      const baseArgs = {
        p_client_id: taxpayerDraft.id,
        p_taxpayer_classification: taxpayerDraft.taxpayer_classification,
        p_taxpayer_sub_classification: taxpayerDraft.taxpayer_sub_classification || '',
        p_vat_registration_type: taxpayerDraft.vat_registration_type,
        p_income_tax_regime: taxpayerDraft.income_tax_regime || '',
        p_deduction_method: taxpayerDraft.deduction_method || '',
        p_percentage_tax_rate: taxpayerDraft.percentage_tax_rate,
        p_taxpayer_tier: taxpayerDraft.taxpayer_tier,
        p_industry: taxpayerDraft.industry,
      };
      let { error } = await supabase.rpc('developer_update_taxpayer_profile', {
        ...baseArgs,
        p_category: taxpayerDraft.category || 'private',
        p_has_employees: taxpayerDraft.has_employees ?? true,
        p_is_top_withholding_agent: taxpayerDraft.is_top_withholding_agent ?? false,
      });
      if (error && /could not find the function|function.*does not exist/i.test(String(error.message || ''))) {
        const retry = await supabase.rpc('developer_update_taxpayer_profile', baseArgs);
        error = retry.error;
      }
      if (error) throw error;
      toast.success('Taxpayer profile updated successfully.');
      await fetchTaxpayerProfiles();
    } catch (err) {
      console.error('Taxpayer profile update failed:', err);
      toast.error(`Failed to update taxpayer profile: ${err instanceof Error ? err.message : String(err)}`);
    } finally { setTaxpayerSaving(false); }
  };

  const handleBackup = () => {
    const dataStr = JSON.stringify(users, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `capotbooks_users_backup_${getLocalTodayIso()}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const getErrorMessage = (err: unknown): string => {
    if (err instanceof Error && err.message) return err.message;
    if (typeof err === 'object' && err !== null) {
      const e = err as { message?: unknown; details?: unknown; hint?: unknown };
      const parts = [e.message, e.details, e.hint]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (parts.length > 0) return parts.join(' — ');
    }
    return String(err);
  };

  const handleToggleApproval = async (uid: string, approve: boolean) => {
    setActionUserId(uid);
    try {
      const { error } = await supabase.rpc('set_user_approved', {
        p_target_user_id: uid,
        p_approved: approve,
      });
      if (error) throw error;
      await fetchUsers();
    } catch (err) {
      console.error('Approval toggle failed:', err);
      const message = getErrorMessage(err);
      toast.error(`Failed to ${approve ? 'approve' : 'revoke'} user: ${message}`);
    } finally {
      setActionUserId(null);
    }
  };

  const handleToggleBlocked = async (uid: string, blocked: boolean) => {
    setActionUserId(uid);
    try {
      const { error } = await supabase.rpc('set_user_blocked', {
        p_target_user_id: uid,
        p_blocked: blocked,
      });
      if (error) throw error;
      await fetchUsers();
    } catch (err) {
      console.error('Block toggle failed:', err);
      const message = getErrorMessage(err);
      toast.error(`Failed to ${blocked ? 'block' : 'unblock'} user: ${message}`);
    } finally {
      setActionUserId(null);
    }
  };

  const handleGrantTempUnlock = async () => {
    if (!tempUnlockModalUser) return;
    if (tempUnlockModules.length === 0) {
      toast.warning('Select at least one module to temporarily unlock.');
      return;
    }
    setTempUnlockSaving(true);
    try {
      const { error } = await supabase.rpc('developer_grant_temp_unlock', {
        p_target_user_id: tempUnlockModalUser.uid,
        p_modules: tempUnlockModules,
        p_duration_hours: Math.max(1, Math.min(2160, Math.round(tempUnlockHours || 24))),
        p_include_annual: tempUnlockIncludeAnnual,
        p_bundle: null,
        p_notes: tempUnlockNotes.trim() || null,
      });
      if (error) throw error;
      await fetchTempUnlocks();
      setTempUnlockModalUser(null);
      toast.success(`Temporarily unlocked ${tempUnlockModules.length} module(s) for ${tempUnlockModalUser.email} (${tempUnlockHours}h).`);
    } catch (err) {
      console.error('Temp unlock failed:', err);
      toast.error(`Temp unlock failed. Apply scripts/developer_unlock_and_offline_payment.sql first. ${((err as any)?.message || (err as any)?.details || String(err))}`);
    } finally {
      setTempUnlockSaving(false);
    }
  };

  const handleRevokeTempUnlock = (target: UserProfile) => {
    setConfirmAction({ kind: 'revoke_unlock', user: target });
  };

  const handleDeleteUser = (target: UserProfile) => {
    setConfirmAction({ kind: 'delete_user', user: target });
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const { kind, user: target } = confirmAction;
    setConfirmAction(null);
    setActionUserId(target.uid);
    try {
      if (kind === 'revoke_unlock') {
        const { error } = await supabase.rpc('developer_revoke_temp_unlock', {
          p_target_user_id: target.uid,
          p_modules: null,
        });
        if (error) throw error;
        await fetchTempUnlocks();
        toast.success(`Revoked temporary unlock for ${target.email}.`);
      } else {
        const { error } = await supabase.rpc('delete_user_account', {
          p_target_user_id: target.uid,
        });
        if (error) {
          const msg = getErrorMessage(error);
          if (/function.*does not exist|could not find/i.test(msg)) {
            throw new Error('The delete_user_account server migration is not applied yet. Run scripts/fix_permanent_account_deletion.sql in your Supabase SQL Editor first.');
          }
          throw new Error(msg);
        }
        await Promise.all([fetchUsers(), fetchTaxpayerProfiles()]);
        toast.success(`Deleted user account ${target.email}.`);
      }
    } catch (err) {
      console.error(`${kind} failed:`, err);
      toast.error(`${kind === 'revoke_unlock' ? 'Revoke failed' : 'Failed to delete user'}: ${getErrorMessage(err)}`);
    } finally {
      setActionUserId(null);
    }
  };

  const pendingApprovalsCount = useMemo(
    () => users.filter(u => !u.approved && !u.blocked && u.email?.toLowerCase() !== DEV_ADMIN_EMAIL).length,
    [users],
  );
  const activeTempUnlockUsersCount = useMemo(
    () => new Set(tempUnlocks.map(t => t.user_id)).size,
    [tempUnlocks],
  );
  const globallyHiddenCount = useMemo(
    () => Object.values(featureVisibility).filter(v => v === false).length,
    [featureVisibility],
  );

  if (!isAdmin) return null;

  return (
    <div className="w-full flex flex-col">
      <PageHeader title={sectionMeta.title} icon={<ShieldAlert className="text-emerald-500" />} />
      <div className="p-4 md:p-6 flex-1 min-w-0">
        <div className="mx-auto w-full max-w-[1600px] space-y-5">

          {/* Hero banner */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-slate-900 to-slate-800 text-white p-5 md:p-6 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-300">Developer workspace</p>
                <h2 className="mt-1 text-xl md:text-2xl font-black tracking-tight">{sectionMeta.title}</h2>
                <p className="mt-1 text-sm text-slate-300">{sectionMeta.description}</p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                {needsUsers && (
                  <span className="rounded-full bg-white/10 px-3 py-1.5">{users.length} registered users</span>
                )}
                {needsTaxpayers && (
                  <span className="rounded-full bg-white/10 px-3 py-1.5">{taxpayerProfiles.length} workspaces</span>
                )}
                {needsDbCheck && (
                  <span className={`rounded-full px-3 py-1.5 ${dbConnectionOk === false ? 'bg-rose-500/20 text-rose-200' : 'bg-emerald-500/20 text-emerald-200'}`}>
                    {dbConnectionOk === null ? 'Checking database' : dbConnectionOk ? 'Database connected' : 'Database unavailable'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Route-based Developer System Config navigation */}
          <nav aria-label="System configuration pages" className="sticky top-0 z-20 -mx-1 flex gap-1.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 p-2 shadow-sm backdrop-blur">
            {ADMIN_SECTION_NAV.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.path)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    isActive
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-300'
                  }`}
                >
                  <span>{item.shortLabel}</span>
                  {item.id === 'users' && pendingApprovalsCount > 0 && (
                    <span
                      title={`${pendingApprovalsCount} user(s) pending approval`}
                      className={`text-[10px] font-bold rounded-full px-1.5 py-0.5 min-w-[18px] text-center ${
                        isActive ? 'bg-white text-emerald-700' : 'bg-amber-500 text-white'
                      }`}
                    >
                      {pendingApprovalsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* OVERVIEW / INDEX PAGE (/developertools/systemconfig) */}
          {activeSection === 'overview' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  {
                    path: '/developertools/systemconfig/taxpayer-config',
                    title: 'Taxpayer Config & Test Bench',
                    subtitle: 'Taxpayer Profile Manager + Taxpayer Category Test Bench',
                    icon: <Scale className="w-5 h-5 text-violet-600 dark:text-violet-400" />,
                    accent: 'border-violet-200 dark:border-violet-900/70 hover:border-violet-400',
                    badgeBg: 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300',
                    metric: `${taxpayerProfiles.length} client workspace(s)`,
                    bullets: [
                      'Edit BIR classification, VAT registration, income tax regime & EOPT tier across owners',
                      'Validate 4-axis Taxpayer Compliance Matrix guardrails & run category test bench simulations',
                    ],
                  },
                  {
                    path: '/developertools/systemconfig/users',
                    title: 'Users, Health & Audit',
                    subtitle: 'Registered Users, Temporary Unlocks, Account Health, Permissions & Audit Trail',
                    icon: <Users className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />,
                    accent: 'border-cyan-200 dark:border-cyan-900/70 hover:border-cyan-400',
                    badgeBg: 'bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300',
                    metric: `${users.length} users · ${pendingApprovalsCount} pending · ${activeTempUnlockUsersCount} temp unlock`,
                    bullets: [
                      'Approve, revoke, block, permanently delete, or grant timed customization unlocks',
                      'Inspect per-account Supabase health, review the Role Permissions Matrix & immutable Audit Trail',
                    ],
                  },
                  {
                    path: '/developertools/systemconfig/access-controls',
                    title: 'Access Controls & UI Variants',
                    subtitle: 'Global Feature Visibility, Targeted Feature Access Rules & UI Variant Assignments',
                    icon: <Shield className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />,
                    accent: 'border-indigo-200 dark:border-indigo-900/70 hover:border-indigo-400',
                    badgeBg: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300',
                    metric: `${featureAccessRules.length} targeted rule(s) · ${globallyHiddenCount} hidden globally`,
                    bullets: [
                      'Toggle global page visibility across regular accounts while keeping developer access',
                      'Configure subscription-plan and per-user feature overrides and custom UI variant assignments',
                    ],
                  },
                  {
                    path: '/developertools/systemconfig/tools',
                    title: 'Developer Tools & System Status',
                    subtitle: 'View Switcher, Feature Flags, Backup & Restore, Active Client Context & System Status',
                    icon: <Wrench className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />,
                    accent: 'border-emerald-200 dark:border-emerald-900/70 hover:border-emerald-400',
                    badgeBg: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300',
                    metric: `View: ${userRole || 'default'} · ${dbConnectionOk === false ? 'DB offline' : dbConnectionOk ? 'DB connected' : 'Checking DB'}`,
                    bullets: [
                      'Switch active role view (Business Owner / Accounting Firm / Accountant) and local feature flags',
                      'Export/restore JSON backups, inspect active client row context, and verify live Supabase status',
                    ],
                  },
                ].map((card) => (
                  <button
                    key={card.path}
                    type="button"
                    onClick={() => navigate(card.path)}
                    className={`group text-left rounded-2xl border bg-white dark:bg-slate-900 p-5 shadow-sm transition-all hover:shadow-md flex flex-col justify-between gap-4 ${card.accent}`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                            {card.icon}
                          </div>
                          <div>
                            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                              {card.title}
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{card.subtitle}</p>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 group-hover:text-emerald-500 transition-all shrink-0 mt-1" />
                      </div>
                      <span className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-bold ${card.badgeBg}`}>
                        {card.metric}
                      </span>
                      <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
                        {card.bullets.map((b) => (
                          <li key={b}>{b}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                      <span className="font-mono text-[11px] text-slate-400">{card.path}</span>
                      <span className="inline-flex items-center gap-1">Open section <ChevronRight className="w-3.5 h-3.5" /></span>
                    </div>
                  </button>
                ))}
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                    <LineChart className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-800 dark:text-slate-100">Developer Diagnostics</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Runtime version, Supabase egress metrics, IndexedDB cache, and environment checks.</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/developertools/diagnostics')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/30 dark:hover:text-emerald-300 transition-colors"
                >
                  Open Diagnostics <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* 1. TAXPAYER CONFIG & TEST BENCH (/developertools/systemconfig/taxpayer-config) */}
          {activeSection === 'taxpayer-config' && (
            <div className="space-y-6">
              <section id="taxpayer-config" className="scroll-mt-24 rounded-2xl border border-violet-200 dark:border-violet-900 bg-white dark:bg-slate-900 p-4 md:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100">Taxpayer Profile Manager</h4>
                    <p className="text-xs text-slate-500 mt-1">Change the tax setup of any owner's client workspace. Changes are saved to Supabase.</p>
                  </div>
                  <button onClick={fetchTaxpayerProfiles} disabled={taxpayerLoading} className="px-3 py-2 rounded-lg text-xs font-bold border border-slate-300 dark:border-slate-700 disabled:opacity-50">
                    <RefreshCw className={`inline w-3.5 h-3.5 mr-1 ${taxpayerLoading ? 'animate-spin' : ''}`} /> Refresh workspaces
                  </button>
                </div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Owner / taxpayer workspace</label>
                <select value={selectedTaxpayerId} onChange={e => setSelectedTaxpayerId(e.target.value)} className="form-input w-full mb-4" disabled={taxpayerLoading || !taxpayerProfiles.length}>
                  {taxpayerProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.owner_email || profile.owner_name || profile.user_id} — {profile.name} ({profile.id})</option>)}
                </select>
                {taxpayerDraft ? <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {TAXPAYER_FIELDS.map(field => <label key={field.key} className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      {field.label}
                      <select className="form-input w-full mt-1" value={String((taxpayerDraft as any)[field.key] || '')} onChange={e => setTaxpayerDraft(current => current ? { ...current, [field.key]: e.target.value } : current)}>
                        <option value="">Not specified</option>
                        {field.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>)}
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Percentage tax rate
                      <select className="form-input w-full mt-1" value={taxpayerDraft.percentage_tax_rate == null ? '' : String(taxpayerDraft.percentage_tax_rate)} onChange={e => setTaxpayerDraft(current => current ? { ...current, percentage_tax_rate: e.target.value === '' ? null : Number(e.target.value) } : current)}>
                        <option value="">Not specified</option><option value="0">0% (Exempt)</option><option value="0.01">1%</option><option value="0.02">2%</option><option value="0.03">3%</option><option value="0.05">5%</option>
                      </select>
                    </label>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Counterparty category
                      <select className="form-input w-full mt-1" value={String(taxpayerDraft.category || 'private')} onChange={e => setTaxpayerDraft(current => current ? { ...current, category: e.target.value } : current)}>
                        <option value="private">Private Sector</option>
                        <option value="government">Government (GMP 5% VAT / EWT)</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 pt-5 cursor-pointer">
                      <input type="checkbox" checked={taxpayerDraft.has_employees ?? true} onChange={e => setTaxpayerDraft(current => current ? { ...current, has_employees: e.target.checked } : current)} className="w-4 h-4 rounded accent-violet-600" />
                      With Employees (1601-C / 2316 / Payroll)
                    </label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 pt-5 cursor-pointer">
                      <input type="checkbox" checked={Boolean(taxpayerDraft.is_top_withholding_agent)} onChange={e => setTaxpayerDraft(current => current ? { ...current, is_top_withholding_agent: e.target.checked } : current)} className="w-4 h-4 rounded accent-violet-600" />
                      Top Withholding Agent (TWA — 1%/2% EWT)
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400">Owner: {taxpayerDraft.owner_email || 'Unknown'} · Workspace: {taxpayerDraft.name}</span>
                    <button onClick={saveTaxpayerProfile} disabled={taxpayerSaving} className="px-5 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50">{taxpayerSaving ? 'Saving…' : 'Save taxpayer configuration'}</button>
                  </div>
                </> : <p className="text-sm text-slate-400 py-4">{taxpayerLoading ? 'Loading workspaces…' : 'No client workspaces found.'}</p>}
              </section>

              <TaxpayerTestBench profile={taxpayerDraft} />
            </div>
          )}

          {/* 2. USERS, HEALTH & AUDIT (/developertools/systemconfig/users) */}
          {activeSection === 'users' && (
            <div className="space-y-6">
              <section id="user-directory" className="scroll-mt-24">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div className="flex items-center gap-2">
                    <Users className="w-5 h-5 text-slate-500" />
                    <h4 className="font-bold text-slate-700 dark:text-slate-200">Registered Users ({users.length})</h4>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleBackup}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm transition-all active:scale-95"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Backup User Directory
                    </button>
                    <button
                      onClick={() => { void fetchUsers(); void fetchTempUnlocks(); }}
                      className="p-2 text-slate-400 hover:text-blue-500 transition-colors"
                      title="Refresh"
                    >
                      <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-700">
                        <th className="px-4 py-3 font-bold text-slate-600 dark:text-slate-400">User</th>
                        <th className="px-4 py-3 font-bold text-slate-600 dark:text-slate-400">Role</th>
                        <th className="px-4 py-3 font-bold text-slate-600 dark:text-slate-400 text-right">Last Sync</th>
                        <th className="px-4 py-3 font-bold text-slate-600 dark:text-slate-400 text-right">Account Status / Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {users.map((u) => (
                        <tr key={u.uid} className="hover:bg-slate-50 dark:hover:bg-slate-800/30 transition-colors">
                          <td className="px-4 py-3">
                            <div className="flex flex-col">
                              <span className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                                {u.displayName || 'Anonymous'}
                                {u.email?.toLowerCase() === DEV_ADMIN_EMAIL && <span className="bg-amber-100 dark:bg-amber-900/30 text-amber-600 text-[10px] px-1 rounded border border-amber-200">DEV</span>}
                              </span>
                              <span className="text-xs text-slate-400 flex items-center gap-1">
                                <Mail className="w-3 h-3" /> {u.email}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 capitalize">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${u.userRole === 'owner' ? 'bg-cyan-100 text-cyan-700' : 'bg-indigo-100 text-indigo-700'}`}>
                              {u.userRole || 'Not Set'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right text-xs text-slate-400 tabular-nums">
                            <div className="flex items-center justify-end gap-1">
                              <Calendar className="w-3 h-3" />
                              {u.lastLogin?.toDate ? u.lastLogin.toDate().toLocaleString() : 'N/A'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {u.email?.toLowerCase() === DEV_ADMIN_EMAIL ? (
                              <span className="text-[10px] px-2 py-1 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 font-bold uppercase tracking-wide">Developer</span>
                            ) : (
                              <div className="flex items-center justify-end gap-2 flex-wrap">
                                {u.blocked ? (
                                  <span className="text-[10px] px-2 py-1 rounded bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 font-bold uppercase tracking-wide">Blocked</span>
                                ) : u.approved ? (
                                  <span className="text-[10px] px-2 py-1 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-bold uppercase tracking-wide">Approved</span>
                                ) : (
                                  <span className="text-[10px] px-2 py-1 rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 font-bold uppercase tracking-wide animate-pulse">Pending</span>
                                )}

                                {!u.blocked && !u.approved && (
                                  <button
                                    onClick={() => handleToggleApproval(u.uid, true)}
                                    disabled={actionUserId === u.uid}
                                    className="text-[10px] px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-wait text-white font-bold uppercase tracking-wide transition-colors"
                                  >
                                    Approve
                                  </button>
                                )}

                                {!u.blocked && u.approved && (
                                  <button
                                    onClick={() => handleToggleApproval(u.uid, false)}
                                    disabled={actionUserId === u.uid}
                                    className="text-[10px] px-2 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 hover:text-red-500 hover:border-red-300 dark:hover:border-red-700 disabled:opacity-50 disabled:cursor-wait font-bold uppercase tracking-wide transition-colors"
                                  >
                                    Revoke
                                  </button>
                                )}

                                <button
                                  onClick={() => handleToggleBlocked(u.uid, !u.blocked)}
                                  disabled={actionUserId === u.uid}
                                  title={u.blocked ? 'Unblock account' : 'Block account'}
                                  className={`inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded border font-bold uppercase tracking-wide transition-colors disabled:opacity-50 disabled:cursor-wait ${u.blocked ? 'border-emerald-300 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-700 dark:hover:bg-emerald-900/20' : 'border-rose-300 text-rose-600 hover:bg-rose-50 dark:border-rose-700 dark:hover:bg-rose-900/20'}`}
                                >
                                  <Ban className="w-3 h-3" />
                                  {u.blocked ? 'Unblock' : 'Block'}
                                </button>

                                {(() => {
                                  const userTemp = tempUnlocks.filter(t => t.user_id === u.uid);
                                  const maxExp = userTemp.length
                                    ? new Date(Math.max(...userTemp.map(t => new Date(t.expires_at).getTime())))
                                    : null;
                                  return (
                                    <>
                                      {maxExp && (
                                        <button
                                          type="button"
                                          onClick={() => handleRevokeTempUnlock(u)}
                                          disabled={actionUserId === u.uid}
                                          title={`Active temp unlock (${userTemp.length} modules) until ${maxExp.toLocaleString()} — click to revoke`}
                                          className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 border border-violet-300 dark:border-violet-700 font-bold uppercase tracking-wide hover:bg-rose-50 hover:text-rose-600 hover:border-rose-300 transition-colors"
                                        >
                                          <Clock className="w-3 h-3" />
                                          Temp ({maxExp.toLocaleDateString()}) · Revoke
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setTempUnlockModalUser(u);
                                          setTempUnlockHours(24);
                                          setTempUnlockModules(['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance']);
                                          setTempUnlockIncludeAnnual(true);
                                          setTempUnlockNotes('Temporary unlock for customization');
                                        }}
                                        disabled={actionUserId === u.uid}
                                        title="Temporarily unlock modules for customization"
                                        className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded border border-cyan-300 dark:border-cyan-700 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-900/20 font-bold uppercase tracking-wide transition-colors"
                                      >
                                        <Unlock className="w-3 h-3" />
                                        Temp Unlock
                                      </button>
                                    </>
                                  );
                                })()}

                                <button
                                  onClick={() => handleDeleteUser(u)}
                                  disabled={actionUserId === u.uid}
                                  title="Permanently delete account"
                                  className="inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded border border-slate-300 dark:border-slate-600 text-slate-500 hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-700 disabled:opacity-50 disabled:cursor-wait font-bold uppercase tracking-wide transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Delete
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                      {users.length === 0 && (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-slate-400 italic">
                            No users synchronized with central database yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Account-specific system health audit */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                {(() => {
                  const targetHealthUser =
                    users.find(u => u.uid === healthMonitorUid) ||
                    users.find(u => u.email?.toLowerCase() === DEV_ADMIN_EMAIL) ||
                    users[0];
                  if (!targetHealthUser) {
                    return (
                      <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/20 p-4 text-xs text-amber-800 dark:text-amber-300">
                        Refresh the user directory to inspect account health in Supabase <span className="font-mono">profiles</span>.
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Inspect Account Health:</label>
                        <select
                          value={targetHealthUser.uid}
                          onChange={e => setHealthMonitorUid(e.target.value)}
                          className="form-input text-xs py-1.5 max-w-xs"
                        >
                          {users.map(u => (
                            <option key={u.uid} value={u.uid}>{u.email || u.displayName || u.uid}</option>
                          ))}
                        </select>
                      </div>
                      <AccountHealthMonitor userId={targetHealthUser.uid} email={targetHealthUser.email} />
                    </div>
                  );
                })()}
              </section>

              {/* T023: permissions matrix + audit trail */}
              <div className="grid md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">Role Permissions Matrix</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[10px]">
                      <thead><tr className="text-slate-400"><th className="text-left py-1">Permission</th>{ROLES.map(r => <th key={r} className="text-center py-1 px-1">{r}</th>)}</tr></thead>
                      <tbody>
                        {ALL_PERMISSIONS.map(p => (
                          <tr key={p.key} className="border-t border-slate-100 dark:border-slate-800">
                            <td className="py-1 text-slate-600 dark:text-slate-300">{p.label}</td>
                            {ROLES.map(r => <td key={r} className="text-center py-1">{can(r, p.key) ? <span className="text-emerald-500">✓</span> : <span className="text-slate-300">—</span>}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Audit Trail (Supabase Immutable Log)</div>
                    <button
                      type="button"
                      onClick={() => void refreshAuditLogs()}
                      disabled={auditLoading}
                      className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-600 dark:text-cyan-400 hover:underline disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${auditLoading ? 'animate-spin' : ''}`} />
                      {auditLoading ? 'Syncing…' : 'Refresh'}
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto space-y-1.5">
                    {auditEntries.slice(0, 25).length === 0 && <div className="text-[11px] text-slate-400">No audit entries yet. Actions will be logged here.</div>}
                    {auditEntries.slice(0, 25).map(e => (
                      <div key={e.id} className="text-[11px] border-l-2 border-cyan-400 pl-2 py-0.5">
                        <span className="font-bold text-slate-700 dark:text-slate-200">{e.userEmail}</span>
                        <span className="text-slate-500"> · {e.action} · {e.entity}</span>
                        {e.details && <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">{e.details}</div>}
                        <div className="text-[9px] text-slate-400">{new Date(e.timestamp).toLocaleString()}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 3. ACCESS CONTROLS & UI VARIANTS (/developertools/systemconfig/access-controls) */}
          {activeSection === 'access-controls' && (
            <div className="space-y-6">
              {/* Developer-controlled global feature visibility */}
              <div id="access-controls" className="scroll-mt-24 rounded-xl border border-violet-200 dark:border-violet-900 bg-white dark:bg-slate-900 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div>
                    <div className="text-xs font-black uppercase tracking-wider text-violet-700 dark:text-violet-300">User Feature Visibility</div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Choose which pages and functions are visible to regular users. Changes apply across user accounts; the developer can still access hidden pages.</p>
                  </div>
                  <span className="text-[10px] text-slate-400">{featureVisibilitySaving ? 'Saving…' : 'Saved to Supabase'}</span>
                </div>
                <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4 mt-4">
                  {[...new Set(FEATURE_VISIBILITY_ITEMS.map(item => item.group))].map(group => (
                    <div key={group} className="rounded-lg border border-slate-100 dark:border-slate-800 p-3">
                      <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-2">{group}</div>
                      <div className="space-y-2">
                        {FEATURE_VISIBILITY_ITEMS.filter(item => item.group === group).map(item => (
                          <label key={item.id} className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                            <span className="text-slate-700 dark:text-slate-200">{item.label}</span>
                            <input type="checkbox" checked={featureVisibility[item.id] !== false} disabled={featureVisibilitySaving} onChange={() => void toggleVisibleFeature(item.id)} className="w-4 h-4 accent-violet-600 shrink-0" />
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Plan-level and per-user developer feature rules */}
              <section className="scroll-mt-24 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-white dark:bg-slate-900 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                  <div>
                    <div className="text-xs font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Targeted Feature Controls</div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Enable or disable individual pages for a subscription plan or a specific account. Precedence: User override → Subscription plan rule → Global visibility (an explicit user or plan Enable unlocks globally-hidden or dev-pilot pages for that target).</p>
                  </div>
                  <span className="text-[10px] text-slate-400">{featureAccessRulesLoading ? 'Loading rules…' : featureAccessRulesSaving ? 'Saving rule…' : `${featureAccessRules.length} targeted rules`}</span>
                </div>

                <div className="grid sm:grid-cols-3 gap-3 mb-4">
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
                    Apply rules to
                    <select className="form-input w-full mt-1" value={featureRuleScope} onChange={event => setFeatureRuleScope(event.target.value as FeatureRuleScope)} disabled={featureAccessRulesSaving}>
                      <option value="plan">Subscription plan</option>
                      <option value="user">Specific user</option>
                    </select>
                  </label>
                  {featureRuleScope === 'plan' ? (
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 sm:col-span-2">
                      Subscription plan
                      <select className="form-input w-full mt-1" value={selectedFeaturePlan} onChange={event => setSelectedFeaturePlan(event.target.value)} disabled={featureAccessRulesSaving}>
                        {featurePlanOptions.map(plan => <option key={plan.value} value={plan.value}>{plan.label}</option>)}
                      </select>
                    </label>
                  ) : (
                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 sm:col-span-2">
                      User account
                      <select className="form-input w-full mt-1" value={selectedFeatureUser} onChange={event => setSelectedFeatureUser(event.target.value)} disabled={featureAccessRulesSaving || !users.length}>
                        <option value="">Select a registered user</option>
                        {users.map(user => <option key={user.uid} value={user.uid}>{user.email} · {user.subscriptionPlan || 'free'}</option>)}
                      </select>
                    </label>
                  )}
                </div>

                {featureRuleScope === 'user' && selectedFeatureUserProfile && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mb-3">Account plan: <strong>{selectedFeatureUserProfile.subscriptionPlan || 'free'}</strong>. Features not overridden for this user inherit the plan rule, then the global setting.</div>
                )}

                {featureAccessRulesError && <div className="rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-[11px] p-3 mb-3">{featureAccessRulesError}. Run <code>scripts/developer_feature_access_rules.sql</code> in Supabase SQL Editor, then refresh this page.</div>}

                <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
                  {[...new Set(FEATURE_VISIBILITY_ITEMS.map(item => item.group))].map(group => (
                    <div key={group} className="rounded-lg border border-slate-100 dark:border-slate-800 p-3">
                      <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-2">{group}</div>
                      <div className="space-y-2">
                        {FEATURE_VISIBILITY_ITEMS.filter(item => item.group === group).map(item => {
                          const directRule = getFeatureRule(featureRuleScope, selectedFeatureTarget, item.id);
                          const planKey = featureRuleScope === 'user' ? (selectedFeatureUserProfile?.subscriptionPlan || 'free').toLowerCase() : selectedFeaturePlan;
                          const planRule = featureRuleScope === 'user' ? getFeatureRule('plan', planKey, item.id) : undefined;
                          const globalAllowed = featureVisibility[item.id] !== false;
                          const effectiveAllowed = directRule ? directRule.enabled : planRule ? planRule.enabled : globalAllowed;
                          const source = directRule ? (featureRuleScope === 'user' ? 'User override' : 'Plan rule') : planRule ? 'Plan rule' : (globalAllowed ? 'Global default' : 'Global lock');
                          const selectedValue = directRule ? (directRule.enabled ? 'enabled' : 'disabled') : 'inherit';
                          return (
                            <div key={item.id} className="rounded-md border border-slate-100 dark:border-slate-800 px-2 py-2">
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">{item.label}</span>
                                <span className={`text-[9px] font-bold ${effectiveAllowed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{effectiveAllowed ? 'ENABLED' : 'DISABLED'}</span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[9px] text-slate-400">{source}</span>
                                <select aria-label={`${item.label} targeted access`} className="form-input !py-1 !px-2 !text-[10px] max-w-[150px]" value={selectedValue} onChange={event => void changeTargetedFeatureRule(item.id, event.target.value)} disabled={featureAccessRulesLoading || featureAccessRulesSaving || !selectedFeatureTarget}>
                                  <option value="inherit">Inherit</option>
                                  <option value="enabled">Enable</option>
                                  <option value="disabled">Disable</option>
                                </select>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-slate-400 mt-3">Inherit removes the selected override. For user rules, inheritance resolves as user → subscription plan → global visibility. These settings control app navigation and page access; existing Supabase data policies and transaction permissions remain in force.</p>
              </section>

              {/* Developer-assigned customized pages/buttons (src/custom/registry.ts) */}
              <VariantAssignmentsPanel users={users} planOptions={featurePlanOptions} />
            </div>
          )}

          {/* 4. DEVELOPER TOOLS & SYSTEM STATUS (/developertools/systemconfig/tools) */}
          {activeSection === 'tools' && (
            <div className="space-y-6">
              <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <p className="text-sm text-emerald-800 dark:text-emerald-300 font-medium">
                    Authorized Developer: {DEV_ADMIN_EMAIL}
                  </p>
                  <button
                    onClick={handleBackup}
                    className="flex items-center gap-2 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all active:scale-95"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Backup User Directory
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="text-sm font-bold text-emerald-900 dark:text-emerald-100">
                    Current Active View:
                  </label>
                  <select
                    value={userRole || ''}
                    onChange={(e) => setUserRole(e.target.value)}
                    className="bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-700 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="owner">Business Owner</option>
                    <option value="accounting_firm">Accounting Firm / Bookkeeper</option>
                    <option value="accountant">Accountant (Legacy Role)</option>
                  </select>
                </div>
              </div>

              {/* T025: feature flags + full backup */}
              <div id="developer-tools" className="scroll-mt-24 grid md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">Feature Flags</div>
                  <div className="space-y-2">
                    {FEATURE_FLAGS.map(f => (
                      <label key={f.key} className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                        <span><span className="font-semibold text-slate-700 dark:text-slate-200">{f.label}</span><span className="block text-[10px] text-slate-400">{f.description}</span></span>
                        <input type="checkbox" checked={!!flags[f.key]} onChange={() => toggleFlag(f.key)} className="w-4 h-4 accent-violet-600 shrink-0" />
                      </label>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                  <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">Data Backup & Restore</div>
                  <button onClick={handleFullBackup} className="w-full mb-2 px-3 py-2 text-xs font-bold rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 hover:opacity-90">Download Full Backup (.json)</button>
                  <label className="block w-full px-3 py-2 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-center cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                    Restore from Backup…
                    <input type="file" accept=".json" className="hidden" onChange={e => {
                      const f = e.target.files?.[0]; if (!f) return;
                      const r = new FileReader(); r.onload = () => {
                        const d = parseBackup(String(r.result || ''));
                        if (!d) { toast.error('Invalid backup JSON file.'); return; }
                        const settings = (d as any).settings || (d as any).localStorage || {};
                        let restored = 0;
                        Object.entries(settings).forEach(([k, v]) => {
                          if (k.startsWith('capot.') && typeof v === 'string') {
                            try { localStorage.setItem(k, v); restored++; } catch { /* ignore quota */ }
                          }
                        });
                        toast.success(restored > 0 ? `Backup validated — restored ${restored} local capot.* setting(s).` : 'Backup JSON validated (no capot.* settings keys to restore).');
                      }; r.readAsText(f);
                    }} />
                  </label>
                  <div className="text-[10px] text-slate-400 mt-2">Backup includes users + all capot.* localStorage settings.</div>
                </div>
              </div>

              {/* Active Client Context & System Status */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-4 bg-white dark:bg-slate-800">
                  <h4 className="font-bold text-slate-700 dark:text-slate-200 mb-2">Current Active Client Context</h4>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    {currentClient ? currentClient.id : 'No client selected'}
                  </p>
                  <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                    Data is synced live to Supabase Postgres under `clients` (row id = `${currentClient?.id || 'CLIENT_ID'}`). No data is stored in the browser.
                  </p>
                </div>

                <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-4 bg-white dark:bg-slate-800">
                  <h4 className="font-bold text-slate-700 dark:text-slate-200 mb-2">System Status</h4>
                  <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        dbConnectionOk === null
                          ? 'bg-slate-400 animate-pulse'
                          : dbConnectionOk
                          ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)] animate-pulse'
                          : 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.5)]'
                      }`}
                    ></span>
                    {dbConnectionOk === null
                      ? 'Checking Database Connection...'
                      : dbConnectionOk
                      ? 'Supabase Database Connected'
                      : 'Supabase Database Unavailable'}
                  </div>
                  <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400 mt-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]"></span>
                    Supabase Auth Active
                  </div>
                  <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400 mt-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]"></span>
                    Supabase Postgres Sync Active
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* DIAGNOSTICS (/developertools/diagnostics) */}
          {activeSection === 'diagnostics' && <DiagnosticsTab />}

        </div>
      </div>

      {tempUnlockModalUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <Unlock className="w-4 h-4 text-cyan-600" />
                  Temporary Unlock for Customization
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Target: <span className="font-semibold text-slate-700 dark:text-slate-200">{tempUnlockModalUser.displayName || tempUnlockModalUser.email}</span> ({tempUnlockModalUser.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTempUnlockModalUser(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Duration (Hours)</label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {[
                  [1, '1 hr'],
                  [6, '6 hrs'],
                  [24, '24 hrs'],
                  [72, '3 days'],
                  [168, '7 days'],
                  [336, '14 days'],
                  [720, '30 days'],
                ].map(([hrs, lbl]) => (
                  <button
                    key={String(hrs)}
                    type="button"
                    onClick={() => setTempUnlockHours(Number(hrs))}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors ${tempUnlockHours === hrs ? 'bg-cyan-600 border-cyan-600 text-white' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-cyan-400'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={1}
                max={2160}
                value={tempUnlockHours}
                onChange={(e) => setTempUnlockHours(Math.max(1, Number(e.target.value) || 1))}
                className="w-32 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Modules to Unlock</label>
                <div className="flex gap-2 text-[10px] font-bold">
                  <button type="button" onClick={() => setTempUnlockModules(['accounting_books', 'reports', 'billing', 'inventory', 'team', 'compliance'])} className="text-cyan-600 hover:underline">All</button>
                  <button type="button" onClick={() => setTempUnlockModules(['accounting_books', 'reports', 'billing'])} className="text-slate-500 hover:underline">Essentials</button>
                  <button type="button" onClick={() => setTempUnlockModules([])} className="text-rose-500 hover:underline">Clear</button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['accounting_books', 'Accounting Books'],
                  ['reports', 'Financial Reports'],
                  ['billing', 'Billing & Invoicing'],
                  ['inventory', 'Inventory & COGS'],
                  ['team', 'Team & Payroll'],
                  ['compliance', 'BIR Tax & Compliance'],
                ].map(([id, label]) => {
                  const checked = tempUnlockModules.includes(id);
                  return (
                    <label key={id} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer ${checked ? 'border-cyan-500 bg-cyan-50/60 dark:bg-cyan-950/30 text-cyan-800 dark:text-cyan-200' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setTempUnlockModules(prev => checked ? prev.filter(m => m !== id) : [...prev, id])}
                        className="accent-cyan-600"
                      />
                      {label}
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={tempUnlockIncludeAnnual}
                onChange={(e) => setTempUnlockIncludeAnnual(e.target.checked)}
                className="accent-cyan-600"
              />
              Include annual-gated customization features (CAS / AFS) during unlock window
            </label>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Reason / Notes</label>
              <input
                type="text"
                value={tempUnlockNotes}
                onChange={(e) => setTempUnlockNotes(e.target.value)}
                placeholder="e.g. Temporary unlock for COA / BIR customization"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setTempUnlockModalUser(null)}
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleGrantTempUnlock}
                disabled={tempUnlockSaving}
                className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-bold text-white"
              >
                {tempUnlockSaving ? 'Unlocking…' : 'Grant Temporary Unlock'}
              </button>
            </div>
          </div>
        </div>
      )}

      <Modal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.kind === 'delete_user' ? 'Permanently Delete User Account' : 'Revoke Temporary Unlock'}
        maxWidth="max-w-md"
      >
        {confirmAction && (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {confirmAction.kind === 'delete_user'
                ? `Delete ${confirmAction.user.email}? This permanently deletes the webapp account and its associated CAPOT data. This cannot be undone.`
                : `Revoke temporary customization unlock for ${confirmAction.user.email}? Paid subscriptions will not be affected.`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`px-4 py-2 text-xs font-bold rounded-xl text-white ${confirmAction.kind === 'delete_user' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-amber-600 hover:bg-amber-700'}`}
              >
                {confirmAction.kind === 'delete_user' ? 'Permanently Delete' : 'Revoke Unlock'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
