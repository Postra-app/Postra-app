import { ReactNode } from 'react';
import { Metadata } from 'next';
import { PreviewWrapper } from '@gitroom/frontend/components/preview/preview.wrapper';

// The page a client opens from "Ask for approval". Not for search engines,
// and no Referer to any other site: the key in the address is the only
// thing that lets someone answer for the client.
export const metadata: Metadata = {
  title: 'Postra',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ReviewLayout({ children }: { children: ReactNode }) {
  return (
    <div className="bg-primary min-h-screen">
      <PreviewWrapper>{children}</PreviewWrapper>
    </div>
  );
}
