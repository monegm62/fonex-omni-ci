import type { HTMLAttributes, ReactNode } from 'react';
import clsx from 'clsx';

export interface OmniCardProps extends HTMLAttributes<HTMLElement> {
  padded?: boolean;
  children?: ReactNode;
}

export function OmniCard({ padded = true, className, children, ...rest }: OmniCardProps) {
  return (
    <section className={clsx('omni-card', padded && 'p-6', className)} {...rest}>
      {children}
    </section>
  );
}
