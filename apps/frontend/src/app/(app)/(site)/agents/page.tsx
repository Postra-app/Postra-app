import { Metadata } from 'next';
import { Suspense } from 'react';
import { AgentStart } from '@gitroom/frontend/components/agents/agent.start';

export const metadata: Metadata = {
  title: 'Postra - Agent',
  description: '',
};

// A chat needs a real thread id in the URL from its first message, otherwise a
// refresh loses the conversation. Which id (the last chat of this person and
// workspace, or a new one) is known only in the browser: agent.start.tsx.
export const dynamic = 'force-dynamic';

export default function Page() {
  return (
    <Suspense>
      <AgentStart />
    </Suspense>
  );
}
