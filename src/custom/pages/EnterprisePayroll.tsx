/**
 * EnterprisePayroll.tsx — Custom UI Variant wrapping the full enterprise-grade
 * PayrollHub (HRIS, DTR, Leave/OT workflows, multi-branch payroll compliance).
 *
 * Assigned from Developer System Config -> UI Variants -> slots:
 *   - `page.payroll`
 *   - `page.payroll-settings`
 *
 * All businesses without this variant assignment use the Universal Payroll
 * system (`src/components/UniversalPayroll.tsx`) by default.
 */
import React from 'react';
import { PayrollHub } from '../../payroll/PayrollHub';

export default function EnterprisePayroll(props: any) {
  const { Universal: _Universal, ...rest } = props || {};
  return <PayrollHub {...rest} />;
}
