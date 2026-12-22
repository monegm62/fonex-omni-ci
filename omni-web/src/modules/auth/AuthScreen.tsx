import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { OmniLogo } from '@/design-system/OmniLogo';

/** Same background as the Keycloak sign-in page, so signing in reads as one continuous screen. */
export function AuthScreen({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className="min-h-screen w-full flex flex-col items-center justify-center p-6"
      style={{
        background:
          'radial-gradient(circle at 82% 28%, rgba(26, 178, 150, 0.28) 0%, rgba(26, 178, 150, 0) 44%), radial-gradient(circle at 18% 72%, rgba(11, 70, 75, 0.35) 0%, rgba(11, 70, 75, 0) 48%), linear-gradient(135deg, #2d92a4 0%, #52a8b7 46%, #8ac6d0 100%)',
      }}
    >
      <div className="w-full max-w-[440px] flex flex-col items-center gap-5">
        <OmniLogo variant="dark" productName="fonex" />
        {children}
      </div>
    </div>
  );
}

export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="w-full rounded-[12px] bg-white px-9 py-9 shadow-xl text-center">{children}</div>
  );
}

/** The wait is short: a spinner to look at, the sentence for screen readers. */
export function AuthWaiting({ label }: { label: string }) {
  return (
    <p role="status">
      <Loader2
        className="h-7 w-7 animate-spin text-white motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span className="sr-only">{label}</span>
    </p>
  );
}
