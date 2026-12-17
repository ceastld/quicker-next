// 直连 OpenAI 兼容服务时按块限制响应大小，不能等整个 SSE 响应结束才交给 SDK。
export async function boundedResponse(response, stream) {
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > 2_000_000) throw new Error('oversize');
      controller.enqueue(chunk);
    },
  }));
  const result = new Response(body, { status: response.status, headers: response.headers });
  if (!stream || !result.ok || !/application\/json/i.test(response.headers.get('content-type') ?? '')) return result;
  // 部分服务忽略 stream，仍返回普通 JSON。只转换这次响应，不重发请求。
  const json = await result.json();
  const choice = json?.choices?.[0];
  const message = choice?.message;
  if (!message || json.error) throw new Error('invalid completion');
  const calls = message.tool_calls?.map((item, index) => ({ index, type: item.type, id: item.id, function: item.function }));
  const frame = { id: json.id, model: json.model, created: json.created, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: message.content, tool_calls: calls },
      finish_reason: choice.finish_reason || (calls?.length ? 'tool_calls' : 'stop') }], usage: json.usage };
  return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
}

const visibleTools = new Set(['searchModules', 'describeModules', 'proposeAction']);

const tags = ['think', 'thinking', 'analysis', 'reasoning'].flatMap((name) => ['<' + name + '>', '</' + name + '>']);
const tagLength = Math.max(...tags.map((tag) => tag.length));

// 只跳过合法 JSON 本体，围栏后可能还有需要隐藏的文字。
function jsonPrefix(source) {
  const fence = source.match(/^\s*\x60{3}(?:json)?\s*(\{[\s\S]*\})\s*\x60{3}/i);
  const raw = fence?.[1] ?? source.slice(0, source.lastIndexOf('}') + 1);
  try { JSON.parse(raw); } catch { return ''; }
  return fence?.[0] ?? raw;
}

// 部分模型把思考标签混进 content。只缓存尚未收齐的标签前缀，内层关闭不能提前公开外层。
export function replyFilter(preserveProposal = true) {
  const hidden = [];
  let pending = '';
  return (value, final = false) => {
    const buffer = pending + value;
    pending = '';
    let text = '';
    let cursor = 0;
    let leading = final && preserveProposal;
    while (cursor < buffer.length) {
      const index = buffer.indexOf('<', cursor);
      if (!hidden.length) {
        const part = buffer.slice(cursor, index < 0 ? buffer.length : index);
        if (leading && part.trimStart()) {
          // 方案里的脚本文本也可能含有字面标签，留给 JSON 解析器原样处理。
          leading = false;
          if (index >= 0 && /^\s*(?:\{|\x60{3}(?:json)?\s*\{)/i.test(part)) {
            const json = jsonPrefix(buffer.slice(cursor));
            if (json) {
              text += json;
              cursor += json.length;
              continue;
            }
          }
        }
        text += part;
      }
      if (index < 0) break;
      const head = buffer.slice(index, index + tagLength).toLowerCase();
      const tag = tags.find((tag) => head.startsWith(tag));
      if (tag) {
        if (tag[1] !== '/') hidden.push(tag.slice(1, -1));
        else if (hidden.at(-1) === tag.slice(2, -1)) hidden.pop();
        cursor = index + tag.length;
      } else if (!final && tags.some((tag) => tag.startsWith(head))) {
        pending = buffer.slice(index);
        break;
      } else {
        if (!hidden.length) {
          text += '<';
          leading = false;
        }
        cursor = index + 1;
      }
    }
    return text;
  };
}

// 裸 JSON 或代码围栏开头的整段等最终解析后再交给方案预览。
function publicText(push) {
  const filter = replyFilter();
  let suppressed = false, sent = 0;
  return (value) => {
    if (suppressed || sent >= 4000) return;
    let text = filter(value);
    if (!sent) {
      text = text.trimStart();
      if (/^[{\x60]/.test(text)) suppressed = true;
    }
    if (!suppressed && text) {
      const part = text.slice(0, 4000 - sent);
      sent += part.length;
      push({ type: 'text', text: part });
    }
  };
}

export function cleanReply(text) {
  return replyFilter()(text, true).trim();
}

export async function streamAction(agent, options, activity) {
  const result = await agent.stream(options);
  let consume = publicText(activity);
  let finished = false;
  const started = new Set();
  for await (const part of result.fullStream) {
    switch (part.type) {
      case 'start-step':
        consume = publicText(activity);
        started.clear();
        break;
      case 'text-delta':
        consume(part.text);
        break;
      case 'tool-input-start': case 'tool-call': {
        const id = part.id ?? part.toolCallId;
        if (visibleTools.has(part.toolName) && !started.has(id)) {
          started.add(id);
          activity({ type: 'tool', name: part.toolName });
        }
        break;
      }
      case 'abort': throw new DOMException('aborted', 'AbortError');
      case 'error': throw part.error;
      case 'finish':
        if (part.finishReason === 'error') throw new Error('stream interrupted');
        finished = true;
        break;
    }
  }
  if (!finished) throw new Error('incomplete stream');
  const finalStep = await result.finalStep;
  return { text: finalStep.text, finalStep, totalUsage: await result.usage, finishReason: await result.finishReason };
}
