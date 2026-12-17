import { normalizeEndpoint } from './model-endpoint.mjs';
import { modelFetch } from './model-transport.mjs';
import { relayModel, safeDeltaLength, toolNames, validSchema, validTextConversation } from './pingstream.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, fields) => object(value) && Object.keys(value).every((key) => fields.includes(key));
const modelId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 180
  && value === value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const callId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,180}$/.test(id);
const validCount = (n) => Number.isSafeInteger(n) && n >= 0;

function check(ok) {
  if (!ok) throw new Error('Invalid model data');
}

function endpoint(input, preview) {
  // 预览只用本次请求的密钥，绝不能把账号中已有的密钥发送到新地址。
  if (preview) check(only(input, ['provider', 'baseURL', 'apiKey']));
  else check(['openai', 'anthropic'].includes(input.provider) && modelId(input.model));
  const { apiKey = '' } = input;
  check(typeof input.baseURL === 'string' && typeof apiKey === 'string' && /^[!-~]{0,4096}$/.test(apiKey));
  const result = normalizeEndpoint(input);
  check(result.provider !== 'pingstream');
  return { ...result, apiKey };
}

// 只接受普通对话或编写助手使用的 Chat Completions 子集，模型必须和本次账号配置一致。
function validInput(body, model) {
  if (!only(body, ['model', 'messages', 'tools', 'tool_choice', 'stream', 'max_tokens'])
    || body.model !== model || (body.stream !== undefined && typeof body.stream !== 'boolean')
    || (body.max_tokens !== undefined && (!validCount(body.max_tokens) || !body.max_tokens || body.max_tokens > 8192))
    || (body.tool_choice !== undefined && body.tool_choice !== 'auto')) return false;
  const { messages, tools } = body;
  if (!Array.isArray(messages) || messages.length > 32 || messages[0]?.role !== 'system'
    || messages[1]?.role !== 'user') return false;
  if (tools === undefined) return body.tool_choice === undefined && only(messages[0], ['role', 'content'])
    && typeof messages[0].content === 'string' && validTextConversation(messages.slice(1));
  if (!Array.isArray(tools)) return false;
  const pending = new Set(), seen = new Set();
  for (const [index, item] of messages.entries()) {
    if (pending.size) {
      if (!only(item, ['role', 'content', 'tool_call_id']) || item.role !== 'tool'
        || typeof item.content !== 'string' || !pending.delete(item.tool_call_id)) return false;
    } else if (index < 2) {
      if (!only(item, ['role', 'content']) || typeof item.content !== 'string') return false;
    } else {
      if (!only(item, ['role', 'content', 'tool_calls']) || item.role !== 'assistant'
        || (item.content != null && typeof item.content !== 'string')
        || !Array.isArray(item.tool_calls) || !item.tool_calls.length || item.tool_calls.length > 18) return false;
      for (const call of item.tool_calls) {
        if (!only(call, ['id', 'type', 'function']) || !callId(call.id) || seen.has(call.id)
          || call.type !== 'function' || !only(call.function, ['name', 'arguments'])
          || !toolNames.includes(call.function.name) || typeof call.function.arguments !== 'string'
          || !object(JSON.parse(call.function.arguments))) return false;
        pending.add(call.id);
        seen.add(call.id);
      }
    }
  }
  const names = seen.size && tools.length === 1 ? ['proposeAction'] : toolNames;
  return !pending.size && tools.length === names.length
    && tools.every((tool) => only(tool, ['type', 'function']) && tool.type === 'function'
      && only(tool.function, ['name', 'description', 'parameters']) && typeof tool.function.description === 'string'
      && tool.function.parameters?.type === 'object' && validSchema(tool.function.parameters))
    && names.every((name) => tools.some((tool) => tool.function.name === name));
}

function cleanCalls(calls, allowed, apiKey) {
  if (calls == null) return [];
  check(Array.isArray(calls) && calls.length <= 18);
  const ids = new Set();
  return calls.map((call) => {
    check(callId(call.id) && !ids.has(call.id) && call.type === 'function'
      && allowed.has(call.function?.name) && typeof call.function.arguments === 'string');
    ids.add(call.id);
    const input = JSON.parse(call.function.arguments);
    const args = JSON.stringify(input);
    check(object(input) && (!apiKey || !args.includes(JSON.stringify(apiKey).slice(1, -1))));
    return { id: call.id, type: 'function', function: { name: call.function.name, arguments: args } };
  });
}

function cleanResult(raw, allowed, apiKey) {
  check(!raw.error && raw.choices?.length === 1);
  const { message, finish_reason } = raw.choices[0];
  check(message?.role === 'assistant' && (message.content == null || typeof message.content === 'string'));
  const calls = cleanCalls(message.tool_calls, allowed, apiKey);
  check(calls.length ? finish_reason === 'tool_calls' : message.content && ['stop', 'length'].includes(finish_reason));
  const result = { role: 'assistant', content: message.content ?? null, ...(calls.length && { tool_calls: calls }) };
  return { object: 'chat.completion', choices: [{ index: 0, message: result, finish_reason }] };
}

// 少数网关忽略 stream 参数，按原请求转换一次，不重放。
function* messageEvents(result) {
  const { message, finish_reason } = result.choices[0];
  const tool_calls = message.tool_calls?.map((call, index) => ({ index, ...call }));
  yield { choices: [{ delta: { ...message, tool_calls }, finish_reason }] };
  yield null;
}

async function forwardEvents(events, allowed, apiKey, emit) {
  let pending = '', finish, hasText = false;
  const calls = [];
  const send = (delta, reason = null) => emit({ object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: reason }] });
  for await (const event of events) {
    if (event === null) {
      // 收齐终止标志和全部参数后才把工具交给 SDK，截断或非法工具不会被执行。
      const tools = cleanCalls(calls, allowed, apiKey);
      check(tools.length ? finish === 'tool_calls' : hasText && ['stop', 'length'].includes(finish));
      const tool_calls = tools.map((call, index) => ({ index, ...call }));
      await send({ ...(pending && { content: pending }), ...(tools.length && { tool_calls }) }, finish);
      await emit(null);
      return;
    }
    check(!event.error && Array.isArray(event.choices));
    if (!event.choices.length && event.usage) continue;
    check(!finish && event.choices.length === 1);
    const { index, delta, finish_reason } = event.choices[0];
    check((index == null || index === 0) && object(delta) && (delta.role == null || delta.role === 'assistant'));
    if (delta.content != null) {
      check(typeof delta.content === 'string');
      hasText ||= Boolean(delta.content);
      pending += delta.content;
      const cut = safeDeltaLength(pending, apiKey);
      if (cut) await send({ content: pending.slice(0, cut) });
      pending = pending.slice(cut);
    }
    if (delta.tool_calls != null) {
      check(Array.isArray(delta.tool_calls));
      for (const part of delta.tool_calls) {
        check(validCount(part.index) && part.index <= calls.length && part.index < 18);
        const call = calls[part.index] ??= { id: part.id, type: part.type, function: { name: '', arguments: '' } };
        check((part.id == null || part.id === call.id) && (part.type == null || part.type === 'function'));
        for (const key of ['name', 'arguments']) {
          const value = part.function?.[key] ?? '';
          check(typeof value === 'string');
          call.function[key] += value;
        }
      }
    }
    if (finish_reason != null) finish = finish_reason;
  }
  check(false);
}

function requestBody(base, body) {
  // DeepSeek 默认开启思考，工具续轮要求回传 reasoning_content。转发层不保留该字段，
  // 工具各轮和只有 16 tokens 的意图分类使用非思考模式，普通对话保留服务默认值。
  if ((base === 'https://api.deepseek.com' || base === 'https://api.deepseek.com/v1')
      && (body.tools || body.max_tokens === 16)) return { ...body, thinking: { type: 'disabled' } };
  return body;
}

const custom = { modelId, endpoint, openai: { validInput, requestBody, cleanResult, messageEvents, forwardEvents } };

export async function relayCustomModel(request, response, path, origin, credentials, fetcher = modelFetch) {
  return relayModel(request, response, path, origin, credentials, fetcher, custom);
}
