// BIR CAS / CBA ORUS Registration Documentation Pack & Printable Audit Trail (RMC No. 5-2021)
// Generates print-ready and downloadable HTML documentation required for taxpayer RDO / ORUS
// Acknowledgement Certificate (AC) filing:
//   1. Joint Sworn Statement (Annex C template)
//   2. System Description (Annex C-1 / A-3)
//   3. BIR Annex B Functional & Technical Compliance Matrix
//   4. 10-Year Record Retention & Cloud Infrastructure Policy (RR No. 17-2013 / RR No. 5-2014)
//   5. BIR-Formatted Printable Audit Trail Report (with Run Date/Time & IP Address)

import type { Client } from '../types';
import type { AuditLogEntry } from './accessControl';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatRunDateTime(date = new Date()): string {
  try {
    return date.toLocaleString('en-PH', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}

function formatTinWithBranch(tin?: string | null, branchCode?: string | null): string {
  const digits = String(tin || '').replace(/\D/g, '');
  const base9 = digits.slice(0, 9);
  const branch5 = (String(branchCode || '').replace(/\D/g, '') || digits.slice(9, 14) || '00000').padStart(5, '0').slice(0, 5);
  if (base9.length < 9) return tin ? `${tin} (${branch5})` : `000-000-000-${branch5}`;
  return `${base9.slice(0, 3)}-${base9.slice(3, 6)}-${base9.slice(6, 9)}-${branch5}`;
}

function buildClientAddress(client?: Client | null): string {
  if (!client) return '________________________________________________';
  const parts = [
    client.substreet,
    client.street,
    client.barangay,
    client.district,
    client.city,
    client.zipCode,
  ].map(s => String(s || '').trim()).filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : (client.address || '________________________________________________');
}

const PACK_STYLES = `
  @page { size: A4 portrait; margin: 14mm 14mm 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 11px; line-height: 1.48; margin: 0; padding: 18px; background: #fff; }
  h1 { font-size: 16px; margin: 0 0 4px; text-transform: uppercase; letter-spacing: 0.4px; }
  h2 { font-size: 13px; margin: 16px 0 6px; padding-bottom: 4px; border-bottom: 2px solid #0f172a; text-transform: uppercase; }
  h3 { font-size: 11.5px; margin: 10px 0 4px; color: #1e293b; }
  p { margin: 5px 0; }
  .meta-bar { display: flex; justify-content: space-between; align-items: flex-start; border: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 12px; border-radius: 6px; margin-bottom: 14px; }
  .run-stamp { font-size: 10px; color: #475569; text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 12px; font-size: 10px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; text-transform: uppercase; font-size: 9.5px; }
  .badge-pass { display: inline-block; padding: 1px 6px; border-radius: 999px; background: #dcfce7; color: #166534; font-weight: 700; font-size: 9px; }
  .sig-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 22px; }
  .sig-box { border-top: 1px solid #334155; padding-top: 5px; font-size: 10px; }
  .page-break { page-break-before: always; break-before: page; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .footer-note { margin-top: 16px; padding-top: 6px; border-top: 1px solid #e2e8f0; font-size: 9px; color: #64748b; display: flex; justify-content: space-between; }
`;

export function buildBirRegistrationPackHtml(
  client: Client | null | undefined,
  auditEntries: AuditLogEntry[] = [],
  appVersion = '1.0.0',
): string {
  const runStamp = formatRunDateTime();
  const regName = client?.registeredName || client?.name || '________________________________';
  const tradeName = client?.tradeName || regName;
  const tin = formatTinWithBranch(client?.tin, (client as any)?.branchCode);
  const rdo = client?.rdoCode || '_____';
  const address = buildClientAddress(client);
  const vatStatus = client?.vatRegistrationType === 'non-vat' ? 'NON-VAT Registered' : 'VAT Registered';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>BIR CAS / CBA Registration Pack — ${esc(regName)}</title>
  <style>${PACK_STYLES}</style>
</head>
<body>
  <div class="meta-bar">
    <div>
      <h1>BIR CAS / CBA Registration Documentation Pack</h1>
      <div><strong>RMC No. 5-2021 Acknowledgement Certificate (ORUS / RDO Filing)</strong></div>
      <div style="margin-top:4px;font-size:10px;color:#334155;">
        Taxpayer: <strong>${esc(regName)}</strong> | Trade Name: ${esc(tradeName)}<br/>
        TIN: <span class="mono"><strong>${esc(tin)}</strong></span> | RDO: <strong>${esc(rdo)}</strong> | Status: ${esc(vatStatus)}<br/>
        Address: ${esc(address)}
      </div>
    </div>
    <div class="run-stamp">
      <div><strong>Run Date/Time:</strong></div>
      <div>${esc(runStamp)}</div>
      <div style="margin-top:4px;">System: CAPOTBOOKS v${esc(appVersion)}</div>
    </div>
  </div>

  <h2>1. Joint Sworn Statement (RMC No. 5-2021 — Annex C Template)</h2>
  <p>WE, the undersigned authorized representative of <strong>${esc(regName)}</strong> (TIN: <span class="mono">${esc(tin)}</span>, RDO ${esc(rdo)}), with principal office address at <strong>${esc(address)}</strong>, and the authorized representative of <strong>CAPOTBOOKS Cloud Accounting System</strong> (Software Provider / System Maintainer), after having been duly sworn in accordance with law, hereby depose and state that:</p>
  <ol>
    <li>The taxpayer is registering <strong>CAPOTBOOKS v${esc(appVersion)}</strong> as its Computerized Books of Accounts (CBA) / Computerized Accounting System (CAS) pursuant to Revenue Memorandum Circular (RMC) No. 5-2021 for issuance of an Acknowledgement Certificate via BIR ORUS / RDO.</li>
    <li>The system maintains complete, chronological, append-only audit trails, prohibits silent modification or hard deletion of posted transactions (requiring formal Void/Reversing entries or Credit/Debit Memos), and enforces double-entry balance integrity (&Sigma;Debits = &Sigma;Credits) at both application and PostgreSQL database layers.</li>
    <li>The system generates BIR-compliant Books of Accounts (CRJ, CDJ, SJ, PJ, GJ, GL, and Subsidiary Ledgers) exportable in standard <code>.csv</code> / <code>.dat</code> formats with taxpayer headers and Run Date/Time stamps.</li>
    <li>All accounting records and audit logs are retained in encrypted cloud storage for at least ten (10) years in compliance with RR No. 17-2013 and RR No. 5-2014, and shall be made readily available to the Bureau of Internal Revenue upon post-evaluation or audit.</li>
  </ol>
  <div class="sig-grid">
    <div class="sig-box">
      <strong>Taxpayer / Authorized Representative</strong><br/>
      Printed Name &amp; Signature / Title / TIN<br/>
      Date: ________________________
    </div>
    <div class="sig-box">
      <strong>Software Provider / System Maintainer (CAPOTBOOKS)</strong><br/>
      Printed Name &amp; Signature / Title / TIN<br/>
      Date: ________________________
    </div>
  </div>

  <div class="page-break"></div>
  <h2>2. System Description (Annex C-1 / A-3 Summary)</h2>
  <table>
    <tbody>
      <tr><th style="width:28%;">Application Name &amp; Version</th><td>CAPOTBOOKS Web Application v${esc(appVersion)} (Cloud-Hosted Multi-Tenant SaaS)</td></tr>
      <tr><th>Frontend &amp; Runtime Stack</th><td>React 18, TypeScript, Vite, Tailwind CSS deployed on Cloudflare Pages (HTTPS/TLS 1.3)</td></tr>
      <tr><th>Database &amp; Security Engine</th><td>Supabase Managed PostgreSQL with Row-Level Security (RLS) tenant isolation (<code>can_access_client_workspace</code>), deferred double-entry balance RPC (<code>post_balanced_gl_batch</code>), and append-only <code>audit_logs</code>.</td></tr>
      <tr><th>Document Numbering Control</th><td>Server-side atomic 6-digit zero-padded sequential numbering (<code>public.document_sequences</code> / <code>next_document_serial</code>) per tenant workspace and document prefix.</td></tr>
      <tr><th>Immutability &amp; Reversal Control</th><td><code>BEFORE DELETE</code> and <code>BEFORE UPDATE</code> PostgreSQL triggers block hard deletes and in-place financial mutations on posted <code>sales</code>, <code>purchases</code>, <code>journal_vouchers</code>, <code>billing_invoices</code>, and <code>debit_credit_memos</code>. Corrections require <code>void_posted_record()</code> or Credit/Debit Memos.</td></tr>
      <tr><th>Books &amp; Tax Schedules Supported</th><td>CRJ, CDJ, SJ, PJ, GJ, GL, Subsidiary Ledgers, Trial Balance, PFRS Financial Statements, RELIEF SLSP (<code>.dat</code>), BIR Forms (2550Q, 1601-EQ, 0619-E, 1601-C, 1701/1702), BIR Form 2307 (covering EWT &amp; Final Withholding VAT per RR 11-2018), BIR Form 2316, and structured EIS JSON.</td></tr>
    </tbody>
  </table>

  <h2>3. BIR Annex B Functional &amp; Technical Compliance Matrix</h2>
  <table>
    <thead>
      <tr><th style="width:22%;">Annex B Area</th><th style="width:64%;">Implemented Technical Control in CAPOTBOOKS</th><th style="width:14%;">Status</th></tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>1. Complete Audit Trail</strong></td>
        <td>Append-only <code>audit_logs</code> table with <code>prevent_audit_log_mutation</code> trigger, server-side <code>ip_address</code> stamping (<code>trg_audit_logs_stamp_ip</code>), user ID/email, before/after JSON snapshots, soft-void workflow, and Run Date/Time stamps on printed/exported reports.</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
      <tr>
        <td><strong>2. Double-Entry &amp; Math Integrity</strong></td>
        <td>PostgreSQL RPC <code>post_balanced_gl_batch</code> verifies &Sigma;Debits = &Sigma;Credits on posted saves; true signed balances preserved (no contra-account or excess input VAT clipping).</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
      <tr>
        <td><strong>3. Books of Accounts &amp; Exports</strong></td>
        <td>CRJ, CDJ, SJ, PJ, GJ, GL, and Subsidiary Ledgers export to <code>.csv</code> / <code>.xlsx</code> / <code>.dat</code> with BIR taxpayer headers (Name, TIN, RDO, Address, Book Title, Period), UTC-safe ISO date filtering, and Run Date/Time stamps.</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
      <tr>
        <td><strong>4. System-Generated Invoices &amp; Memos</strong></td>
        <td>6-digit server-side sequential numbering, <code>VAT REG TIN</code> / <code>NON-VAT REG TIN</code> + 5-digit branch code, VAT/Exempt/Zero-Rated breakdown, Senior Citizen / PWD compliance block, Credit/Debit Memos, and structured EIS JSON builder.</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
      <tr>
        <td><strong>5. Withholding Tax &amp; Certificates</strong></td>
        <td>Printable/PDF BIR Form 2307 (consolidated EWT &amp; Withholding VAT per RR 11-2018; Form 2306 phased out) and BIR Form 2316 (Annual Compensation WHT); GPP billing kept exempt from CWT.</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
      <tr>
        <td><strong>6. Security, RBAC &amp; Retention</strong></td>
        <td>Supabase Auth + RBAC matrix + maker-checker journal approval + server-synced period locks (<code>accounting_period_locks</code>) + strict multi-tenant RLS + 10-year cloud retention policy.</td>
        <td><span class="badge-pass">COMPLIANT</span></td>
      </tr>
    </tbody>
  </table>

  <h2>4. 10-Year Record Retention &amp; Cloud Infrastructure Policy</h2>
  <p>In accordance with <strong>BIR Revenue Regulations No. 17-2013</strong> and <strong>RR No. 5-2014</strong>, all electronic Books of Accounts, subsidiary records, invoices, Credit/Debit Memos, tax filings, and immutable audit logs stored in CAPOTBOOKS are maintained for a minimum period of <strong>ten (10) years</strong> from the close of the taxable year:</p>
  <ul>
    <li><strong>Data Center &amp; Availability:</strong> Database hosted on Supabase (AWS infrastructure) with automated daily backups, Point-in-Time Recovery (PITR), redundant power/fire protection, and Cloudflare Pages global edge delivery.</li>
    <li><strong>Encryption &amp; Access Control:</strong> All traffic is encrypted in transit via HTTPS/TLS 1.3 and encrypted at rest using AES-256. Access is restricted by authenticated user credentials, role-based permissions, and PostgreSQL Row-Level Security.</li>
    <li><strong>Audit Readiness:</strong> Clients may export full CSV/JSON backups, BIR Books of Accounts, and signed Audit Trail printouts at any time for BIR post-evaluation or LOA submission. Current workspace audit entries captured: <strong>${auditEntries.length}</strong> (latest synced batch).</li>
  </ul>

  <div class="footer-note">
    <span>CAPOTBOOKS BIR CAS/CBA Registration Pack (RMC No. 5-2021) — Read-Only System Output</span>
    <span>Run Date/Time: ${esc(runStamp)}</span>
  </div>
</body>
</html>`;
}

export function buildAuditTrailReportHtml(
  entries: AuditLogEntry[],
  client?: Client | null,
): string {
  const runStamp = formatRunDateTime();
  const regName = client?.registeredName || client?.name || 'All Workspaces';
  const tin = formatTinWithBranch(client?.tin, (client as any)?.branchCode);
  const rdo = client?.rdoCode || '—';
  const address = buildClientAddress(client);

  const rowsHtml = entries.length === 0
    ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:16px;">No audit trail entries recorded for this scope yet.</td></tr>`
    : entries.map(e => `
      <tr>
        <td class="mono" style="white-space:nowrap;">${esc(formatRunDateTime(new Date(e.timestamp)))}</td>
        <td>${esc(e.userEmail)}</td>
        <td class="mono"><strong>${esc(e.action)}</strong></td>
        <td class="mono">${esc(e.entity)}${e.entityId ? ` #${esc(e.entityId)}` : ''}</td>
        <td class="mono">${esc(e.ip || 'server-stamped')}</td>
        <td>${esc(e.details || '')}</td>
      </tr>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>BIR Audit Trail Report — ${esc(regName)}</title>
  <style>${PACK_STYLES} @page { size: A4 landscape; margin: 12mm; }</style>
</head>
<body>
  <div class="meta-bar">
    <div>
      <h1>System Audit Trail Report (Immutable Log)</h1>
      <div style="font-size:10px;color:#334155;">
        Taxpayer: <strong>${esc(regName)}</strong> | TIN: <span class="mono"><strong>${esc(tin)}</strong></span> | RDO: <strong>${esc(rdo)}</strong><br/>
        Address: ${esc(address)}
      </div>
    </div>
    <div class="run-stamp">
      <div><strong>Run Date/Time:</strong> ${esc(runStamp)}</div>
      <div>Entries Shown: <strong>${entries.length}</strong></div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:16%;">Timestamp</th>
        <th style="width:18%;">User</th>
        <th style="width:13%;">Action</th>
        <th style="width:15%;">Entity / Ref</th>
        <th style="width:12%;">IP Address</th>
        <th style="width:26%;">Details</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="footer-note">
    <span>CAPOTBOOKS Append-Only Audit Log (BIR Annex B — RMC No. 5-2021) — Read-Only System Output</span>
    <span>Run Date/Time: ${esc(runStamp)}</span>
  </div>
</body>
</html>`;
}

function openPrintWindow(html: string): void {
  const win = window.open('', '_blank', 'width=980,height=780');
  if (!win) {
    // Fallback download if popup blocked
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `capotbooks-bir-report-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => {
    try { win.focus(); win.print(); } catch { /* ignore */ }
  }, 250);
}

export function printBirRegistrationPackHtml(
  client: Client | null | undefined,
  auditEntries: AuditLogEntry[] = [],
  appVersion = '1.0.0',
): void {
  openPrintWindow(buildBirRegistrationPackHtml(client, auditEntries, appVersion));
}

export function downloadBirRegistrationPackHtml(
  client: Client | null | undefined,
  auditEntries: AuditLogEntry[] = [],
  appVersion = '1.0.0',
): void {
  const html = buildBirRegistrationPackHtml(client, auditEntries, appVersion);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const slug = String(client?.name || 'workspace').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const a = document.createElement('a');
  a.href = url;
  a.download = `bir-cas-registration-pack-${slug || 'client'}-${new Date().toISOString().slice(0, 10)}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printAuditTrailReportHtml(
  entries: AuditLogEntry[],
  client?: Client | null,
): void {
  openPrintWindow(buildAuditTrailReportHtml(entries, client));
}
