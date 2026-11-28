// The chat the agent page opens: the last one the person had open in this
// workspace, so leaving for Media or Studio and coming back finds the chat
// where it was (it used to open a new, empty chat every time, and the work
// looked lost). Per person and workspace; signing out forgets it, and "New
// chat" (/agents?new=1) starts a fresh one.
const PREFIX = 'postra-agent-last:';

const key = (userId: string, orgId: string) => `${PREFIX}${userId}:${orgId}`;

const store = () => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

const isThreadId = (id: string | null | undefined): id is string =>
  !!id && /^[0-9a-f-]{36}$/i.test(id);

export const rememberAgentThread = (userId: string, orgId: string, id: string) => {
  if (!userId || !orgId || !isThreadId(id)) return;
  store()?.setItem(key(userId, orgId), id);
};

export const lastAgentThread = (userId: string, orgId: string) => {
  if (!userId || !orgId) return null;
  const id = store()?.getItem(key(userId, orgId));
  return isThreadId(id) ? id : null;
};

export const forgetAgentThreads = () => {
  const s = store();
  if (!s) return;
  for (const k of Object.keys(s)) {
    if (k.startsWith(PREFIX)) s.removeItem(k);
  }
};
