import { getAuth, getContext } from '@gitroom/nestjs-libraries/chat/async.storage';
import { ASSISTANT_TOOL_PREFIX } from './feature.catalog';
import { codeOf, recordFeatureEvent } from './feature-events.record';

const organizationOf = (context: any): string | undefined => {
  try {
    const raw = context?.requestContext?.get?.('organization');
    const id = raw ? JSON.parse(raw)?.id : undefined;
    if (typeof id === 'string') return id;
  } catch {
    /* fall through to the MCP request's auth */
  }
  const auth = getAuth<{ id?: string }>();
  return typeof auth?.id === 'string' ? auth.id : undefined;
};

const featureOfTool = (name: string) =>
  (ASSISTANT_TOOL_PREFIX + name.replace(/[^A-Za-z0-9_]/g, '_')).toLowerCase();

/** A call an MCP client made that was answered without running the tool. */
export const recordRefusedToolCall = (
  organizationId: string,
  name: string,
  code: string
) =>
  recordFeatureEvent({
    feature: featureOfTool(name),
    client: 'mcp',
    organizationId,
    outcome: 'rejected',
    code,
  });

/**
 * Records each call of an assistant tool: the in-app assistant and every MCP
 * client (ChatGPT, Claude, the directory server) reach scheduling, images,
 * video and analytics through the same tools, outside any Nest controller,
 * so the route interceptor never sees them. An MCP request runs inside
 * runWithContext (start.mcp.ts); the in-app assistant does not.
 */
export const recordToolUses = <T extends { execute?: unknown }>(
  name: string,
  tool: T
): T => {
  if (!tool || typeof tool.execute !== 'function') return tool;
  const execute = (tool.execute as (...args: unknown[]) => unknown).bind(tool);
  const feature = featureOfTool(name);
  (tool as { execute: unknown }).execute = async (
    input: unknown,
    context: unknown
  ) => {
    const started = performance.now();
    const base = {
      feature,
      client: getContext() ? ('mcp' as const) : ('web' as const),
      organizationId: organizationOf(context),
    };
    try {
      const result = await execute(input, context);
      recordFeatureEvent({
        ...base,
        outcome: 'ok',
        durationMs: performance.now() - started,
      });
      return result;
    } catch (error) {
      const status =
        typeof (error as { getStatus?: () => number })?.getStatus === 'function'
          ? (error as { getStatus: () => number }).getStatus()
          : 500;
      recordFeatureEvent({
        ...base,
        outcome: status >= 500 ? 'failed' : 'rejected',
        code: codeOf(status, error),
        durationMs: performance.now() - started,
      });
      throw error;
    }
  };
  return tool;
};
