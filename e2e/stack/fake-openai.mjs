// A stand-in OpenAI for the stack tests: stack.env points OPENAI_BASE_URL
// here, and the official SDK reads it, so the app's AI code runs unchanged
// and costs nothing.
//
//   POST /v1/chat/completions   answers with JSON that fits the request's
//                               json_schema (structured outputs), or plain
//                               text; usage as OpenAI reports it (streams
//                               only with stream_options.include_usage)
//                               Parameters are refused as OpenAI refuses
//                               them (see refusedParam)
//   GET  /__requests            every request received so far
//   GET  /__seen?text=t         how many /v1 requests carried t in their
//                               body — a spec counts its own calls by a
//                               unique marker while others run in parallel
//   POST /v1/responses          the Responses API the agent's model uses
//                               (@ai-sdk/openai): plain text, usage, also as
//                               a stream of response.* events
//   POST /v1/images/generations a 1x1 PNG as b64_json, like gpt-image; a
//                               prompt containing "stack-refuse" is refused
//                               the way the safety filter refuses
//                               the composer chat (schema "composeChat")
//                               answers by what the conversation contains:
//                               "stack-chat-thread" a two-part thread,
//                               "stack-chat-variants" two variants,
//                               "stack-chat-question" a reply and no post,
//                               "stack-chat-markup" a post full of HTML
//   POST /__fail                the next completion answers 500
//   POST /__outage {"match": t, "on": bool}
//                               every /v1 call whose body contains t answers
//                               500 while on; each spec uses its own t, so
//                               specs running in parallel are unaffected
//
// It also stands in for kie.ai (stack.env: KIEAI_API_URL), the Veo video
// API, on the same port:
//   POST /api/v1/jobs/createTask  a task id; a prompt with "stack-kie-fail"
//                                 ends in state "fail", one with
//                                 "stack-kie-slow" reports "generating" on
//                                 its first poll, one with "stack-kie-blip"
//                                 answers its first poll with 429 (an
//                                 answer that did not arrive, not a failed
//                                 clip)
//   GET  /api/v1/jobs/recordInfo  the task's state; a finished clip is a
//                                 tiny MP4 as a data: URL (the app's
//                                 uploader refuses local http URLs), in the
//                                 shape kie.ai really sends for veo-3-1
//                                 model recraft/remove-background (Studio's
//                                 Remove background) finishes with a PNG
//                                 data: URL under the documented
//                                 resultJson.resultUrls
import { createServer } from 'node:http';

// Measured on the API on 2026-12-12. From GPT-5 a model reasons unless told
// not to, and then takes no temperature and thinks inside the answer's token
// limit; the models before it do not know reasoning_effort.
const refusedParam = (body) => {
  const reasons = /^gpt-([5-9]|[1-9]\d)/.test(body.model ?? '');
  if (!reasons) {
    return body.reasoning_effort === undefined
      ? null
      : 'Unrecognized request argument supplied: reasoning_effort';
  }
  if (body.max_tokens !== undefined) {
    return "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.";
  }
  const thinks = body.reasoning_effort !== 'none';
  return thinks && body.temperature !== undefined && body.temperature !== 1
    ? `Unsupported value: 'temperature' does not support ${body.temperature} with this model. Only the default (1) value is supported.`
    : null;
};

const PORT = Number(process.env.FAKE_OPENAI_PORT || 58090);
export const TEXT = 'Stack AI answer.';
export const CHAT_MARKUP = '<script>window.__chatXss=1</script> Tom & Co <b>bold</b>';
const CHAT_ANSWERS = [
  ['stack-chat-thread', { voice: '', angle: '', reply: 'A thread in two parts.', posts: ['Thread part one.', 'Thread part two.'], thread: true }],
  ['stack-chat-variants', { voice: '', angle: '', reply: 'Two options.', posts: ['Variant A text.', 'Variant B text.'], thread: false }],
  ['stack-chat-question', { voice: '', angle: '', reply: 'Which channel is it for?', posts: null, thread: false }],
  ['stack-chat-markup', { voice: '', angle: '', reply: 'Here it is.', posts: [CHAT_MARKUP], thread: false }],
];
const requests = [];
// Raw /v1 bodies, for /__seen.
const bodies = [];
let failNext = false;
const outages = new Set();

// The smallest value that satisfies a JSON schema — enough for the app to
// parse a structured output the way it parses OpenAI's.
const instanceOf = (schema, defs = schema?.$defs ?? schema?.definitions ?? {}) => {
  if (!schema) return null;
  if (schema.$ref) return instanceOf(defs[schema.$ref.split('/').pop()], defs);
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  if (schema.anyOf) return instanceOf(schema.anyOf.find((s) => s.type !== 'null') ?? schema.anyOf[0], defs);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  switch (type) {
    case 'object': {
      const out = {};
      for (const [key, value] of Object.entries(schema.properties ?? {})) {
        out[key] = instanceOf(value, defs);
      }
      return out;
    }
    case 'array':
      return [instanceOf(schema.items, defs)];
    case 'string':
      return TEXT;
    case 'number':
    case 'integer':
      return 1;
    case 'boolean':
      return true;
    default:
      return null;
  }
};

// A valid 1x1 PNG, so the upload path (type sniffing, sharp) runs for real.
const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// The smallest header that sniffs as video/mp4.
const MP4 = 'data:video/mp4;base64,AAAAGGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAAhmcmVl';
const kieTasks = new Map();

const json = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};

createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString();
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true });
    if (req.method === 'GET' && req.url === '/__requests') return json(res, 200, requests);
    if (req.method === 'POST' && req.url === '/__fail') {
      failNext = true;
      return json(res, 200, { failNext });
    }
    if (req.method === 'POST' && req.url === '/__outage') {
      if (body.on) outages.add(body.match);
      else outages.delete(body.match);
      return json(res, 200, { outages: [...outages] });
    }
    if (req.method === 'GET' && req.url?.startsWith('/__seen?')) {
      const text = new URL(req.url, 'http://fake').searchParams.get('text') || '';
      return json(res, 200, { count: text ? bodies.filter((b) => b.includes(text)).length : 0 });
    }
    if (req.url?.startsWith('/v1/')) bodies.push(raw);
    if (req.url?.startsWith('/v1/') && [...outages].some((t) => raw.includes(t))) {
      requests.push({ path: req.url, model: body.model, outage: true });
      return json(res, 500, { error: { message: 'The server had an error', type: 'server_error' } });
    }

    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      requests.push({
        path: req.url,
        model: body.model,
        stream: !!body.stream,
        includeUsage: !!body.stream_options?.include_usage,
      });
      if (failNext) {
        failNext = false;
        return json(res, 500, { error: { message: 'The server had an error', type: 'server_error' } });
      }
      const refused = refusedParam(body);
      if (refused) {
        return json(res, 400, { error: { message: refused, type: 'invalid_request_error' } });
      }
      const schema = body.response_format?.json_schema?.schema;
      const chat =
        body.response_format?.json_schema?.name === 'composeChat' &&
        // the last thing the user said decides, not the history
        CHAT_ANSWERS.find(([marker]) => String(body.messages?.at(-1)?.content ?? '').includes(marker))?.[1];
      const content = chat ? JSON.stringify(chat) : schema ? JSON.stringify(instanceOf(schema)) : TEXT;
      const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };

      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = (delta, finish = null, extra = {}) =>
          `data: ${JSON.stringify({
            id: 'chatcmpl-stack',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
            ...extra,
          })}\n\n`;
        // In pieces, as OpenAI sends it, so code that shows text while it
        // arrives has something to show.
        res.write(chunk({ role: 'assistant', content: '' }));
        for (let i = 0; i < content.length; i += 12) {
          res.write(chunk({ content: content.slice(i, i + 12) }));
        }
        res.write(chunk({}, 'stop'));
        // Like OpenAI: a stream reports usage only when asked to, in a last
        // chunk with no choices. Code that forgets to ask meters nothing.
        if (body.stream_options?.include_usage) {
          res.write(chunk({}, null, { choices: [], usage }));
        }
        res.end('data: [DONE]\n\n');
        return;
      }

      return json(res, 200, {
        id: 'chatcmpl-stack',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content, refusal: null },
            finish_reason: 'stop',
          },
        ],
        usage,
      });
    }

    if (req.method === 'POST' && req.url === '/v1/responses') {
      requests.push({ path: req.url, model: body.model, stream: !!body.stream });
      const created = Math.floor(Date.now() / 1000);
      const usage = {
        input_tokens: 11,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 7,
        output_tokens_details: { reasoning_tokens: 0 },
      };
      const message = { type: 'message', role: 'assistant', id: 'msg_stack' };

      // The assistant's "prepare a post" path: a user turn with
      // `stack-manual-posting <channel id>` gets a call to the browser's
      // manualPosting tool for that channel, once (after the tool's answer,
      // the last input item is the tool output and the reply is plain text).
      const input = Array.isArray(body.input) ? body.input : [];
      const last = input[input.length - 1];
      const lastText = JSON.stringify(last?.content ?? '');
      const manual = /stack-manual-posting ([A-Za-z0-9_-]+)/.exec(lastText);
      const offersTool = (body.tools || []).some((t) => t.name === 'manualPosting');
      // `stack-picture <address>` puts a library file in that post, under an
      // id the model made up.
      const picture = /stack-picture ([^\s"\\]+)/.exec(lastText);
      if (body.stream && manual && offersTool && last?.role === 'user') {
        const args = JSON.stringify({
          list: [
            {
              integrationId: manual[1],
              date: '2031-01-06T10:00:00.000Z',
              settings: {},
              posts: [
                {
                  content: 'Stack post from the assistant',
                  attachments: picture ? [{ id: 'iTByqfiS3g', path: picture[1] }] : [],
                },
              ],
            },
          ],
        });
        const call = { type: 'function_call', id: 'fc_stack', call_id: 'call_stack_manual', name: 'manualPosting' };
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const event = (data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
        event({ type: 'response.created', response: { id: 'resp_stack_tool', created_at: created, model: body.model } });
        event({ type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } });
        event({ type: 'response.function_call_arguments.delta', item_id: 'fc_stack', output_index: 0, delta: args });
        event({ type: 'response.function_call_arguments.done', item_id: 'fc_stack', output_index: 0, arguments: args });
        event({ type: 'response.output_item.done', output_index: 0, item: { ...call, arguments: args, status: 'completed' } });
        event({ type: 'response.completed', response: { usage } });
        res.end();
        return;
      }

      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const event = (data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
        event({ type: 'response.created', response: { id: 'resp_stack', created_at: created, model: body.model } });
        event({ type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } });
        event({ type: 'response.output_text.delta', item_id: 'msg_stack', delta: TEXT });
        event({
          type: 'response.output_item.done',
          output_index: 0,
          item: { ...message, content: [{ type: 'output_text', text: TEXT, annotations: [] }] },
        });
        event({ type: 'response.completed', response: { usage } });
        res.end();
        return;
      }
      return json(res, 200, {
        id: 'resp_stack',
        created_at: created,
        model: body.model,
        output: [{ ...message, content: [{ type: 'output_text', text: TEXT, annotations: [] }] }],
        usage,
      });
    }

    if (req.method === 'POST' && req.url === '/v1/images/generations') {
      requests.push({ path: req.url, model: body.model, size: body.size, moderation: body.moderation });
      if (String(body.prompt || '').includes('stack-refuse')) {
        return json(res, 400, {
          error: {
            message: 'Your request was rejected as a result of our safety system.',
            type: 'image_generation_user_error',
            code: 'moderation_blocked',
          },
        });
      }
      return json(res, 200, {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: PNG_1x1 }],
        usage: { input_tokens: 9, output_tokens: 1056, total_tokens: 1065 },
      });
    }

    if (req.method === 'POST' && req.url === '/api/v1/jobs/createTask') {
      requests.push({ path: req.url, model: body.model, input: body.input });
      if (req.headers.authorization !== `Bearer ${process.env.KIEAI_API_KEY || 'stack-fake-kie'}`) {
        return json(res, 200, { code: 401, msg: 'You do not have access permissions' });
      }
      const taskId = `stack-kie-${kieTasks.size + 1}-${Date.now()}`;
      const prompt = String(body.input?.prompt || '');
      kieTasks.set(taskId, {
        fail: prompt.includes('stack-kie-fail'),
        pending: prompt.includes('stack-kie-slow') ? 1 : 0,
        blip: prompt.includes('stack-kie-blip') ? 1 : 0,
        cutout: body.model === 'recraft/remove-background',
      });
      return json(res, 200, { code: 200, msg: 'success', data: { taskId } });
    }

    if (req.method === 'GET' && req.url?.startsWith('/api/v1/jobs/recordInfo?')) {
      const taskId = new URL(req.url, 'http://fake').searchParams.get('taskId');
      const task = kieTasks.get(taskId);
      if (!task) return json(res, 200, { code: 422, msg: 'recordInfo is null' });
      if (task.blip > 0) {
        task.blip--;
        return json(res, 200, { code: 429, msg: 'Too many requests' });
      }
      if (task.pending > 0) {
        task.pending--;
        return json(res, 200, { code: 200, data: { taskId, state: 'generating' } });
      }
      if (task.fail) {
        return json(res, 200, {
          code: 200,
          data: { taskId, state: 'fail', resultJson: '', failCode: '400', failMsg: 'stack: refused' },
        });
      }
      if (task.cutout) {
        return json(res, 200, {
          code: 200,
          data: {
            taskId,
            state: 'success',
            resultJson: JSON.stringify({ resultUrls: [`data:image/png;base64,${PNG_1x1}`] }),
          },
        });
      }
      return json(res, 200, {
        code: 200,
        // The shape kie.ai really answers for veo-3-1 (prod 2026-10-08): the
        // URLs sit under data, as result_urls (1080p) and origin_urls (720p),
        // not as the documented top-level resultUrls.
        data: {
          taskId,
          state: 'success',
          resultJson: JSON.stringify({ code: 200, data: { origin_urls: [MP4], result_urls: [MP4], resolution: '1080p' } }),
        },
      });
    }

    json(res, 404, { error: { message: `fake openai: no route ${req.method} ${req.url}` } });
  });
}).listen(PORT, () => console.log(`fake openai on ${PORT}`));
