import {
  MAX_TOOL_CALLS_PER_REQUEST,
  mcpBatchRefusal,
  mcpBatchRefusalAnswer,
  toolCallsIn,
} from '@gitroom/nestjs-libraries/chat/mcp.batch';
import { recordAgentMessage } from '@gitroom/nestjs-libraries/services/ai-usage.record';
import { agentLimitMessage } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { lacksSubscription } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/lacks.subscription';
import { INestApplication } from '@nestjs/common';
import { json, Request, Response } from 'express';
import { MastraService } from '@gitroom/nestjs-libraries/chat/mastra.service';
import { MCPServer } from '@mastra/mcp';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';
import { runWithContext } from './async.storage';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { createOAuthMiddleware } from './oauth-middleware';
import { askAgentTool } from './ask.agent.tool';
import { getAuth } from './async.storage';
import { BrandKitService } from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.service';
import {
  recordRefusedToolCall,
  recordToolUses,
} from '@gitroom/nestjs-libraries/feature-events/tool.events';
import {
  directoryInstructions,
  directoryTools,
  NO_PLAN,
} from './mcp.directory';
import { directoryActionTools } from './mcp.directory.actions';
import { PostFactsReader } from './post-facts.reader';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { publicBackendUrl } from './public-backend-url';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
const fixAcceptHeader = (req: Request) => {
  const value = 'application/json, text/event-stream';
  req.headers.accept = value;
  const idx = req.rawHeaders.findIndex((h) => h.toLowerCase() === 'accept');
  if (idx !== -1) {
    req.rawHeaders[idx + 1] = value;
  } else {
    req.rawHeaders.push('Accept', value);
  }
};

// Only POST carries MCP here. The server keeps no sessions, so a GET has no
// stream to listen on, yet the transport opened one and left it open until
// the load balancer cut it (3 minutes), one idle connection and one server
// instance per request (upstream #1850). The protocol's answer for a server
// without that stream is 405. Called after authorization, so a request
// without a token still gets the 401 an OAuth client discovers us by.
export const refuseNonPost = (req: Request, res: Response) => {
  if (req.method === 'POST') {
    return false;
  }
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    jsonrpc: '2.0',
    id: null,
    error: { code: -32000, message: 'Method not allowed.' },
  });
  return true;
};

export const startMcp = async (app: INestApplication) => {
  const mastraService = app.get(MastraService, { strict: false });
  const organizationService = app.get(OrganizationService, { strict: false });
  const oauthService = app.get(OAuthService, { strict: false });
  const subscriptionService = app.get(SubscriptionService, { strict: false });

  // The agent asked through MCP (`ask_postra`) spends the same monthly
  // fair use (pricing.agent_messages) as the chat, and like the chat it is checked before a run
  // starts; the run itself re-checks only every few steps.
  // Answered as a tool error, which MCP clients show to the person.
  const agentCalls = (body: unknown) =>
    (Array.isArray(body) ? body : [body]).filter(
      (m: any) => m?.method === 'tools/call' && m?.params?.name === 'ask_postra'
    );
  // These routes are mounted before Nest's body parser, so req.body is empty
  // here; parse it (4mb, the MCP SDK's own limit) and Mastra reuses it. A body
  // that fails to parse is answered here: the stream is spent by then.
  const jsonBody = json({ limit: '4mb' });
  const readBody = (req: Request, res: Response) =>
    new Promise<boolean>((resolve) =>
      jsonBody(req, res, (err?: unknown) => {
        if (err) {
          res.status(400).json({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          });
          resolve(false);
          return;
        }
        resolve(true);
      })
    );
  // Every ask_postra is a whole agent run, and the rate limit below counts
  // requests, not the calls batched into one (CodeQL on #348).
  const MAX_AGENT_CALLS_PER_REQUEST = 5;
  const AGENT_BATCH_LIMIT = `Ask at most ${MAX_AGENT_CALLS_PER_REQUEST} questions in one request.`;

  // The refusal for the request, if any: a batch over the cap, or the
  // month's fair use spent. Otherwise its questions are counted, in one write.
  const agentRunRefusal = async (
    auth: any,
    body: unknown
  ): Promise<string | null> => {
    const calls = agentCalls(body).length;
    if (!calls) {
      return null;
    }
    if (calls > MAX_AGENT_CALLS_PER_REQUEST) {
      return AGENT_BATCH_LIMIT;
    }
    if (process.env.STRIPE_PUBLISHABLE_KEY) {
      try {
        const { credits } = await subscriptionService.checkCredits(
          auth,
          'ai_agent'
        );
        if (credits <= 0) {
          return agentLimitMessage(auth?.isTrailing);
        }
      } catch {
        // Same as the run's own check: never refuse because a check failed.
      }
    }
    recordAgentMessage(auth?.id, calls);
    return null;
  };
  const refuseAgentRun = (req: Request, res: Response, text: string) => {
    const answers = agentCalls(req.body).map((m: any) => ({
      jsonrpc: '2.0',
      id: m.id,
      result: { content: [{ type: 'text', text }], isError: true },
    }));
    res.status(200).json(Array.isArray(req.body) ? answers : answers[0]);
  };

  // These raw express handlers bypass Nest's ThrottlerGuard entirely — an
  // API-key holder could loop the full agent toolset unmetered. Redis-count
  // per org; fail-open on Redis errors (availability over strictness here).
  const MCP_RATE_LIMIT = 120;
  const MCP_RATE_WINDOW_SECONDS = 300;
  const mcpRateLimited = async (orgId: string): Promise<boolean> => {
    try {
      const key = `mcp-rate:${orgId}`;
      const count = await ioRedis.incr(key);
      if (count === 1) {
        await ioRedis.expire(key, MCP_RATE_WINDOW_SECONDS);
      }
      return count > MCP_RATE_LIMIT;
    } catch {
      return false;
    }
  };

  // The request itself was counted above; the rest of the calls it carries
  // are counted here, so a batch costs what its calls would have one by one.
  const mcpCallsOverLimit = async (orgId: string, body: unknown) => {
    const extra = toolCallsIn(body).length - 1;
    if (extra <= 0) {
      return false;
    }
    try {
      return (await ioRedis.incrby(`mcp-rate:${orgId}`, extra)) > MCP_RATE_LIMIT;
    } catch {
      return false;
    }
  };
  // True when the request was answered here instead of being run.
  const refusedBatch = async (orgId: string, req: Request, res: Response) => {
    const tooMany = mcpBatchRefusal(req.body);
    if (tooMany) {
      res.status(200).json(mcpBatchRefusalAnswer(req.body, tooMany));
      return true;
    }
    if (await mcpCallsOverLimit(orgId, req.body)) {
      res.status(429).send('Too many requests');
      return true;
    }
    return false;
  };

  // A plan can end while an assistant stays connected. The key is still good,
  // so this is not a 401: that tells an OAuth client its token is dead, and it
  // sends the person to sign in again instead of saying why nothing works.
  // The connection stays, no tool runs, and each call is answered with the
  // reason as a tool error, which the assistant can read. Only the calls:
  // the handshake and the list of tools hold nothing of the workspace.
  // True when the request was answered here.
  const refusedWithoutPlan = (org: any, req: Request, res: Response) => {
    const calls = lacksSubscription(org) ? toolCallsIn(req.body) : [];
    if (!calls.length) {
      return false;
    }
    // At most as many as a request may carry, however long the batch is.
    for (const call of calls.slice(0, MAX_TOOL_CALLS_PER_REQUEST)) {
      const name = call.params?.name;
      recordRefusedToolCall(org.id, toolNames.has(name) ? name : 'unknown', 'NO_PLAN');
    }
    res.status(200).json(mcpBatchRefusalAnswer(req.body, NO_PLAN));
    return true;
  };

  const resolveAuth = async (token: string) => {
    if (token.startsWith('pos_')) {
      const authorization = await oauthService.getOrgByOAuthToken(token);
      if (!authorization) return null;
      return authorization.organization;
    }
    return organizationService.getOrgByApiKey(token);
  };

  const mastra = await mastraService.mastra();
  const agent = mastra.getAgent('postra');
  const tools = await agent.listTools();

  // `ask_postra` is ours, not Mastra's `agents: { postra }`: that one answers
  // with the whole agent run (askAgentTool explains).
  const serverConfig = {
    name: 'Postra MCP',
    version: '1.0.0',
    tools: {
      ...tools,
      ask_postra: recordToolUses(
        'ask_postra',
        askAgentTool('postra', agent, async (requestContext) => {
          // The same Brand Kit and own posts the in-app assistant gets
          // (copilot.controller.ts), for the organisation of this request.
          const organizationId = getAuth<{ id?: string }>()?.id;
          if (!organizationId) return;
          const [brandKit, ownPosts] = await Promise.all([
            app.get(BrandKitService, { strict: false }).getNormalized(organizationId),
            app.get(PostsService, { strict: false }).getOwnPosts(organizationId),
          ]);
          requestContext.set('brandKit', brandKit ? JSON.stringify(brandKit) : '');
          requestContext.set('ownPosts', ownPosts);
        })
      ),
    },
  };

  const server = new MCPServer(serverConfig);

  // The directory server's own tools are recorded as feature uses too
  // (tool.events.ts); the shared ones already are, by loadTools.
  const recordDirectoryToolUses = <T extends Record<string, any>>(actions: T) => {
    for (const [name, tool] of Object.entries(actions)) {
      recordToolUses(name, tool);
    }
    return actions;
  };

  const directoryToolSet = directoryTools(
    tools,
    recordDirectoryToolUses(directoryActionTools({
      postFacts: app.get(PostFactsReader, { strict: false }),
      posts: app.get(PostsService, { strict: false }),
      postCap: (organizationId, createdAt) =>
        app
          .get(SubscriptionService, { strict: false })
          .postCap(organizationId, createdAt),
      integrations: app.get(IntegrationService, { strict: false }),
      runLookup: (input, context) =>
        (tools.triggerTool as any).execute(input, context),
    })) as unknown as typeof tools
  );
  // The connector as directories of MCP connectors list it (mcp.directory.ts).
  const directoryServer = new MCPServer({
    name: 'Postra',
    version: '1.0.0',
    tools: directoryToolSet,
    instructions: directoryInstructions(),
  });
  // The name of a refused call comes from the client and labels a metric, so
  // only the names we have are taken as they are.
  const toolNames = new Set([
    ...Object.keys(serverConfig.tools),
    ...Object.keys(directoryToolSet),
  ]);

  const oauthMiddleware = createOAuthMiddleware({
    oauth: {
      // The address clients connect to, which they must find again in the
      // metadata (RFC 9728 §3.3). `new URL('/mcp-oauth', …/api)` dropped
      // the /api.
      resource: publicBackendUrl('/mcp-oauth'),
      authorizationServers: [process.env.NEXT_PUBLIC_BACKEND_URL!],
      validateToken: async (token: string) => {
        const org = await resolveAuth(token);
        if (!org) {
          return { valid: false, error: 'invalid_token', errorDescription: 'Invalid API Key or OAuth token' };
        }
        return { valid: true, subject: token };
      },
    },
    mcpPath: '/mcp-oauth',
  });

  // Domain verification for OpenAI's directory: the token their dashboard
  // gives, as plain text at this path on the connector's host (nginx.conf
  // passes the path here). The variable keeps the spelling it has upstream.
  if (process.env.OPENAI_APP_CHALLANGE) {
    app.use('/.well-known/openai-apps-challenge', (req: Request, res: Response) => {
      res.setHeader('Content-Type', 'text/plain');
      res.send(process.env.OPENAI_APP_CHALLANGE);
    });
  }

  // The directory connector is a resource of its own (RFC 9728 §3.1: its
  // metadata lives at the well-known path followed by the resource's path).
  const DIRECTORY_PATH = '/mcp-directory';
  const directoryMetadataUrl = (() => {
    const resource = new URL(publicBackendUrl(DIRECTORY_PATH));
    return `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`;
  })();

  app.use('/.well-known/oauth-protected-resource', async (req: Request, res: Response, next: () => void) => {
    if (!req.path.endsWith(DIRECTORY_PATH)) {
      next();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'max-age=3600');
    res.json({
      resource: publicBackendUrl(DIRECTORY_PATH),
      authorization_servers: [process.env.NEXT_PUBLIC_BACKEND_URL],
      bearer_methods_supported: ['header'],
    });
  });

  app.use('/.well-known/oauth-protected-resource', async (req: Request, res: Response) => {
    const url = new URL('/.well-known/oauth-protected-resource', process.env.NEXT_PUBLIC_BACKEND_URL);
    await oauthMiddleware(req, res, url);
  });

  app.use('/.well-known/oauth-authorization-server', async (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204);
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'max-age=3600');
    res.json({
      issuer: process.env.NEXT_PUBLIC_BACKEND_URL,
      authorization_endpoint: `${process.env.FRONTEND_URL}/oauth/authorize`,
      token_endpoint: `${process.env.NEXT_PUBLIC_OVERRIDE_BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL}/oauth/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      // The token endpoint reads client_id and client_secret from the body;
      // without this line RFC 8414 says clients should use HTTP Basic.
      token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
      // Claude, ChatGPT and other MCP clients register themselves here
      // (RFC 7591); "none" is a public client using PKCE.
      registration_endpoint: `${process.env.NEXT_PUBLIC_OVERRIDE_BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL}/oauth/register`,
      // Checked at /oauth/token. No scopes_supported: an
      // approved app gets the whole organisation, so naming read/write
      // scopes promised a limit nothing enforced.
      code_challenge_methods_supported: ['S256'],
    });
  });

  app.use('/mcp-oauth', async (req: Request, res: Response, next: () => void) => {
    // Skip if this is the /mcp/:id route
    if (req.path !== '/' && req.path !== '') {
      next();
      return;
    }

    const url = new URL('/mcp-oauth', process.env.NEXT_PUBLIC_BACKEND_URL);

    const result = await oauthMiddleware(req, res, url);
    if (!result.proceed) return;

    const token = result.tokenValidation?.subject;
    const auth = await resolveAuth(token!);
    if (!auth) {
      res.status(401).json({ error: 'invalid_token', error_description: 'Could not resolve organization' });
      return;
    }

    if (await mcpRateLimited(auth.id)) {
      res.status(429).send('Too many requests');
      return;
    }

    if (refuseNonPost(req, res)) {
      return;
    }

    if (!(await readBody(req, res))) {
      return;
    }
    if (refusedWithoutPlan(auth, req, res)) {
      return;
    }
    if (await refusedBatch(auth.id, req, res)) {
      return;
    }
    const refusal = await agentRunRefusal(auth, req.body);
    if (refusal) {
      refuseAgentRun(req, res, refusal);
      return;
    }

    fixAcceptHeader(req);
    await runWithContext({ requestId: token!, auth }, async () => {
      await server.startHTTP({
        url: url,
        httpPath: url.pathname,
        options: {
          // No sessions (upstream e11477ee0): Mastra kept each session in
          // this process's memory, for good. Any other backend process, and
          // every process after a restart, answered a client's session with
          // 404 "Session not found", and each session held ~76 KB until the
          // process died. Nothing here needs one: auth is bound per request
          // (runWithContext) and no tool talks back to the client mid-call.
          serverless: true,
          enableJsonResponse: true,
        },
        req,
        res,
      });
    });
  });

  // One handler for the servers reached with the token in the Authorization
  // header: an API key, or the token an OAuth client was given.
  const bearerRoute = (path: string, mcp: MCPServer, metadataUrl?: string) =>
  app.use(path, async (req: Request, res: Response, next: () => void) => {
    if (req.path !== '/' && req.path !== '') {
      next();
      return;
    }

    // @ts-ignore
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');

    if (req.method === 'OPTIONS') {
      res.sendStatus(200);
      return;
    }

    const token = req.headers.authorization
      ?.replace(/^Bearer\s+/i, '')
      .trim();
    if (!token) {
      // Where an OAuth client finds out how to sign in (RFC 9728 §5.1).
      if (metadataUrl) {
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}"`);
      }
      res.status(401).send('Missing Authorization header');
      return;
    }

    // @ts-ignore
    req.auth = await resolveAuth(token);
    // @ts-ignore
    if (!req.auth) {
      res.status(401).send('Invalid API Key or OAuth token');
      return;
    }

    // @ts-ignore
    if (await mcpRateLimited(req.auth.id)) {
      res.status(429).send('Too many requests');
      return;
    }

    if (refuseNonPost(req, res)) {
      return;
    }

    if (!(await readBody(req, res))) {
      return;
    }
    // @ts-ignore
    if (refusedWithoutPlan(req.auth, req, res)) {
      return;
    }
    // @ts-ignore
    if (await refusedBatch(req.auth.id, req, res)) {
      return;
    }
    // @ts-ignore
    const refusal = await agentRunRefusal(req.auth, req.body);
    if (refusal) {
      refuseAgentRun(req, res, refusal);
      return;
    }

    const url = new URL(path, process.env.NEXT_PUBLIC_BACKEND_URL);

    fixAcceptHeader(req);
    // @ts-ignore
    await runWithContext({ requestId: token, auth: req.auth }, async () => {
      await mcp.startHTTP({
        url,
        httpPath: url.pathname,
        options: {
          // No sessions (upstream e11477ee0): Mastra kept each session in
          // this process's memory, for good. Any other backend process, and
          // every process after a restart, answered a client's session with
          // 404 "Session not found", and each session held ~76 KB until the
          // process died. Nothing here needs one: auth is bound per request
          // (runWithContext) and no tool talks back to the client mid-call.
          serverless: true,
          enableJsonResponse: true,
        },
        req,
        res,
      });
    });
  });

  // The longer path first, so that it never depends on how Express matches
  // a prefix.
  bearerRoute(DIRECTORY_PATH, directoryServer, directoryMetadataUrl);
  bearerRoute('/mcp', server);

  // /mcp/:key, /sse/:key and /message/:key took the API key in the address:
  // it landed in the ALB and WAF logs, the assistant's logs and browser
  // history. Removed 10-08 once ChatGPT and Claude were signing
  // in through /mcp-oauth on prod; other clients send the key in the
  // Authorization header to /mcp.
};
