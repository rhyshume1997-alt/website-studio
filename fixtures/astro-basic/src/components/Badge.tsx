import type { ReactNode } from 'react';

export interface BadgeProps {
  /** Border colour. Editable from Studio when passed as a plain string. */
  tone?: string;
  /** Extra class names. */
  className?: string;
  children?: ReactNode;
}

/** Rendered on the server only (used without a client: directive), like a dropped-in UI component. */
export default function Badge({ tone = '#0f766e', className = '', children }: BadgeProps) {
  return (
    <span className={`badge ${className}`.trim()} style={{ borderColor: tone }}>
      <span className="badge-dot" aria-hidden="true" />
      {children}
    </span>
  );
}
