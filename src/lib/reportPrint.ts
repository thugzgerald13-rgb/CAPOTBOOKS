import { printHtml } from './reliefInquiry';

export interface PrintReportOptions {
  orientation?: 'portrait' | 'landscape';
  subtitle?: string;
  /** Optional CSS selector to target a specific printable subtree instead of `.transaction-page-content`. */
  sourceSelector?: string;
}

const STRIP_CONTROL_CLASSES = /^(border|hover:|focus:|bg-|ring|outline|cursor-|transition|shadow)/;

function preserveDisplayClasses(rawClassName: string): string {
  return rawClassName
    .split(/\s+/)
    .filter((cls) => cls && !STRIP_CONTROL_CLASSES.test(cls))
    .join(' ');
}

/**
 * Print the active routed report through the hidden-iframe mechanism (`printHtml`).
 * App.tsx renders an empty dashboard `.app-content` before the routed page, so
 * we always target `.transaction-page-content` (or an explicit `sourceSelector`).
 *
 * Features:
 * - Auto-selects A4 Portrait for standard 2–5 column statements and A4 Landscape
 *   for wide multi-column reports (6-Column Working TB, Journals, 12-Month Matrices).
 * - Copies LIVE values from `<input>`, `<select>`, and `<textarea>` before cloning
 *   and preserves their typography/alignment classes (so centered Company Name,
 *   Address, and Report Title headers stay bold and centered on paper).
 * - Unwraps `[data-print-text="true"]` buttons into plain text spans so clickable
 *   GL drill-down account links never disappear on paper.
 * - Forces crisp black-on-white typography even when printing from Dark Mode,
 *   and explicitly overrides `index.css`'s `body * { visibility: hidden }` so
 *   both the report body and `.capot-print-footer` always print visibly.
 */
export function printReportPage(title: string, options?: PrintReportOptions): void {
  const source = document.querySelector<HTMLElement>(options?.sourceSelector || '.transaction-page-content');
  if (!source) {
    console.error(`[CAPOTBOOKS] Cannot print "${title}": report container was not found.`);
    return;
  }

  // Snapshot live form control values from the ORIGINAL DOM BEFORE cloning,
  // because `cloneNode(true)` does not preserve edited `<textarea>` text or
  // changed `<select>` selections.
  const liveControlSnapshots = Array.from(
    source.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, select, textarea')
  ).map((control) => {
    if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
      return { text: control.checked ? 'Yes' : 'No', isBlock: false };
    }
    if (control instanceof HTMLSelectElement) {
      return { text: control.options[control.selectedIndex]?.text || control.value || '', isBlock: false };
    }
    const isBlock =
      control instanceof HTMLTextAreaElement ||
      control.classList.contains('block') ||
      control.classList.contains('w-full');
    return { text: control.value || '', isBlock };
  });

  // Clone the active route only. This preserves the exact report data already
  // rendered by React without querying/rebuilding its underlying data sources.
  const content = source.cloneNode(true) as HTMLElement;

  // Replace form controls using the live snapshots BEFORE removing `.no-print`
  // so indices between `source` and `content` stay 1:1 aligned.
  const clonedControls = Array.from(
    content.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, select, textarea')
  );
  clonedControls.forEach((control, idx) => {
    const snap = liveControlSnapshots[idx];
    const text = snap ? snap.text : 'value' in control ? String(control.value || '') : '';
    const isBlock = snap ? snap.isBlock : control.classList.contains('block');
    const replacement = document.createElement(isBlock ? 'div' : 'span');
    replacement.textContent = text;
    const kept = preserveDisplayClasses(control.className || '');
    replacement.className = kept ? `${kept} print-control-value` : 'print-control-value';
    if (!text.trim() && isBlock) {
      replacement.style.display = 'none';
    }
    control.replaceWith(replacement);
  });

  // Remove interactive toolbars, headers, and explicitly hidden print elements
  content.querySelectorAll('.no-print, .print\\:hidden, [data-print-hidden="true"]').forEach((node) => node.remove());

  // Unwrap buttons that carry real report data (e.g., clickable GL account links)
  // before stripping action buttons so account names/codes print cleanly.
  content.querySelectorAll<HTMLElement>('button[data-print-text="true"]').forEach((btn) => {
    const span = document.createElement('span');
    span.textContent = btn.textContent || '';
    const kept = preserveDisplayClasses(btn.className || '');
    span.className = kept ? `${kept} print-unwrapped-text` : 'print-unwrapped-text';
    btn.replaceWith(span);
  });

  content.querySelectorAll('button, [role="button"]').forEach((node) => node.remove());

  // Auto-detect orientation when not explicitly specified:
  // >= 6 columns in any table => landscape; otherwise portrait.
  let orientation: 'portrait' | 'landscape' = options?.orientation || 'portrait';
  if (!options?.orientation) {
    const maxCols = Array.from(content.querySelectorAll('table tr')).reduce((max, tr) => {
      const cells = tr.querySelectorAll('th, td').length;
      return Math.max(max, cells);
    }, 0);
    orientation = maxCols >= 6 ? 'landscape' : 'portrait';
  }

  const generatedAt = new Date().toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const styles = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
    .map((link) => `<link rel="stylesheet" href="${escapeHtml(link.href)}">`)
    .join('');
  const inlineStyles = Array.from(document.querySelectorAll<HTMLStyleElement>('style'))
    .map((style) => `<style>${style.textContent || ''}</style>`)
    .join('');

  const html = `<!doctype html><html class="light"><head><meta charset="utf-8"><base href="${escapeHtml(document.baseURI)}"><title>${escapeHtml(title)}</title>${styles}${inlineStyles}<style>
    @page {
      size: A4 ${orientation};
      margin: 11mm 11mm 14mm 11mm;
      @bottom-left { content: "${escapeHtml(title)}${options?.subtitle ? ` · ${escapeHtml(options.subtitle)}` : ''}"; font-family: Arial, Helvetica, sans-serif; font-size: 8px; color: #475569; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font-family: Arial, Helvetica, sans-serif; font-size: 8px; font-weight: bold; color: #334155; }
    }
    html, body { background: #ffffff !important; color: #111827 !important; font-family: Arial, Helvetica, sans-serif !important; overflow: visible !important; }
    body { margin: 0; padding: 2mm 0 4mm 0; font-size: ${orientation === 'landscape' ? '9px' : '10.5px'}; line-height: 1.35; }
    *, *:before, *:after { box-sizing: border-box; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    @media print {
      body, body *, .capot-print-footer, .capot-print-footer * { visibility: visible !important; }
    }
    .no-print, .print\\:hidden, [data-print-hidden="true"] { display: none !important; }
    .transaction-page-content, .print-area { position: static !important; inset: auto !important; max-width: none !important; width: 100% !important; padding: 0 !important; margin: 0 !important; overflow: visible !important; background: #ffffff !important; color: #111827 !important; }
    .transaction-page-content * { visibility: visible !important; box-shadow: none !important; }
    /* Strip dark-mode surfaces so paper output is always crisp black-on-white */
    .transaction-page-content div,
    .transaction-page-content section,
    .transaction-page-content table,
    .transaction-page-content tbody,
    .transaction-page-content tr { background-color: transparent !important; color: #111827 !important; }
    .transaction-page-content thead tr { background-color: #f1f5f9 !important; }
    .transaction-page-content tfoot tr { background-color: #f8fafc !important; }
    .transaction-page-content table { width: 100% !important; min-width: 0 !important; border-collapse: collapse !important; }
    .transaction-page-content thead { display: table-header-group; position: static !important; }
    .transaction-page-content tfoot { display: table-row-group; }
    .transaction-page-content tr { break-inside: avoid; page-break-inside: avoid; }
    .transaction-page-content th, .transaction-page-content td { color: #111827 !important; border-color: #cbd5e1 !important; }
    .transaction-page-content tr.border-double,
    .transaction-page-content tr.border-double td { border-top: 1.5px solid #111827 !important; border-bottom: 3px double #111827 !important; font-weight: 700 !important; }
    .transaction-page-content .font-mono { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .transaction-page-content .sticky { position: static !important; }
    .transaction-page-content button { display: none !important; }
    .bir-book-header { border: 1.5px solid #334155 !important; border-radius: 6px !important; padding: 8px 10px !important; margin-bottom: 10px !important; page-break-inside: avoid; }
    .print-control-value { min-height: 1em; white-space: pre-wrap; color: #111827 !important; }
    .print-unwrapped-text { color: #111827 !important; text-decoration: none !important; }
    .overflow-auto, .overflow-x-auto, .overflow-y-auto, .overflow-hidden { overflow: visible !important; max-height: none !important; }
    .capot-print-footer { margin-top: 14px; padding-top: 6px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 8.5px; color: #64748b !important; visibility: visible !important; }
  </style></head><body>${content.outerHTML}<div class="capot-print-footer"><span>${escapeHtml(title)}${options?.subtitle ? ` · ${escapeHtml(options.subtitle)}` : ''}</span><span>Generated via CAPOTBOOKS (BIR CBA / Loose-Leaf Format) · ${escapeHtml(generatedAt)}</span></div></body></html>`;

  printHtml(html);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
}
