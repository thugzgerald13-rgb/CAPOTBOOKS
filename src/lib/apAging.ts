// Accounts Payable aging (Run 009 / T009). Buckets unpaid supplier bills
// (paymentMethod === 'On Account' or AP-workspace bills) by age in days from invoice date.
// Parity: Xero / QuickBooks AP aging summary.

export interface ApAgingBucket { label: string; amount: number; count: number; days: string; }
export interface ApAgingResult { buckets: ApAgingBucket[]; total: number; count: number; }

function parseIsoDayUtc(raw?: string): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) return Date.UTC(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

export function computeApAging(
  purchases: Array<{
    paymentMethod?: string;
    entrySource?: string;
    date?: string;
    amount?: number;
    inputTax?: number;
    exemptAmount?: number;
    zeroRatedAmount?: number;
    withholdingOption?: string;
    whtAmount?: number;
    paidAmount?: number;
    status?: string;
    isVoided?: boolean;
    is_voided?: boolean;
  }>,
  todayISO: string
): ApAgingResult {
  const todayMs = parseIsoDayUtc(todayISO) ?? Date.now();
  const buckets: ApAgingBucket[] = [
    { label: 'Current', days: '≤30d', amount: 0, count: 0 },
    { label: '31–60 days', days: '31–60', amount: 0, count: 0 },
    { label: '61–90 days', days: '61–90', amount: 0, count: 0 },
    { label: 'Over 90 days', days: '90+', amount: 0, count: 0 },
  ];
  let total = 0, count = 0;
  for (const p of purchases) {
    if (p.isVoided || p.is_voided) continue;
    if (String(p.status || '').trim().toLowerCase() === 'paid') continue;
    const pm = String(p.paymentMethod || '').trim().toLowerCase();
    const isApBill = pm === 'on account' || (pm === '' && String(p.entrySource || '').toLowerCase() === 'ap');
    if (!isApBill) continue;
    const gross =
      (Number(p.amount) || 0) +
      (Number(p.inputTax) || 0) +
      (Number(p.exemptAmount) || 0) +
      (Number(p.zeroRatedAmount) || 0);
    const wht = p.withholdingOption === 'with' ? (Number(p.whtAmount) || 0) : 0;
    const paid = Math.max(0, Number(p.paidAmount) || 0);
    const amt = Math.max(0, Math.round((gross - wht - paid) * 100) / 100);
    if (amt < 0.005) continue;
    const billMs = parseIsoDayUtc(p.date);
    if (billMs === null) {
      buckets[0].amount += amt; buckets[0].count++; total += amt; count++; continue;
    }
    const days = Math.floor((todayMs - billMs) / 86400000);
    total += amt; count++;
    if (days <= 30) { buckets[0].amount += amt; buckets[0].count++; }
    else if (days <= 60) { buckets[1].amount += amt; buckets[1].count++; }
    else if (days <= 90) { buckets[2].amount += amt; buckets[2].count++; }
    else { buckets[3].amount += amt; buckets[3].count++; }
  }
  return { buckets, total, count };
}

export const formatMoney = (n: number) => `₱${(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
