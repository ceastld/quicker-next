import { once } from 'node:events';

export const toolNames = Object.freeze(['searchModules', 'describeModules', 'proposeAction']);
const maxResponse = 2_000_000;
const stopReasons = new Set(['end_turn', 'tool_use', 'max_tokens', 'stop_sequence', 'refusal']);
const hiddenBlocks = new Set(['thinking', 'redacted_thinking', 'reasoning']);
const privateTag = /<(?:think(?:ing)?|reasoning|analysis)>/i;
const tokensValid = (n) => Number.isSafeInteger(n) && n >= 0;
let inFlight = 0;

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, fields) => object(value) && Object.keys(value).every((key) => fields.includes(key));
const modelId = (id) => typeof id === 'string' && /^claude-[a-z0-9][a-z0-9._-]{0,172}$/i.test(id);
const blockId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(id);
const list = (value, limit) => Array.isArray(value) && value.length > 0 && value.length <= limit;
const text = (block) => only(block, ['type', 'text']) && block.type === 'text' && typeof block.text === 'string';
const textContent = (value) => typeof value === 'string' || (list(value, 32) && value.every(text));
const toolUse = (block) => block.type === 'tool_use' && blockId(block.id)
  && toolNames.includes(block.name) && object(block.input);

// system 单独校验。普通对话只接收完整的问答历史和最后一条用户提问，不接受工具块或工具结果。
export function validTextConversation(messages) {
  return list(messages, 31) && messages.length % 2 === 1
    && messages.every((item, index) => only(item, ['role', 'content'])
      && item.role === (index % 2 ? 'assistant' : 'user') && textContent(item.content));
}

function validMessage(message) {
  if (!only(message, ['role', 'content']) || !['user', 'assistant'].includes(message.role)) return false;
  const { role, content } = message;
  if (typeof content === 'string') return true;
  return list(content, 64) && content.every((block) => {
    if (text(block)) return true;
    if (role === 'assistant') return only(block, ['type', 'id', 'name', 'input']) && toolUse(block);
    return only(block, ['type', 'tool_use_id', 'content', 'is_error']) && block.type === 'tool_result'
      && blockId(block.tool_use_id) && textContent(block.content)
      && (block.is_error === undefined || typeof block.is_error === 'boolean');
  });
}

// 只收编写助手的本地工具。排除服务端工具、MCP、文件和外部引用。
export function validSchema(value, depth = 0) {
  if (depth > 32) return false;
  if (value === null || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, item]) => key.startsWith('$')
    ? key === '$schema' && item === 'http://json-schema.org/draft-07/schema#'
    : validSchema(item, depth + 1));
}

// SDK 同轮可并行调用多个工具。下一条用户消息须逐一返回结果，顺序可以不同。
function followsToolResults(messages) {
  const pending = new Set();
  const seen = new Set();
  let completed = false;
  for (const { role, content } of messages) {
    if (role === 'assistant' && pending.size) return false;
    completed = false;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') {
          if (seen.has(block.id)) return false;
          seen.add(block.id);
          pending.add(block.id);
        } else if (block.type === 'tool_result') {
          if (!pending.delete(block.tool_use_id)) return false;
          completed = true;
        }
      }
    }
    if (role === 'user' && pending.size) return false;
  }
  return completed;
}

function validInput(body, model, validModel) {
  if (!only(body, ['model', 'max_tokens', 'system', 'messages', 'tools', 'tool_choice', 'stream'])) return false;
  const { tools, messages, tool_choice: choice, max_tokens: tokens } = body;
  if (!validModel(body.model) || body.model !== model || !Number.isInteger(tokens) || tokens <= 0 || tokens > 8192
      || (body.stream !== undefined && typeof body.stream !== 'boolean') || !textContent(body.system)) return false;
  if (tools === undefined) return choice === undefined && validTextConversation(messages);
  // 结束检索后只允许提交原有的本地提议，不新增任何服务端工具。
  if (!list(messages, 16) || messages[0]?.role !== 'user' || !messages.every(validMessage)) return false;
  const names = Array.isArray(tools) && tools.length === 1 && followsToolResults(messages) ? ['proposeAction'] : toolNames;
  return (choice === undefined || (only(choice, ['type']) && choice.type === 'auto'))
    && Array.isArray(tools) && tools.length === names.length
    && tools.every((tool) => only(tool, ['name', 'description', 'input_schema', 'eager_input_streaming'])
      // Anthropic SDK 仅在流式请求上自动添加此标志。
      && (tool.eager_input_streaming === undefined || body.stream === true && tool.eager_input_streaming === true)
      && typeof tool.description === 'string' && tool.input_schema?.type === 'object' && validSchema(tool.input_schema))
    && names.every((name) => tools.some((tool) => tool.name === name));
}

// 只输出 SDK 使用的响应字段，拒绝 HTTP 200 包装的错误。
function cleanResult(body, models, allowed, validModel) {
  if (!object(body) || body.error || body.type === 'error') return null;
  if (models) {
    if (!Array.isArray(body.data)) return null;
    return { data: body.data.filter((item) => validModel(item?.id)).slice(0, 1500).map(({ id }) => ({ id })) };
  }
  const { id, model, content, stop_reason, usage } = body;
  if (body.type !== 'message' || body.role !== 'assistant' || !blockId(id) || !validModel(model)
      || !list(content, 64) || !stopReasons.has(stop_reason) || (!allowed.size && stop_reason === 'tool_use')
      || !tokensValid(usage?.input_tokens) || !tokensValid(usage.output_tokens)) return null;
  const blocks = [];
  for (const block of content) {
    if (hiddenBlocks.has(block?.type)) continue;
    if (block?.type === 'text' && typeof block.text === 'string') blocks.push({ type: 'text', text: block.text });
    else if (object(block) && toolUse(block) && allowed.has(block.name)) {
      blocks.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
    } else return null;
  }
  if (!blocks.length || privateTag.test(blocks.map((block) => block.text).join(''))) return null;
  return {
    id, type: 'message', role: 'assistant', model, content: blocks, stop_reason, stop_sequence: null,
    usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens },
  };
}

async function readJson(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limit) throw new RangeError();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

function check(valid) {
  if (!valid) throw new Error('Invalid model response');
}

// 上游分块可能截断任意 UTF-8 字符或 CRLF。只解析 data，不复制 id、注释、重试建议和自定义字段。
async function* readEvents(stream, openai) {
  let line = '', name = '', skipLF = false;
  const data = [];
  for await (const chunk of stream.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (skipLF) {
        skipLF = false;
        if (c === '\n') { start = i + 1; continue; }
      }
      if (c !== '\r' && c !== '\n') continue;
      skipLF = c === '\r';
      line += chunk.slice(start, i);
      start = i + 1;
      if (!line) {
        if (data.length) {
          const payload = data.join('\n');
          if (openai && payload.trim() === '[DONE]') { yield null; return; }
          const event = JSON.parse(payload);
          check(object(event) && (!name || name === event.type));
          yield event;
        }
        name = '';
        data.length = 0;
      } else if (line.startsWith('event:')) {
        name = line.slice(6).trim();
        check(name !== 'error');
      }
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      line = '';
    }
    line += chunk.slice(start);
  }
}

// 部分网关接受 stream 但仍返回一条 JSON。通过同一套事件校验，保留工具调用和用量。
function* messageEvents(message) {
  const { content, usage, stop_reason } = message;
  yield { type: 'message_start', message: { ...message, content: [], stop_reason: null } };
  for (const [index, block] of content.entries()) {
    yield { type: 'content_block_start', index, content_block: block };
    yield { type: 'content_block_stop', index };
  }
  yield { type: 'message_delta', delta: { stop_reason }, usage };
  yield { type: 'message_stop' };
}

// 凭据可能跨多个事件，暂存末端仍可能构成凭据的前缀。
export function safeDeltaLength(text, apiKey, flush = false) {
  if (!apiKey) return text.length;
  check(!text.includes(apiKey));
  if (!flush) {
    const start = Math.max(0, text.length - apiKey.length + 1);
    for (let i = text.indexOf(apiKey[0], start); i >= 0; i = text.indexOf(apiKey[0], i + 1)) {
      if (apiKey.startsWith(text.slice(i))) return i;
    }
  }
  return text.length;
}

// 不转发上游原始事件。忽略推理块后重新编号，保证 SDK 只接收文本和本轮明确开放的本地工具。
async function forwardEvents(events, allowed, apiKey, emit, validModel) {
  let started = false, index = 0, visible = 0, block, finish;
  const ids = new Set();
  let partial = '', escaped = '', tail = '', textEnd = '';
  async function delta(value, flush = false) {
    check(typeof value === 'string');
    if (block === 'tool_use') {
      partial += value;
      // 转义可能隐藏凭据。遇到 Unicode 转义或分块末尾的反斜杠，先等完整 JSON 校验。
      if (flush) {
        const input = JSON.parse(partial || '{}');
        check(object(input) && !containsKey(JSON.stringify(input), apiKey));
        value = escaped;
        partial = escaped = '';
      } else if (escaped || /\\(?:u|\/|$)/.test(value)) {
        escaped += value;
        return;
      }
    } else {
      const joined = textEnd + value;
      check(!privateTag.test(joined) && (!apiKey || !joined.includes(apiKey)));
      textEnd = joined.slice(-Math.max(12, apiKey.length));
    }
    const buffer = tail + value;
    const cut = safeDeltaLength(buffer, apiKey, flush);
    const text = buffer.slice(0, cut);
    tail = buffer.slice(cut);
    if (!text) return;
    await emit({ type: 'content_block_delta', index: visible, delta: block === 'text'
      ? { type: 'text_delta', text } : { type: 'input_json_delta', partial_json: text } });
  }

  for await (const event of events) {
    check(!event.error);
    if (event.type === 'ping') continue;
    if (!started) {
      const message = event.message;
      check(event.type === 'message_start' && message?.type === 'message' && message.role === 'assistant'
        && blockId(message.id) && validModel(message.model) && tokensValid(message.usage?.input_tokens)
        && !message.error && message.stop_reason == null
        && (message.content == null || (Array.isArray(message.content) && !message.content.length)));
      started = true;
      await emit({ type: 'message_start', message: {
        id: message.id, type: 'message', role: 'assistant', model: message.model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: message.usage.input_tokens, output_tokens: 0 },
      } });
    } else if (finish) {
      // 看到完整结束标记后才发出结束原因，截断不能被当成成功。
      check(event.type === 'message_stop');
      await emit(finish);
      await emit({ type: 'message_stop' });
      return;
    } else if (event.type === 'content_block_start') {
      const part = event.content_block;
      check(!block && event.index === index && index < 64 && object(part));
      block = part.type;
      if (hiddenBlocks.has(block)) continue;
      const text = block === 'text';
      check(text ? typeof part.text === 'string' : toolUse(part) && allowed.has(part.name) && !ids.has(part.id));
      if (!text) ids.add(part.id);
      await emit({ type: 'content_block_start', index: visible, content_block: text
        ? { type: 'text', text: '' } : { type: 'tool_use', id: part.id, name: part.name, input: {} } });
      if (text) await delta(part.text);
      else if (Object.keys(part.input).length) await delta(JSON.stringify(part.input));
    } else if (event.type === 'content_block_delta') {
      const part = event.delta;
      check(block && event.index === index && object(part));
      if (block === 'text' && part.type === 'text_delta') await delta(part.text);
      else if (block === 'tool_use' && part.type === 'input_json_delta') await delta(part.partial_json);
      else check(block !== 'text' && block !== 'tool_use'
        && ['thinking_delta', 'signature_delta', 'reasoning_delta'].includes(part.type));
    } else if (event.type === 'content_block_stop') {
      check(block && event.index === index);
      if (block === 'text' || block === 'tool_use') {
        await delta('', true);
        await emit({ type: 'content_block_stop', index: visible++ });
      }
      block = null;
      index++;
    } else if (event.type === 'message_delta') {
      const reason = event.delta?.stop_reason;
      check(!block && visible && stopReasons.has(reason) && tokensValid(event.usage?.output_tokens));
      check((reason === 'tool_use') === Boolean(ids.size));
      finish = { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null },
        usage: { output_tokens: event.usage.output_tokens } };
    } else check(false);
  }
  check(false);
}

function send(response, status, json) {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(json);
}

function containsKey(json, key) {
  return key && json.includes(JSON.stringify(key).slice(1, -1));
}

// 自定义服务也允许短密钥。仅检查上游提供的内容，避免匹配 data、assistant 等固定字段。
function responseContainsKey(payload, json, key) {
  if (!containsKey(json, key)) return false;
  if (!key || key.length >= 12) return true;
  function reflected(item) {
    if (!item || typeof item !== 'object') return false;
    return Object.entries(item).some(([field, value]) => {
      if (field === 'input') return containsKey(JSON.stringify(value), key);
      if (typeof value === 'string') {
        return ['id', 'model', 'content', 'text', 'partial_json', 'arguments'].includes(field) && value.includes(key);
      }
      return reflected(value);
    });
  }
  return reflected(payload);
}

function errorBody(status, custom) {
  const type = { 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error',
    413: 'request_too_large', 429: 'rate_limit_error' }[status] ?? (status >= 500 ? 'api_error' : 'invalid_request_error');
  return JSON.stringify({ type: 'error', error: { type, message: custom ? '模型请求失败。' : 'PingStream 请求失败。' } });
}

export async function relayPingStream(request, response, path, origin, credentials, fetcher = fetch) {
  return relayModel(request, response, path, origin, credentials, fetcher);
}

// 两类账号模型共用请求边界和响应过滤。固定服务入口不接收客户端指定的协议和地址。
export async function relayModel(request, response, path, origin, credentials, fetcher, custom) {
  const fail = (response, status) => send(response, status, errorBody(status, custom));
  const prefix = custom ? '/api/agent/custom/' : '/api/agent/pingstream/';
  const preview = path === prefix + 'preview-models' && credentials?.preview === true;
  const models = path === prefix + 'models' || preview;
  const validModel = custom?.modelId ?? modelId;
  const { headers } = request;
  if ((!models && path !== prefix + 'messages') || request.url !== path) return fail(response, 404);
  if (request.method !== 'POST') return fail(response, 405);
  if (headers.origin !== origin || headers.host !== new URL(origin).host) return fail(response, 403);
  let apiKey = credentials?.apiKey;
  if (!preview && (typeof apiKey !== 'string' || (!custom && !/^[a-zA-Z0-9._~+/-]{1,4096}={0,2}$/.test(apiKey)))) return fail(response, 401);
  if (headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
      || headers['content-encoding']) return fail(response, 415);
  const limit = preview ? 8192 : models ? 1024 : 1024 * 1024;
  if (Number(headers['content-length']) > limit) return fail(response, 413);
  if (inFlight >= 12) return fail(response, 429);

  inFlight++;
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  response.once('close', abort);
  let streaming = false;
  try {
    let body, service, openai;
    const upload = setTimeout(() => request.destroy(), 10_000).unref();
    try {
      body = await readJson(request.iterator({ destroyOnReturn: false }), limit);
      if (custom) {
        service = custom.endpoint(preview ? body : credentials, preview);
        apiKey = service.apiKey;
        if (service.provider === 'openai') openai = custom.openai;
      } else if (preview) {
        if (!only(body, ['apiKey']) || typeof body.apiKey !== 'string' ||
          !/^[a-zA-Z0-9._~+/-]{12,4096}={0,2}$/.test(body.apiKey)) return fail(response, 400);
        apiKey = body.apiKey;
      }
      const validate = openai?.validInput ?? validInput;
      if (!preview && (models ? !only(body, []) : !validate(body, credentials.model, validModel))) return fail(response, 400);
    } catch (error) {
      request.resume();
      return fail(response, error instanceof RangeError ? 413 : 400);
    } finally {
      clearTimeout(upload);
    }

    // 重新构造上游地址、请求和头，绝不复制 Cookie、会话、额外鉴权头或重定向。
    const timeout = AbortSignal.timeout(models ? 15_000 : 120_000);
    const signal = AbortSignal.any([disconnect.signal, timeout]);
    const requestedStream = !models && body.stream === true;
    const allowed = new Set(body.tools?.map((tool) => openai ? tool.function.name : tool.name));
    const base = service?.baseURL ?? 'https://api.pingstream.online/v1';
    const url = base + (models ? '/models' : openai ? '/chat/completions' : '/messages');
    const upstream = await fetcher(url, {
      method: models ? 'GET' : 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal,
      headers: {
        ...(!openai && { 'anthropic-version': '2023-06-01' }),
        ...(apiKey && (custom && !openai ? { 'x-api-key': apiKey } : { Authorization: 'Bearer ' + apiKey })),
        ...(models ? {} : { 'Content-Type': 'application/json' }),
        ...(requestedStream && { Accept: 'text/event-stream' }),
      },
      ...(models ? {} : { body: JSON.stringify(openai ? openai.requestBody(base, body) : body) }),
    });
    const contentType = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const isEvents = requestedStream && contentType === 'text/event-stream';
    if (upstream.status !== 200 || upstream.redirected || !upstream.body
        || (!isEvents && contentType !== 'application/json')
        || Number(upstream.headers.get('content-length')) > maxResponse) {
      upstream.body?.cancel().catch(() => {});
      const status = upstream.status;
      return fail(response, status >= 400 && status < 600 ? status : 502);
    }
    let bytes = 0;
    const stream = upstream.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        check(bytes <= maxResponse);
        controller.enqueue(chunk);
      },
    }), { signal });
    let events;
    if (isEvents) events = readEvents(stream, openai);
    else {
      const raw = await readJson(stream, maxResponse);
      const result = openai && !models ? openai.cleanResult(raw, allowed, apiKey) : cleanResult(raw, models, allowed, validModel);
      const json = JSON.stringify(result);
      if (!result || responseContainsKey(result, json, apiKey)) return fail(response, 502);
      if (!requestedStream) return send(response, 200, json);
      events = (openai?.messageEvents ?? messageEvents)(result);
    }
    const forward = openai?.forwardEvents ?? forwardEvents;
    await forward(events, allowed, apiKey, async (event) => {
      signal.throwIfAborted();
      const json = event === null ? '[DONE]' : JSON.stringify(event);
      check(!responseContainsKey(event, json, apiKey));
      if (!streaming) {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
        });
        streaming = true;
      }
      const label = openai ? '' : 'event: ' + event.type + '\n';
      if (response.write(label + 'data: ' + json + '\n\n') === false) {
        await once(response, 'drain', { signal });
      }
    }, validModel);
    response.end();
  } catch (error) {
    if (!response.destroyed && !disconnect.signal.aborted) {
      const status = error?.name === 'TimeoutError' ? 504 : 502;
      if (streaming) response.end('event: error\ndata: ' + errorBody(status, custom) + '\n\n');
      else fail(response, status);
    }
  } finally {
    response.off('close', abort);
    inFlight--;
  }
}
