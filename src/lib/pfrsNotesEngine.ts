// pfrsNotesEngine.ts — Matrix-driven Philippine Notes to Financial Statements generator (pure, no I/O).
//
// Selects the exact PFRS / PAS / PFRS for SMEs Section / PFRS for Small Entities Section /
// PFRF for Cooperatives Chapter / Income Tax Basis and BIR RR citation for EVERY note
// strictly from the active client's 4-axis compliance blueprint in taxpayerComplianceMatrix.ts.

import type { BusinessProfile, Client } from '../types';
import {
  resolveTaxpayerComplianceBlueprint,
  type PfrsFrameworkCode,
  type ResolvedComplianceBlueprint,
} from './taxpayerComplianceMatrix';
import {
  isAssetLapsingApplicable,
  isInventoryApplicable,
} from './workspaceVisibility';

export interface PfrsNoteSection {
  id: string;
  noteNumber: number;
  title: string;
  pfrsStandard: string;
  matrixTrigger: string;
  body: string;
}

export interface GeneratedPfrsNotes {
  blueprint: ResolvedComplianceBlueprint;
  reportingYear: number;
  entityLegalName: string;
  tinDisplay: string;
  rdoDisplay: string;
  addressDisplay: string;
  frameworkCode: PfrsFrameworkCode;
  frameworkLabel: string;
  notes: PfrsNoteSection[];
}

function resolveEntityName(entity?: Partial<Client & BusinessProfile> | null): string {
  if (!entity) return '[Entity Registered Name]';
  return (
    entity.registeredName ||
    entity.name ||
    entity.tradeName ||
    [entity.firstName, entity.middleName, entity.lastName].filter(Boolean).join(' ').trim() ||
    '[Entity Registered Name]'
  );
}

function resolveAddress(entity?: Partial<Client & BusinessProfile> | null): string {
  if (!entity) return '[Registered Principal Office Address]';
  if (entity.address && entity.address.trim()) return entity.address.trim();
  const parts = [entity.substreet, entity.street, entity.barangay, entity.district, entity.city, entity.zipCode]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : '[Registered Principal Office Address]';
}

function standardFor(
  fw: PfrsFrameworkCode,
  map: Record<PfrsFrameworkCode, string>,
): string {
  return map[fw];
}

function regimeDisplayLabel(regime: string): string {
  switch (regime) {
    case '8_percent_flat':
      return '8% Flat Income Tax Rate on Gross Sales/Receipts';
    case 'graduated_itemized':
      return 'Graduated Income Tax Rates (0%–35%) with Itemized Deductions';
    case 'graduated_osd':
      return 'Graduated Income Tax Rates (0%–35%) with 40% Optional Standard Deduction (OSD)';
    case 'corp_20_msme':
      return '20% CREATE Law MSME Corporate Income Tax (Itemized Deductions) / 2% MCIT';
    case 'corp_20_osd':
      return '20% CREATE Law MSME Corporate Income Tax with 40% OSD on Gross Income / 2% MCIT';
    case 'corp_25_regular':
      return '25% Regular Corporate Income Tax (RCIT — Itemized Deductions) / 2% MCIT';
    case 'corp_25_osd':
      return '25% Regular Corporate Income Tax (RCIT) with 40% OSD on Gross Income / 2% MCIT';
    case 'corp_gpp_exempt':
      return '0% Income Tax-Exempt (GPP Pass-Through / Exempt Cooperative — Form 1702-EX)';
    case 'corp_special_5':
      return '5% Special Corporate Income Tax (SCIT / GIE — PEZA / IPA — Form 1702-MX)';
    default:
      return regime;
  }
}

/**
 * Generate a complete, numbered Notes to Financial Statements draft where each note's
 * governing PFRS / PAS / PFRF standard is resolved directly from the 4-axis compliance matrix.
 */
export function generateMatrixPfrsNotes(
  entity?: Partial<Client & BusinessProfile> | null,
  options?: { reportingYear?: number; userRole?: string | null; isAdmin?: boolean },
): GeneratedPfrsNotes {
  const blueprint = resolveTaxpayerComplianceBlueprint(entity, {
    userRole: options?.userRole,
    isAdmin: options?.isAdmin,
  });
  const wf = blueprint.workflow;
  const fw = blueprint.pfrs.framework;
  const reportingYear = options?.reportingYear ?? new Date().getFullYear();

  const entityLegalName = resolveEntityName(entity);
  const tinDisplay = entity?.tin ? `${entity.tin}${entity.branchCode ? `-${entity.branchCode}` : ''}` : '[TIN — 000-000-000-000]';
  const rdoDisplay = entity?.rdoCode || '[RDO Code]';
  const addressDisplay = resolveAddress(entity);
  const periodEnd =
    entity?.accountingType === 'Fiscal' && entity.fiscalMonthEnd
      ? `Fiscal Year Ending Month ${entity.fiscalMonthEnd}, ${reportingYear}`
      : `December 31, ${reportingYear}`;

  const inventoryApplicable = isInventoryApplicable(entity);
  const assetLapsingApplicable = isAssetLapsingApplicable(entity);

  const notes: PfrsNoteSection[] = [];
  let seq = 1;
  const pushNote = (
    id: string,
    title: string,
    pfrsStandard: string,
    matrixTrigger: string,
    body: string,
  ) => {
    notes.push({
      id,
      noteNumber: seq++,
      title,
      pfrsStandard,
      matrixTrigger,
      body,
    });
  };

  // ---- NOTE 1: Entity Information & Status of Operations ----
  const regAuthority =
    wf.subClassification === 'cooperative'
      ? 'Cooperative Development Authority (CDA) under Republic Act No. 9520'
      : wf.classification === 'Non-Individual'
        ? 'Securities and Exchange Commission (SEC) under the Revised Corporation Code of the Philippines (RA 11232)'
        : wf.subClassification === 'professional'
          ? 'Bureau of Internal Revenue (BIR) as a Licensed Professional / Self-Employed Practitioner'
          : 'Department of Trade and Industry (DTI) and Bureau of Internal Revenue (BIR)';

  pushNote(
    'entity-info',
    'Corporate / Entity Information and Status of Operations',
    standardFor(fw, {
      full_pfrs: 'PAS 1 (Par. 138) — Presentation of Financial Statements',
      pfrs_smes: 'PFRS for SMEs Section 3 (Par. 3.24)',
      pfrs_small_entities: 'PFRS for Small Entities Section 3 (Par. 3.20)',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 3 (CDA MC 2015-06)',
      income_tax_basis: 'SEC MC No. 4-2026 / NIRC Sec. 232 Entity Disclosures',
    }),
    `Axis 1: ${wf.classification} (${wf.subClassification}) · Axis 4: EOPT ${wf.sizeTier.toUpperCase()}`,
    [
      `${entityLegalName} (the "Entity") is registered with the ${regAuthority}, with principal office address at ${addressDisplay}.`,
      `The Entity is registered with the Bureau of Internal Revenue (BIR) under TIN ${tinDisplay} (RDO ${rdoDisplay}), classified as ${wf.classification} (${wf.subClassification}) operating in the ${wf.industry} industry and categorized as a ${wf.sizeTier.toUpperCase()} taxpayer under Republic Act No. 11976 (Ease of Paying Taxes Act, RR No. 8-2024).`,
      `The accompanying financial statements as of and for the period ended ${periodEnd} were authorized for issue by management/the Board of Directors on [Approval Date].`,
    ].join('\n\n'),
  );

  // ---- NOTE 2: Basis of Preparation & Statement of Compliance ----
  const basisCitation = standardFor(fw, {
    full_pfrs: 'PAS 1 — Full PFRS Accounting Standards (SEC Revised SRC Rule 68)',
    pfrs_smes: 'PFRS for SMEs Section 3 — SEC Medium-Sized Entity Framework',
    pfrs_small_entities: 'PFRS for Small Entities Section 3 — SEC MC No. 4, Series of 2026',
    pfrf_cooperatives: 'PFRF for Cooperatives (CDA MC No. 2015-06)',
    income_tax_basis: 'Income Tax Basis of Accounting (SEC MC No. 4-2026 Micro / NIRC)',
  });

  const basisDetail =
    fw === 'full_pfrs'
      ? 'The financial statements have been prepared in full compliance with Philippine Financial Reporting Standards (Full PFRS Accounting Standards) issued by the Financial and Sustainability Reporting Standards Council (FSRSC) and adopted by the SEC under Revised SRC Rule 68.'
      : fw === 'pfrs_smes'
        ? 'The financial statements have been prepared in compliance with the Philippine Financial Reporting Standard for Small and Medium-sized Entities (PFRS for SMEs) as adopted by the SEC for Medium-Sized Entities (Total Assets > ₱100M–₱350M or Total Liabilities > ₱100M–₱250M).'
        : fw === 'pfrs_small_entities'
          ? 'The financial statements have been prepared in compliance with the Philippine Financial Reporting Standard for Small Entities (PFRS for SEs) as adopted by the SEC under Revised SRC Rule 68 and amended by SEC Memorandum Circular No. 4, Series of 2026.'
          : fw === 'pfrf_cooperatives'
            ? 'The financial statements have been prepared in compliance with the Philippine Financial Reporting Framework (PFRF) for Cooperatives prescribed under CDA Memorandum Circular No. 2015-06.'
            : 'The financial statements have been prepared on the Income Tax Basis of accounting permitted for Micro Entities (Total Assets and Total Liabilities ≤ ₱3,000,000 under SEC MC No. 4-2026 / Gross Sales ≤ ₱3,000,000 under NIRC Sec. 232), accompanied by a sworn Statement of Management\'s Responsibility (SMR) where applicable.';

  pushNote(
    'basis-of-preparation',
    'Basis of Preparation and Statement of Compliance',
    basisCitation,
    `Profile ${blueprint.profileId} · Audit Status: ${blueprint.pfrs.auditRequired.toUpperCase()}`,
    [
      basisDetail,
      `Audit Requirement: ${blueprint.pfrs.auditBasis}`,
      `Functional and Presentation Currency: The financial statements are presented in Philippine Pesos (₱), which is the Entity's functional and presentation currency, rounded to the nearest peso unless otherwise stated.`,
      `Books of Accounts: Maintained under ${blueprint.booksMode.recommended.toUpperCase()} mode (${blueprint.booksMode.orusNote}).`,
    ].join('\n\n'),
  );

  // ---- NOTE 3: Summary of Significant Accounting Policies ----
  const policyLines: string[] = [
    `• Cash and Financial Instruments (${standardFor(fw, {
      full_pfrs: 'PFRS 9 — Financial Instruments (Expected Credit Loss Model)',
      pfrs_smes: 'PFRS for SMEs Sections 11 & 12 — Basic & Other Financial Instruments',
      pfrs_small_entities: 'PFRS for Small Entities Sections 6 & 7 — Basic Financial Instruments',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapters 6 & 7',
      income_tax_basis: 'Historical Cost / Cash & Receivables Basis',
    })}): Cash includes cash on hand and in banks. Trade and other receivables are carried at amortized cost less allowance for impairment/credit losses.`,
  ];

  if (inventoryApplicable) {
    policyLines.push(
      `• Inventories (${standardFor(fw, {
        full_pfrs: 'PAS 2 — Inventories (Lower of Cost and Net Realizable Value)',
        pfrs_smes: 'PFRS for SMEs Section 13 — Inventories',
        pfrs_small_entities: 'PFRS for Small Entities Section 9 — Inventories',
        pfrf_cooperatives: 'PFRF for Cooperatives Chapter 9 — Inventories',
        income_tax_basis: 'NIRC Sec. 41 — Cost of Inventories',
      })}): Inventories are stated at the lower of cost and estimated selling price less costs to complete and sell (or net realizable value).`,
    );
  }

  if (assetLapsingApplicable) {
    policyLines.push(
      `• Property, Plant and Equipment (${standardFor(fw, {
        full_pfrs: 'PAS 16 — Property, Plant and Equipment (Cost or Revaluation Model)',
        pfrs_smes: 'PFRS for SMEs Section 17 — Property, Plant and Equipment',
        pfrs_small_entities: 'PFRS for Small Entities Section 12 — Property, Plant and Equipment',
        pfrf_cooperatives: 'PFRF for Cooperatives Chapter 12 — Property and Equipment',
        income_tax_basis: 'NIRC Sec. 34(F) — Tax Depreciation Basis',
      })}): Stated at cost less accumulated depreciation and any impairment losses. Depreciation is computed on a straight-line basis over the estimated useful lives of the assets.`,
    );
  }

  policyLines.push(
    `• Leases (${standardFor(fw, {
      full_pfrs: 'PFRS 16 — Leases (Right-of-Use Asset & Lease Liability)',
      pfrs_smes: 'PFRS for SMEs Section 20 — Leases (Finance vs. Operating)',
      pfrs_small_entities: 'PFRS for Small Entities Section 15 — Leases (Straight-Line Expense)',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 15 — Leases',
      income_tax_basis: 'NIRC Sec. 34(A) — Deductible Rent Expense',
    })}): Lease payments and obligations are recognized in accordance with the applicable PFRS lease recognition model.`,
  );

  policyLines.push(
    `• Revenue Recognition (${standardFor(fw, {
      full_pfrs: 'PFRS 15 — Revenue from Contracts with Customers (5-Step Model)',
      pfrs_smes: 'PFRS for SMEs Section 23 — Revenue',
      pfrs_small_entities: 'PFRS for Small Entities Section 18 — Revenue',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 18 — Revenue',
      income_tax_basis: 'EOPT Act (RA 11976 / RR 7-2024) Gross Sales Invoice Basis',
    })}): Revenue is recognized when control of goods is transferred or services are rendered, supported by BIR-registered Sales Invoices pursuant to EOPT RR No. 7-2024.`,
  );

  pushNote(
    'accounting-policies',
    'Summary of Significant Accounting Policies',
    standardFor(fw, {
      full_pfrs: 'PAS 8 & Full PFRS (PFRS 9, PFRS 15, PFRS 16, PAS 2, PAS 16)',
      pfrs_smes: 'PFRS for SMEs Sections 10, 11, 13, 17, 20 & 23',
      pfrs_small_entities: 'PFRS for Small Entities Sections 5, 6, 9, 12, 15 & 18',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapters 5–18',
      income_tax_basis: 'NIRC Accounting Methods & EOPT Act (RA 11976)',
    }),
    `Framework: ${blueprint.pfrs.label}`,
    policyLines.join('\n\n'),
  );

  // ---- NOTE 4: Significant Accounting Judgments & Estimates ----
  pushNote(
    'judgments-estimates',
    'Significant Accounting Judgments, Estimates and Assumptions',
    standardFor(fw, {
      full_pfrs: 'PAS 1 (Par. 122–133) — Sources of Estimation Uncertainty',
      pfrs_smes: 'PFRS for SMEs Section 8 (Par. 8.6–8.7)',
      pfrs_small_entities: 'PFRS for Small Entities Section 4 — Notes to FS',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 4',
      income_tax_basis: 'Management Estimates & Substantiation Standards',
    }),
    `Framework: ${fw.toUpperCase()}`,
    'Management exercises judgment and makes estimates regarding impairment of trade receivables, useful lives of depreciable property and equipment, inventory obsolescence (where applicable), realizability of deferred tax assets, and provisions for employee retirement benefits. Actual results may differ from these estimates.',
  );

  // ---- NOTE 5: Revenue, Cost of Sales/Services & Business Tax (Axis 2) ----
  const vatNarrative =
    wf.vatRegistrationType === 'vat'
      ? 'The Entity is VAT-registered (12% Output VAT on vatable sales of goods and services based on gross sales per EOPT Act RA 11976). Output VAT credit on uncollected receivables is tracked in accordance with BIR RMC No. 65-2024, and quarterly returns are filed via BIR Form 2550Q with RELIEF SLSP.'
      : wf.vatRegistrationType === 'zero-rated'
        ? 'The Entity is VAT-registered with VAT Zero-Rated sales (0% Output VAT) under NIRC Sec. 106/108 or IPA zero-rating certificates, supported by zero-rated invoices and quarterly BIR Form 2550Q + RELIEF SLSP filings.'
        : wf.vatRegistrationType === 'non-vat' && wf.incomeTaxRegime === '8_percent_flat'
          ? 'The Entity is Non-VAT registered and elected the 8% Flat Income Tax Rate in lieu of the 3% Percentage Tax (exempt from filing BIR Form 2551Q).'
          : wf.vatRegistrationType === 'non-vat'
            ? `The Entity is Non-VAT registered and subject to ${(wf.percentageTaxRate * 100).toFixed(0)}% Quarterly Percentage Tax (BIR Form 2551Q under NIRC Sec. 116 / applicable OPT section), recognized under Taxes and Licenses.`
            : 'The Entity is engaged in VAT-Exempt operations pursuant to NIRC Sec. 109 and issues VAT-Exempt Sales Invoices.';

  const gppNote =
    wf.subClassification === 'gpp'
      ? '\n\nProfessional Fees vs. Client Advances (EOPT RR 7-2024): Reimbursable client advances are recorded as balance sheet receivables/liabilities and excluded from Professional Fee revenue and the Summary List of Sales (SLS). As a GPP, client billings are exempt from Creditable Withholding Tax (Form 2307).'
      : '';

  pushNote(
    'revenue-business-tax',
    `Revenue, ${wf.costSectionLabel} and Business Tax`,
    standardFor(fw, {
      full_pfrs: 'PFRS 15 — Revenue from Contracts with Customers & EOPT RR 7-2024',
      pfrs_smes: 'PFRS for SMEs Section 23 — Revenue & EOPT RR 7-2024',
      pfrs_small_entities: 'PFRS for Small Entities Section 18 — Revenue & EOPT RR 7-2024',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 18 & RA 9520',
      income_tax_basis: 'NIRC Sec. 106/108/116 & EOPT Act (RA 11976)',
    }),
    `Axis 2: ${wf.vatLabel} · Industry: ${wf.industry}`,
    `${vatNarrative}\n\nDirect costs are classified under "${wf.costSectionLabel}" matching the Entity's ${wf.industry} chart of accounts.${gppNote}`,
  );

  // ---- NOTE 6: Property, Plant & Equipment (conditional on asset lapsing) ----
  if (assetLapsingApplicable) {
    pushNote(
      'ppe',
      'Property, Plant and Equipment (Lapsing Schedule)',
      standardFor(fw, {
        full_pfrs: 'PAS 16 — Property, Plant and Equipment & PAS 36 (Impairment)',
        pfrs_smes: 'PFRS for SMEs Section 17 & Section 27 (Impairment)',
        pfrs_small_entities: 'PFRS for Small Entities Section 12 & Section 21',
        pfrf_cooperatives: 'PFRF for Cooperatives Chapter 12',
        income_tax_basis: 'NIRC Sec. 34(F) — Depreciation Lapsing Schedule',
      }),
      `Axis 3: ${wf.deductionMethod} · Asset Lapsing Active`,
      'Property, plant, and equipment are carried at cost less accumulated depreciation and any accumulated impairment losses. Reconciliations of carrying amounts at the beginning and end of the reporting period (additions, disposals, and depreciation charges) tie directly to the CAPOTBOOKS Asset Lapsing Schedule and General Ledger (with contra-asset Accumulated Depreciation presented with its true signed balance).',
    );
  }

  // ---- NOTE 7: Employee Benefits & Retirement Obligation (conditional on hasEmployees) ----
  if (wf.hasEmployees) {
    pushNote(
      'employee-benefits',
      'Employee Benefits and Retirement Obligation',
      standardFor(fw, {
        full_pfrs: 'PAS 19 — Employee Benefits (Actuarial Projected Unit Credit Method) & RA 7641',
        pfrs_smes: 'PFRS for SMEs Section 28 — Employee Benefits (Actuarial Valuation) & RA 7641',
        pfrs_small_entities: 'PFRS for Small Entities Section 22 — Simplified RA 7641 Accrual Method',
        pfrf_cooperatives: 'PFRF for Cooperatives Chapter 22 & RA 7641',
        income_tax_basis: 'RA 7641 & NIRC Sec. 34(A) — Compensation & Statutory Contributions',
      }),
      'Axis 4 Overlay: With Employees (1601-C / 1604-C / 2316)',
      [
        fw === 'pfrs_small_entities'
          ? 'Short-term employee benefits (salaries, 13th month pay, SSS, PhilHealth, and Pag-IBIG employer contributions) are expensed as incurred. Post-employment retirement benefit obligations are measured using the simplified accrual approach permitted under PFRS for Small Entities Section 22 based on Republic Act No. 7641 (Philippine Retirement Pay Law).'
          : fw === 'full_pfrs' || fw === 'pfrs_smes'
            ? 'Short-term employee benefits are expensed as incurred. Defined benefit retirement obligations under Republic Act No. 7641 are determined using an actuarial valuation under the Projected Unit Credit Method.'
            : 'Short-term employee benefits, statutory SSS/PhilHealth/Pag-IBIG contributions, and 13th month pay are expensed as incurred and reconciled with BIR Form 1601-C, Form 1604-C, and Form 2316.',
      ].join('\n\n'),
    );
  }

  // ---- NOTE 8: Equity / Share Capital / Partners' Capital / Coop Statutory Funds ----
  const equityTitle =
    wf.subClassification === 'cooperative'
      ? 'Members\' Share Capital and Statutory Funds'
      : wf.subClassification === 'gpp' || wf.subClassification === 'partnership'
        ? 'Partners\' Capital Accounts and Distributive Share'
        : wf.classification === 'Non-Individual'
          ? 'Share Capital, Retained Earnings and Capital Management'
          : 'Owner\'s Equity and Drawings';

  const equityBody =
    wf.subClassification === 'cooperative'
      ? 'Members\' paid-up share capital and mandatory statutory fund allocations (Reserve Fund, Cooperative Education and Training Fund [CETF], Community Development Fund, and Optional Fund) are accounted for in compliance with Republic Act No. 9520 and CDA MC 2015-06.'
      : wf.subClassification === 'gpp' || wf.subClassification === 'partnership'
        ? 'Partners\' capital reflects contributions, net income allocation based on the Articles of Partnership profit-sharing ratios, and partners\' drawings. Any accumulated deficit or drawings contra-account is presented with its true signed balance.'
        : wf.classification === 'Non-Individual'
          ? 'Authorized, subscribed, and paid-up share capital are stated at par value. Retained earnings (or deficit) represent cumulative net income (loss) less dividends declared, monitored against SEC restrictions on retained earnings available for dividend declaration.'
          : 'Owner\'s equity represents initial and additional capital contributions plus cumulative net income (loss) less owner\'s drawings (presented with its true signed contra-equity balance).';

  pushNote(
    'equity',
    equityTitle,
    standardFor(fw, {
      full_pfrs: 'PAS 1 (Par. 79 & 134), PAS 32 & Revised Corporation Code (RA 11232)',
      pfrs_smes: 'PFRS for SMEs Section 22 — Liabilities and Equity',
      pfrs_small_entities: 'PFRS for Small Entities Section 17 — Equity',
      pfrf_cooperatives: 'PFRF for Cooperatives Chapter 17 & RA 9520 (Coop Code)',
      income_tax_basis: 'Capital & Drawings Reconciliation',
    }),
    `Axis 1: ${wf.classification} (${wf.subClassification})`,
    equityBody,
  );

  // ---- NOTE 9: Income Taxes (Current & Deferred) — Axis 3 ----
  pushNote(
    'income-taxes',
    'Income Taxes (Current and Deferred)',
    standardFor(fw, {
      full_pfrs: 'PAS 12 — Income Taxes (Current & Deferred Tax Assets/Liabilities) & CREATE Law',
      pfrs_smes: 'PFRS for SMEs Section 29 — Income Tax & CREATE Law (RA 11534)',
      pfrs_small_entities: 'PFRS for Small Entities Section 23 — Income Tax (Taxes Payable / Deferred Method)',
      pfrf_cooperatives: 'RA 9520 Tax Exemption (BIR CTE) & PFRF for Cooperatives',
      income_tax_basis: 'NIRC Income Tax Provision (TRAIN / CREATE / EOPT)',
    }),
    `Axis 3: ${wf.incomeTaxRegime} · Annual ITR: ${wf.annualItrForm}`,
    [
      `Applicable Regime: ${regimeDisplayLabel(wf.incomeTaxRegime)}. Quarterly returns are filed via BIR Form ${wf.quarterlyItrForm} and annual return via BIR Form ${wf.annualItrForm}.`,
      wf.classification === 'Non-Individual' && wf.incomeTaxRegime !== 'corp_gpp_exempt'
        ? 'Under the CREATE Law (RA 11534), domestic corporations qualify for the 20% MSME RCIT if Net Taxable Income ≤ ₱5,000,000 and Total Assets (excluding land on which the business office/plant is situated) ≤ ₱100,000,000; otherwise 25% RCIT applies. Minimum Corporate Income Tax (MCIT) of 2% applies beginning the 4th taxable year following commencement of operations. Unused NOLCO and excess MCIT are tracked over their 3-year carryover periods.'
        : wf.incomeTaxRegime === '8_percent_flat'
          ? wf.subClassification === 'mixed_income'
            ? 'As a Mixed-Income Earner electing the 8% Flat Income Tax rate, the 8% rate applies directly to total gross business sales/receipts (the ₱250,000 exemption is already applied to compensation income).'
            : 'Under the 8% Flat Income Tax option, income tax is computed at 8% of gross sales/receipts in excess of ₱250,000 in lieu of graduated income tax and 3% percentage tax.'
          : 'Current income tax is computed in accordance with the National Internal Revenue Code (NIRC), as amended by TRAIN, CREATE, and EOPT laws, reconciled between accounting profit and taxable income.',
    ].join('\n\n'),
  );

  // ---- NOTE 10: Related Party Transactions (Non-Individual) ----
  if (wf.classification === 'Non-Individual') {
    pushNote(
      'related-parties',
      'Related Party Disclosures',
      standardFor(fw, {
        full_pfrs: 'PAS 24 — Related Party Disclosures & BIR Form 1709 (RR 34-2020)',
        pfrs_smes: 'PFRS for SMEs Section 33 — Related Party Disclosures & BIR Form 1709',
        pfrs_small_entities: 'PFRS for Small Entities Section 26 — Related Party Disclosures',
        pfrf_cooperatives: 'PFRF for Cooperatives Chapter 26 — Related Party Disclosures',
        income_tax_basis: 'BIR RR 34-2020 Related Party Disclosures',
      }),
      `Axis 1: Non-Individual (${wf.subClassification})`,
      'Related parties include shareholders/stockholders, directors, key management personnel, affiliates, and entities under common control. Material balances, advances, and transactions with related parties are disclosed together with their terms, settlement conditions, and BIR Form 1709 (Information Return on Related Party Transactions) materiality assessment under RR No. 34-2020.',
    );
  }

  // ---- NOTE 11: Special Tax Incentives / Segmented Activities (IPA / Multiple Business Lines) ----
  if (wf.incomeTaxRegime === 'corp_special_5' || entity?.hasMultipleBusinessLines) {
    pushNote(
      'special-incentives-segments',
      wf.incomeTaxRegime === 'corp_special_5'
        ? 'Registration with Investment Promotion Agency (IPA) and Tax Incentives'
        : 'Segmented Operations and Proportional Input VAT Allocation',
      standardFor(fw, {
        full_pfrs: 'PFRS 8 (Operating Segments), PAS 20 & CREATE / CREATE MORE Act',
        pfrs_smes: 'PFRS for SMEs Section 24 & CREATE / CREATE MORE Act',
        pfrs_small_entities: 'PFRS for Small Entities & CREATE / CREATE MORE Act',
        pfrf_cooperatives: 'RA 9520 & BIR Segregated Activity Rules',
        income_tax_basis: 'NIRC Segmented Tax Regime Rules',
      }),
      wf.incomeTaxRegime === 'corp_special_5'
        ? 'Axis 3: 5% Special GIE / SCIT (IPA-01)'
        : 'Axis 4 Overlay: Multiple Lines of Business',
      wf.incomeTaxRegime === 'corp_special_5'
        ? 'The Entity is registered with an Investment Promotion Agency (PEZA / BOI / SBMA / CDC) and maintains segregated accounts for registered activities (5% SCIT / ITH / Enhanced Deductions) versus regular taxable activities (25%/20% RCIT), filed annually via BIR Form 1702-MX and reported to FIRB via ATIR and ABR.'
        : 'The Entity operates multiple lines of business (e.g., sale of goods and services or mixed vatable and exempt activities). Direct costs are tracked per line and common Input VAT is allocated ratably based on gross sales per NIRC Sec. 110.',
    );
  }

  // ---- FINAL NOTE: Supplementary Tax Information (BIR RR 15-2010) ----
  const rr15Lines: string[] = [
    `In compliance with BIR Revenue Regulations No. 15-2010, the Entity discloses the following supplementary tax information for the taxable period ended ${periodEnd}:`,
    `1. Business Tax (${wf.vatLabel}): ${wf.businessTaxForm ? `Filed quarterly via BIR Form ${wf.businessTaxForm}` : 'Exempt from quarterly VAT/Percentage Tax filing'}${wf.isReliefApplicable ? ' with RELIEF SLSP (.DAT)' : ''}.`,
    `2. Withholding Taxes: ${wf.isTopWithholdingAgent ? 'Designated Top Withholding Agent (TWA — 1% goods / 2% services via 0619-E, 1601-EQ, QAP, 1604-E & Form 2307).' : 'Regular Withholding Agent on covered income payments (0619-E, 1601-EQ, 1604-E & Form 2307).'}${wf.hasEmployees ? ' Compensation Withholding Taxes remitted via BIR Form 1601-C, 1604-C & Form 2316.' : ' No employees (1601-C / 1604-C not applicable).'}${wf.category === 'government' ? ' Government 5% VAT Withholding tracked via Form 1600-VT / Form 2307.' : ''}`,
    '3. Other Taxes & Licenses: Includes LGU Mayor\'s Business Permit, local business taxes, real property taxes, and Documentary Stamp Taxes (Form 2000) where applicable. Note: The ₱500 BIR Annual Registration Fee (Form 0605) was abolished effective January 22, 2024 under the EOPT Act (RMC No. 14-2024).',
    `4. Tax Assessments & EOPT Classification: Classified as a ${wf.sizeTier.toUpperCase()} taxpayer under EOPT RR No. 8-2024 (${(blueprint.eoptPenalties.surchargeRate * 100).toFixed(0)}% surcharge / ${(blueprint.eoptPenalties.annualInterestRate * 100).toFixed(0)}% annual interest regime).`,
  ];

  pushNote(
    'bir-rr-15-2010',
    'Supplementary Information Required Under BIR Revenue Regulations No. 15-2010',
    'BIR RR No. 15-2010 · EOPT Act (RA 11976 / RR 8-2024 / RMC 14-2024)',
    `All 4 Axes · Active Forms: ${blueprint.birForms.allUniqueForms.slice(0, 6).join(', ')}`,
    rr15Lines.join('\n\n'),
  );

  return {
    blueprint,
    reportingYear,
    entityLegalName,
    tinDisplay,
    rdoDisplay,
    addressDisplay,
    frameworkCode: fw,
    frameworkLabel: blueprint.pfrs.label,
    notes,
  };
}

/** Format generated Notes into a clean, print/export-ready plain text document. */
export function formatPfrsNotesAsText(
  generated: GeneratedPfrsNotes,
  overrides?: Record<string, string>,
): string {
  const lines: string[] = [
    generated.entityLegalName.toUpperCase(),
    'NOTES TO FINANCIAL STATEMENTS',
    `For the Period Ended December 31, ${generated.reportingYear}`,
    `(Amounts in Philippine Pesos)`,
    `Applicable Framework: ${generated.frameworkLabel} | Matrix Profile: ${generated.blueprint.profileId}`,
    '',
  ];
  for (const note of generated.notes) {
    const body = overrides?.[note.id] ?? note.body;
    lines.push(`NOTE ${note.noteNumber} — ${note.title.toUpperCase()}`);
    lines.push(`[Governing Standard: ${note.pfrsStandard}]`);
    lines.push('');
    lines.push(body);
    lines.push('');
  }
  return lines.join('\n');
}
