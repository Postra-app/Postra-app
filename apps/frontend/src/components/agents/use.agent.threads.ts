import { useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import type { AgentThread } from '@gitroom/frontend/components/agents/agent.thread.item';

// The workspace's chats with the assistant, shared by the side panel and the
// message box. A new chat is not on it until its first message is sent.
export const useAgentThreads = () => {
  const fetch = useFetch();
  const load = useCallback(
    async () => (await fetch('/copilot/list')).json(),
    [fetch]
  );
  return useSWR<{ threads?: AgentThread[] }>('threads', load);
};
