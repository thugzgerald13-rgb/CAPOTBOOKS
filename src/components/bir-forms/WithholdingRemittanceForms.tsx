import React from 'react';
import { FWT_1601FQ_ATCS, round2 } from '../../lib/offlineEBirFormCatalog';
import {
  CELL_BORDER,
  SILVER_HEADER_BG,
  SILVER_ROW_BG,
  OfficialPageHeader,
  PageRepeatStrip,
  PartBanner,
  SubBanner,
  SingleMoneyRow,
  FormMoneyInput,
  FormTextInput,
  type FormRendererContext,
} from './birFormPrimitives';

const MONTHS_12 = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const QUARTERS_4 = ['1st Quarter', '2nd Quarter', '3rd Quarter', '4th Quarter'];

const TREATY_CODES_1601FQ = [
  ['AU', 'Australia'], ['AT', 'Austria'], ['BH', 'Bahrain'], ['BD', 'Bangladesh'], ['BE', 'Belgium'],
  ['BR', 'Brazil'], ['CA', 'Canada'], ['CN', 'China'], ['CZ', 'Czech Republic'], ['DK', 'Denmark'],
  ['FI', 'Finland'], ['FR', 'France'], ['DE', 'Germany'], ['HU', 'Hungary'], ['IN', 'India'],
  ['ID', 'Indonesia'], ['IL', 'Israel'], ['IT', 'Italy'], ['JP', 'Japan'], ['KR', 'Korea'],
  ['KW', 'Kuwait'], ['MY', 'Malaysia'], ['MX', 'Mexico'], ['NL', 'Netherlands'], ['NZ', 'New Zealand'],
  ['NG', 'Nigeria'], ['NO', 'Norway'], ['PK', 'Pakistan'], ['PL', 'Poland'], ['QA', 'Qatar'],
  ['RO', 'Romania'], ['RU', 'Russia'], ['SG', 'Singapore'], ['ES', 'Spain'], ['SE', 'Sweden'],
  ['CH', 'Switzerland'], ['TH', 'Thailand'], ['AE', 'United Arab Emirates'], ['GB', 'United Kingdom'], ['US', 'United States'],
];

function WithholdingAgentPartI({
  ctx,
  nums,
  extraRow,
}: {
  ctx: FormRendererContext;
  nums: { tin: string; rdo: string; name: string; addr: string; zip: string; contact: string; cat: string; email: string };
  extraRow?: React.ReactNode;
}) {
  const { draft, fieldsLocked, updateDraft } = ctx;
  return (
    <>
      <PartBanner title="Part I – Background Information" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.tin}</strong> Taxpayer Identification Number (TIN)</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <FormTextInput value={draft.tin1} onChange={v => updateDraft('tin1', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.tin2} onChange={v => updateDraft('tin2', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.tin3} onChange={v => updateDraft('tin3', v)} disabled={fieldsLocked} width={48} align="center" maxLength={3} />
            <span>-</span>
            <FormTextInput value={draft.branchCode} onChange={v => updateDraft('branchCode', v)} disabled={fieldsLocked} width={66} align="center" maxLength={5} />
          </div>
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.rdo}</strong> RDO Code</div>
          <FormTextInput value={draft.rdoCode} onChange={v => updateDraft('rdoCode', v)} disabled={fieldsLocked} width={90} align="center" maxLength={3} />
        </div>
      </div>
      <div style={{ background: SILVER_ROW_BG, borderBottom: CELL_BORDER, padding: '4px 8px', fontSize: '10px' }}>
        <div style={{ marginBottom: '2px' }}><strong>{nums.name}</strong> Withholding Agent&apos;s Name (Last Name, First Name, Middle Name for Individual OR Registered Name for Non-Individual)</div>
        <FormTextInput value={draft.taxpayerName} onChange={v => updateDraft('taxpayerName', v)} disabled={fieldsLocked} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.addr}</strong> Registered Address</div>
          <FormTextInput value={draft.registeredAddress} onChange={v => updateDraft('registeredAddress', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.zip}</strong> ZIP Code</div>
          <FormTextInput value={draft.zipCode} onChange={v => updateDraft('zipCode', v)} disabled={fieldsLocked} width={80} align="center" maxLength={4} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '260px 260px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.contact}</strong> Contact Number</div>
          <FormTextInput value={draft.contactNumber} onChange={v => updateDraft('contactNumber', v)} disabled={fieldsLocked} />
        </div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.cat}</strong> Category of Withholding Agent</div>
          <div style={{ display: 'flex', gap: '14px', marginTop: '3px' }}>
            <label><input type="radio" checked={draft.withholdingCategory === 'private'} disabled={fieldsLocked} onChange={() => updateDraft('withholdingCategory', 'private')} /> Private</label>
            <label><input type="radio" checked={draft.withholdingCategory === 'government'} disabled={fieldsLocked} onChange={() => updateDraft('withholdingCategory', 'government')} /> Government</label>
          </div>
        </div>
        <div style={{ padding: '4px 8px' }}>
          <div style={{ marginBottom: '2px' }}><strong>{nums.email}</strong> Email Address</div>
          <FormTextInput value={draft.emailAddress} onChange={v => updateDraft('emailAddress', v)} disabled={fieldsLocked} />
        </div>
      </div>
      {extraRow}
    </>
  );
}

/**
 * BIR Form No. 0619-F — January 2018 (1 Page)
 * Monthly Remittance Form of Final Income Taxes Withheld (Items 1–23, WMF10 & WMF20)
 */
export function renderOfficial0619FPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, month, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, renderBottomControls, renderJuratAndPayment } = ctx;
  const f13 = getExtraNum('f0619f_13', 0);
  const f14 = getExtraNum('f0619f_14', draft.ewt0619AmountRemittance);
  const f15 = round2(f13 + f14);
  const f16 = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const f17 = round2(f15 - f16);
  const f18D = round2(draft.surcharge + draft.interest + draft.compromise);
  const f19 = round2(f17 + f18D);

  return [
    <div key="0619F-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      <div style={{ display: 'grid', gridTemplateColumns: '180px 180px 170px 170px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>1</strong> For the Month (MM/YYYY)</div>
          <FormTextInput value={`${String(month).padStart(2, '0')}/${year}`} disabled width={90} align="center" />
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>2</strong> Due Date (MM/DD/YYYY)</div>
          <FormTextInput value={getExtraStr('f0619f_due', draft.ewt0619DueDate)} onChange={v => setExtra('f0619f_due', v)} disabled={fieldsLocked} width={105} align="center" />
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>3</strong> Amended Form?</div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>4</strong> Any Taxes Withheld?</div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', false)} /> No</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px' }}>
          <div><strong>5</strong> Tax Type Code</div>
          <FormTextInput value="WF" disabled width={60} align="center" />
        </div>
      </div>

      <WithholdingAgentPartI ctx={ctx} nums={{ tin: '6', rdo: '7', name: '8', addr: '9', zip: '9A', contact: '10', cat: '11', email: '12' }} />

      <PartBanner title="Part II – Tax Remittance" />
      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 220px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '4px' }}>ATC</div>
        <div style={{ padding: '4px', borderLeft: CELL_BORDER }}>Description</div>
        <div style={{ padding: '4px', borderLeft: CELL_BORDER }}>Amount of Remittance</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10.5px' }}>
        <div style={{ padding: '3px 8px', fontWeight: 700 }}>13 &nbsp; WMF10</div>
        <div style={{ padding: '3px 8px', borderLeft: CELL_BORDER }}>Remittance of Final Income Taxes Withheld on Interest Paid on Deposits and Yield on Deposit Substitutes/Trusts/Etc.</div>
        <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}><FormMoneyInput value={f13} onChange={v => setExtra('f0619f_13', v)} disabled={fieldsLocked} /></div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10.5px' }}>
        <div style={{ padding: '3px 8px', fontWeight: 700 }}>14 &nbsp; WMF20</div>
        <div style={{ padding: '3px 8px', borderLeft: CELL_BORDER }}>Remittance of Final Income Taxes Withheld on Other Final Income Taxes</div>
        <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}><FormMoneyInput value={f14} onChange={v => setExtra('f0619f_14', v)} disabled={fieldsLocked} /></div>
      </div>
      <SingleMoneyRow itemNo="15" label="Total (Sum of Items 13 and 14)" value={f15} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="16" label="Less: Amount Remitted from Previously Filed Form, if this is an amended form" value={f16} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="17" label="Net Amount of Remittance (Item 15 Less Item 16)" value={f17} disabled bold fieldsLocked={fieldsLocked} />
      <SubBanner title="18 Add: Penalties" />
      <SingleMoneyRow itemNo="18A" label="Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18B" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18C" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="18D" label="Total Penalties (Sum of Items 18A to 18C)" value={f18D} disabled indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="19" label="Total Amount of Remittance (Sum of Item 17 and 18D)" value={f19} disabled bold fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III – Details of Payment', 20, true)}
      {renderBottomControls()}
    </div>,
  ];
}

/**
 * BIR Form No. 1601-FQ — September 2020 (ENCS) (2 Pages)
 * Quarterly Remittance Return of Final Income Taxes Withheld
 * Page 1: Items 1–36; Page 2: Part IV Schedule 1 (Tax Treaty Rates), Schedule 2 (Treaty Codes), Schedule 3 (Nature of Income Payment)
 */
export function renderOfficial1601FQPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, quarter, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, setCurrentPage, renderBottomControls, renderJuratAndPayment } = ctx;

  // Regular rate rows (Items 14–19)
  let regularTotal = 0;
  const regRows = [14, 15, 16, 17, 18, 19].map(item => {
    const atc = getExtraStr(`fq_atc_${item}`, '');
    const base = getExtraNum(`fq_base_${item}`, 0);
    const rate = getExtraNum(`fq_rate_${item}`, 0);
    const tax = round2(base * (rate / 100));
    regularTotal += tax;
    return { item, atc, base, rate, tax };
  });

  // Schedule 1 — Tax Treaty Rates (5 rows)
  let treatyTotal = 0;
  const treatyRows = [1, 2, 3, 4, 5].map(r => {
    const base = getExtraNum(`fq_tr_base_${r}`, 0);
    const rate = getExtraNum(`fq_tr_rate_${r}`, 0);
    const tax = round2(base * (rate / 100));
    treatyTotal += tax;
    return { r, base, rate, tax };
  });

  const f20 = round2(regularTotal);
  const f21 = round2(treatyTotal);
  const f22 = round2(f20 + f21);
  const f23 = getExtraNum('fq_m1', draft.ewtRemittanceMonth1);
  const f24 = getExtraNum('fq_m2', draft.ewtRemittanceMonth2);
  const f25 = draft.amendedReturn ? draft.taxPaidInPrevReturn : 0;
  const f26 = round2(f23 + f24 + f25);
  const f27 = round2(f22 - f26);
  const f31 = round2(draft.surcharge + draft.interest + draft.compromise);
  const f32 = round2(f27 + f31);

  return [
    <div key="1601FQ-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      <div style={{ display: 'grid', gridTemplateColumns: '140px 210px 150px 150px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}><strong>1</strong> For the Year<FormTextInput value={String(year)} disabled width={64} align="center" /></div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>2</strong> Quarter</div>
          <div style={{ display: 'flex', gap: '6px', marginTop: '2px' }}>
            {[1, 2, 3, 4].map(q => <label key={q}><input type="radio" checked={quarter === q} disabled /> {q === 1 ? '1st' : q === 2 ? '2nd' : q === 3 ? '3rd' : '4th'}</label>)}
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>3</strong> Amended Return?</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px', borderRight: CELL_BORDER }}>
          <div><strong>4</strong> Any Taxes Withheld?</div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
            <label><input type="radio" checked={draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', true)} /> Yes</label>
            <label><input type="radio" checked={!draft.anyTaxesWithheld} disabled={fieldsLocked} onChange={() => updateDraft('anyTaxesWithheld', false)} /> No</label>
          </div>
        </div>
        <div style={{ padding: '4px 6px' }}><strong>5</strong> No. of Sheet/s<FormTextInput value={String(draft.sheetsAttached)} onChange={v => updateDraft('sheetsAttached', Number(v) || 0)} disabled={fieldsLocked} width={50} align="center" /></div>
      </div>

      <WithholdingAgentPartI
        ctx={ctx}
        nums={{ tin: '6', rdo: '7', name: '8', addr: '9', zip: '9A', contact: '10', cat: '11', email: '12' }}
        extraRow={
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 280px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px', alignItems: 'center' }}>
            <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', justifyContent: 'space-between' }}>
              <span><strong>13</strong> Are there payees availing of tax relief under Special Law or International Tax Treaty?</span>
              <span style={{ display: 'inline-flex', gap: '10px' }}>
                <label><input type="radio" checked={draft.availingTaxRelief} disabled={fieldsLocked} onChange={() => updateDraft('availingTaxRelief', true)} /> Yes</label>
                <label><input type="radio" checked={!draft.availingTaxRelief} disabled={fieldsLocked} onChange={() => updateDraft('availingTaxRelief', false)} /> No</label>
              </span>
            </div>
            <div style={{ padding: '4px 8px', display: 'flex', gap: '6px', alignItems: 'center' }}>
              <strong>13A</strong> Specify: <FormTextInput value={draft.taxReliefSpecify} onChange={v => updateDraft('taxReliefSpecify', v)} disabled={!draft.availingTaxRelief || fieldsLocked} />
            </div>
          </div>
        }
      />

      <PartBanner title="Part II – Computation of Tax" />
      <div style={{ display: 'grid', gridTemplateColumns: '190px 1fr 90px 200px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '4px' }}>ATC</div>
        <div style={{ padding: '4px', borderLeft: CELL_BORDER }}>Tax Base (Consolidated for the Quarter)</div>
        <div style={{ padding: '4px', borderLeft: CELL_BORDER }}>Tax Rate (%)</div>
        <div style={{ padding: '4px', borderLeft: CELL_BORDER }}>Tax Withheld</div>
      </div>
      {regRows.map(row => (
        <div key={row.item} style={{ display: 'grid', gridTemplateColumns: '190px 1fr 90px 200px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ padding: '2px 6px', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px' }}>
            <strong>{row.item}</strong>
            <select
              disabled={fieldsLocked}
              value={row.atc}
              onChange={e => {
                const code = e.target.value;
                setExtra(`fq_atc_${row.item}`, code);
                const found = FWT_1601FQ_ATCS.find(a => a.code === code);
                if (found) setExtra(`fq_rate_${row.item}`, found.rate);
              }}
              style={{ width: '100%', fontSize: '10px', height: '21px', border: '1px solid #848484', background: fieldsLocked ? '#dcdcdc' : '#fff' }}
            >
              <option value="">-- Select ATC --</option>
              {FWT_1601FQ_ATCS.map(a => <option key={a.code} value={a.code}>{a.code} ({a.rate}%)</option>)}
            </select>
          </div>
          <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.base} onChange={v => setExtra(`fq_base_${row.item}`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.rate} onChange={v => setExtra(`fq_rate_${row.item}`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px 6px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} disabled /></div>
        </div>
      ))}
      <SingleMoneyRow itemNo="20" label="Taxes Withheld for the Quarter Based on Regular Rates (Sum of Items 14 to 19)" value={f20} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow
        itemNo="21"
        label={<span>Taxes Withheld for the Quarter Based on Tax Treaty Rates <button type="button" onClick={() => setCurrentPage(2)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>(From Part IV - Schedule 1)</button></span>}
        value={f21}
        disabled
        fieldsLocked={fieldsLocked}
      />
      <SingleMoneyRow itemNo="22" label="Total Taxes Withheld for the Quarter (Sum of Items 20 and 21)" value={f22} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="23" label="Less: Remittances Made: 1st Month of the Quarter" value={f23} onChange={v => setExtra('fq_m1', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="24" label="2nd Month of the Quarter" value={f24} onChange={v => setExtra('fq_m2', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="25" label="Tax Remitted in Return Previously Filed, if this is an amended return" value={f25} onChange={v => updateDraft('taxPaidInPrevReturn', v)} disabled={!draft.amendedReturn} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="26" label="Total Remittances Made (Sum of Items 23 to 25)" value={f26} disabled bold fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="27" label="Tax Still Due/(Over-remittance) (Item 22 Less Item 26)" value={f27} disabled bold fieldsLocked={fieldsLocked} />
      <SubBanner title="Add: Penalties" />
      <SingleMoneyRow itemNo="28" label="Surcharge" value={draft.surcharge} onChange={v => updateDraft('surcharge', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="29" label="Interest" value={draft.interest} onChange={v => updateDraft('interest', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="30" label="Compromise" value={draft.compromise} onChange={v => updateDraft('compromise', v)} indent fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="31" label="Total Penalties (Sum of Items 28 to 30)" value={f31} disabled fieldsLocked={fieldsLocked} />
      <SingleMoneyRow itemNo="32" label="TOTAL AMOUNT STILL DUE/(Over-remittance) (Sum of Items 27 and 31)" value={f32} disabled bold fieldsLocked={fieldsLocked} />

      {renderJuratAndPayment('Part III – Details of Payment', 33, true)}
      {renderBottomControls()}
    </div>,

    <div key="1601FQ-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Withholding Agent's Name (Last Name for Individual OR Registered Name for Non-Individual)" />
      <PartBanner title="Part IV – Schedules" />
      <SubBanner title="Schedule 1 – Details of Final Tax Based on Tax Treaty Rates" />
      <div style={{ display: 'grid', gridTemplateColumns: '42px 92px 86px 1fr 125px 72px 130px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9.5px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(A) Seq</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(B) Treaty</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(C) ATC</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(D) Nature of Income Payment</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(E) Income Payment</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(F) Rate %</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(G) Tax Withheld</div>
      </div>
      {treatyRows.map(row => (
        <div key={row.r} style={{ display: 'grid', gridTemplateColumns: '42px 92px 86px 1fr 125px 72px 130px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{row.r}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`fq_tr_ctry_${row.r}`)} onChange={v => setExtra(`fq_tr_ctry_${row.r}`, v)} disabled={fieldsLocked} align="center" placeholder="US/JP" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`fq_tr_atc_${row.r}`)} onChange={v => setExtra(`fq_tr_atc_${row.r}`, v)} disabled={fieldsLocked} align="center" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`fq_tr_nat_${row.r}`)} onChange={v => setExtra(`fq_tr_nat_${row.r}`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.base} onChange={v => setExtra(`fq_tr_base_${row.r}`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.rate} onChange={v => setExtra(`fq_tr_rate_${row.r}`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} disabled /></div>
        </div>
      ))}
      <SingleMoneyRow
        itemNo="Tot"
        label={<span>Total Taxes Withheld (Sum of Items 1 to 5) <button type="button" onClick={() => setCurrentPage(1)} style={{ color: '#0055cc', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '10px' }}>(To Part II, Item 21)</button></span>}
        value={f21}
        disabled
        bold
        fieldsLocked={fieldsLocked}
      />

      <SubBanner title="Schedule 2 – Tax Treaty Code Reference" />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '2px 10px', padding: '6px 10px', background: '#fafafa', borderBottom: CELL_BORDER, fontSize: '9.5px' }}>
        {TREATY_CODES_1601FQ.map(([code, country]) => (
          <div key={code}><strong>{code}</strong> — {country}</div>
        ))}
      </div>

      <SubBanner title="Schedule 3 – Nature of Income Payment (Final Withholding Tax ATCs)" />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '3px 12px', padding: '6px 10px', background: '#ffffff', borderBottom: CELL_BORDER, fontSize: '9px' }}>
        {FWT_1601FQ_ATCS.map(a => (
          <div key={a.code}><strong>{a.code}</strong> ({a.rate}%) — {a.description}</div>
        ))}
      </div>
      {renderBottomControls()}
    </div>,
  ];
}

/**
 * BIR Form No. 1604-C — January 2018 (1 Page)
 * Annual Information Return of Income Taxes Withheld on Compensation
 * Part I Background (Items 1–12) + Part II Summary of Remittances per 1601-C (Jan–Dec)
 */
export function renderOfficial1604CPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, renderBottomControls, renderJuratAndPayment } = ctx;

  let totTax = 0, totAdj = 0, totPen = 0, totRem = 0;
  const rows = MONTHS_12.map((m, idx) => {
    const k = `r1604c_${idx + 1}`;
    const tax = getExtraNum(`${k}_tax`, idx === 0 ? draft.compTaxWithheld : 0);
    const adj = getExtraNum(`${k}_adj`, 0);
    const pen = getExtraNum(`${k}_pen`, 0);
    const rem = round2(tax + adj + pen);
    totTax += tax; totAdj += adj; totPen += pen; totRem += rem;
    return { m, k, tax, adj, pen, rem };
  });

  return [
    <div key="1604C-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      <div style={{ display: 'grid', gridTemplateColumns: '220px 260px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}><strong>1</strong> For the Year (YYYY): <FormTextInput value={String(year)} disabled width={64} align="center" /></div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', alignItems: 'center', gap: '10px' }}>
          <strong>2</strong> Amended Return?
          <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
          <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
        </div>
        <div style={{ padding: '4px 8px' }}><strong>3</strong> Number of Sheet/s Attached: <FormTextInput value={String(draft.sheetsAttached)} onChange={v => updateDraft('sheetsAttached', Number(v) || 0)} disabled={fieldsLocked} width={50} align="center" /></div>
      </div>

      <WithholdingAgentPartI
        ctx={ctx}
        nums={{ tin: '4', rdo: '5', name: '6', addr: '7', zip: '7A', contact: '9', cat: '8', email: '10' }}
        extraRow={
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px', alignItems: 'center', padding: '4px 8px' }}>
              <div><strong>11</strong> In case of overwithholding/overremittance after the year-end adjustments on compensation, have you released the refund/s to your employee/s?</div>
              <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
                <label><input type="radio" checked={getExtraStr('r1604c_refund', 'no') === 'yes'} disabled={fieldsLocked} onChange={() => setExtra('r1604c_refund', 'yes')} /> Yes</label>
                <label><input type="radio" checked={getExtraStr('r1604c_refund', 'no') !== 'yes'} disabled={fieldsLocked} onChange={() => setExtra('r1604c_refund', 'no')} /> No</label>
              </div>
            </div>
            <SingleMoneyRow itemNo="12" label="Total amount of overremittance on Tax withheld under compensation" value={getExtraNum('r1604c_overremit', 0)} onChange={v => setExtra('r1604c_overremit', v)} fieldsLocked={fieldsLocked} />
          </>
        }
      />

      <PartBanner title="Part II – Summary of Remittances per BIR Form No. 1601-C" />
      <div style={{ display: 'grid', gridTemplateColumns: '86px 90px 100px 96px 115px 100px 100px 115px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '4px 3px' }}>Month</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Date Remitted</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Bank/Agency</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>TRA/eROR/eAR</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Taxes Withheld</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Adjustment</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Penalties</div>
        <div style={{ padding: '4px 3px', borderLeft: CELL_BORDER }}>Total Remitted</div>
      </div>
      {rows.map(row => (
        <div key={row.m} style={{ display: 'grid', gridTemplateColumns: '86px 90px 100px 96px 115px 100px 100px 115px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10px' }}>
          <div style={{ padding: '2px 6px', fontWeight: 600 }}>{row.m}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_date`)} onChange={v => setExtra(`${row.k}_date`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_bank`)} onChange={v => setExtra(`${row.k}_bank`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_tra`)} onChange={v => setExtra(`${row.k}_tra`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} onChange={v => setExtra(`${row.k}_tax`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.adj} onChange={v => setExtra(`${row.k}_adj`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.pen} onChange={v => setExtra(`${row.k}_pen`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.rem} disabled bold /></div>
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: '372px 115px 100px 100px 115px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10.5px', fontWeight: 700 }}>
        <div style={{ padding: '4px 8px' }}>TOTAL</div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totTax)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totAdj)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totPen)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totRem)} disabled bold /></div>
      </div>

      {renderJuratAndPayment('', 0, false)}
      {renderBottomControls()}
    </div>,
  ];
}

/**
 * BIR Form No. 1604-E — January 2018 (ENCS) (2 Pages)
 * Annual Information Return of Creditable Income Taxes Withheld (Expanded) / Exempt Income Payments
 */
export function renderOfficial1604EPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, renderBottomControls, renderJuratAndPayment } = ctx;

  let s1Tax = 0, s1Pen = 0, s1Tot = 0;
  const s1Rows = QUARTERS_4.map((q, idx) => {
    const k = `r1604e_q${idx + 1}`;
    const tax = getExtraNum(`${k}_tax`, 0);
    const pen = getExtraNum(`${k}_pen`, 0);
    const tot = round2(tax + pen);
    s1Tax += tax; s1Pen += pen; s1Tot += tot;
    return { q, k, tax, pen, tot };
  });

  let s2Tax = 0, s2Pen = 0, s2Tot = 0;
  const s2Rows = MONTHS_12.map((m, idx) => {
    const k = `r1604e_m${idx + 1}`;
    const tax = getExtraNum(`${k}_tax`, 0);
    const pen = getExtraNum(`${k}_pen`, 0);
    const tot = round2(tax + pen);
    s2Tax += tax; s2Pen += pen; s2Tot += tot;
    return { m, k, tax, pen, tot };
  });

  return [
    <div key="1604E-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      <div style={{ display: 'grid', gridTemplateColumns: '220px 260px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}><strong>1</strong> For the Year (YYYY): <FormTextInput value={String(year)} disabled width={64} align="center" /></div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', alignItems: 'center', gap: '10px' }}>
          <strong>2</strong> Amended Return?
          <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
          <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
        </div>
        <div style={{ padding: '4px 8px' }}><strong>3</strong> Number of Sheet/s Attached: <FormTextInput value={String(draft.sheetsAttached)} onChange={v => updateDraft('sheetsAttached', Number(v) || 0)} disabled={fieldsLocked} width={50} align="center" /></div>
      </div>

      <WithholdingAgentPartI ctx={ctx} nums={{ tin: '4', rdo: '5', name: '6', addr: '7', zip: '7A', contact: '9', cat: '8', email: '10' }} />

      <PartBanner title="Part II – Summary of Remittances" />
      <SubBanner title="Schedule 1 – Remittance per BIR Form No. 1601-EQ" />
      <div style={{ display: 'grid', gridTemplateColumns: '95px 100px 120px 110px 135px 120px 140px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9.5px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>Quarter</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Date Remitted</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Drawee Bank/Agency</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>TRA/eROR/eAR No.</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Taxes Withheld</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Penalties</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Total Remitted</div>
      </div>
      {s1Rows.map(row => (
        <div key={row.q} style={{ display: 'grid', gridTemplateColumns: '95px 100px 120px 110px 135px 120px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10px' }}>
          <div style={{ padding: '2px 6px', fontWeight: 600 }}>{row.q}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_date`)} onChange={v => setExtra(`${row.k}_date`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_bank`)} onChange={v => setExtra(`${row.k}_bank`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_tra`)} onChange={v => setExtra(`${row.k}_tra`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} onChange={v => setExtra(`${row.k}_tax`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.pen} onChange={v => setExtra(`${row.k}_pen`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tot} disabled bold /></div>
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: '425px 135px 120px 140px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, alignItems: 'center' }}>
        <div style={{ padding: '3px 8px' }}>TOTAL (Schedule 1)</div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s1Tax)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s1Pen)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s1Tot)} disabled bold /></div>
      </div>

      <SubBanner title="Schedule 2 – Remittance per BIR Form No. 1606" />
      {s2Rows.map(row => (
        <div key={row.m} style={{ display: 'grid', gridTemplateColumns: '95px 100px 120px 110px 135px 120px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10px' }}>
          <div style={{ padding: '2px 6px', fontWeight: 600 }}>{row.m}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_date`)} onChange={v => setExtra(`${row.k}_date`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_bank`)} onChange={v => setExtra(`${row.k}_bank`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_tra`)} onChange={v => setExtra(`${row.k}_tra`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} onChange={v => setExtra(`${row.k}_tax`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.pen} onChange={v => setExtra(`${row.k}_pen`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tot} disabled bold /></div>
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: '425px 135px 120px 140px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, alignItems: 'center' }}>
        <div style={{ padding: '3px 8px' }}>TOTAL (Schedule 2)</div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s2Tax)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s2Pen)} disabled bold /></div>
        <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(s2Tot)} disabled bold /></div>
      </div>

      {renderJuratAndPayment('', 0, false)}
      {renderBottomControls()}
    </div>,

    <div key="1604E-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Withholding Agent's Name (Last Name for Individual OR Registered Name for Non-Individual)" />
      <PartBanner title="Part III – Alphabetical List of Payees (Format Only)" />
      <SubBanner title="Schedule 3 – Alphalist of Payees Subject to Expanded Withholding Tax (Declared and Certified using BIR Form No. 2307)" />
      <div style={{ display: 'grid', gridTemplateColumns: '42px 115px 1fr 78px 125px 68px 125px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(1) Seq</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(2) TIN</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(3) Name of Payee</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(4) ATC</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(5) Income Payment</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(6) Rate %</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(7) Tax Withheld</div>
      </div>
      {[1, 2, 3, 4, 5].map(r => {
        const base = getExtraNum(`r1604e_s3_${r}_base`, 0);
        const rate = getExtraNum(`r1604e_s3_${r}_rate`, 0);
        return (
          <div key={r} style={{ display: 'grid', gridTemplateColumns: '42px 115px 1fr 78px 125px 68px 125px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
            <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{r}</div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s3_${r}_tin`)} onChange={v => setExtra(`r1604e_s3_${r}_tin`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s3_${r}_name`)} onChange={v => setExtra(`r1604e_s3_${r}_name`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s3_${r}_atc`)} onChange={v => setExtra(`r1604e_s3_${r}_atc`, v)} disabled={fieldsLocked} align="center" /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={base} onChange={v => setExtra(`r1604e_s3_${r}_base`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={rate} onChange={v => setExtra(`r1604e_s3_${r}_rate`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(base * rate / 100)} disabled /></div>
          </div>
        );
      })}

      <SubBanner title="Schedule 4 – Alphalist of Other Payees Whose Income Payments are Exempt from Withholding Tax but Subject to Income Tax (BIR Form No. 2304)" />
      <div style={{ display: 'grid', gridTemplateColumns: '42px 115px 1fr 78px 175px 135px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9px', fontWeight: 700, textAlign: 'center' }}>
        <div style={{ padding: '3px' }}>(1) Seq</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(2) TIN</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(3) Name of Payee</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(4) ATC</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(5) Nature of Income Payment</div>
        <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>(6) Income Payment</div>
      </div>
      {[1, 2, 3].map(r => (
        <div key={r} style={{ display: 'grid', gridTemplateColumns: '42px 115px 1fr 78px 175px 135px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{r}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s4_${r}_tin`)} onChange={v => setExtra(`r1604e_s4_${r}_tin`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s4_${r}_name`)} onChange={v => setExtra(`r1604e_s4_${r}_name`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s4_${r}_atc`)} onChange={v => setExtra(`r1604e_s4_${r}_atc`, v)} disabled={fieldsLocked} align="center" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604e_s4_${r}_nat`)} onChange={v => setExtra(`r1604e_s4_${r}_nat`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604e_s4_${r}_amt`, 0)} onChange={v => setExtra(`r1604e_s4_${r}_amt`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}
      {renderBottomControls()}
    </div>,
  ];
}

/**
 * BIR Form No. 1604-F — January 2018 (2 Pages)
 * Annual Information Return of Income Payments Subjected to Final Withholding Taxes
 */
export function renderOfficial1604FPages(ctx: FormRendererContext): React.ReactNode[] {
  const { meta, year, draft, fieldsLocked, updateDraft, getExtraNum, getExtraStr, setExtra, renderBottomControls, renderJuratAndPayment } = ctx;

  const renderQuarterlySchedule = (prefix: string, title: string) => {
    let totTax = 0, totPen = 0, totAll = 0;
    const rows = QUARTERS_4.map((q, idx) => {
      const k = `${prefix}_q${idx + 1}`;
      const tax = getExtraNum(`${k}_tax`, 0);
      const pen = getExtraNum(`${k}_pen`, 0);
      const tot = round2(tax + pen);
      totTax += tax; totPen += pen; totAll += tot;
      return { q, k, tax, pen, tot };
    });
    return (
      <>
        <SubBanner title={title} />
        <div style={{ display: 'grid', gridTemplateColumns: '95px 110px 135px 150px 130px 150px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '9.5px', fontWeight: 700, textAlign: 'center' }}>
          <div style={{ padding: '3px' }}>Quarter</div>
          <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Date Remitted</div>
          <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>TRA/eROR/eAR No.</div>
          <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Taxes Withheld</div>
          <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Penalties</div>
          <div style={{ padding: '3px', borderLeft: CELL_BORDER }}>Total Remitted</div>
        </div>
        {rows.map(row => (
          <div key={row.q} style={{ display: 'grid', gridTemplateColumns: '95px 110px 135px 150px 130px 150px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center', fontSize: '10px' }}>
            <div style={{ padding: '2px 6px', fontWeight: 600 }}>{row.q}</div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_date`)} onChange={v => setExtra(`${row.k}_date`, v)} disabled={fieldsLocked} placeholder="MM/DD/YYYY" /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`${row.k}_tra`)} onChange={v => setExtra(`${row.k}_tra`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tax} onChange={v => setExtra(`${row.k}_tax`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.pen} onChange={v => setExtra(`${row.k}_pen`, v)} disabled={fieldsLocked} /></div>
            <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={row.tot} disabled bold /></div>
          </div>
        ))}
        <div style={{ display: 'grid', gridTemplateColumns: '340px 150px 130px 150px', background: SILVER_HEADER_BG, borderBottom: CELL_BORDER, fontSize: '10px', fontWeight: 700, alignItems: 'center' }}>
          <div style={{ padding: '3px 8px' }}>TOTAL</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totTax)} disabled bold /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totPen)} disabled bold /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={round2(totAll)} disabled bold /></div>
        </div>
      </>
    );
  };

  return [
    <div key="1604F-p1">
      <OfficialPageHeader meta={meta} pageNumber={1} />
      <div style={{ display: 'grid', gridTemplateColumns: '220px 260px 1fr', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px' }}>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER }}><strong>1</strong> For the Year (YYYY): <FormTextInput value={String(year)} disabled width={64} align="center" /></div>
        <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', alignItems: 'center', gap: '10px' }}>
          <strong>2</strong> Amended Return?
          <label><input type="radio" checked={draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', true)} /> Yes</label>
          <label><input type="radio" checked={!draft.amendedReturn} disabled={fieldsLocked} onChange={() => updateDraft('amendedReturn', false)} /> No</label>
        </div>
        <div style={{ padding: '4px 8px' }}><strong>3</strong> Number of Sheet/s Attached: <FormTextInput value={String(draft.sheetsAttached)} onChange={v => updateDraft('sheetsAttached', Number(v) || 0)} disabled={fieldsLocked} width={50} align="center" /></div>
      </div>

      <WithholdingAgentPartI
        ctx={ctx}
        nums={{ tin: '4', rdo: '5', name: '6', addr: '7', zip: '7A', contact: '9', cat: '8', email: '10' }}
        extraRow={
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 280px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, fontSize: '10px', alignItems: 'center' }}>
            <div style={{ padding: '4px 8px', borderRight: CELL_BORDER, display: 'flex', justifyContent: 'space-between' }}>
              <span><strong>11</strong> Are there payees availing of tax relief under Special Law or International Tax Treaty?</span>
              <span style={{ display: 'inline-flex', gap: '10px' }}>
                <label><input type="radio" checked={draft.availingTaxRelief} disabled={fieldsLocked} onChange={() => updateDraft('availingTaxRelief', true)} /> Yes</label>
                <label><input type="radio" checked={!draft.availingTaxRelief} disabled={fieldsLocked} onChange={() => updateDraft('availingTaxRelief', false)} /> No</label>
              </span>
            </div>
            <div style={{ padding: '4px 8px', display: 'flex', gap: '6px', alignItems: 'center' }}>
              <strong>11A</strong> Specify: <FormTextInput value={draft.taxReliefSpecify} onChange={v => updateDraft('taxReliefSpecify', v)} disabled={!draft.availingTaxRelief || fieldsLocked} />
            </div>
          </div>
        }
      />

      <PartBanner title="Part II – Summary of Remittances" />
      {renderQuarterlySchedule('r1604f_s1', 'Schedule 1 – Remittance per BIR Form No. 1601-FQ on Final Taxes Withheld')}
      {renderQuarterlySchedule('r1604f_s2', 'Schedule 2 – Remittance per BIR Form No. 1602Q on Interest Payments')}
      {renderQuarterlySchedule('r1604f_s3', 'Schedule 3 – Remittance per BIR Form No. 1603Q on Fringe Benefits')}

      {renderJuratAndPayment('', 0, false)}
      {renderBottomControls()}
    </div>,

    <div key="1604F-p2">
      <OfficialPageHeader meta={meta} pageNumber={2} />
      <PageRepeatStrip draft={draft} label="Withholding Agent's Name (Last Name for Individual OR Registered Name for Non-Individual)" />
      <PartBanner title="Part III – Alphabetical List of Payees from whom Taxes were Withheld (Format only)" />
      <SubBanner title="Schedule 4 – Alphalist of Payees Subjected to Final Withholding Tax (Declared and certified using BIR Form No. 2306)" />
      {[1, 2, 3].map(r => (
        <div key={r} style={{ display: 'grid', gridTemplateColumns: '38px 115px 1fr 140px 72px 120px 120px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{r}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s4_${r}_tin`)} onChange={v => setExtra(`r1604f_s4_${r}_tin`, v)} disabled={fieldsLocked} placeholder="TIN" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s4_${r}_name`)} onChange={v => setExtra(`r1604f_s4_${r}_name`, v)} disabled={fieldsLocked} placeholder="Name of Payee" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s4_${r}_addr`)} onChange={v => setExtra(`r1604f_s4_${r}_addr`, v)} disabled={fieldsLocked} placeholder="Address" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s4_${r}_atc`)} onChange={v => setExtra(`r1604f_s4_${r}_atc`, v)} disabled={fieldsLocked} align="center" placeholder="ATC" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604f_s4_${r}_inc`, 0)} onChange={v => setExtra(`r1604f_s4_${r}_inc`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604f_s4_${r}_tax`, 0)} onChange={v => setExtra(`r1604f_s4_${r}_tax`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}

      <SubBanner title="Schedule 5 – Alphalist of Employees Other than Rank and File Who were Given Fringe Benefits During the Year (BIR Form No. 2306)" />
      {[1, 2, 3].map(r => (
        <div key={r} style={{ display: 'grid', gridTemplateColumns: '38px 115px 1fr 78px 150px 120px 120px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{r}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s5_${r}_tin`)} onChange={v => setExtra(`r1604f_s5_${r}_tin`, v)} disabled={fieldsLocked} placeholder="TIN" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s5_${r}_name`)} onChange={v => setExtra(`r1604f_s5_${r}_name`, v)} disabled={fieldsLocked} placeholder="Name of Employee" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s5_${r}_atc`)} onChange={v => setExtra(`r1604f_s5_${r}_atc`, v)} disabled={fieldsLocked} align="center" placeholder="ATC" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s5_${r}_nat`)} onChange={v => setExtra(`r1604f_s5_${r}_nat`, v)} disabled={fieldsLocked} placeholder="Nature of Fringe Benefit" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604f_s5_${r}_gm`, 0)} onChange={v => setExtra(`r1604f_s5_${r}_gm`, v)} disabled={fieldsLocked} /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604f_s5_${r}_tax`, 0)} onChange={v => setExtra(`r1604f_s5_${r}_tax`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}

      <SubBanner title="Schedule 6 – Alphalist of Other Payees Whose Income Payments are Exempt from Withholding Tax but Subject to Income Tax" />
      {[1, 2, 3].map(r => (
        <div key={r} style={{ display: 'grid', gridTemplateColumns: '38px 115px 1fr 180px 140px', background: SILVER_ROW_BG, borderBottom: CELL_BORDER, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '10px' }}>{r}</div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s6_${r}_tin`)} onChange={v => setExtra(`r1604f_s6_${r}_tin`, v)} disabled={fieldsLocked} placeholder="TIN" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s6_${r}_name`)} onChange={v => setExtra(`r1604f_s6_${r}_name`, v)} disabled={fieldsLocked} placeholder="Name of Payee" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormTextInput value={getExtraStr(`r1604f_s6_${r}_addr`)} onChange={v => setExtra(`r1604f_s6_${r}_addr`, v)} disabled={fieldsLocked} placeholder="Address" /></div>
          <div style={{ padding: '2px', borderLeft: CELL_BORDER }}><FormMoneyInput value={getExtraNum(`r1604f_s6_${r}_amt`, 0)} onChange={v => setExtra(`r1604f_s6_${r}_amt`, v)} disabled={fieldsLocked} /></div>
        </div>
      ))}
      {renderBottomControls()}
    </div>,
  ];
}
