import React, { useEffect, useState } from 'react';
import { Lock, Unlock, Pencil, Check, ShieldCheck } from 'lucide-react';
import type { Client } from '../../types';
import { getClientLegalDisplayName } from '../../lib/accountingBalances';
import { useAuth } from '../../context/AuthContext';
import { usePermission } from '../../lib/teamPermissions';
import {
  formatBirTaxpayerAddress,
  formatBirTinWithBranch,
  formatBirVatStatus,
  loadBirBookRegistration,
  loadPeriodLocks,
  saveBirBookRegistration,
  syncBirBookSettingsFromCloud,
  togglePeriodLock,
  type BirBookRegistration,
  type BirBookRegistrationMode,
} from '../../lib/specialJournals';

interface BirBookHeaderProps {
  client: Client;
  bookTitle: string;
  periodLabel: string;
  /** Optional period key (`YYYY` or `YYYY-MM`) to allow RR 9-2009 period locking right in the header. */
  lockPeriodKey?: string;
  onPeriodLockChange?: (locked: boolean) => void;
}

export function BirBookHeader({
  client,
  bookTitle,
  periodLabel,
  lockPeriodKey,
  onPeriodLockChange,
}: BirBookHeaderProps) {
  const { user } = useAuth();
  const canLock = usePermission('lock_period');
  const canManage = usePermission('manage_settings');

  const [reg, setReg] = useState<BirBookRegistration>(() => loadBirBookRegistration(client.id));
  const [editingReg, setEditingReg] = useState(false);
  const [locks, setLocks] = useState<string[]>(() => loadPeriodLocks(client.id));

  useEffect(() => {
    setReg(loadBirBookRegistration(client.id));
    setLocks(loadPeriodLocks(client.id));
    void syncBirBookSettingsFromCloud().then(() => {
      setReg(loadBirBookRegistration(client.id));
      setLocks(loadPeriodLocks(client.id));
    });
  }, [client.id]);

  const registeredName = getClientLegalDisplayName(client);
  const tradeName = String(client.tradeName || '').trim();
  const showTrade = Boolean(tradeName) && tradeName.toLowerCase() !== registeredName.toLowerCase();
  const tin = formatBirTinWithBranch(client.tin);
  const address = formatBirTaxpayerAddress(client) || '— (Set Registered Address in Profile)';
  const rdo = String(client.rdoCode || '—');
  const vatStatus = formatBirVatStatus(client);

  const isLocked = Boolean(lockPeriodKey && locks.includes(lockPeriodKey));

  const handleSaveReg = () => {
    saveBirBookRegistration(client.id, reg);
    setEditingReg(false);
  };

  const handleToggleLock = () => {
    if (!lockPeriodKey || !canLock) return;
    const next = togglePeriodLock(client.id, lockPeriodKey, user?.email || 'accountant');
    setLocks(next);
    onPeriodLockChange?.(next.includes(lockPeriodKey));
  };

  return (
    <div className="bir-book-header mb-5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-3.5 text-xs shadow-sm">
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="space-y-0.5">
          <div className="text-[10px] font-bold uppercase tracking-widest text-blue-700 dark:text-blue-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" />
            BIR Statutory Book of Accounts (NIRC Sec. 232–235 · RR 9-2009 / ORUS)
          </div>
          <div className="text-sm md:text-base font-black uppercase tracking-wide text-slate-900 dark:text-slate-100">
            {registeredName}
          </div>
          {showTrade && (
            <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Trade / Business Name: <span className="font-bold">{tradeName}</span>
            </div>
          )}
          <div className="text-[11px] text-slate-600 dark:text-slate-400">{address}</div>
        </div>

        <div className="md:text-right space-y-0.5 shrink-0">
          <div className="text-sm font-black uppercase tracking-wider text-slate-900 dark:text-white">
            {bookTitle}
          </div>
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            Period: <span className="font-bold">{periodLabel}</span>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300">
            TIN: <span className="font-bold">{tin}</span> · RDO: <span className="font-bold">{rdo}</span>
          </div>
          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {vatStatus} · {client.accountingType || 'Calendar'} Year
          </div>
        </div>
      </div>

      <div className="pt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        {!editingReg ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
            <span>
              Registration Mode: <strong className="text-slate-800 dark:text-slate-100">{reg.mode}</strong>
            </span>
            <span>
              ORUS / PTU / ACCN:{' '}
              <strong className="font-mono text-slate-800 dark:text-slate-100">
                {reg.orusControlNo || 'Not yet set'}
              </strong>
              {reg.registrationDate ? ` (${reg.registrationDate})` : ''}
            </span>
            <span>
              Volume: <strong className="font-mono text-slate-800 dark:text-slate-100">{reg.volumeNo || 'Vol. 1'}</strong>
            </span>
            {canManage && (
              <button
                type="button"
                onClick={() => setEditingReg(true)}
                className="no-print inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[10px] font-bold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800"
              >
                <Pencil className="w-3 h-3" /> Edit ORUS / Volume
              </button>
            )}
          </div>
        ) : (
          <div className="no-print flex flex-wrap items-center gap-2 w-full">
            <select
              value={reg.mode}
              onChange={e => setReg({ ...reg, mode: e.target.value as BirBookRegistrationMode })}
              className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
            >
              <option value="CBA (ORUS)">CBA (ORUS)</option>
              <option value="Loose-Leaf (ORUS)">Loose-Leaf (ORUS)</option>
              <option value="Manual Reference">Manual Reference</option>
            </select>
            <input
              type="text"
              placeholder="ORUS QR / PTU / ACCN Control No."
              value={reg.orusControlNo}
              onChange={e => setReg({ ...reg, orusControlNo: e.target.value })}
              className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] font-mono min-w-[210px]"
            />
            <input
              type="date"
              value={reg.registrationDate}
              onChange={e => setReg({ ...reg, registrationDate: e.target.value })}
              className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
              title="ORUS / BIR Registration Date"
            />
            <input
              type="text"
              placeholder="Vol. 1"
              value={reg.volumeNo}
              onChange={e => setReg({ ...reg, volumeNo: e.target.value })}
              className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] font-mono w-24"
            />
            <button
              type="button"
              onClick={handleSaveReg}
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
            >
              <Check className="w-3 h-3" /> Save
            </button>
          </div>
        )}

        {lockPeriodKey && (
          <div className="no-print flex items-center gap-2 ml-auto">
            <button
              type="button"
              disabled={!canLock}
              onClick={handleToggleLock}
              title={canLock ? 'Lock or re-open this period (logged to RR 9-2009 audit trail)' : 'Lock Period permission required'}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                isLocked
                  ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
              {isLocked ? `Period Locked (${lockPeriodKey})` : `Lock Period (${lockPeriodKey})`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
