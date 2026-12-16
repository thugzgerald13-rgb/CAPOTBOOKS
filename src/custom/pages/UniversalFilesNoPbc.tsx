import type { CustomComponentProps } from '../../lib/uiVariants';

/**
 * Universal Upload Files variant (no PBC Requests).
 * Explicitly overrides Accounting Firm PBC Hub when assigned in UI Variants.
 */
export default function UniversalFilesNoPbc({ Universal, ...rest }: CustomComponentProps) {
  return <Universal {...rest} />;
}
