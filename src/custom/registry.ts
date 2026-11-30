/**
 * src/custom/registry.ts — THE ONE FILE A DEVELOPER EDITS to ship a customization.
 *
 * Flow for a customer request ("Acme wants their own Sales page / a different
 * New Invoice button"):
 *   1. Create the customized page in src/custom/pages/  (copy _TemplatePage.tsx).
 *   2. Register it below with the slot it replaces (slot ids: SWAPPABLE_SLOTS in
 *      src/lib/uiVariants.ts).
 *   3. Deploy.
 *   4. Developer System Config -> "UI Variants": pick the user (or plan), pick the
 *      slot, choose your variant. Pick "Universal (default)" to swap back.
 *
 * Nothing changes for anyone until step 4. Users with no assignment keep the
 * universal UI, and a variant that crashes falls back to the universal UI.
 */
import { registerComponentVariant, registerActionVariant } from '../lib/uiVariants';
// import { FilePlus2 } from 'lucide-react';

// ---------------------------------------------------------------------------
// PAGES / FEATURES — replace (or wrap) a universal page for specific users.
// `load` is lazy, so a variant adds nothing to the bundle users actually download
// unless they are assigned it.
// ---------------------------------------------------------------------------

// Pharmacy Product Management — fork of the universal Inventory page.
// Assigned from Developer System Config → UI Variants → slot `page.inventory`.
// Covers: medicine catalogue (generic/brand, strength, dosage, dosage form,
// SKU + multiple barcodes/QR, unit conversion, pricing/cost), barcode/QR-assisted
// registration (wedge scanner + optional camera, existing-match retrieval,
// duplicate guard), and barcode/QR-assisted receiving with supplier, lot/batch,
// expiry date, purchase cost and pack→base-unit conversion.
registerComponentVariant('page.inventory', {
  id: 'pharmacy-inventory',
  label: 'Pharmacy — Product Management & Receiving',
  description: 'Pharmacy fork of Inventory: medicine registry with barcode/QR-assisted registration and lot/batch receiving with expiry monitoring.',
  load: () => import('./pages/PharmacyInventory'),
});

// Enterprise Payroll Suite — full HRIS, DTR, Leave/OT & multi-branch payroll
// (moved from universal PayrollHub into custom variants).
// Assigned from Developer System Config -> UI Variants -> slots `page.payroll`
// and `page.payroll-settings`.
registerComponentVariant('page.payroll', {
  id: 'enterprise-payroll',
  label: 'Enterprise — Full Payroll Suite (HRIS / DTR / Compliance)',
  description: 'Enterprise-grade PayrollHub with full DTR, attendance, leave/OT workflows, and compliance suite.',
  load: () => import('./pages/EnterprisePayroll'),
});

registerComponentVariant('page.payroll-settings', {
  id: 'enterprise-payroll-settings',
  label: 'Enterprise — Payroll Settings',
  description: 'Settings view for the Enterprise-grade PayrollHub.',
  load: () => import('./pages/EnterprisePayroll'),
});

// Accounting Firm Billing — adds Pull Unbilled Client Advances (SSS, HDMF,
// PhilHealth, BIR tax disbursements), per-line Advance Account selector, and
// Partial Payment tracking. Assigned from Developer System Config -> UI Variants
// -> slot `page.billing`.
registerComponentVariant('page.billing', {
  id: 'accounting-firm-billing',
  label: 'Accounting Firm — Client Advances & Partial Payments',
  description: 'Billing variant for accounting firms: pull unbilled SSS/HDMF/PhilHealth/BIR advances from disbursements, per-line Advance accounts, and partial payments.',
  load: () => import('./pages/AccountingFirmBilling'),
});

// Accounting Firm Dashboard — adds multi-client Practice Hub (Client Roster,
// Unbilled Client Advances, Open & Partial Receivables, Retainers Due, and PH
// BIR/SSS/HDMF/PhilHealth Deadlines) on top of the universal entity Dashboard.
// Assigned from Developer System Config -> UI Variants -> slot `page.dashboard`.
registerComponentVariant('page.dashboard', {
  id: 'accounting-firm-dashboard',
  label: 'Accounting Firm — Multi-Client Practice Hub',
  description: 'Dashboard variant for accounting firms: client roster quick-switch, unbilled client advances KPI, retainers due, and PH filing deadlines.',
  load: () => import('./pages/AccountingFirmDashboard'),
});

// Accounting Firm Income Register — replaces the standalone manual Income entry
// form with a read-only Billed Income & Service Invoice Register (excluding
// Client Advances to match BIR SLS) so staff don't double-record revenue.
// Assigned from Developer System Config -> UI Variants -> slot `page.sales`.
registerComponentVariant('page.sales', {
  id: 'accounting-firm-income-register',
  label: 'Accounting Firm — Billed Income & SI Register (Read-Only)',
  description: 'Replaces manual Income entry with a read-only Service Invoice & Billed Fees register fed from Billing (excludes Client Advances).',
  load: () => import('./pages/AccountingFirmIncomeRegister'),
});

// Accounting Firm Quick-Add Cleanup — hides "+ New Income / Sale" from the top
// header Quick-Add menu so staff bill exclusively through Billing & Invoices.
// Assigned from Developer System Config -> UI Variants -> slot `action.header.quick-add.sales`.
registerActionVariant('action.header.quick-add.sales', {
  id: 'accounting-firm-hide-quick-add-sales',
  label: 'Accounting Firm — Hide "+ New Income / Sale" Quick-Add',
  description: 'Hides the standalone Income quick-add shortcut so accounting firm staff use Billing & Invoices instead.',
  override: { hidden: true },
});

// Accounting Firm Purchases — wraps universal Purchases with a dedicated
// Client Advances entry mode (Client dropdown, Agency tag for BIR/SSS/HDMF/
// PhilHealth/SEC-LGU, and auto-mapped Advances COA account) so Accounting Firm
// Billing pulls unbilled advances cleanly with zero typos.
// Assigned from Developer System Config -> UI Variants -> slot `page.purchases`.
registerComponentVariant('page.purchases', {
  id: 'accounting-firm-purchases',
  label: 'Accounting Firm — Client Advances & Purchases',
  description: 'Adds a Client Advance disbursement mode (Client dropdown, BIR/SSS/HDMF/PhilHealth/SEC-LGU tags, auto-mapped Advances account) alongside standard Purchases.',
  load: () => import('./pages/AccountingFirmPurchases'),
});

// Accounting Firm Multi-Client Compliance Matrix — replaces the single-client
// Compliance Tracker with a firm-wide matrix (rows = all clients, columns =
// 2550Q/2551Q, 1601-EQ, 1701Q/1702Q, SSS/HDMF/PhilHealth, AFS/GIS) with
// interactive Pending/Filed/Paid pills, overdue filters, and a toggle back to
// the standard single-client Compliance Tracker.
// Assigned from Developer System Config -> UI Variants -> slot `page.compliance-tracker`.
registerComponentVariant('page.compliance-tracker', {
  id: 'accounting-firm-compliance-matrix',
  label: 'Accounting Firm — Multi-Client Compliance Matrix',
  description: 'Firm-wide compliance matrix across all clients (2550Q, 1601-EQ, 1701Q/1702Q, SSS/HDMF/PhilHealth, AFS/GIS) with interactive Pending/Filed/Paid pills, overdue filters, and single-client toggle.',
  load: () => import('./pages/AccountingFirmComplianceMatrix'),
});

// Accounting Firm Receivables & Advances Aging — splits Professional Fees A/R
// vs. Client Advances (Billed + Unbilled) per client with aging buckets and
// 1-click jump buttons to Bill Advances or generate an SOA.
// Assigned from Developer System Config -> UI Variants -> slot `page.aging-reports`.
registerComponentVariant('page.aging-reports', {
  id: 'accounting-firm-aging',
  label: 'Accounting Firm — Receivables & Advances Aging',
  description: 'Splits Professional Fees A/R vs. Client Advances (Unbilled + Billed) per client with aging buckets and direct jumps to Bill Advances or SOA.',
  load: () => import('./pages/AccountingFirmAging'),
});

// GPP Partner Allocation Schedule — wraps Profit & Loss with a partner
// profit-sharing % breakdown of Net Income, Partner Capital & Drawings
// rollforward, and BIR Form 1702-EX / RR 11-2018 EWT share reporting.
// Assigned from Developer System Config -> UI Variants -> slot `page.pl`.
registerComponentVariant('page.pl', {
  id: 'accounting-firm-gpp-allocation',
  label: 'Accounting Firm — GPP Partner Allocation Schedule (P&L)',
  description: 'Adds a GPP partner profit-sharing % breakdown of Net Income and Partner Drawing/Capital rollforward on top of Profit & Loss for BIR Form 1702-EX.',
  load: () => import('./pages/AccountingFirmGppAllocation'),
});





// registerComponentVariant('page.sales', {
//   id: 'acme-sales',                       // stored in the database — never rename once assigned
//   label: 'Acme — Sales (with approval column)',
//   description: 'Wraps the universal Sales page and adds an approval banner.',
//   load: () => import('./pages/AcmeSales'),
// });

// ---------------------------------------------------------------------------
// BUTTONS — change label / icon / destination / behaviour, or hide a universal button.
// ---------------------------------------------------------------------------
// registerActionVariant('action.header.quick-add.billing', {
//   id: 'acme-new-tax-invoice',
//   label: 'Acme — "New Tax Invoice" opens custom billing',
//   override: { label: 'New Tax Invoice', icon: FilePlus2, page: 'billing' },
// });
//
// registerActionVariant('action.header.quick-add.files', {
//   id: 'hide-upload',
//   label: 'Hide Upload Receipt / File',
//   override: { hidden: true },
// });
//
// Custom behaviour instead of navigating:
// registerActionVariant('action.header.quick-add.sales', {
//   id: 'acme-sales-wizard',
//   label: 'Acme — open sales wizard',
//   override: { label: 'Quick Sale', onSelect: ({ navigateToPage }) => navigateToPage('sales') },
// });

// Keep the imports referenced so tooling does not flag an "unused" registry before first use.
void registerComponentVariant;
void registerActionVariant;
