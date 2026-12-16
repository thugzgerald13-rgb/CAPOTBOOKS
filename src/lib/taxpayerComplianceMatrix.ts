// taxpayerComplianceMatrix.ts — Authoritative 4-axis Philippine BIR, EOPT (RA 11976),
// SEC MC 4-2026 / PFRS, and CAPOTBOOKS ERP compliance matrix & rules engine (pure, no I/O).
//
// Combines all 4 CAPOTBOOKS taxpayer configuration axes:
//   1. Taxpayer Classification, Sub-Classification & Industry
//   2. VAT / Business Tax Registration Type & Percentage Tax Rate
//   3. Chosen Income Tax Regime & Deduction Method
//   4. EOPT Act Taxpayer Size Tier & Counterparty / Workforce Settings
//
// Notes on Philippine BIR compliance invariants enforced here:
//   - BIR Form 2306 is phased out / superseded (Final Withholding VAT consolidated into Form 2307).
//   - BIR Form 2550M is abolished under TRAIN Law (quarterly 2550Q only).
//   - BIR Form 0605 Annual Registration Fee (₱500) is abolished under EOPT Act (RMC 14-2024).
//   - General Professional Partnerships (GPPs) are exempt from CWT / Form 2307 on billing.
//   - SEC MC No. 4, Series of 2026 raised the SEC audit threshold to ₱3,000,000 in total assets or liabilities.

import type {
  BusinessProfile,
  Client,
  IncomeTaxRegime,
  TaxpayerSizeTier,
  TaxpayerSubClassification,
  VatRegistrationType,
} from '../types';
import {
  resolveBusinessWorkflow,
  type BusinessWorkflowProfile,
} from './taxEngine';
import {
  isAssetLapsingApplicable,
  isEisApplicable,
  isExpandedWithholdingApplicable,
  isGovernmentCounterpartyApplicable,
  isInventoryApplicable,
  isPayrollAndCompensationApplicable,
  isReliefAndSlspApplicable,
  isSecAfsApplicable,
} from './workspaceVisibility';
import {
  getModule,
  isModuleAvailableForRole,
  recommendedBundleId,
  type ModuleId,
} from './modules';

export type TaxpayerComplianceProfileId =
  | 'IND-01'
  | 'IND-02'
  | 'IND-03'
  | 'IND-04'
  | 'IND-05'
  | 'IND-06'
  | 'IND-07'
  | 'IND-08'
  | 'CORP-01'
  | 'CORP-02'
  | 'CORP-03'
  | 'CORP-04'
  | 'CORP-05'
  | 'PART-01'
  | 'PART-02'
  | 'COOP-01'
  | 'IPA-01';

export type PfrsFrameworkCode =
  | 'income_tax_basis'
  | 'pfrs_small_entities'
  | 'pfrs_smes'
  | 'full_pfrs'
  | 'pfrf_cooperatives';

export type BooksRegistrationMode = 'manual' | 'loose_leaf' | 'cas_cba';

export type CounterpartyOverlayId =
  | 'twa'
  | 'non_twa'
  | 'government_gmp'
  | 'with_employees'
  | 'multiple_business_lines';

export interface ComplianceGuardrailWarning {
  code: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail: string;
}

export interface TaxpayerComplianceProfile {
  id: TaxpayerComplianceProfileId;
  label: string;
  summary: string;
  axes: {
    classification: 'Individual' | 'Non-Individual';
    subClassifications: TaxpayerSubClassification[];
    vatTypes: VatRegistrationType[];
    regimes: IncomeTaxRegime[];
    tiers: TaxpayerSizeTier[];
  };
  booksOfAccounts: string[];
  booksMode: {
    recommended: BooksRegistrationMode;
    allowed: BooksRegistrationMode[];
    retentionYears: 5;
    orusNote: string;
  };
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
    required: ModuleId[];
    optional: ModuleId[];
    capotPages: string[];
  };
}

export interface CounterpartyOverlayDef {
  id: CounterpartyOverlayId;
  label: string;
  booksAdded: string[];
  birFormsAdded: string[];
  compliancesAdded: string[];
  erpModulesAdded: ModuleId[];
  capotPagesAdded: string[];
}

export interface ResolvedComplianceBlueprint {
  profileId: TaxpayerComplianceProfileId;
  profileLabel: string;
  profileSummary: string;
  workflow: BusinessWorkflowProfile;
  eoptPenalties: {
    tier: TaxpayerSizeTier;
    surchargeRate: number;
    annualInterestRate: number;
    compromiseLabel: string;
    eisMandated: boolean;
  };
  activeOverlays: CounterpartyOverlayDef[];
  guardrails: ComplianceGuardrailWarning[];
  booksOfAccounts: string[];
  booksMode: TaxpayerComplianceProfile['booksMode'];
  birForms: {
    businessTax: string[];
    incomeTax: string[];
    withholdingAndInfo: string[];
    attachments: string[];
    additionalUserForms: string[];
    allUniqueForms: string[];
  };
  pfrs: TaxpayerComplianceProfile['pfrs'] & {
    secAfsApplicable: boolean;
  };
  otherCompliances: string[];
  erp: {
    requiredModules: Array<{ id: ModuleId; label: string; availableForRole: boolean }>;
    optionalModules: Array<{ id: ModuleId; label: string; availableForRole: boolean }>;
    recommendedBundle: string;
    activeCapotPages: string[];
  };
}

const RETENTION_5YR_MANUAL =
  'Manual bound books registered via BIR ORUS before use (5-year retention under EOPT RR 7-2024).';
const RETENTION_5YR_LOOSE_LEAF =
  'Loose-Leaf (PTU + bound & ORUS-registered within 15 days post year-end) or CBA/CAS (AC + ORUS within 30 days).';
const RETENTION_5YR_CAS =
  'Mandatory Computerized Accounting System (CAS) under RR 9-2009 / RMO 9-2021 with BIR Acknowledgement Certificate & annual ORUS submission.';

export const TAXPAYER_COMPLIANCE_PROFILES: TaxpayerComplianceProfile[] = [
  // ---- 1. INDIVIDUAL PROFILES ----
  {
    id: 'IND-01',
    label: 'Individual Micro — 8% Flat Income Tax (Pure Business / Professional)',
    summary: 'Sole proprietor or professional with gross sales < ₱3M electing the 8% flat rate in excess of ₱250,000 (exempt from 2551Q).',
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
    booksMode: {
      recommended: 'manual',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_MANUAL,
    },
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
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ ₱3M under NIRC Sec. 232).',
      keyNotesToFs: [
        'Basis of Preparation (Income Tax Basis — 8% Flat Option)',
        'Summary of Gross Sales/Receipts & ₱250,000 Exempt Deduction',
        'Schedule of Creditable Withholding Taxes (Form 2307)',
      ],
    },
    otherCompliances: [
      'DTI Business Name (Sole Prop) or PRC/PTR/OTR (Professional)',
      'Barangay Clearance & LGU Mayor\'s Business Permit (annual)',
      'BIR Registered Non-VAT Sales Invoices (primary doc for goods & services per EOPT RR 7-2024)',
      'Monitor ₱3,000,000 rolling gross sales threshold (breach triggers VAT + Graduated shift)',
    ],
    erpModules: {
      required: ['accounting_books', 'billing'],
      optional: ['reports', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'bir-forms'],
    },
  },
  {
    id: 'IND-02',
    label: 'Individual Micro — Mixed-Income Earner (8% Flat on Business)',
    summary: 'Employed individual with side business/practice (< ₱3M) electing 8% flat tax on business gross sales (no ₱250,000 business deduction; Form 1701 mandatory).',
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
    booksMode: {
      recommended: 'manual',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_MANUAL,
    },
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
      auditBasis: 'Exempt from BIR CPA audit (Business Gross Sales ≤ ₱3M).',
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
    label: 'Individual Micro — Non-VAT 3% Percentage Tax + Graduated 40% OSD',
    summary: 'Non-VAT individual (< ₱3M) subject to 3% Percentage Tax (2551Q) using Graduated Rates with 40% Optional Standard Deduction on gross sales.',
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
    booksMode: {
      recommended: 'manual',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_MANUAL,
    },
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
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ ₱3M).',
      keyNotesToFs: [
        'Basis of Preparation & 40% Optional Standard Deduction (OSD) Election',
        'Reconciliation of Book Expenses vs. 40% OSD Tax Deduction',
        'Summary of Quarterly Percentage Taxes (3% OPT under NIRC Sec. 116)',
      ],
    },
    otherCompliances: [
      'DTI Business Name / PRC PTR & LGU Mayor\'s Permit',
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
    label: 'Individual Micro — Non-VAT 3% Percentage Tax + Graduated Itemized',
    summary: 'Non-VAT individual (< ₱3M) claiming actual substantiated COGS and operating expenses under Graduated Income Tax Rates.',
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
    booksMode: {
      recommended: 'manual',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_MANUAL,
    },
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
      auditBasis: 'Exempt from BIR CPA audit (Gross Sales ≤ ₱3M).',
      keyNotesToFs: [
        'Summary of Significant Accounting Policies',
        'Schedule of Itemized Operating Expenses & Depreciation',
        'Schedule of Taxes & Licenses (3% OPT & LGU Business Tax)',
      ],
    },
    otherCompliances: [
      'DTI Business Name / PRC PTR & LGU Mayor\'s Permit',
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
    label: 'Individual Micro — Voluntary VAT-Registered (Graduated)',
    summary: 'Individual with gross sales < ₱3M who voluntarily registered for 12% VAT (or Zero-Rated); must file 2550Q and SLSP.',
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
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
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
      auditBasis: 'Exempt from BIR CPA audit while Gross Sales ≤ ₱3M.',
      keyNotesToFs: [
        'Output VAT, Input VAT & Uncollected Receivable VAT Credit (EOPT RMC 65-2024)',
        'Summary of Significant Accounting Policies & Itemized/OSD Deductions',
      ],
    },
    otherCompliances: [
      'DTI / PRC PTR & LGU Business Permit',
      'VAT Sales Invoices showing 12% VAT separately (buyer TIN & address if ≥ ₱1,000)',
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
    label: 'Individual Small — Mandatory VAT-Registered (₱3M to < ₱20M)',
    summary: 'Small-tier individual (> ₱3M gross sales) subject to mandatory 12% VAT, RELIEF/SLSP, and BIR CPA-Audited Financial Statements.',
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
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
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
      auditBasis: 'Mandatory BIR Independent CPA Audit (Gross Sales > ₱3M under NIRC Sec. 232).',
      keyNotesToFs: [
        'Basis of Preparation (PFRS for Small Entities)',
        'Revenue, Receivables, Inventories & Property and Equipment Lapsing',
        'Income Taxes & Deferred Taxes (if applicable)',
        'RR 15-2010 Supplementary Information on Taxes, Duties & License Fees',
      ],
    },
    otherCompliances: [
      'DTI / PRC PTR & LGU Mayor\'s Permit',
      'BIR VAT Sales Invoices (EOPT RR 7-2024)',
      'Annual BIR Inventory List (RMC 57-2015 / RMC 8-2023 if holding inventory)',
      'EOPT Small Taxpayer Penalty Relief (10% surcharge, 6% interest under RR 6-2024)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'bir-forms'],
    },
  },
  {
    id: 'IND-07',
    label: 'Individual Medium / Large — VAT-Registered (≥ ₱20M)',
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
    booksMode: {
      recommended: 'cas_cba',
      allowed: ['loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_CAS,
    },
    birForms: {
      businessTax: ['2550Q (eFPS)'],
      incomeTax: ['1701Q (eFPS)', '1701 (eFPS)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS Submission'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for Small Entities (≤ ₱100M) or PFRS for SMEs (> ₱100M)',
      auditRequired: 'always',
      auditBasis: 'Mandatory BIR Independent CPA Audit (Gross Sales > ₱3M).',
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
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'bir-forms'],
    },
  },
  {
    id: 'IND-08',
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
    booksMode: {
      recommended: 'manual',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_MANUAL,
    },
    birForms: {
      businessTax: [],
      incomeTax: ['1701Q', '1701'],
      withholdingAndInfo: ['2307 (Received)'],
      attachments: ['AFS (if Gross Sales > ₱3M)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'Income Tax Basis (≤ ₱3M) or PFRS for Small Entities (> ₱3M)',
      auditRequired: 'above_3m',
      auditBasis: 'CPA Audit mandatory if Gross Sales > ₱3M under NIRC Sec. 232.',
      keyNotesToFs: [
        'Disclosure of VAT-Exempt Operations under NIRC Sec. 109',
        'RR 15-2010 Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'VAT-Exempt Sales Invoices stamped "VAT-EXEMPT SALE"',
      'DTI / PRC PTR & LGU Mayor\'s Business Permit',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'bir-forms'],
    },
  },

  // ---- 2. CORPORATION & OPC PROFILES ----
  {
    id: 'CORP-01',
    label: 'Micro Corporation / OPC — Non-VAT 3% Percentage Tax (20% MSME RCIT)',
    summary: 'Domestic Corporation or OPC with gross sales < ₱3M, Non-VAT (3% OPT), taxed at 20% CREATE MSME RCIT (or 2% MCIT from Year 4).',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'msme_corp', 'domestic_corp', 'corporation_regular', 'opc'],
      vatTypes: ['non-vat', 'exempt'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts Journal (CRJ) & Cash Disbursements Journal (CDJ)',
      'Sales Journal & Purchases Journal',
    ],
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2551Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['FS with Sworn SMR (if Assets & Liab ≤ ₱3M) or AFS (if > ₱3M)', 'SAWT', '1709 (if RPT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'Income Tax Basis or PFRS for Small Entities (SEC MC 4-2026 Micro)',
      auditRequired: 'above_3m',
      auditBasis: 'Exempt from SEC audit if Total Assets & Liabilities ≤ ₱3M (file FS + Sworn SMR under SEC MC 4-2026); mandatory AFS if > ₱3M or Group A/B/C.',
      keyNotesToFs: [
        'Statement of Management\'s Responsibility (Sworn SMR under SEC MC 4-2026)',
        'Corporate Information, Equity / Share Capital & Retained Earnings',
        'Income Taxes (20% CREATE MSME RCIT vs. 2% MCIT, NOLCO)',
        'Related Party Disclosures (PAS 24 / BIR Form 1709 if applicable)',
      ],
    },
    otherCompliances: [
      'SEC Certificate of Incorporation, Annual GIS (eFAST) & Stock and Transfer Book',
      'LGU Mayor\'s Business Permit & Barangay Clearance',
      'Non-VAT Sales Invoices stamped "NOT VALID FOR CLAIM OF INPUT TAX"',
      'BIR Form 2000 (DST on original share issuance / loan agreements)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-02',
    label: 'Micro Corporation / OPC — Voluntary VAT-Registered (20% MSME RCIT)',
    summary: 'Micro Domestic Corporation or OPC (< ₱3M) voluntarily registered for 12% VAT (or Zero-Rated) under 20% CREATE MSME RCIT.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'msme_corp', 'domestic_corp', 'corporation_regular', 'opc'],
      vatTypes: ['vat', 'zero-rated'],
      regimes: ['corp_20_msme', 'corp_20_osd', 'corp_25_regular', 'corp_25_osd'],
      tiers: ['micro'],
    },
    booksOfAccounts: [
      'General Journal (GJ) & General Ledger (GL)',
      'Cash Receipts & Cash Disbursements Journals',
      'Subsidiary Sales Journal (SSJ) & Subsidiary Purchases Journal (SPJ)',
    ],
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['SLSP / RELIEF (.DAT)', 'FS + Sworn SMR (≤ ₱3M) or AFS (> ₱3M)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities (or Income Tax Basis if Micro ≤ ₱3M)',
      auditRequired: 'above_3m',
      auditBasis: 'Sworn SMR if Assets/Liab ≤ ₱3M (SEC MC 4-2026); AFS mandatory if Assets or Liabilities > ₱3M.',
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
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'relief', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-03',
    label: 'Small Corporation / OPC — Mandatory VAT (₱3M to < ₱20M)',
    summary: 'Small-tier Domestic Corporation or OPC with mandatory 12% VAT, RELIEF/SLSP, and mandatory BIR & SEC CPA-Audited Financial Statements.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_msme', 'msme_corp', 'domestic_corp', 'corporation_regular', 'opc'],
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
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2550Q'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS', '1709 (if RPT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities (Assets/Liab > ₱3M to ₱100M)',
      auditRequired: 'always',
      auditBasis: 'Mandatory CPA Audit for both BIR (Gross Sales > ₱3M) and SEC (SEC MC 4-2026).',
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
      'LGU Mayor\'s Business Permit & EOPT Small Taxpayer Penalty Relief (10% / 6%)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-04',
    label: 'Medium Corporation / OPC — VAT, eFPS & EIS Ready (₱20M to < ₱1B)',
    summary: 'Medium-tier Corporation subject to full EOPT penalties (25%/12%), mandatory AFS, CAS/CBA books, eFPS, and phased EIS readiness.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'corporation_msme', 'domestic_corp', 'msme_corp', 'opc'],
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
    booksMode: {
      recommended: 'cas_cba',
      allowed: ['loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2550Q (eFPS)'],
      incomeTax: ['1702Q (eFPS)', '1702-RT (eFPS)'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', 'QAP', '2307'],
      attachments: ['CPA-Audited FS (AFS)', 'SLSP / RELIEF (.DAT)', 'SAWT', 'eAFS', '1709 (RPT)'],
    },
    pfrs: {
      framework: 'pfrs_smes',
      label: 'PFRS for SMEs (> ₱100M–₱350M Assets / ₱250M Liab) or PFRS for Small Entities (≤ ₱100M)',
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
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'CORP-05',
    label: 'Large Corporation / LTS — Mandatory CAS, eFPS, EIS & Full PFRS (≥ ₱1B)',
    summary: 'Large Taxpayer (≥ ₱1B gross sales and/or LTS-notified) with mandatory BIR CAS, eFPS, EIS real-time e-invoicing, TWA status, and Full PFRS.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'domestic_corp', 'corporation_msme', 'msme_corp', 'opc'],
      vatTypes: ['vat', 'zero-rated', 'exempt', 'non-vat'],
      regimes: ['corp_25_regular', 'corp_25_osd', 'corp_20_msme', 'corp_20_osd'],
      tiers: ['large'],
    },
    booksOfAccounts: [
      'Mandatory BIR-Registered Computerized Accounting System (CAS) Full Ledger Suite',
      'General Journal, General Ledger, CRJ, CDJ, SSJ, SPJ',
      'Automated AR, AP, Inventory, Fixed Assets, Treasury & Consolidation Subledgers',
    ],
    booksMode: {
      recommended: 'cas_cba',
      allowed: ['cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_CAS,
    },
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
      auditBasis: 'Mandatory Independent CPA Audit (SEC Large/Publicly Accountable > ₱350M Assets / ₱250M Liab + BIR LTS).',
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
      'SEC eFAST AFS, GIS, Consolidated FS & Retaining Earnings Reconciliation',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing', 'team', 'inventory'],
      optional: ['compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },

  // ---- 3. PARTNERSHIPS, COOPERATIVES & SPECIAL REGIME PROFILES ----
  {
    id: 'PART-01',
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
      'Partners\' Capital & Distributive Share Subsidiary Ledger',
      'Subsidiary Sales & Purchases Journals (if VAT-registered)',
    ],
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2550Q (if VAT) or 2551Q (if Non-VAT)'],
      incomeTax: ['1702-EX (Annual Information Return — Exempt)'],
      withholdingAndInfo: ['0619-E', '1601-EQ (10%/15% EWT on Partners\' Share)', '1604-E', '2307 (issued to Partners)'],
      attachments: ['Schedule of Partners\' Distributive Share', 'AFS (if > ₱3M)', 'SLSP (if VAT)'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities / SMEs (per SEC Rule 68 Tier)',
      auditRequired: 'above_3m',
      auditBasis: 'Mandatory CPA Audit if Gross Sales or Assets/Liabilities > ₱3M (SEC MC 4-2026 & NIRC Sec. 232).',
      keyNotesToFs: [
        'Tax-Exempt Status of GPP under NIRC Sec. 26 (Pass-Through to Partners)',
        'Schedule of Partners\' Capital Accounts & Profit-Sharing Ratios',
        'Segregation of Professional Fees vs. Client Advances/Reimbursements (EOPT RR 7-2024)',
        'RR 15-2010 Supplementary Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'SEC Articles of Partnership & Annual FS (eFAST)',
      'GPP Exemption from CWT/Form 2307 on Professional Fee Billings (RR 2-98)',
      'Separate Client Advances from Vatable Professional Fees in Billing & SLS',
      'LGU Business Permit & Partners\' Individual PTRs',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'PART-02',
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
      'Partners\' Capital & Drawings Subsidiary Ledger',
      'Subsidiary Sales & Purchases Journals (if VAT-registered)',
    ],
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
    birForms: {
      businessTax: ['2550Q (if VAT) or 2551Q (if Non-VAT)'],
      incomeTax: ['1702Q', '1702-RT'],
      withholdingAndInfo: ['0619-E', '1601-EQ', '1604-E', '1601-FQ (10% FWT on Partners\' Net Profit Share)', '2307'],
      attachments: ['AFS (if > ₱3M) or FS + Sworn SMR', 'SLSP (if VAT)', 'SAWT'],
    },
    pfrs: {
      framework: 'pfrs_small_entities',
      label: 'PFRS for Small Entities / SMEs (per SEC Rule 68 Tier)',
      auditRequired: 'above_3m',
      auditBasis: 'Mandatory CPA Audit if Gross Sales or Assets/Liabilities > ₱3M.',
      keyNotesToFs: [
        'Partners\' Equity & Profit Distribution Schedule',
        'Income Taxes (20% MSME / 25% RCIT / 2% MCIT) & 10% FWT on Distributive Share',
        'RR 15-2010 Supplementary Tax Disclosure Note (when audited)',
      ],
    },
    otherCompliances: [
      'SEC Articles of Partnership & Annual FS (eFAST)',
      'LGU Mayor\'s Business Permit & BIR Sales Invoices',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'COOP-01',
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
      'Members\' Share Capital, Savings/Loan & Patronage Refund Ledgers',
    ],
    booksMode: {
      recommended: 'loose_leaf',
      allowed: ['manual', 'loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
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
        'Members\' Share Capital, Interest on Share Capital & Patronage Refund',
        'BIR Certificate of Tax Exemption (CTE) Status & Validity Period',
      ],
    },
    otherCompliances: [
      'CDA Certificate of Compliance (COC) & Annual CAPR Filing',
      'CDA Social Audit & Performance Audit Reports',
      'BIR Certificate of Tax Exemption (CTE) renewal (valid 5 years)',
      'LGU Mayor\'s Permit (local tax exemption per RA 9520 where applicable)',
    ],
    erpModules: {
      required: ['accounting_books', 'reports', 'billing'],
      optional: ['inventory', 'team', 'compliance'],
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'trialbalance', 'bir-forms', 'alphalist'],
    },
  },
  {
    id: 'IPA-01',
    label: 'PEZA / BOI / Ecozone Enterprise — 5% Special GIE / SCIT (1702-MX)',
    summary: 'IPA-registered enterprise enjoying 5% Special Corporate Income Tax (SCIT/GIT), ITH, or Enhanced Deductions with VAT zero-rating.',
    axes: {
      classification: 'Non-Individual',
      subClassifications: ['corporation_regular', 'corporation_msme', 'domestic_corp', 'msme_corp', 'opc'],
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
    booksMode: {
      recommended: 'cas_cba',
      allowed: ['loose_leaf', 'cas_cba'],
      retentionYears: 5,
      orusNote: RETENTION_5YR_LOOSE_LEAF,
    },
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
      capotPages: ['sales', 'purchases', 'billing', 'history', 'journal', 'ledger', 'ar-ledger', 'ap-ledger', 'subsidiary-ledger', 'trialbalance', 'relief', 'assetlapsing', 'eis-center', 'afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe', 'bir-forms', 'alphalist'],
    },
  },
];

export const COUNTERPARTY_OVERLAYS: Record<CounterpartyOverlayId, CounterpartyOverlayDef> = {
  twa: {
    id: 'twa',
    label: 'Top Withholding Agent (TWA — 1% Goods / 2% Services)',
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
    label: 'Regular Withholding Agent (Non-TWA — Specific Payments Only)',
    booksAdded: ['Conditional EWT Ledger (Rent 5%, Professional Fees 5%/10%/15%, Contractors 2%)'],
    birFormsAdded: ['0619-E', '1601-EQ', 'QAP', '1604-E', '2307 (Issued on Covered Payments)'],
    compliancesAdded: [
      'Collect Supplier Sworn Declarations (Annex B-1/B-2) to apply 5% EWT on individual professionals ≤ ₱3M',
    ],
    erpModulesAdded: ['accounting_books'],
    capotPagesAdded: ['purchases', 'alphalist', 'bir-forms'],
  },
  government_gmp: {
    id: 'government_gmp',
    label: 'Government Counterparty / GMP (5% VAT Withholding + 1%/2% EWT)',
    booksAdded: ['Government Receivables & Creditable VAT/EWT Withholding Ledger (WV010/WV020, WI640/WC640)'],
    birFormsAdded: ['1600-VT (Government 5% VAT Withholding)', '2307 (Consolidated Creditable/Final VAT & EWT)', 'SAWT'],
    compliancesAdded: [
      'PhilGEPS Registration & BIR Tax Clearance for Government Bidding',
      'Reconcile 5% Government VAT Withheld (via Form 2307) against Output VAT on Form 2550Q',
    ],
    erpModulesAdded: ['billing', 'compliance'],
    capotPagesAdded: ['sales', 'billing', 'bir-forms'],
  },
  with_employees: {
    id: 'with_employees',
    label: 'With Employees (Payroll & Statutory Compensation Withholding)',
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
  multiple_business_lines: {
    id: 'multiple_business_lines',
    label: 'Multiple Lines of Business (Mixed Goods & Services / Vatable & Exempt)',
    booksAdded: ['Segmented Revenue & Proportional Input VAT Allocation Schedule'],
    birFormsAdded: ['2550Q (Proportional Input VAT Allocation between Vatable & Exempt Sales)'],
    compliancesAdded: [
      'Segregate Vatable, Zero-Rated & VAT-Exempt sales clearly on BIR Sales Invoices (EOPT RR 7-2024)',
      'Allocate common Input VAT ratably between Vatable and Exempt lines of business',
    ],
    erpModulesAdded: ['accounting_books', 'reports'],
    capotPagesAdded: ['sales', 'relief', 'bir-forms'],
  },
};

/**
 * Validate a client/business 4-axis combination against Philippine BIR, EOPT, and SEC MC 4-2026 rules.
 */
export function validateTaxpayerCombination(
  entity?: Partial<Client & BusinessProfile> | null,
): ComplianceGuardrailWarning[] {
  if (!entity) return [];
  const warnings: ComplianceGuardrailWarning[] = [];
  const wf = resolveBusinessWorkflow(entity);
  const rawRegime = entity.incomeTaxRegime;
  const rawVat = entity.vatRegistrationType;
  const rawTier = entity.taxpayerTier;

  // 1. Non-Individual + 8% Flat Income Tax
  if (wf.classification === 'Non-Individual' && rawRegime === '8_percent_flat') {
    warnings.push({
      code: 'CORP_NO_8_PERCENT',
      severity: 'error',
      title: '8% Flat Rate is disallowed for Non-Individuals',
      detail: 'Corporations, OPCs, Partnerships, and Cooperatives cannot elect the 8% Flat Income Tax rate. Use 20% MSME RCIT, 25% Regular RCIT, 0% Exempt, or 5% Special GIE.',
    });
  }

  // 2. VAT / Zero-Rated + 8% Flat Income Tax
  if ((rawVat === 'vat' || rawVat === 'zero-rated') && rawRegime === '8_percent_flat') {
    warnings.push({
      code: 'VAT_NO_8_PERCENT',
      severity: 'error',
      title: '8% Flat Rate is incompatible with VAT / Zero-Rated registration',
      detail: 'Taxpayers registered as VAT or Zero-Rated must file under Graduated Income Tax Rates (Itemized or 40% OSD). CAPOTBOOKS automatically falls back to Graduated rates.',
    });
  }

  // 3. Non-Micro Tier (>= ₱3M) + 8% Flat Income Tax
  if (rawTier && rawTier !== 'micro' && rawRegime === '8_percent_flat') {
    warnings.push({
      code: 'TIER_EXCEEDS_8_PERCENT',
      severity: 'error',
      title: '8% Flat Rate is limited to Micro Taxpayers (< ₱3,000,000)',
      detail: 'Gross sales of ₱3,000,000 or more disqualify an individual from the 8% Flat Income Tax option and trigger mandatory VAT registration (unless VAT-exempt).',
    });
  }

  // 4. Small / Medium / Large Tier + Non-VAT (Sec. 116)
  if ((wf.sizeTier === 'small' || wf.sizeTier === 'medium' || wf.sizeTier === 'large') && wf.vatRegistrationType === 'non-vat') {
    warnings.push({
      code: 'ABOVE_3M_NON_VAT',
      severity: 'warning',
      title: 'Gross Sales ≥ ₱3,000,000 normally require VAT Registration',
      detail: 'Small, Medium, and Large EOPT tiers exceed the ₱3M VAT threshold. Keep Non-VAT only if subject to Other Percentage Tax (NIRC Sec. 117–128) or switch to VAT / VAT-Exempt.',
    });
  }

  // 5. Mixed-Income Earner + 8% Flat reminder (Form 1701 & no ₱250k business deduction)
  if (wf.subClassification === 'mixed_income' && wf.incomeTaxRegime === '8_percent_flat') {
    warnings.push({
      code: 'MIXED_INCOME_8_PERCENT_RULE',
      severity: 'info',
      title: 'Mixed-Income 8% Rule: Form 1701 & No ₱250,000 Business Deduction',
      detail: 'Mixed-income earners must file BIR Form 1701 (never 1701A) and apply the 8% rate directly to gross business sales since the ₱250,000 exemption is already applied to compensation.',
    });
  }

  // 6. Large Tier (>= ₱1B / LTS) mandatory CAS + eFPS + EIS + TWA
  if (wf.sizeTier === 'large' && !wf.isTopWithholdingAgent) {
    warnings.push({
      code: 'LARGE_TIER_TWA_MANDATE',
      severity: 'warning',
      title: 'Large Taxpayers are mandatorily Top Withholding Agents (TWA)',
      detail: 'Enable "Top Withholding Agent" for Large-tier / LTS profiles to enforce 1%/2% EWT, BIR CAS, eFPS, and EIS e-invoicing compliance.',
    });
  }

  // 7. GPP CWT Exemption guardrail
  if (wf.subClassification === 'gpp') {
    warnings.push({
      code: 'GPP_CWT_EXEMPT',
      severity: 'info',
      title: 'GPP Billing is Exempt from Creditable Withholding Tax (Form 2307)',
      detail: 'General Professional Partnerships are exempt from CWT on professional fee billings (RR 2-98) and file Form 1702-EX; EWT (10%/15%) applies when distributing income to partners.',
    });
  }

  return warnings;
}

function matchBaseProfile(wf: BusinessWorkflowProfile): TaxpayerComplianceProfile {
  // 1. Special / Non-Corporate Entities first
  if (wf.subClassification === 'cooperative') {
    return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'COOP-01')!;
  }
  if (wf.subClassification === 'gpp') {
    return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'PART-01')!;
  }
  if (wf.subClassification === 'partnership') {
    return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'PART-02')!;
  }
  if (wf.classification === 'Non-Individual' && wf.incomeTaxRegime === 'corp_special_5') {
    return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'IPA-01')!;
  }

  // 2. Individual Profiles
  if (wf.classification === 'Individual') {
    if (wf.incomeTaxRegime === '8_percent_flat') {
      return TAXPAYER_COMPLIANCE_PROFILES.find(
        (p) => p.id === (wf.subClassification === 'mixed_income' ? 'IND-02' : 'IND-01'),
      )!;
    }
    if (wf.vatRegistrationType === 'exempt') {
      return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'IND-08')!;
    }
    if (wf.vatRegistrationType === 'vat' || wf.vatRegistrationType === 'zero-rated') {
      if (wf.sizeTier === 'micro') return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'IND-05')!;
      if (wf.sizeTier === 'small') return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'IND-06')!;
      return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'IND-07')!;
    }
    // Non-VAT Graduated
    return TAXPAYER_COMPLIANCE_PROFILES.find(
      (p) => p.id === (wf.incomeTaxRegime === 'graduated_osd' ? 'IND-03' : 'IND-04'),
    )!;
  }

  // 3. Corporation / OPC Profiles
  if (wf.sizeTier === 'large') return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'CORP-05')!;
  if (wf.sizeTier === 'medium') return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'CORP-04')!;
  if (wf.sizeTier === 'small') return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'CORP-03')!;
  // Micro Corp / OPC
  if (wf.vatRegistrationType === 'vat' || wf.vatRegistrationType === 'zero-rated') {
    return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'CORP-02')!;
  }
  return TAXPAYER_COMPLIANCE_PROFILES.find((p) => p.id === 'CORP-01')!;
}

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
 * Resolve the complete, live 4-axis compliance blueprint for any Client or BusinessProfile.
 */
export function resolveTaxpayerComplianceBlueprint(
  entity?: Partial<Client & BusinessProfile> | null,
  options?: { userRole?: string | null; isAdmin?: boolean },
): ResolvedComplianceBlueprint {
  const wf = resolveBusinessWorkflow(entity);
  const base = matchBaseProfile(wf);
  const guardrails = validateTaxpayerCombination(entity);

  const isMicroOrSmall = wf.sizeTier === 'micro' || wf.sizeTier === 'small';
  const eisMandated = isEisApplicable(entity);
  const secAfsApplicable = isSecAfsApplicable(entity);
  const inventoryNeeded = isInventoryApplicable(entity);
  const payrollNeeded = isPayrollAndCompensationApplicable(entity);
  const govCounterparty = isGovernmentCounterpartyApplicable(entity);
  const ewtNeeded = isExpandedWithholdingApplicable(entity);
  const reliefNeeded = isReliefAndSlspApplicable(entity);
  const assetLapsingNeeded = isAssetLapsingApplicable(entity);

  // Resolve active additive counterparty overlays
  const activeOverlays: CounterpartyOverlayDef[] = [];
  if (wf.isTopWithholdingAgent) {
    activeOverlays.push(COUNTERPARTY_OVERLAYS.twa);
  } else if (ewtNeeded) {
    activeOverlays.push(COUNTERPARTY_OVERLAYS.non_twa);
  }
  if (govCounterparty) {
    activeOverlays.push(COUNTERPARTY_OVERLAYS.government_gmp);
  }
  if (payrollNeeded) {
    activeOverlays.push(COUNTERPARTY_OVERLAYS.with_employees);
  }
  if (entity?.hasMultipleBusinessLines) {
    activeOverlays.push(COUNTERPARTY_OVERLAYS.multiple_business_lines);
  }

  // Merge Books of Accounts
  const booksOfAccounts = dedupe([
    ...base.booksOfAccounts,
    ...activeOverlays.flatMap((o) => o.booksAdded),
  ]);

  // Merge BIR Forms
  const businessTaxForms = dedupe([
    ...(wf.businessTaxForm ? [wf.businessTaxForm] : []),
    ...base.birForms.businessTax.filter((f) =>
      wf.businessTaxForm ? f.startsWith(wf.businessTaxForm) : false,
    ),
  ]);
  const incomeTaxForms = dedupe([
    wf.quarterlyItrForm,
    wf.annualItrForm,
    ...base.birForms.incomeTax.filter(
      (f) => f.startsWith(wf.quarterlyItrForm) || f.startsWith(wf.annualItrForm),
    ),
  ]);
  const withholdingAndInfo = dedupe([
    ...base.birForms.withholdingAndInfo,
    ...activeOverlays.flatMap((o) => o.birFormsAdded),
  ]);
  const attachments = dedupe([
    ...base.birForms.attachments,
    ...(reliefNeeded ? ['SLSP / BIR RELIEF (.DAT)'] : []),
  ]);
  const additionalUserForms = dedupe(entity?.additionalBirForms || []);
  const allUniqueForms = dedupe([
    ...businessTaxForms,
    ...incomeTaxForms,
    ...withholdingAndInfo,
    ...additionalUserForms,
  ]);

  // Merge Other Compliances
  const otherCompliances = dedupe([
    ...base.otherCompliances,
    ...activeOverlays.flatMap((o) => o.compliancesAdded),
  ]);

  // Resolve CAPOTBOOKS ERP Modules & Pages
  const reqModSet = new Set<ModuleId>(base.erpModules.required);
  const optModSet = new Set<ModuleId>(base.erpModules.optional);
  if (inventoryNeeded) reqModSet.add('inventory');
  else {
    reqModSet.delete('inventory');
    optModSet.delete('inventory');
  }
  if (payrollNeeded) reqModSet.add('team');
  for (const ov of activeOverlays) {
    for (const m of ov.erpModulesAdded) reqModSet.add(m);
  }
  // Never list the same module in both required and optional
  for (const m of reqModSet) optModSet.delete(m);

  const userRole = options?.userRole;
  const isAdmin = Boolean(options?.isAdmin);
  const mapMod = (id: ModuleId) => ({
    id,
    label: getModule(id).label,
    availableForRole: isModuleAvailableForRole(id, userRole, isAdmin),
  });

  const activeCapotPages = dedupe([
    ...base.erpModules.capotPages,
    ...activeOverlays.flatMap((o) => o.capotPagesAdded),
    ...(reliefNeeded ? ['relief'] : []),
    ...(assetLapsingNeeded ? ['assetlapsing'] : []),
    ...(eisMandated ? ['eis-center'] : []),
    ...(inventoryNeeded ? ['inventory', 'bir-inventory-compliance'] : []),
    ...(secAfsApplicable ? ['afs-financial-position', 'afs-income-statements', 'afs-equity-retained-earnings', 'afs-cash-flows', 'afs-notes', 'afs-ppe'] : []),
  ]);

  const roleBundle =
    userRole && !isAdmin && String(userRole).toLowerCase() === 'owner'
      ? inventoryNeeded
        ? 'retail'
        : 'essentials'
      : recommendedBundleId(userRole);

  return {
    profileId: base.id,
    profileLabel: base.label,
    profileSummary: base.summary,
    workflow: wf,
    eoptPenalties: {
      tier: wf.sizeTier,
      surchargeRate: isMicroOrSmall ? 0.10 : 0.25,
      annualInterestRate: isMicroOrSmall ? 0.06 : 0.12,
      compromiseLabel: isMicroOrSmall ? 'Reduced (₱500 info-return cap, RR 6-2024)' : 'Standard BIR Compromise Schedule',
      eisMandated,
    },
    activeOverlays,
    guardrails,
    booksOfAccounts,
    booksMode: base.booksMode,
    birForms: {
      businessTax: businessTaxForms,
      incomeTax: incomeTaxForms,
      withholdingAndInfo,
      attachments,
      additionalUserForms,
      allUniqueForms,
    },
    pfrs: {
      ...base.pfrs,
      secAfsApplicable,
    },
    otherCompliances,
    erp: {
      requiredModules: Array.from(reqModSet).map(mapMod),
      optionalModules: Array.from(optModSet).map(mapMod),
      recommendedBundle: roleBundle,
      activeCapotPages,
    },
  };
}
