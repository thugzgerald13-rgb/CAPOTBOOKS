import type { CustomComponentProps } from '../../lib/uiVariants';

/**
 * Universal Entity-Only Dashboard variant (no Practice Hub tabs).
 * Explicitly overrides Accounting Firm Dashboard when assigned in UI Variants.
 */
export default function UniversalDashboardEntityOnly({ Universal, ...rest }: CustomComponentProps) {
  return <Universal {...rest} />;
}
