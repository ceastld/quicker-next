const modelsPath = '/api/agent/pingstream/models';
const messagesPath = '/api/agent/pingstream/messages';
const toolNames = ['searchModules', 'describeModules', 'proposeAction'];
const maxResponse = 2_000_000;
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
function validSchema(value, depth = 0) {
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

function validInput(body, model) {
  if (!only(body, ['model', 'max_tokens', 'system', 'messages', 'tools', 'tool_choice', 'stream'])) return false;
  const { tools, messages, tool_choice: choice, max_tokens: tokens } = body;
  // 结束检索后只允许提交原有的本地提议，不新增任何服务端工具。
  if (!list(messages, 16) || messages[0]?.role !== 'user' || !messages.every(validMessage)) return false;
  const names = Array.isArray(tools) && tools.length === 1 && followsToolResults(messages) ? ['proposeAction'] : toolNames;
  return modelId(body.model) && body.model === model && Number.isInteger(tokens) && tokens > 0 && tokens <= 8192
    && (body.stream === undefined || body.stream === false) && textContent(body.system)
    && (choice === undefined || (only(choice, ['type']) && choice.type === 'auto'))
    && Array.isArray(tools) && tools.length === names.length
    && tools.every((tool) => only(tool, ['name', 'description', 'input_schema'])
      && typeof tool.description === 'string' && tool.input_schema?.type === 'object' && validSchema(tool.input_schema))
    && names.every((name) => tools.some((tool) => tool.name === name));
}

// 只输出 SDK 使用的响应字段，拒绝 HTTP 200 包装的错误。
function cleanResult(body, models) {
  if (!object(body) || body.error || body.type === 'error') return null;
  if (models) {
    if (!Array.isArray(body.data)) return null;
    return { data: body.data.filter((item) => modelId(item?.id)).slice(0, 1500).map(({ id }) => ({ id })) };
  }
  const { id, model, content, stop_reason, usage } = body;
  if (body.type !== 'message' || body.role !== 'assistant' || !blockId(id) || !modelId(model)
      || !list(content, 64) || !['end_turn', 'tool_use', 'max_tokens', 'stop_sequence', 'refusal'].includes(stop_reason)
      || !Number.isSafeInteger(usage?.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) return null;
  const blocks = [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') blocks.push({ type: 'text', text: block.text });
    else if (object(block) && toolUse(block)) {
      blocks.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
    } else return null;
  }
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

function send(response, status, json) {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(json);
}

function fail(response, status) {
  const type = { 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error',
    413: 'request_too_large', 429: 'rate_limit_error' }[status] ?? (status >= 500 ? 'api_error' : 'invalid_request_error');
  send(response, status, JSON.stringify({ type: 'error', error: { type, message: 'PingStream 请求失败。' } }));
}

export async function relayPingStream(request, response, path, origin, credentials, fetcher = fetch) {
  const models = path === modelsPath;
  const { headers } = request;
  if ((!models && path !== messagesPath) || request.url !== path) return fail(response, 404);
  if (request.method !== 'POST') return fail(response, 405);
  if (headers.origin !== origin || headers.host !== new URL(origin).host) return fail(response, 403);
  const { apiKey, model, modelOrigin } = credentials ?? {};
  if (typeof apiKey !== 'string' || !/^[a-zA-Z0-9._~+/-]{1,4096}={0,2}$/.test(apiKey)) return fail(response, 401);
  const service = URL.parse(modelOrigin);
  if (service?.protocol !== 'https:' || service.origin !== modelOrigin) return fail(response, 503);
  if (headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
      || headers['content-encoding']) return fail(response, 415);
  const limit = models ? 1024 : 1024 * 1024;
  if (Number(headers['content-length']) > limit) return fail(response, 413);
  if (inFlight >= 12) return fail(response, 429);

  inFlight++;
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  response.once('close', abort);
  try {
    let body;
    const upload = setTimeout(() => request.destroy(), 10_000).unref();
    try {
      body = await readJson(request.iterator({ destroyOnReturn: false }), limit);
      if (models ? !only(body, []) : !validInput(body, model)) return fail(response, 400);
    } catch (error) {
      request.resume();
      return fail(response, error instanceof RangeError ? 413 : 400);
    } finally {
      clearTimeout(upload);
    }

    // 重新构造上游地址、请求和头，绝不复制 Cookie、会话、额外鉴权头或重定向。
    const timeout = AbortSignal.timeout(models ? 15_000 : 120_000);
    const url = modelOrigin + (models ? '/v1/models' : '/v1/messages');
    const upstream = await fetcher(url, {
      method: models ? 'GET' : 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.any([disconnect.signal, timeout]),
      headers: {
        Authorization: 'Bearer ' + apiKey, 'anthropic-version': '2023-06-01',
        ...(models ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(models ? {} : { body: JSON.stringify(body) }),
    });
    if (upstream.status !== 200 || upstream.redirected
        || upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
        || Number(upstream.headers.get('content-length')) > maxResponse) {
      upstream.body?.cancel().catch(() => {});
      const status = upstream.status;
      return fail(response, status >= 400 && status < 600 ? status : 502);
    }
    const result = cleanResult(await readJson(upstream.body, maxResponse), models);
    const json = JSON.stringify(result);
    if (!result || json.includes(apiKey)) return fail(response, 502);
    send(response, 200, json);
  } catch (error) {
    fail(response, error?.name === 'TimeoutError' ? 504 : 502);
  } finally {
    response.off('close', abort);
    inFlight--;
  }
}
