'use client';

import { FC, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { lastAgentThread } from '@gitroom/frontend/components/agents/agent.last-thread';

// /agents opens the chat the person last had open in this workspace, or a new
// one: for "New chat" (?new=1) and when there is none. A new chat gets a real
// id in the URL from the start, so a refresh keeps it; nothing is stored until
// the first message is sent.
export const AgentStart: FC = () => {
  const user = useUser();
  const router = useRouter();
  const params = useSearchParams();
  const fresh = params.get('new') === '1';

  useEffect(() => {
    if (!user?.id || !user?.orgId) return;
    const last = fresh ? null : lastAgentThread(user.id, user.orgId);
    router.replace(`/agents/${last || crypto.randomUUID()}`);
  }, [user?.id, user?.orgId, fresh]);

  return null;
};
