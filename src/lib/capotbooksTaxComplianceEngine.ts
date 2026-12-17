/**
 * capotbooksTaxComplianceEngine.ts
 *
 * Self-contained, pure TypeScript rules engine for the CAPOTBOOKS ERP Setup Wizard.
 * Grounded in Philippine BIR, EOPT Act (RA 11976), SEC MC No. 4-2026, CDA RA 9520,
 * BMBE RA 9178, CREATE/CREATE MORE (RA 11534 / RA 12066), RR 16-2023 (E-Commerce),
 * and RA 12023 (Digital Services VAT).
 *
 * Coverage:
 *   - 4 Configuration Axes (Entity/Industry, VAT/Business Tax, Income Tax Regime, EOPT Tier & Overlays)
 *   - 20 Valid Base Profiles: IND-01..IND-09, CORP-01..CORP-06, PART-01, PART-02, COOP-01, NSNPO-01, IPA-01
 *   - 6 Additive Counterparty Overlays: TWA, Non-TWA, GMP, E-Commerce, Cross-Border, Employers
 *   - 7 Invalid Combination Guardrails (3 blocking errors, 2 warnings, 2 compliance info rules)
 *
 * Zero runtime I/O or external dependencies — safe for Vite/React, Node.js, and Cloudflare Workers.
 */

export type TaxpayerClassification = 'Individual' | 'Non-Individual';

export type TaxpayerSubClassification =
  | 'sole_proprietor'
  | 'professional'
  | 'mixed_income'
  | 'bmbe_individual'
  | 'corporation_msme'
  | 'corporation_regular'
  | 'opc'
  | 'foreign_corp_branch'
  | 'gpp'
  | 'partnership'
  | 'cooperative'
  | 'nsnpo';

export type ClientIndustry =
  | 'general-services'
  | 'retail'
  | 'manufacturing'
  | 'construction';

export type VatRegistrationType = 'non-vat' | 'vat' | 'zero-rated' | 'exempt';

export type IncomeTaxRegime =
  | '8_percent_flat'
  | 'graduated_osd'
  | 'graduated_itemized'
  | 'bmbe_exempt'
  | 'corp_20_msme'
  | 'corp_20_osd'
  | 'corp_25_regular'
  | 'corp_25_osd'
  | 'corp_gpp_exempt'
  | 'corp_special_5';

export type TaxpayerSizeTier = 'micro' | 'small' | 'medium' | 'large';

export type TaxpayerComplianceProfileId =
  | 'IND-01'
  | 'IND-02'
  | 'IND-03'
  | 'IND-04'
  | 'IND-05'
  | 'IND-06'
  | 'IND-07'
  | 'IND-08'
  | 'IND-09'
  | 'CORP-01'
  | 'CORP-02'
  | 'CORP-03'
  | 'CORP-04'
  | 'CORP-05'
  | 'CORP-06'
  | 'PART-01'
  | 'PART-02'
  | 'COOP-01'
  | 'NSNPO-01'
  | 'IPA-01';

export type CounterpartyOverlayId =
  | 'twa'
  | 'non_twa'
  | 'government_gmp'
  | 'ecommerce'
  | 'cross_border'
  | 'employers';

export type PfrsFrameworkCode =
  | 'income_tax_basis'
  | 'pfrs_small_entities'
  | 'pfrs_smes'
  | 'full_pfrs'
  | 'pfrf_cooperatives'
  | 'nsnpo_sec_framework';

export type BooksRegistrationMode = 'manual' | 'loose_leaf' | 'cas_cba';

export type ErpModuleId =
  | 'accounting_books'
  | 'billing'
  | 'reports'
  | 'inventory'
  | 'team'
  | 'compliance'
  | 'ecommerce_hub'
  | 'fx_cross_border'
  | 'fund_accounting';

export type GuardrailSeverity = 'error' | 'warning' | 'info';

export interface SetupWizardInput {
  /** Axis 1: Legal structure & industry */
  classification: TaxpayerClassification;
  subClassification: TaxpayerSubClassification;
  industry?: ClientIndustry;
  /** Axis 2: Business tax / VAT registration */
  vatRegistrationType: VatRegistrationType;
  /** Axis 3: Income tax regime & deduction method */
  incomeTaxRegime: IncomeTaxRegime;
  /** Axis 4: EOPT taxpayer size tier & additive counterparty overlays */
  taxpayerTier: TaxpayerSizeTier;
  overlays?: CounterpartyOverlayId[];
  /** Optional flags from existing CAPOTBOOKS client/business profiles */
  hasMultipleBusinessLines?: boolean;
  additionalBirForms?: string[];
  userRole?: 'owner' | 'accountant' | 'bookkeeper' | 'admin' | string;
}

export interface BooksModeSpec {
  recommended: BooksRegistrationMode;
  allowed: BooksRegistrationMode[];
  retentionYears: 5;
  orusNote: string;
}

export interface BaseComplianceProfile {
  id: TaxpayerComplianceProfileId;
  group:
    | 'Individual'
    | 'Corporation / OPC'
    | 'Partnership'
    | 'Cooperative'
    | 'Non-Stock, Non-Profit'
    | 'Special Regime / IPA';
  label: string;
  summary: string;
  axes: {
    classification: TaxpayerClassification;
    subClassifications: TaxpayerSubClassification[];
    vatTypes: VatRegistrationType[];
    regimes: IncomeTaxRegime[];
    tiers: TaxpayerSizeTier[];
  };
  booksOfAccounts: string[];
  booksMode: BooksModeSpec;
  birForms: {
    businessTax: string[];
    incomeTax: string[];
    withholdingAndInfo: string[];
    attachments: string[];
  };
  pfrs: {
    framework: PfrsFrameworkCode;
    label: string;
    auditRequired: 'never' | 'above_3m' | 'always';
    auditBasis: string;
    keyNotesToFs: string[];
  };
  otherCompliances: string[];
  erpModules: {
    required: ErpModuleId[];
    optional: ErpModuleId[];
    capotPages: string[];
  };
}

export interface CounterpartyOverlayDef {
  id: CounterpartyOverlayId;
  code: 'TWA' | 'Non-TWA' | 'GMP' | 'E-Commerce' | 'Cross-Border' | 'Employers';
  label: string;
  description: string;
  booksAdded: string[];
  birFormsAdded: string[];
  compliancesAdded: string[];
  erpModulesAdded: ErpModuleId[];
  capotPagesAdded: string[];
}

export interface GuardrailResult {
  id: 'GR-01' | 'GR-02' | 'GR-03' | 'GR-04' | 'GR-05' | 'GR-06' | 'GR-07';
  code:
    | 'CORP_NO_8_PERCENT'
    | 'VAT_NO_8_PERCENT'
    | 'TIER_EXCEEDS_8_PERCENT'
    | 'ABOVE_3M_NON_VAT'
    | 'MIXED_INCOME_8_PERCENT_RULE'
    | 'LARGE_TIER_TWA_MANDATE'
    | 'GPP_CWT_EXEMPT';
  severity: GuardrailSeverity;
  blocksSave: boolean;
  title: string;
  detail: string;
  remediation: string;
}

export interface ProvisionedEnvironment {
  canSave: boolean;
  profileId: TaxpayerComplianceProfileId;
  profileGroup: BaseComplianceProfile['group'];
  profileLabel: string;
  profileSummary: string;
  eoptPenalties: {
    tier: TaxpayerSizeTier;
    grossSalesRange: string;
    surchargeRate: number;
    annualInterestRate: number;
    compromiseLabel: string;
    eisMandated: boolean;
  };
  activeOverlays: CounterpartyOverlayDef[];
  guardrails: GuardrailResult[];
  booksOfAccounts: string[];
  booksMode: BooksModeSpec;
  birForms: {
    businessTax: string[];
    incomeTax: string[];
    withholdingAndInfo: string[];
    attachments: string[];
    additionalUserForms: string[];
    allUniqueForms: string[];
  };
  pfrs: BaseComplianceProfile['pfrs'] & {
    secAfsApplicable: boolean;
  };
  featureFlags: {
    isVatRegistered: boolean;
    isReliefSlspRequired: boolean;
    isEisMandated: boolean;
    isInventoryRecommended: boolean;
    isPayrollEnabled: boolean;
    isGppCwtExempt: boolean;
    isMixedIncome8PercentNo250k: boolean;
    isEcommerceOverlayActive: boolean;
    isCrossBorderOverlayActive: boolean;
    isGovernmentGmpActive: boolean;
    requiresWithholdingAgent: boolean;
  };
  otherCompliances: string[];
  erp: {
    requiredModules: Array<{ id: ErpModuleId; label: string }>;
    optionalModules: Array<{ id: ErpModuleId; label: string }>;
    activeCapotPages: string[];
    recommendedBundle: 'essentials' | 'retail' | 'practice_starter' | 'practice_pro';
  };
}

export const ERP_MODULE_LABELS: Record<ErpModuleId, string> = {
  accounting_books: 'Accounting & BIR Books of Accounts',
  billing: 'Billing, Invoicing & AR Collections',
  reports: 'Financial Statements, AFS & Reporting',
  inventory: 'Inventory, FIFO Valuation & BIR Annex A',
  team: 'Payroll, Compensation & Team',
  compliance: 'BIR Tax & Compliance Filing Center',
  ecommerce_hub: 'E-Commerce Marketplace & 2307 Reconciliation',
  fx_cross_border: 'FX, Cross-Border & NRFC Withholding',
  fund_accounting: 'Fund Accounting & Donor/Grant Tracking',
};

export const EOPT_PENALTY_TIERS: Record<TaxpayerSizeTier, ProvisionedEnvironment['eoptPenalties']> = {
  micro: {
    tier: 'micro',
    grossSalesRange: '< P3,000,000',
    surchargeRate: 0.1,
    annualInterestRate: 0.06,
    compromiseLabel: 'Reduced (P500 info-return cap, RR 6-2024)',
    eisMandated: false,
  },
  small: {
    tier: 'small',
    grossSalesRange: 'P3,000,000 to < P20,000,000',
    surchargeRate: 0.1,
    annualInterestRate: 0.06,
    compromiseLabel: 'Reduced (P500 info-return cap, RR 6-2024)',
    eisMandated: false,
  },
  medium: {
    tier: 'medium',
    grossSalesRange: 'P20,000,000 to < P1,000,000,000',
    surchargeRate: 0.25,
    annualInterestRate: 0.12,
    compromiseLabel: 'Standard BIR Compromise Schedule',
    eisMandated: true,
  },
  large: {
    tier: 'large',
    grossSalesRange: '≥ P1,000,000,000 or LTS-notified',
    surchargeRate: 0.25,
    annualInterestRate: 0.12,
    compromiseLabel: 'Standard BIR Compromise Schedule',
    eisMandated: true,
  },
};

const ORUS_MANUAL =
  'Manual bound books registered via BIR ORUS before use (5-year retention under EOPT RR 7-2024).';
const ORUS_LOOSE_LEAF =
  'Loose-Leaf (PTU + bound & ORUS-registered within 15 days post year-end) or CBA/CAS (AC + ORUS within 30 days).';
const ORUS_CAS =
  'Mandatory Computerized Accounting System (CAS) under RR 9-2009 / RMO 9-2021 with BIR Acknowledgement Certificate & annual ORUS submission.';

/** All 20 Valid Base Profiles (IND-01..09, CORP-01..06, PART-01/02, COOP-01, NSNPO-01, IPA-01). */
export const BASE_COMPLIANCE_PROFILES: BaseComplianceProfile[] = [
  // ---- INDIVIDUAL (9 PROFILES) ----
  {
    id: 'IND-01',
    group: 'Individual',
    label: 'Individual Micro — 8% Flat Income Tax (Pure Business / Professional)',
    summary: 'Sole proprietor or professional with gross sales < P3M electing the 8% flat rate in excess of P250,000 (exempt from 2551Q).',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional'],
      vatTypes: ['non-vat', 'exempt'],
      regimes: ['8_percent_flat'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'Simplified Cash Receipts Book (2-column)',
      'Simplified Cash Disbursements Book (2-column)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: [],
      incomeTax: ['1701Q', '1701A'],
      withholdingAndInfo: ['2307 (Creditable WHT Received)'],
      attachments: ['SAWT (if claiming Form 2307 tax credits)'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (Simplified Financial Summary)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ P3M under NIRC Sec. 232).',
      keyNotesToFs: [
        'Basis of Preparation (Income Tax Basis — 8% Flat Option)',
        'Summary of Gross Sales/Receipts & P250,000 Exempt Deduction',
        'Schedule of Creditable Withholding Taxes (Form 2307)',
      ],
    },
    otherCompliances: [
      'DTI Business Name (Sole Prop) or PRC/PTR/OTR (Professional)',
      "Barangay Clearance & LGU Mayor's Business Permit (annual)",
      'BIR Registered Non-VAT Sales Invoices (primary doc for goods & services per EOPT RR 7-2024)',
      'Monitor P3,000,000 rolling gross sales threshold (breach triggers VAT + Graduated shift)',
    ],
    erpModules: {
      required: ['accounting_books', 'billing'],
      optional: ['reports', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'bir-forms'],
    },
  },
  {
    id: 'IND-02',
    group: 'Individual',
    label: 'Individual Micro — Mixed-Income Earner (8% Flat on Business)',
    summary: 'Employed individual with side business/practice (< P3M) electing 8% flat tax on business gross sales (no P250,000 business deduction; Form 1701 mandatory).',
    axes: {
      classification: 'Individual',
      subClassifications: ['mixed_income'],
      vatTypes: ['non-vat', 'exempt'],
      regimes: ['8_percent_flat'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'Simplified Cash Receipts Book (business segment)',
      'Simplified Cash Disbursements Book (business segment)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: [],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2316 (from Employer)', '2307 (Creditable WHT Received)'],
      attachments: ['BIR Form 2316 Copy', 'SAWT (if claiming Form 2307)'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (Business Segment Summary)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit (Business Gross Sales ≤ P3M).',
      keyNotesToFs: [
        'Segregation of Compensation Income (Graduated) vs. Business Gross Sales (8% Flat)',
        'Schedule of Employer Form 2316 & Client Form 2307 Tax Credits',
      ],
    },
    otherCompliances: [
      'DTI Business Name / PRC PTR for business or practice segment',
      'BIR Registered Non-VAT Sales Invoices (EOPT RR 7-2024)',
      'Annual consolidation of employer Form 2316 with business income on Form 1701',
    ],
    erpModules: {
      required: ['accounting_books', 'billing'],
      optional: ['reports', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'bir-forms'],
    },
  },
  {
    id: 'IND-03',
    group: 'Individual',
    label: 'Individual Micro — Non-VAT 3% Percentage Tax + Graduated 40% OSD',
    summary: 'Non-VAT individual (< P3M) subject to 3% Percentage Tax (2551Q) using Graduated Rates with 40% Optional Standard Deduction on gross sales.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['non-vat'],
      regimes: ['graduated_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ)',
      'General Ledger (GL)',
      'Cash Receipts Journal (CRJ)',
      'Cash Disbursements Journal (CDJ)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: ['2551Q'],
      incomeTax: ['1701Q', '1701A'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['SAWT (if claiming 2307)', 'Account Information Form (AIF) / Unaudited FS'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (Book P&L with 40% OSD Reconciliation)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ P3M).',
      keyNotesToFs: [
        'Basis of Preparation & 40% Optional Standard Deduction (OSD) Election',
        'Reconciliation of Book Expenses vs. 40% OSD Tax Deduction',
        'Summary of Quarterly Percentage Taxes (3% OPT under NIRC Sec. 116)',
      ],
    },
    otherCompliances: [
      "DTI Business Name / PRC PTR & LGU Mayor's Permit",
      'Non-VAT Sales Invoices stamped "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX"',
      'Irrevocable 40% OSD election in Q1 Form 1701Q for the taxable year',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'bir-forms'],
    },
  },
  {
    id: 'IND-04',
    group: 'Individual',
    label: 'Individual Micro — Non-VAT 3% Percentage Tax + Graduated Itemized',
    summary: 'Non-VAT individual (< P3M) claiming actual substantiated COGS and operating expenses under Graduated Income Tax Rates.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['non-vat'],
      regimes: ['graduated_itemized'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ)',
      'General Ledger (GL)',
      'Cash Receipts Journal (CRJ)',
      'Cash Disbursements Journal (CDJ)',
      'Sales & Purchases Journals (if merchandising/inventory)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: ['2551Q'],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['Unaudited Financial Statements (Balance Sheet & P&L)', 'SAWT'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (Full Itemized Substantiation)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ P3M).',
      keyNotesToFs: [
        'Summary of Significant Accounting Policies',
        'Schedule of Itemized Operating Expenses & Depreciation',
        'Schedule of Taxes & Licenses (3% OPT & LGU Business Tax)',
      ],
    },
    otherCompliances: [
      "DTI Business Name / PRC PTR & LGU Mayor's Permit",
      'Non-VAT Sales Invoices & complete supplier invoices for itemized expense substantiation',
      'Annual BIR Inventory List (if holding merchandise/raw materials)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'assetlapsing', 'bir-forms'],
    },
  },
  {
    id: 'IND-05',
    group: 'Individual',
    label: 'Individual Micro — Voluntary VAT-Registered (Graduated)',
    summary: 'Individual with gross sales < P3M who voluntarily registered for 12% VAT (or Zero-Rated); must file 2550Q and SLSP.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['vat', 'zero-rated'],
      regimes: ['graduated_itemized', 'graduated_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ)',
      'General Ledger (GL)',
      'Cash Receipts Journal (CRJ)',
      'Cash Disbursements Journal (CDJ)',
      'Subsidiary Sales Journal (SSJ — Mandatory for VAT)',
      'Subsidiary Purchases Journal (SPJ — Mandatory for VAT)',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['SLSP / BIR RELIEF (.DAT)', 'SAWT', 'Unaudited FS'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (with VAT Reconciliation)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit while Gross Sales ≤ P3M.',
      keyNotesToFs: [
        'Output VAT, Input VAT & Uncollected Receivable VAT Credit (EOPT RMC 65-2024)',
        'Summary of Significant Accounting Policies & Itemized/OSD Deductions',
      ],
    },
    otherCompliances: [
      'DTI / PRC PTR & LGU Business Permit',
      'VAT Sales Invoices showing 12% VAT separately (buyer TIN & address if ≥ P1,000)',
      '3-year lock-in period for voluntary VAT registration under NIRC Sec. 236(H)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'relief', 'bir-forms'],
    },
  },
  {
    id: 'IND-06',
    group: 'Individual',
    label: 'Individual Small — Mandatory VAT-Registered (P3M to < P20M)',
    summary: 'Small-tier individual (> P3M gross sales) subject to mandatory 12% VAT, RELIEF/SLSP, and BIR CPA-Audited Financial Statements.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['vat', 'zero-rated'],
      regimes: ['graduated_itemized', 'graduated_osd'],
      tiers: ['small'],
    },
    booksOfAccounts: [
      'General Journal (GJ)',
      'General Ledger (GL)',
      'Cash Receipts Journal (CRJ)',
      'Cash Disbursements Journal (CDJ)',
      'Subsidiary Sales Journal (SSJ)',
      'Subsidiary Purchases Journal (SPJ)',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['CPA-Audited Financial Statements (AFS)', 'SLSP / BIR RELIEF (.DAT)', 'SAWT', 'eAFS Submission'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities',
      auditRequired: 'always',
      auditBasis: 'Mandatory BIR Independent CPA Audit (Gross Sales > P3M under NIRC Sec. 232).',
      keyNotesToFs: [
        'Basis of Preparation (PFRS for Small Entities)',
        'Revenue, Receivables, Inventories & Property and Equipment Lapsing',
        'Income Taxes & Deferred Taxes (if applicable)',
        'RR 15-2010 Supplementary Information on Taxes, Duties & License Fees',
      ],
    },
    otherCompliances: [
      "DTI / PRC PTR & LGU Mayor's Permit",
      'BIR VAT Sales Invoices (EOPT RR 7-2024)',
      'Annual BIR Inventory List (RMC 57-2015 / RMC 8-2023 if holding inventory)',
      'EOPT Small Taxpayer Penalty Relief (10% surcharge, 6% interest under RR 6-2024)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'bir-forms'],
    },
  },
  {
    id: 'IND-07',
    group: 'Individual',
    label: 'Individual Medium / Large — VAT-Registered (≥ P20M)',
    summary: 'Medium or Large-tier individual enterprise subject to mandatory VAT, eFPS, EIS readiness, full penalties, and CPA-Audited FS.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['vat', 'zero-rated'],
      regimes: ['graduated_itemized', 'graduated_osd'],
      tiers: ['medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ) & Subsidiary Purchases Journal (SPJ)',
      'AR, AP, Inventory & Fixed Assets Subsidiary Ledgers',
    ],
    booksMode: { recommended: 'cas_cba', allowed: ['loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_CAS },
    birForms: {
      businessTax: ['2550Q (eFPS)'],
      incomeTax: ['1701Q (eFPS)', '1701 (eFPS)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS Submission'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for Small Entities (≤ P100M) or PFRS for SMEs (> P100M)',
      auditRequired: 'always',
      auditBasis: 'Mandatory BIR Independent CPA Audit (Gross Sales > P3M).',
      keyNotesToFs: [
        'Basis of Preparation (PFRS for Small Entities / PFRS for SMEs)',
        'Employee Retirement Benefits (Sec. 22 / Sec. 28 Actuarial)',
        'Current & Deferred Income Taxes + RR 15-2010 Supplementary Tax Note',
      ],
    },
    otherCompliances: [
      'BIR CAS / CBA Acknowledgement Certificate + Annual ORUS Books Filing',
      'BIR Electronic Invoicing System (EIS) readiness (RR 11-2025)',
      'Full EOPT Penalties (25% surcharge, 12% interest)',
      'Annual BIR Inventory List & LGU Business Permit',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'team'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'bir-forms'],
    },
  },
  {
    id: 'IND-08',
    group: 'Individual',
    label: 'Individual VAT-Exempt Activity (NIRC Sec. 109)',
    summary: 'Individual exclusively engaged in VAT-exempt transactions (e.g., agricultural food products, exempt medical/educational services) under Graduated rates.',
    axes: {
      classification: 'Individual',
      subClassifications: ['sole_proprietor', 'professional', 'mixed_income'],
      vatTypes: ['exempt'],
      regimes: ['graduated_itemized', 'graduated_osd'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ)',
      'General Ledger (GL)',
      'Cash Receipts Journal (CRJ)',
      'Cash Disbursements Journal (CDJ)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: [],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['AFS (if Gross Sales > P3M)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'Income Tax Basis (≤ P3M) or PFRS for Small Entities (> P3M)',
      auditRequired: 'above_3m',
      auditBasis: 'CPA Audit mandatory if Gross Sales > P3M under NIRC Sec. 232.',
      keyNotesToFs: [
        'Disclosure of VAT-Exempt Operations under NIRC Sec. 109',
        'RR 15-2010 Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'VAT-Exempt Sales Invoices stamped "VAT-EXEMPT SALE"',
      "DTI / PRC PTR & LGU Mayor's Business Permit",
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'bir-forms'],
    },
  },
  {
    id: 'IND-09',
    group: 'Individual',
    label: 'Individual Micro — BMBE-Registered Sole Proprietor (RA 9178)',
    summary: 'Barangay Micro Business Enterprise (total assets ≤ P3M excl. land) with DTI Certificate of Authority enjoying income tax exemption; still files informational ITR and business tax returns.',
    axes: {
      classification: 'Individual',
      subClassifications: ['bmbe_individual', 'sole_proprietor'],
      vatTypes: ['non-vat', 'exempt'],
      regimes: ['bmbe_exempt'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'Simplified Cash Receipts Book (2-column)',
      'Simplified Cash Disbursements Book (2-column)',
    ],
    booksMode: { recommended: 'manual', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_MANUAL },
    birForms: {
      businessTax: ['2551Q (3% Percentage Tax — not exempt under RA 9178)'],
      incomeTax: ['1701A (Exempt Info Return)', '1701Q'],
      withholdingAndInfo: ['2307 (if any issued/received)'],
      attachments: ['DTI BMBE Certificate of Authority (CA)', 'Unaudited Financial Summary'],
    },
    pfrs: {
      framework: 'income_tax_basis',
      label: 'Income Tax Basis (BMBE Tax-Exempt Summary)',
      auditRequired: 'never',
      auditBasis: 'Exempt from BIR CPA audit (Total assets ≤ P3M excl. land and Micro gross sales ≤ P3M).',
      keyNotesToFs: [
        'BMBE Registration Details & Certificate of Authority Validity (RA 9178)',
        'Asset Threshold Monitoring (Total Assets excluding Land ≤ P3,000,000)',
        'Summary of Income Tax-Exempt Operations vs. 3% Percentage Tax',
      ],
    },
    otherCompliances: [
      'DTI Negosyo Center BMBE Certificate of Authority (renewable every 2 years)',
      "Barangay Clearance & LGU Mayor's Permit (eligible for reduced/exempt local fees per LGU ordinance)",
      'Mandatory SSS, PhilHealth & Pag-IBIG compliance (note: exempt from Minimum Wage Law coverage under RA 9178, not statutory benefits)',
      'BIR Non-VAT Sales Invoices (EOPT RR 7-2024)',
    ],
    erpModules: {
      required: ['accounting_books', 'billing'],
      optional: ['inventory', 'reports', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'bir-forms'],
    },
  },

  // ---- CORPORATION / OPC / RFC (6 PROFILES) ----
  {
    id: 'CORP-01',
    group: 'Corporation / OPC',
    label: 'Micro Corporation / OPC — Non-VAT 3% Percentage Tax (20% MSME RCIT)',
    summary: 'Domestic Corporation or OPC with gross sales < P3M, Non-VAT (3% OPT), taxed at 20% CREATE MSME RCIT (or 2% MCIT from Year 4).',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'corporation_regular', 'opc'],
      vatTypes: ['non-vat', 'exempt'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts Journal (CRJ) & Cash Disbursements Journal (CDJ)',
      'Sales Journal & Purchases Journal',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2551Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['FS with Sworn SMR (if Assets & Liab ≤ P3M) or AFS (if > P3M)', 'SAWT', '1709 (if RPT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'Income Tax Basis or PFRS for Small Entities (SEC MC 4-2026 Micro)',
      auditRequired: 'above_3m',
      auditBasis: 'Exempt from SEC audit if Total Assets & Liabilities ≤ P3M (file FS + Sworn SMR under SEC MC 4-2026); mandatory AFS if > P3M or Group A/B/C.',
      keyNotesToFs: [
        "Statement of Management's Responsibility (Sworn SMR under SEC MC 4-2026)",
        'Corporate Information, Equity / Share Capital & Retained Earnings',
        'Income Taxes (20% CREATE MSME RCIT vs. 2% MCIT, NOLCO)',
        'Related Party Disclosures (PAS 24 / BIR Form 1709 if applicable)',
      ],
    },
    otherCompliances: [
      'SEC Certificate of Incorporation, Annual GIS (eFAST) & Stock and Transfer Book',
      "LGU Mayor's Business Permit & Barangay Clearance",
      'Non-VAT Sales Invoices stamped "NOT VALID FOR CLAIM OF INPUT TAX"',
      'BIR Form 2000 (DST on original share issuance / loan agreements)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-02',
    group: 'Corporation / OPC',
    label: 'Micro Corporation / OPC — Voluntary VAT-Registered (20% MSME RCIT)',
    summary: 'Micro Domestic Corporation or OPC (< P3M) voluntarily registered for 12% VAT (or Zero-Rated) under 20% CREATE MSME RCIT.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'corporation_regular', 'opc'],
      vatTypes: ['vat', 'zero-rated'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ) & Subsidiary Purchases Journal (SPJ)',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['SLSP / RELIEF (.DAT)', 'FS + Sworn SMR (≤ P3M) or AFS (> P3M)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities (or Income Tax Basis if Micro ≤ P3M)',
      auditRequired: 'above_3m',
      auditBasis: 'Sworn SMR if Assets/Liab ≤ P3M (SEC MC 4-2026); AFS mandatory if Assets or Liabilities > P3M.',
      keyNotesToFs: [
        'Output/Input VAT & Uncollected AR VAT Credit (EOPT RMC 65-2024)',
        'Income Taxes (20% MSME RCIT / 2% MCIT / NOLCO)',
        'RR 15-2010 Supplementary Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'SEC GIS & Annual FS (eFAST) + Stock and Transfer Book',
      'VAT Sales Invoices (showing 12% VAT separately)',
      '3-year voluntary VAT lock-in rule (NIRC Sec. 236(H))',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'relief', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-03',
    group: 'Corporation / OPC',
    label: 'Small Corporation / OPC — Mandatory VAT (P3M to < P20M)',
    summary: 'Small-tier Domestic Corporation or OPC with mandatory 12% VAT, RELIEF/SLSP, and mandatory BIR & SEC CPA-Audited Financial Statements.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'corporation_regular', 'opc'],
      vatTypes: ['vat', 'zero-rated', 'non-vat', 'exempt'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['small'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ) & Subsidiary Purchases Journal (SPJ)',
      'AR, AP, Fixed Assets & Inventory Subsidiary Ledgers',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS', '1709 (if RPT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities (Assets/Liab > P3M to P100M)',
      auditRequired: 'always',
      auditBasis: 'Mandatory CPA Audit for both BIR (Gross Sales > P3M) and SEC (SEC MC 4-2026).',
      keyNotesToFs: [
        'Basis of Preparation (PFRS for Small Entities)',
        'Property & Equipment Lapsing, Leases & Inventory Valuation',
        'Employee Benefits (PFRS for SEs Sec. 22 simplified RA 7641)',
        'Current & Deferred Income Taxes (20% MSME vs. 25% RCIT / 2% MCIT / NOLCO)',
        'RR 15-2010 Supplementary Information on Taxes & Licenses',
      ],
    },
    otherCompliances: [
      'SEC eFAST Annual GIS & Audited FS (AFS) + Beneficial Ownership Disclosure',
      'BIR eAFS Upload & Annual Inventory List (RMC 8-2023 / RMC 57-2015)',
      "LGU Mayor's Business Permit & EOPT Small Taxpayer Penalty Relief (10% / 6%)",
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-04',
    group: 'Corporation / OPC',
    label: 'Medium Corporation / OPC — VAT, eFPS & EIS Ready (P20M to < P1B)',
    summary: 'Medium-tier Corporation subject to full EOPT penalties (25%/12%), mandatory AFS, CAS/CBA books, eFPS, and phased EIS readiness.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'corporation_msme', 'opc'],
      vatTypes: ['vat', 'zero-rated', 'non-vat', 'exempt'],
      regimes: ['corp_25_regular', 'corp_25_osd', 'corp_20_msme', 'corp_20_osd'],
      tiers: ['medium'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ) & Subsidiary Purchases Journal (SPJ)',
      'Full Subledgers (AR, AP, Inventory, Fixed Assets, Intercompany)',
    ],
    booksMode: { recommended: 'cas_cba', allowed: ['loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q (eFPS)'],
      incomeTax: ['1702Q (eFPS)', '1702-RT (eFPS)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS', '1709 (RPT)'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for SMEs (> P100M–P350M Assets / P250M Liab) or PFRS for Small Entities (≤ P100M)',
      auditRequired: 'always',
      auditBasis: 'Mandatory BIR & SEC Independent CPA Audit.',
      keyNotesToFs: [
        'Basis of Preparation (PFRS for SMEs / Small Entities)',
        'Employee Benefits — Actuarial Valuation (PFRS for SMEs Sec. 28)',
        'Deferred Tax Assets/Liabilities (NOLCO, MCIT, Impairment, Leases)',
        'Related Party Transactions (Sec. 33 / BIR Form 1709)',
        'RR 15-2010 Supplementary Tax Disclosure Note',
      ],
    },
    otherCompliances: [
      'SEC eFAST GIS & AFS + SEC Schedule of Retained Earnings Available for Dividend Declaration',
      'BIR CAS / CBA Acknowledgement Certificate (RMC 65-2025) & Annual ORUS Filing',
      'BIR Electronic Invoicing System (EIS) readiness (RR 11-2025)',
      'Full EOPT Penalties (25% surcharge, 12% interest)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'team'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-05',
    group: 'Corporation / OPC',
    label: 'Large Corporation / LTS — Mandatory CAS, eFPS, EIS & Full PFRS (≥ P1B)',
    summary: 'Large Taxpayer (≥ P1B gross sales and/or LTS-notified) with mandatory BIR CAS, eFPS, EIS real-time e-invoicing, TWA status, and Full PFRS.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'corporation_msme', 'opc'],
      vatTypes: ['vat', 'zero-rated', 'exempt', 'non-vat'],
      regimes: ['corp_25_regular', 'corp_25_osd', 'corp_20_msme', 'corp_20_osd'],
      tiers: ['large'],
    },
    booksOfAccounts: [
      'Mandatory BIR-Registered Computerized Accounting System (CAS) Full Ledger Suite',
      'General Journal, General Ledger, CRJ, CDJ, SSJ, SPJ',
      'Automated AR, AP, Inventory, Fixed Assets, Treasury & Consolidation Subledgers',
    ],
    booksMode: { recommended: 'cas_cba', allowed: ['cas_cba'], retentionYears: 5, orusNote: ORUS_CAS },
    birForms: {
      businessTax: ['2550Q (Mandatory eFPS)'],
      incomeTax: ['1702Q (Mandatory eFPS)', '1702-RT (Mandatory eFPS)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307 (Mandatory TWA)'],
      attachments: ['CPA-Audited FS (Full PFRS)', 'SLSP / RELIEF (.DAT)', 'SAWT', '1709 (RPT + Transfer Pricing Docs)', 'EIS JSON Transmissions'],
    },
    pfrs: {
      framework: 'full_pfrs',
      label: 'Full PFRS (PFRS Accounting Standards)',
      auditRequired: 'always',
      auditBasis: 'Mandatory Independent CPA Audit (SEC Large/Publicly Accountable > P350M Assets / P250M Liab + BIR LTS).',
      keyNotesToFs: [
        'Full PFRS Disclosures (PFRS 9 ECL, PFRS 15 Revenue, PFRS 16 Leases)',
        'PAS 19 Defined Benefit Actuarial Valuation & PAS 12 Deferred Taxes',
        'PAS 24 Related Party Disclosures & BIR Form 1709 Transfer Pricing',
        'Financial Risk Management, Capital Management & RR 15-2010 Note',
      ],
    },
    otherCompliances: [
      'Mandatory BIR Electronic Invoicing System (EIS) API Transmission (RR 11-2025)',
      'Mandatory BIR CAS Acknowledgement Certificate & Annual ORUS Submission',
      'Mandatory Top Withholding Agent (TWA) & eFPS Enrolment',
      'SEC eFAST AFS, GIS, Consolidated FS & Retained Earnings Reconciliation',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'team', 'inventory'],
      optional: ['compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-06',
    group: 'Corporation / OPC',
    label: 'Resident Foreign Corporation (RFC Branch / Representative Office)',
    summary: 'SEC-licensed Philippine branch of a foreign corporation taxed at 25% RCIT on PH-sourced income plus 15% Branch Profit Remittance Tax (BPRT), or Representative Office cost-center.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['foreign_corp_branch'],
      vatTypes: ['vat', 'zero-rated', 'exempt', 'non-vat'],
      regimes: ['corp_25_regular', 'corp_special_5'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL) — PH Branch Books',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales & Purchases Journals (if VAT/Zero-Rated)',
      'Head Office Account & Remittance Subsidiary Ledger (BPRT Tracking)',
    ],
    booksMode: { recommended: 'cas_cba', allowed: ['loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q (if VAT / Zero-Rated)'],
      incomeTax: ['1702Q', '1702-RT (or 1702-MX if with Special/PEZA segment)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', '1601-FQ (15% BPRT / Treaty Rate)', '0901 (TTRA/RPT if applicable)', '2307'],
      attachments: ['CPA-Audited Branch FS (AFS)', 'BIR Form 1709 (Related Party Transactions with Head Office)', 'SLSP / RELIEF (.DAT)', 'Proof of Inward Remittance / Assigned Capital'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for SMEs / Full PFRS (per SEC Rule 68 Tier)',
      auditRequired: 'always',
      auditBasis: 'Mandatory Independent CPA Audit for SEC-licensed Foreign Branch/Rep Office above P3M assets/liabilities (SEC MC 4-2026) and BIR filing.',
      keyNotesToFs: [
        'Branch Registration, SEC License & Head Office Assigned Capital',
        'Head Office Account, Allocated Overhead & Intercompany Transactions (PAS 24 / Form 1709)',
        'Branch Profit Remittance Tax (15% BPRT or Tax Treaty Rate) Disclosure',
        'Foreign Currency Translation Policies (PAS 21) & RR 15-2010 Note',
      ],
    },
    otherCompliances: [
      'SEC License to Transact Business in the Philippines & Securities Deposit Compliance',
      'Annual SEC GIS (Foreign Corp) & AFS via eFAST',
      'BIR Transfer Pricing Documentation (RR 19-2020 / Form 1709) for Head Office charges',
      'BSP Inward Remittance Registration (BSRD) for repatriation of branch profits',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'fx_cross_border'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },

  // ---- PARTNERSHIPS (2 PROFILES) ----
  {
    id: 'PART-01',
    group: 'Partnership',
    label: 'General Professional Partnership (GPP) — Tax-Exempt Pass-Through',
    summary: 'SEC-registered GPP exempt from corporate income tax (Form 1702-EX) and exempt from CWT/Form 2307 on client billings; partners taxed on distributive share.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['gpp'],
      vatTypes: ['vat', 'non-vat', 'exempt', 'zero-rated'],
      regimes: ['corp_gpp_exempt'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      "Partners' Capital & Distributive Share Subsidiary Ledger",
      'Subsidiary Sales & Purchases Journals (if VAT-registered)',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q (if VAT) or 2551Q (if Non-VAT)'],
      incomeTax: ['1702-EX (Annual Information Return — Exempt)'],
      withholdingAndInfo: ['0619-E', "1601-EQ (10%/15% EWT on Partners' Share)", '1604-E', '2307 (issued to Partners)'],
      attachments: ["Schedule of Partners' Distributive Share", 'AFS (if > P3M)', 'SLSP (if VAT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities / SMEs (per SEC Rule 68 Tier)',
      auditRequired: 'above_3m',
      auditBasis: 'Mandatory CPA Audit if Gross Sales or Assets/Liabilities > P3M (SEC MC 4-2026 & NIRC Sec. 232).',
      keyNotesToFs: [
        'Tax-Exempt Status of GPP under NIRC Sec. 26 (Pass-Through to Partners)',
        "Schedule of Partners' Capital Accounts & Profit-Sharing Ratios",
        'Segregation of Professional Fees vs. Client Advances/Reimbursements (EOPT RR 7-2024)',
        'RR 15-2010 Supplementary Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'SEC Articles of Partnership & Annual FS (eFAST)',
      'GPP Exemption from CWT/Form 2307 on Professional Fee Billings (RR 2-98)',
      'Separate Client Advances from Vatable Professional Fees in Billing & SLS',
      "LGU Business Permit & Partners' Individual PTRs",
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'PART-02',
    group: 'Partnership',
    label: 'Taxable Partnership — Corporate Income Tax (RCIT / MCIT)',
    summary: 'Non-GPP business partnership treated as a corporation for Philippine income tax purposes (20% MSME or 25% RCIT / 2% MCIT).',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['partnership'],
      vatTypes: ['vat', 'non-vat', 'exempt', 'zero-rated'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      "Partners' Capital & Drawings Subsidiary Ledger",
      'Subsidiary Sales & Purchases Journals (if VAT-registered)',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q (if VAT) or 2551Q (if Non-VAT)'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', "1601-FQ (10% FWT on Partners' Net Profit Share)", '2307'],
      attachments: ['AFS (if > P3M) or FS + Sworn SMR', 'SLSP (if VAT)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities / SMEs (per SEC Rule 68 Tier)',
      auditRequired: 'above_3m',
      auditBasis: 'Mandatory CPA Audit if Gross Sales or Assets/Liabilities > P3M.',
      keyNotesToFs: [
        "Partners' Equity & Profit Distribution Schedule",
        'Income Taxes (20% MSME / 25% RCIT / 2% MCIT) & 10% FWT on Distributive Share',
        'RR 15-2010 Supplementary Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'SEC Articles of Partnership & Annual FS (eFAST)',
      "LGU Mayor's Business Permit & BIR Sales Invoices",
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'bir-forms', 'alphalist'],
    },
  },

  // ---- COOPERATIVE (1 PROFILE) ----
  {
    id: 'COOP-01',
    group: 'Cooperative',
    label: 'Cooperative — CDA Registered & BIR Tax-Exempt (CTE)',
    summary: 'CDA-registered cooperative holding a valid BIR Certificate of Tax Exemption (Form 1702-EX; PFRF for Cooperatives).',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['cooperative'],
      vatTypes: ['exempt', 'non-vat', 'vat', 'zero-rated'],
      regimes: ['corp_gpp_exempt', 'corp_special_5'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      "Members' Share Capital, Savings/Loan & Patronage Refund Ledgers",
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: [],
      incomeTax: ['1702-EX (or 1702-MX if with taxable non-member transactions)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', '2307'],
      attachments: ['BIR Certificate of Tax Exemption (CTE)', 'CDA-Audited Financial Statements'],
    },
    pfrs: {
      framework: 'pfrf_cooperatives',
      label: 'Philippine Financial Reporting Framework (PFRF) for Cooperatives',
      auditRequired: 'always',
      auditBasis: 'CDA-accredited independent CPA audit required annually under RA 9520 (Philippine Cooperative Code).',
      keyNotesToFs: [
        'Basis of Preparation (PFRF for Cooperatives — CDA MC 2015-06)',
        'Statutory Funds Allocation (Reserve, CETF, Community Development, Optional Fund)',
        "Members' Share Capital, Interest on Share Capital & Patronage Refund",
        'BIR Certificate of Tax Exemption (CTE) Status & Validity Period',
      ],
    },
    otherCompliances: [
      'CDA Certificate of Compliance (COC) & Annual CAPR Filing',
      'CDA Social Audit & Performance Audit Reports',
      'BIR Certificate of Tax Exemption (CTE) renewal (valid 5 years)',
      "LGU Mayor's Permit (local tax exemption per RA 9520 where applicable)",
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'bir-forms', 'alphalist'],
    },
  },

  // ---- NON-STOCK, NON-PROFIT (1 PROFILE) ----
  {
    id: 'NSNPO-01',
    group: 'Non-Stock, Non-Profit',
    label: 'Non-Stock, Non-Profit Organization (NSNPO — NIRC Sec. 30 Tax-Exempt)',
    summary: 'SEC-registered Foundation, Association, Religious, Educational, or Civic NGO holding a BIR Tax Exemption Ruling (RMO 20-2013), filing Form 1702-EX (or 1702-MX if with unrelated taxable income).',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['nsnpo'],
      vatTypes: ['exempt', 'non-vat', 'vat'],
      regimes: ['corp_gpp_exempt', 'corp_25_regular'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Fund Accounting Ledger (Restricted vs. Unrestricted Funds)',
      'Donors, Grants & Contributions Subsidiary Ledger',
    ],
    booksMode: { recommended: 'loose_leaf', allowed: ['manual', 'loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q / 2551Q (only on unrelated commercial/vatable activities)'],
      incomeTax: ['1702-EX (Exempt Activities) or 1702-MX (Mixed w/ Unrelated Income)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', '2307 (Issued to Suppliers)', "1800 (Donor's Tax if non-donee-accredited)"],
      attachments: ['SEC NSNPO Sworn Statement of Sources & Uses of Funds', 'BIR Tax Exemption Ruling (RMO 20-2013)', 'AFS (if Assets/Liab > P3M) or Sworn SMR'],
    },
    pfrs: {
      framework: 'nsnpo_sec_framework',
      label: 'PFRS for Small Entities / SMEs (Adapted for Non-Stock, Non-Profit Organizations)',
      auditRequired: 'above_3m',
      auditBasis: 'Mandatory Independent CPA Audit if Total Assets or Liabilities > P3M (SEC MC 4-2026) or PCNC accreditation / Gross Receipts > P3M.',
      keyNotesToFs: [
        'Tax-Exempt Status under NIRC Sec. 30 & BIR Tax Exemption Ruling Validity',
        'Fund Balances: Restricted, Temporarily Restricted & Unrestricted Funds',
        'Schedule of Sources, Donations, Grants & Program Utilization (SEC NSNPO Forms)',
        'Related Party & Trustees Compensation/No-Inurement Disclosure',
      ],
    },
    otherCompliances: [
      'SEC eFAST Annual GIS (with Beneficial Ownership), AFS & NSNPO Sworn Statements',
      'BIR Tax Exemption Ruling renewal (valid 3 years under RMO 20-2013 / RMO 38-2019)',
      'PCNC Accreditation (optional, required for Donee Institution donor-tax exemption)',
      'Official Acknowledgement Receipts for pure donations (non-VAT) vs. Sales Invoices for commercial sales',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'fund_accounting'],
      optional: ['billing', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'bir-forms', 'alphalist'],
    },
  },

  // ---- SPECIAL REGIME / IPA (1 PROFILE) ----
  {
    id: 'IPA-01',
    group: 'Special Regime / IPA',
    label: 'PEZA / BOI / Ecozone Enterprise — 5% Special GIE / SCIT (1702-MX)',
    summary: 'IPA-registered enterprise enjoying 5% Special Corporate Income Tax (SCIT/GIT), ITH, or Enhanced Deductions with VAT zero-rating.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'corporation_msme', 'opc', 'foreign_corp_branch'],
      vatTypes: ['zero-rated', 'vat', 'exempt', 'non-vat'],
      regimes: ['corp_special_5'],
      tiers: ['micro', 'small', 'medium', 'large'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL) with Segregated Activity Cost Centers',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ — Zero-Rated Export/IPA) & Subsidiary Purchases Journal (SPJ)',
      'Direct vs. Shared Cost Allocation Ledger',
    ],
    booksMode: { recommended: 'cas_cba', allowed: ['loose_leaf', 'cas_cba'], retentionYears: 5, orusNote: ORUS_LOOSE_LEAF },
    birForms: {
      businessTax: ['2550Q (with Zero-Rated Schedules)'],
      incomeTax: ['1702Q', '1702-MX'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (Segmented Income Statement)', 'SLSP / RELIEF (.DAT)', '1709 (RPT)', 'CETI / IPA Certs'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for Small Entities / PFRS for SMEs / Full PFRS (by SEC Tier)',
      auditRequired: 'always',
      auditBasis: 'Mandatory CPA Audit for BIR, SEC, and Investment Promotion Agency (PEZA/BOI/FIRB).',
      keyNotesToFs: [
        'Registration with IPA (PEZA/BOI/SBMA/CDC) & Tax Incentives Expiry Dates',
        'Segmented Statement of Income (ITH / 5% SCIT vs. Regular 25% Taxable Activities)',
        'Allocation Basis for Direct vs. Shared Operating Expenses',
        'RR 15-2010 Supplementary Tax Disclosure Note & PAS 24 / Form 1709 RPT',
      ],
    },
    otherCompliances: [
      'FIRB / IPA Annual Tax Incentives Report (ATIR) & Annual Benefits Report (ABR)',
      'Certificate of Entitlement to Tax Incentives (CETI) & VAT Zero-Rating Certificate',
      'Zero-Rated Sales Invoices + Export Bills of Lading / Inward Remittance Proofs',
      'SEC eFAST GIS & AFS + BIR CAS/CBA Registration',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'inventory', 'team'],
      optional: ['compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
];

/** All 6 Additive Counterparty Overlays. */
export const COUNTERPARTY_OVERLAYS: Record<CounterpartyOverlayId, CounterpartyOverlayDef> = {
  twa: {
    id: 'twa',
    code: 'TWA',
    label: 'Top Withholding Agent (TWA — 1% Goods / 2% Services)',
    description: 'BIR-notified Top Withholding Agent required to withhold 1% on regular local purchases of goods and 2% on services.',
    booksAdded: ['Supplier EWT Subsidiary Ledger by BIR ATC (WI158/WC158 1%, WI160/WC160 2%)'],
    birFormsAdded: ['0619-E', '1601-EQ', 'QAP (Quarterly Alphalist of Payees)', '1604-E', '2307 (Issued to Suppliers)'],
    compliancesAdded: [
      'Mandatory 1% EWT on regular local suppliers of goods & 2% EWT on services (RR 11-2018)',
      'Reconcile EWT remittances against FS expenses in RR 15-2010 note',
    ],
    erpModulesAdded: ['accounting_books', 'compliance'],
    capotPagesAdded: ['purchases', 'alphalist', 'bir-forms'],
  },
  non_twa: {
    id: 'non_twa',
    code: 'Non-TWA',
    label: 'Regular Withholding Agent (Non-TWA — Specific Payments Only)',
    description: 'Standard withholding agent required to withhold only on enumerated income payments (rent, professional fees, contractors, etc.).',
    booksAdded: ['Conditional EWT Ledger (Rent 5%, Professional Fees 5%/10%/15%, Contractors 2%)'],
    birFormsAdded: ['0619-E', '1601-EQ', 'QAP', '1604-E', '2307 (Issued on Covered Payments)'],
    compliancesAdded: [
      'Collect Supplier Sworn Declarations (Annex B-1/B-2) to apply 5% EWT on individual professionals ≤ P3M',
    ],
    erpModulesAdded: ['accounting_books'],
    capotPagesAdded: ['purchases', 'alphalist', 'bir-forms'],
  },
  government_gmp: {
    id: 'government_gmp',
    code: 'GMP',
    label: 'Government Counterparty / GMP (5% VAT Withholding + 1%/2% EWT)',
    description: 'Taxpayers transacting with National Government Agencies, GOCCs, or LGUs subject to 5% Creditable VAT withholding and 1%/2% EWT.',
    booksAdded: ['Government Receivables & Creditable VAT/EWT Withholding Ledger (WV010/WV020, WI640/WC640)'],
    birFormsAdded: ['1600-VT (Government 5% VAT Withholding)', '2307 (Consolidated Creditable/Final VAT & EWT)', 'SAWT'],
    compliancesAdded: [
      'PhilGEPS Registration & BIR Tax Clearance for Government Bidding',
      'Reconcile 5% Government VAT Withheld (via Form 2307) against Output VAT on Form 2550Q',
    ],
    erpModulesAdded: ['billing', 'compliance'],
    capotPagesAdded: ['sales', 'billing', 'bir-forms'],
  },
  ecommerce: {
    id: 'ecommerce',
    code: 'E-Commerce',
    label: 'E-Commerce / Electronic Marketplace Seller (RR 16-2023)',
    description: 'Online merchants, digital platform sellers, and e-marketplace operators subject to 1% creditable withholding tax on 1/2 of gross remittances.',
    booksAdded: [
      'Marketplace Settlement & Platform Fee Reconciliation Ledger',
      'Creditable WHT on Gross Remittances Ledger (WI760/WC760 — 1% on 50% of gross)',
    ],
    birFormsAdded: [
      '2307 (Received from Electronic Marketplace Operators / DFSPs)',
      'SAWT (Marketplace 2307 Credits)',
    ],
    compliancesAdded: [
      'Register online store URLs / platform merchant IDs with BIR under RMC 55-2013 & RR 16-2023',
      'Issue BIR-registered Sales Invoices for every online sale (EOPT RR 7-2024)',
      'Reconcile platform payout settlements against gross sales, shipping fees, commissions & 2307 credits',
    ],
    erpModulesAdded: ['ecommerce_hub', 'billing', 'inventory'],
    capotPagesAdded: ['sales', 'billing', 'relief', 'bir-forms'],
  },
  cross_border: {
    id: 'cross_border',
    code: 'Cross-Border',
    label: 'Cross-Border / Non-Resident Foreign Corp (NRFC) & Digital Services (RA 12023)',
    description: 'Entities paying or transacting with NRFCs, foreign software/SaaS vendors, or cross-border clients subject to Final Withholding Tax, Reverse-Charge VAT, and Tax Treaty Relief.',
    booksAdded: [
      'Cross-Border FX & NRFC Final Withholding Tax Subsidiary Ledger',
      'Tax Treaty Relief / Foreign Vendor Certificate Register',
    ],
    birFormsAdded: [
      '1601-FQ (Quarterly Final Withholding Tax — 25% NRFC or Treaty Rate)',
      '1600-VT (12% Reverse-Charge / Final Withholding VAT on Foreign Services)',
      '0901 (Application for Treaty Relief / Tax Sparing)',
      '1604-F (Annual Final WHT Information Return)',
    ],
    compliancesAdded: [
      'Verify VAT on Digital Services rules under RA 12023 (12% VAT on non-resident digital service providers)',
      'Secure Tax Residency Certificates (TRC) & BIR Form 0901 / TTRA under RMO 14-2021 before applying treaty rates',
      'Maintain BSP FX documentation and PAS 21 closing-rate revaluation schedules',
    ],
    erpModulesAdded: ['fx_cross_border', 'compliance'],
    capotPagesAdded: ['purchases', 'journal', 'alphalist', 'bir-forms'],
  },
  employers: {
    id: 'employers',
    code: 'Employers',
    label: 'Employers (With Employees — Payroll & Statutory Compensation Withholding)',
    description: 'Any taxpayer employing staff subject to BIR TRAIN withholding tax on compensation, Form 2316 annualization, SSS, PhilHealth, Pag-IBIG, and DOLE reporting.',
    booksAdded: ['Payroll Register & Employee Compensation Subsidiary Ledger'],
    birFormsAdded: ['1601-C (Monthly Compensation WHT)', '1604-C & Annual Alphalist of Employees', '2316 (Employee Certificate)'],
    compliancesAdded: [
      'Monthly SSS, PhilHealth & Pag-IBIG Employer/Employee Remittances',
      'DOLE Rule 1020 Registration & Annual 13th Month Pay Compliance Report',
      'Issue BIR Form 2316 to employees by Jan 31 & submit signed copies to BIR by Feb 28',
    ],
    erpModulesAdded: ['team'],
    capotPagesAdded: ['payroll', 'payroll/settings', 'alphalist', 'bir-forms'],
  },
};

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Evaluate all 7 Invalid Combination Guardrails against the selected 4 axes.
 */
export function validateWizardSelection(input: SetupWizardInput): GuardrailResult[] {
  const results: GuardrailResult[] = [];
  const overlaySet = new Set<CounterpartyOverlayId>(input.overlays ?? []);

  // GR-01: Non-Individual + 8% Flat Income Tax
  if (input.classification === 'Non-Individual' && input.incomeTaxRegime === '8_percent_flat') {
    results.push({
      id: 'GR-01',
      code: 'CORP_NO_8_PERCENT',
      severity: 'error',
      blocksSave: true,
      title: '8% Flat Rate is disallowed for Non-Individuals',
      detail: 'Corporations, OPCs, Partnerships, Cooperatives, and NSNPOs cannot elect the 8% Flat Income Tax rate. Use 20% MSME RCIT, 25% Regular RCIT, 0% Exempt, or 5% Special GIE.',
      remediation: 'Switch Income Tax Regime to corp_20_msme, corp_25_regular, corp_gpp_exempt, or corp_special_5.',
    });
  }

  // GR-02: VAT / Zero-Rated + 8% Flat Income Tax
  if ((input.vatRegistrationType === 'vat' || input.vatRegistrationType === 'zero-rated') && input.incomeTaxRegime === '8_percent_flat') {
    results.push({
      id: 'GR-02',
      code: 'VAT_NO_8_PERCENT',
      severity: 'error',
      blocksSave: true,
      title: '8% Flat Rate is incompatible with VAT / Zero-Rated registration',
      detail: 'Taxpayers registered as VAT or Zero-Rated must file under Graduated Income Tax Rates (Itemized or 40% OSD).',
      remediation: 'Switch VAT registration to non-vat/exempt, or switch Income Tax Regime to graduated_itemized or graduated_osd.',
    });
  }

  // GR-03: Non-Micro Tier (>= P3M) + 8% Flat Income Tax
  if (input.taxpayerTier !== 'micro' && input.incomeTaxRegime === '8_percent_flat') {
    results.push({
      id: 'GR-03',
      code: 'TIER_EXCEEDS_8_PERCENT',
      severity: 'error',
      blocksSave: true,
      title: '8% Flat Rate is limited to Micro Taxpayers (< P3,000,000)',
      detail: 'Gross sales of P3,000,000 or more disqualify an individual from the 8% Flat Income Tax option and trigger mandatory VAT registration (unless VAT-exempt).',
      remediation: 'Select graduated_itemized or graduated_osd, and update VAT registration to vat (unless exempt).',
    });
  }

  // GR-04: Small / Medium / Large Tier + Non-VAT
  if (input.taxpayerTier !== 'micro' && input.vatRegistrationType === 'non-vat') {
    results.push({
      id: 'GR-04',
      code: 'ABOVE_3M_NON_VAT',
      severity: 'warning',
      blocksSave: false,
      title: 'Gross Sales ≥ P3,000,000 normally require VAT Registration',
      detail: 'Small, Medium, and Large EOPT tiers exceed the P3M VAT threshold. Keep Non-VAT only if subject to Other Percentage Tax (NIRC Sec. 117–128) or switch to VAT / VAT-Exempt.',
      remediation: 'Verify if entity is under Sec. 117–128 OPT; otherwise update VAT registration to vat or exempt.',
    });
  }

  // GR-05: Mixed-Income Earner + 8% Flat rule
  if (input.subClassification === 'mixed_income' && input.incomeTaxRegime === '8_percent_flat') {
    results.push({
      id: 'GR-05',
      code: 'MIXED_INCOME_8_PERCENT_RULE',
      severity: 'info',
      blocksSave: false,
      title: 'Mixed-Income 8% Rule: Form 1701 & No P250,000 Business Deduction',
      detail: 'Mixed-income earners must file BIR Form 1701 (never 1701A) and apply the 8% rate directly to gross business sales since the P250,000 exemption is already applied to compensation.',
      remediation: 'Provision BIR Form 1701 and exclude the P250,000 deduction from the business segment tax formula.',
    });
  }

  // GR-06: Large Tier mandatory TWA
  if (input.taxpayerTier === 'large' && !overlaySet.has('twa')) {
    results.push({
      id: 'GR-06',
      code: 'LARGE_TIER_TWA_MANDATE',
      severity: 'warning',
      blocksSave: false,
      title: 'Large Taxpayers are mandatorily Top Withholding Agents (TWA)',
      detail: 'Enable the TWA overlay for Large-tier / LTS profiles to enforce 1%/2% EWT, BIR CAS, eFPS, and EIS e-invoicing compliance.',
      remediation: "Auto-enable the 'twa' Counterparty Overlay and require CAS/CBA books mode.",
    });
  }

  // GR-07: GPP CWT Exemption
  if (input.subClassification === 'gpp') {
    results.push({
      id: 'GR-07',
      code: 'GPP_CWT_EXEMPT',
      severity: 'info',
      blocksSave: false,
      title: 'GPP Billing is Exempt from Creditable Withholding Tax (Form 2307)',
      detail: 'General Professional Partnerships are exempt from CWT on professional fee billings (RR 2-98) and file Form 1702-EX; EWT (10%/15%) applies when distributing income to partners.',
      remediation: 'Hide CWT / Form 2307 fields on client billing and enable 10%/15% partner distribution EWT.',
    });
  }

  return results;
}

/**
 * Deterministically resolve one of the 20 Base Profiles from the 4 configuration axes.
 */
export function matchBaseProfile(input: SetupWizardInput): BaseComplianceProfile {
  const byId = (id: TaxpayerComplianceProfileId) =>
    BASE_COMPLIANCE_PROFILES.find((p) => p.id === id)!;

  // 1. Special / Non-Corporate Entities
  if (input.subClassification === 'cooperative') return byId('COOP-01');
  if (input.subClassification === 'nsnpo') return byId('NSNPO-01');
  if (input.subClassification === 'gpp') return byId('PART-01');
  if (input.subClassification === 'partnership') return byId('PART-02');
  if (input.classification === 'Non-Individual' && input.incomeTaxRegime === 'corp_special_5') {
    return byId('IPA-01');
  }
  if (input.subClassification === 'foreign_corp_branch') return byId('CORP-06');

  // 2. Individual Profiles (IND-01 to IND-09)
  if (input.classification === 'Individual') {
    if (input.subClassification === 'bmbe_individual' || input.incomeTaxRegime === 'bmbe_exempt') {
      return byId('IND-09');
    }
    if (input.incomeTaxRegime === '8_percent_flat') {
      return byId(input.subClassification === 'mixed_income' ? 'IND-02' : 'IND-01');
    }
    if (input.vatRegistrationType === 'exempt') return byId('IND-08');
    if (input.vatRegistrationType === 'vat' || input.vatRegistrationType === 'zero-rated') {
      if (input.taxpayerTier === 'micro') return byId('IND-05');
      if (input.taxpayerTier === 'small') return byId('IND-06');
      return byId('IND-07');
    }
    return byId(input.incomeTaxRegime === 'graduated_osd' ? 'IND-03' : 'IND-04');
  }

  // 3. Domestic Corporation / OPC Profiles (CORP-01 to CORP-05)
  if (input.taxpayerTier === 'large') return byId('CORP-05');
  if (input.taxpayerTier === 'medium') return byId('CORP-04');
  if (input.taxpayerTier === 'small') return byId('CORP-03');
  if (input.vatRegistrationType === 'vat' || input.vatRegistrationType === 'zero-rated') {
    return byId('CORP-02');
  }
  return byId('CORP-01');
}

/**
 * Resolve active additive Counterparty Overlays (deduplicating TWA vs Non-TWA precedence).
 */
export function resolveActiveOverlays(input: SetupWizardInput): CounterpartyOverlayDef[] {
  const requested = new Set<CounterpartyOverlayId>(input.overlays ?? []);
  // TWA supersedes Non-TWA if both are passed
  if (requested.has('twa') && requested.has('non_twa')) {
    requested.delete('non_twa');
  }
  const order: CounterpartyOverlayId[] = [
    'twa',
    'non_twa',
    'government_gmp',
    'ecommerce',
    'cross_border',
    'employers',
  ];
  return order.filter((id) => requested.has(id)).map((id) => COUNTERPARTY_OVERLAYS[id]);
}

/**
 * Main Setup Wizard provisioning function:
 * Accepts the 4 configuration axes and returns the complete CAPOTBOOKS ERP environment blueprint.
 */
export function provisionCapotbooksEnvironment(input: SetupWizardInput): ProvisionedEnvironment {
  const base = matchBaseProfile(input);
  const guardrails = validateWizardSelection(input);
  const activeOverlays = resolveActiveOverlays(input);
  const eoptPenalties = EOPT_PENALTY_TIERS[input.taxpayerTier];
  const overlayIds = new Set(activeOverlays.map((o) => o.id));

  const isVatRegistered =
    input.vatRegistrationType === 'vat' || input.vatRegistrationType === 'zero-rated';
  const isReliefSlspRequired = isVatRegistered;
  const isInventoryRecommended =
    input.industry === 'retail' ||
    input.industry === 'manufacturing' ||
    overlayIds.has('ecommerce') ||
    base.erpModules.required.includes('inventory');
  const isPayrollEnabled =
    overlayIds.has('employers') || base.erpModules.required.includes('team');
  const isSecAfsApplicable =
    input.classification === 'Non-Individual' || base.pfrs.auditRequired === 'always';

  // Books of Accounts
  const booksOfAccounts = dedupe([
    ...base.booksOfAccounts,
    ...activeOverlays.flatMap((o) => o.booksAdded),
    ...(input.hasMultipleBusinessLines
      ? ['Segmented Revenue & Proportional Input VAT Allocation Schedule']
      : []),
  ]);

  // BIR Forms
  const businessTax = dedupe([
    ...base.birForms.businessTax,
    ...(input.hasMultipleBusinessLines && isVatRegistered
      ? ['2550Q (Proportional Input VAT Allocation between Vatable & Exempt Sales)']
      : []),
  ]);
  const incomeTax = dedupe(base.birForms.incomeTax);
  const withholdingAndInfo = dedupe([
    ...base.birForms.withholdingAndInfo,
    ...activeOverlays.flatMap((o) => o.birFormsAdded),
  ]);
  const attachments = dedupe([
    ...base.birForms.attachments,
    ...(isReliefSlspRequired ? ['SLSP / BIR RELIEF (.DAT)'] : []),
  ]);
  const additionalUserForms = dedupe(input.additionalBirForms ?? []);
  const allUniqueForms = dedupe([
    ...businessTax,
    ...incomeTax,
    ...withholdingAndInfo,
    ...additionalUserForms,
  ]);

  // Other Compliances
  const otherCompliances = dedupe([
    ...base.otherCompliances,
    ...activeOverlays.flatMap((o) => o.compliancesAdded),
    ...(input.hasMultipleBusinessLines
      ? [
          'Segregate Vatable, Zero-Rated & VAT-Exempt sales clearly on BIR Sales Invoices (EOPT RR 7-2024)',
          'Allocate common Input VAT ratably between Vatable and Exempt lines of business',
        ]
      : []),
  ]);

  // ERP Modules
  const reqModSet = new Set<ErpModuleId>(base.erpModules.required);
  const optModSet = new Set<ErpModuleId>(base.erpModules.optional);
  if (isInventoryRecommended) reqModSet.add('inventory');
  if (isPayrollEnabled) reqModSet.add('team');
  for (const ov of activeOverlays) {
    for (const m of ov.erpModulesAdded) reqModSet.add(m);
  }
  for (const m of reqModSet) optModSet.delete(m);

  const activeCapotPages = dedupe([
    ...base.erpModules.capotPages,
    ...activeOverlays.flatMap((o) => o.capotPagesAdded),
    ...(isReliefSlspRequired ? ['relief'] : []),
    ...(eoptPenalties.eisMandated ? ['eis-center'] : []),
    ...(isInventoryRecommended ? ['inventory', 'bir-inventory-compliance'] : []),
    ...(isSecAfsApplicable
      ? [
          'afs-financial-position',
          'afs-income-statements',
          'afs-equity-retained-earnings',
          'afs-ppe',
        ]
      : []),
  ]);

  const role = (input.userRole ?? '').toLowerCase();
  const recommendedBundle: ProvisionedEnvironment['erp']['recommendedBundle'] =
    role === 'owner'
      ? isInventoryRecommended
        ? 'retail'
        : 'essentials'
      : input.taxpayerTier === 'large' || input.taxpayerTier === 'medium'
        ? 'practice_pro'
        : 'practice_starter';

  return {
    canSave: !guardrails.some((g) => g.blocksSave),
    profileId: base.id,
    profileGroup: base.group,
    profileLabel: base.label,
    profileSummary: base.summary,
    eoptPenalties,
    activeOverlays,
    guardrails,
    booksOfAccounts,
    booksMode: base.booksMode,
    birForms: {
      businessTax,
      incomeTax,
      withholdingAndInfo,
      attachments,
      additionalUserForms,
      allUniqueForms,
    },
    pfrs: {
      ...base.pfrs,
      secAfsApplicable: isSecAfsApplicable,
    },
    featureFlags: {
      isVatRegistered,
      isReliefSlspRequired,
      isEisMandated: eoptPenalties.eisMandated,
      isInventoryRecommended,
      isPayrollEnabled,
      isGppCwtExempt: input.subClassification === 'gpp',
      isMixedIncome8PercentNo250k:
        input.subClassification === 'mixed_income' && input.incomeTaxRegime === '8_percent_flat',
      isEcommerceOverlayActive: overlayIds.has('ecommerce'),
      isCrossBorderOverlayActive: overlayIds.has('cross_border'),
      isGovernmentGmpActive: overlayIds.has('government_gmp'),
      requiresWithholdingAgent: overlayIds.has('twa') || overlayIds.has('non_twa'),
    },
    otherCompliances,
    erp: {
      requiredModules: Array.from(reqModSet).map((id) => ({
        id,
        label: ERP_MODULE_LABELS[id],
      })),
      optionalModules: Array.from(optModSet).map((id) => ({
        id,
        label: ERP_MODULE_LABELS[id],
      })),
      activeCapotPages,
      recommendedBundle,
    },
  };
}

/**
 * Helper for the Setup Wizard UI: returns whether selecting a candidate incomeTaxRegime
 * is valid under the user's current partial selections (disabling illegal options live).
 */
export function getAvailableRegimeOptions(partial: {
  classification: TaxpayerClassification;
  subClassification: TaxpayerSubClassification;
  vatRegistrationType: VatRegistrationType;
  taxpayerTier: TaxpayerSizeTier;
}): Array<{ regime: IncomeTaxRegime; allowed: boolean; reason?: string }> {
  const all: IncomeTaxRegime[] = [
    '8_percent_flat',
    'graduated_osd',
    'graduated_itemized',
    'bmbe_exempt',
    'corp_20_msme',
    'corp_20_osd',
    'corp_25_regular',
    'corp_25_osd',
    'corp_gpp_exempt',
    'corp_special_5',
  ];

  return all.map((regime) => {
    const errors = validateWizardSelection({
      ...partial,
      incomeTaxRegime: regime,
    }).filter((g) => g.severity === 'error');

    if (errors.length > 0) {
      return { regime, allowed: false, reason: errors[0].title };
    }
    if (partial.classification === 'Individual' && regime.startsWith('corp_')) {
      return { regime, allowed: false, reason: 'Corporate tax regime is for Non-Individuals only.' };
    }
    if (
      partial.classification === 'Non-Individual' &&
      (regime === 'graduated_osd' || regime === 'graduated_itemized' || regime === 'bmbe_exempt')
    ) {
      return { regime, allowed: false, reason: 'Individual tax regime is for Individuals only.' };
    }
    return { regime, allowed: true };
  });
}
