import { element as el, icon } from './icons.js';
import { locale, t, localizedCatalog } from './i18n.js';
import { displayPath } from './model.js';
import { failureExplanation } from './agent-preview.js';
import { highlight } from './syntax.js';

const glyph = (name) => icon('fa:Solid_' + name, '', 'ui-icon');
const join = (names) => names.map((n) => t(n)).join(['en', 'ko'].includes(locale()) ? ', ' : '、');
const working = { searchModules: '正在搜索模块…', describeModules: '正在查阅参数…', proposeAction: '正在编写步骤…' };

// 仅创建白名单内的文本节点和元素。图片语法保留原文，任何链接都必须由用户主动打开。
function safeLink(value) {
  if (!/^https?:\/\/[^/\\]/i.test(value) || /[\s\\<>"\u0000-\u001f\u007f]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  } catch { /* 保留无效链接的原文。 */ }
}

export function inlineParts(text) {
  const parts = [];
  let start = 0;
  const tokens = /\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|!?\[([^\[\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(?:^|(?<=[\s（(]))(https?:\/\/[^\s<>"\x60]+)|<(https?:\/\/[^\s<>]+)>/gi;
  for (const match of text.matchAll(tokens)) {
    if (match[0].startsWith('!')) continue;
    let bare = match[5]?.replace(/[，。！？、；：.,!?;:）]+$/, '');
    if (bare?.endsWith(')') && !bare.includes('(')) bare = bare.slice(0, -1);
    const url = match[4] || bare || match[6];
    const href = url && safeLink(url);
    if (url && !href) continue;
    if (match.index > start) parts.push({ text: text.slice(start, match.index) });
    parts.push(href ? { tag: 'a', href, text: match[3] || url } : { tag: match[1] ? 'code' : 'strong', text: match[1] || match[2] });
    start = match.index + (bare || match[0]).length;
    if (parts.length >= 512) break;
  }
  if (start < text.length) parts.push({ text: text.slice(start) });
  return parts;
}

function inline(node, text) {
  for (const part of inlineParts(text)) {
    if (!part.tag) { node.append(part.text); continue; }
    const child = el(part.tag, '', part.text);
    if (part.tag === 'strong' && part.text.includes('\x60')) {
      child.replaceChildren();
      inline(child, part.text);
    } else if (part.href) {
      child.href = part.href;
      child.target = '_blank';
      child.rel = 'noopener noreferrer nofollow';
      child.referrerPolicy = 'no-referrer';
      child.title = part.href;
    }
    node.append(child);
  }
  return node;
}

function copyButton(key, content, bind) {
  const button = el('button', 'reply-copy');
  button.type = 'button';
  const caption = el('span');
  caption.setAttribute('aria-live', 'polite');
  let status = key, timer;
  function render() {
    caption.textContent = t(status);
    button.title = t(status);
    button.replaceChildren(glyph(status === '已复制' ? 'Check' : 'Copy'), caption);
  }
  bind(button, render);
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(content());
      status = '已复制';
    } catch { status = '复制失败'; }
    render();
    clearTimeout(timer);
    timer = setTimeout(() => { status = key; render(); }, 1800);
  };
  return button;
}

const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
const fence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/;
const item = /^( {0,8})(?:[-*+]|(\d{1,8})[.)])[ \t]+(.+)$/;
const quote = /^ {0,3}> ?/;
const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((s) => s.trim().replace(/\\\|/g, '|'));

function tableHeader(header, divider) {
  if (!divider?.includes('|') || !header.includes('|')) return;
  const columns = cells(divider);
  if (columns.length < 2 || columns.length > 24 || !columns.every((s) => /^:?-{2,}:?$/.test(s))) return;
  if (cells(header).length === columns.length) return columns;
}

// 一次只识别一层块结构。超大的碎片化结果退回纯文本，避免大量 DOM 节点卡住界面。
function* blocks(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0, count = 0;
  while (i < lines.length) {
    const first = lines[i];
    if (!first.trim()) { i++; continue; }
    if (++count > 1000) { yield { tag: 'plain', raw: lines.slice(i).join('\n') }; break; }
    const start = i++;
    const mark = first.match(fence), title = first.match(heading), list = first.match(item);
    let block;
    if (mark) {
      const language = mark[2].trim().match(/^([\w.+#-]{1,32})(?:\s|$)/)?.[1];
      while (i < lines.length) {
        const end = lines[i].match(fence);
        if (end?.[1].startsWith(mark[1]) && !end[2].trim()) break;
        i++;
      }
      block = { tag: 'pre', language, code: lines.slice(start + 1, i).join('\n'), closed: i < lines.length };
      if (block.closed) i++;
    } else if (title) {
      block = { tag: 'h' + title[1].length, text: title[2] };
    } else if (rule.test(first)) {
      block = { tag: 'hr' };
    } else if (quote.test(first)) {
      while (i < lines.length && quote.test(lines[i])) i++;
      block = { tag: 'blockquote', text: lines.slice(start, i).map((line) => line.replace(quote, '')).join('\n') };
    } else if (list) {
      const items = [list];
      while (i < lines.length) {
        const next = lines[i].match(item);
        if (!next || (next[1].length <= list[1].length && Boolean(list[2]) !== Boolean(next[2]))) break;
        if (++count > 1000) break;
        items.push(next);
        i++;
      }
      block = { tag: list[2] ? 'ol' : 'ul', items };
    } else if (tableHeader(first, lines[i])) {
      const columns = cells(lines[i++]);
      const rows = [cells(first)];
      while (i < lines.length && lines[i].includes('|') && !fence.test(lines[i])) {
        const row = cells(lines[i]);
        if (row.length !== columns.length) break;
        count += columns.length;
        if (count > 1000) break;
        rows.push(row);
        i++;
      }
      block = { tag: 'table', columns, rows };
    } else {
      while (i < lines.length && lines[i].trim() && ![heading, rule, quote, item, fence].some((re) => re.test(lines[i]))
          && !tableHeader(lines[i], lines[i + 1])) i++;
      block = { tag: 'p' };
    }
    yield { ...block, raw: lines.slice(start, i).join('\n') };
  }
}

function renderList(block) {
  const root = el(block.tag);
  const stack = [{ indent: block.items[0][1].length, list: root }];
  if (block.tag === 'ol') root.start = Number(block.items[0][2]);
  for (const [, space, number, content] of block.items) {
    while (stack.length > 1 && stack.at(-1).indent > space.length) stack.pop();
    const parent = stack.at(-1);
    if (space.length > parent.indent) {
      const list = el(number ? 'ol' : 'ul');
      if (number) list.start = Number(number);
      parent.list.lastElementChild.append(list);
      stack.push({ indent: space.length, list });
    }
    stack.at(-1).list.append(inline(el('li'), content));
  }
  return root;
}

function renderTable({ rows, columns }) {
  const wrap = el('div', 'reply-table');
  const table = el('table'), head = el('thead'), body = el('tbody');
  rows.forEach((row, index) => {
    const tr = el('tr');
    row.forEach((text, n) => {
      const cell = inline(el(index ? 'td' : 'th'), text);
      if (!index) cell.scope = 'col';
      if (columns[n].endsWith(':')) cell.style.textAlign = columns[n].startsWith(':') ? 'center' : 'right';
      tr.append(cell);
    });
    (index ? body : head).append(tr);
  });
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

const aliases = new Map([['js', 'javascript'], ['ts', 'typescript'], ['py', 'python'], ['c#', 'csharp'], ['sh', 'bash']]);
const highlighted = new Set(['javascript', 'typescript', 'json', 'python', 'csharp', 'bash', 'powershell', 'css', 'jsx', 'tsx']);

function renderCode({ code, language, closed }, bind, previous) {
  const box = previous ?? el('div', 'reply-code');
  if (!previous) {
    const bar = el('div', 'reply-code-bar'), name = el('span'), pre = el('pre'), content = el('code');
    bind(name, () => { name.textContent = language || t('纯文本'); });
    bar.append(name, copyButton('复制代码', () => content.textContent, bind));
    pre.append(content);
    box.append(bar, pre);
  }
  const content = box.lastElementChild.firstElementChild;
  const name = language?.toLowerCase();
  const format = aliases.get(name) || name;
  if (closed && code.length <= 8000 && highlighted.has(format)) highlight(content, code, format);
  else content.textContent = code;
  return box;
}

// 流式输出只替换变化的块，已经读到的段落、选区和代码块滚动位置不受末尾更新影响。
function replyWriter(node, bind) {
  let previous = [];
  return (text) => {
    const next = [];
    for (const block of blocks(text)) {
      const old = previous[next.length];
      let element;
      if (old?.raw === block.raw && old.tag === block.tag) element = old.element;
      else if (block.tag === 'pre') {
        const same = old?.tag === 'pre' && old.language === block.language;
        element = renderCode(block, bind, same ? old.element : undefined);
      } else if (block.items) element = renderList(block);
      else if (block.rows) element = renderTable(block);
      else if (block.tag === 'plain') element = el('p', '', block.raw);
      else if (block.tag === 'hr') element = el('hr');
      else element = inline(el(block.tag), block.text ?? block.raw);
      if (!old) node.append(element);
      else if (element !== old.element) old.element.replaceWith(element);
      next.push({ tag: block.tag, language: block.language, raw: block.raw, element });
    }
    for (let i = next.length; i < previous.length; i++) previous[i].element.remove();
    previous = next;
  };
}

export function writePublicText(node, text, bind = (node, render) => render()) {
  node.replaceChildren();
  replyWriter(node, bind)(text);
}

function toolRow(symbol, text, content = [], warning = false) {
  const node = el(content.length ? 'details' : 'div', 'live-action' + (warning ? ' needs-fix' : ''));
  const line = el(content.length ? 'summary' : 'div', 'live-summary');
  line.append(glyph(symbol), el('span', '', text));
  node.append(line);
  if (content.length) {
    const detail = el('div', 'live-info');
    detail.append(...content);
    node.append(detail);
  }
  return node;
}

function modules(items) {
  return items.map(({ key, name, inputs, outputs }) => {
    const line = el('div', 'live-module');
    line.append(el('strong', '', t(name || '未知')), el('code', '', key));
    if (!name) line.append(el('p', '', t('没有可用的参数说明')));
    if (inputs?.length) line.append(el('p', '', t('输入') + ' · ' + inputs.join(', ')));
    if (outputs?.length) line.append(el('p', '', t('输出') + ' · ' + outputs.join(', ')));
    return line;
  });
}

function entry(event, catalog) {
  switch (event.type) {
    case 'expert': return toolRow('Bolt', t('已加载写动作专家 · {0} 个可用模块', event.count));
    case 'hints':
      if (event.items) return toolRow('LayerGroup', t('候选模块 · {0}', join(event.items.map((m) => m.name))), modules(event.items));
      return toolRow('LayerGroup', t('匹配到 {0} 个相关模块', event.names.length), [join(event.names)]);
    case 'resubmit': return toolRow('Redo', t('只收到了说明，已请求补交完整方案'));
    case 'empty': return toolRow('ExchangeAlt', t('模型返回了空内容，已改用普通请求生成方案'));
    case 'search':
      return toolRow('Search', t('搜索「{0}」 · {1} 个结果', event.query, event.matches.length),
        [event.matches.length ? join(event.matches) : t('没有找到匹配的模块')]);
    case 'modules':
      return toolRow('BookOpen', t('查阅了 {0}', join(event.items.map((item) => item.name || item.key))), modules(event.items));
    case 'repair': {
      const issue = event.issue;
      const name = issue && (catalog[issue.runner]?.name || issue.runner);
      const reason = issue ? failureExplanation(issue, localizedCatalog(catalog)) : event.message;
      if (event.repeated === 2) return toolRow('Redo', t('同一问题再次出现，正在调整实现…'), [reason], true);
      const long = reason.length > 100;
      const node = toolRow('ExclamationTriangle', issue ? t('发现问题 · 第 {0} 步 · {1}', displayPath(issue.path), t(name))
        : t('步骤校验未通过'), long ? [reason] : [], true);
      if (!long) node.append(el('p', 'live-fix', reason));
      return node;
    }
    case 'fallback': return toolRow('ExchangeAlt', t('服务未接受流式请求，已切换为普通响应'));
    case 'declined': return toolRow('ExclamationTriangle', t('模型服务拒绝生成方案'), [], true);
    case 'corrected': return toolRow('Check', t('第 {0} 步已将 {1} 修正为 {2}', displayPath(event.path), event.from, event.to));
    case 'validated': return toolRow('Check', t('已检查步骤和变量'));
  }
}

export function createLiveTurn({ message, progress, log, catalog, bind, label }) {
  const started = performance.now();
  const feed = el('div', 'agent-live');
  message.append(feed);
  const state = el('span', 'live-state');
  const round = el('span', 'live-round');
  const clock = el('span', 'live-clock');
  clock.setAttribute('aria-hidden', 'true');
  progress.replaceChildren(state, round, clock);
  progress.hidden = false;
  label(state, '正在连接模型…');
  const seconds = () => Math.max(0, Math.floor((performance.now() - started) / 1000));
  const tick = () => { clock.textContent = t('{0} 秒', seconds()); };
  tick();
  const timer = setInterval(tick, 1000);
  let follow = true, frame = 0, prev = log.scrollTop, line, text = '', ended = false, received = false;
  let toolCount = 0, group, steps, write, dirty = false, painted = 0;
  let lastProgress = '', validated = false, declined = false;
  function processRows() {
    if (!steps) {
      group = el('details', 'live-work');
      group.open = true;
      const summary = el('summary', 'live-summary');
      summary.append(label(el('span'), '工作过程'));
      steps = el('div', 'live-steps');
      group.append(summary, steps);
      feed.append(group);
    }
    return steps;
  }
  const scrolled = () => {
    const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 42;
    if (log.scrollTop < prev - 1 && !nearEnd) follow = false;
    else if (nearEnd) follow = true;
    prev = log.scrollTop;
  };
  log.addEventListener('scroll', scrolled, { passive: true });
  function paint() {
    if (!dirty) return;
    write(text);
    painted = performance.now();
    dirty = false;
  }
  function track() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (ended) return;
      if (dirty && performance.now() - painted < 48) return track();
      paint();
      if (!follow) return;
      log.scrollTop = log.scrollHeight;
      prev = log.scrollTop;
    });
  }
  function flush(intermediate = false) {
    if (!line) return;
    paint();
    line.classList.remove('writing');
    if (intermediate) {
      processRows().append(line);
      lastProgress = text.trim();
      text = '';
    }
    line = null;
    write = null;
  }
  function onEvent(event) {
    if (ended) return;
    if (event.type === 'routing') return label(state, '正在分析需求…');
    if (event.type === 'loading') return label(state, '正在加载写动作专家…');
    if (event.type === 'text') {
      if (!line) {
        line = el('div', 'agent-reply writing');
        write = replyWriter(line, bind);
        feed.append(line);
        label(state, '正在接收回复…');
      }
      received = true;
      text += event.text;
      dirty = true;
      track();
      return;
    }
    flush(true);
    if (event.type === 'incomplete') return;
    if (event.type === 'round') {
      text = '';
      label(round, '第 {0} 轮', event.round);
      label(state, event.correcting ? '正在调整方案…' : event.due ? '正在整理方案…'
        : event.round === 1 ? '正在分析需求…' : '正在等待模型响应…');
    } else if (event.type === 'tool') {
      label(state, working[event.name] || '正在生成回复…');
    } else if (event.type === 'repair' && event.repeated >= 3) {
      // 最后一条错误会由诊断区显示。
      toolCount++;
    } else {
      if (event.type === 'validated') validated = true;
      if (event.type === 'declined') declined = true;
      if (['search', 'modules', 'repair'].includes(event.type) || (event.type === 'validated' && !event.fromText)) toolCount++;
      const row = el('div', 'live-row');
      processRows().append(bind(row, () => {
        const open = row.firstElementChild?.open;
        const next = entry(event, catalog);
        if (!next) return;
        if (open && next.tagName === 'DETAILS') next.open = true;
        row.replaceChildren(next);
      }));
      if (event.type === 'repair') label(state, '正在调整方案…');
      else if (event.type === 'validated') label(state, '正在核对步骤和变量…');
    }
    track();
  }
  function finish(kind, usage, reply) {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    cancelAnimationFrame(frame);
    log.removeEventListener('scroll', scrolled);
    // 有方案或服务明确拒绝时，保留工作过程和用户的折叠选择。
    if (group && !validated && !declined) group.open = false;
    // SDK 的末轮文字可能是已经显示在工具行上方的进度说明。
    if (validated && !line && reply?.trim() === lastProgress) reply = '';
    if (reply && text.trim() !== reply.trim()) {
      if (line) {
        text = reply;
        dirty = true;
      } else {
        const answer = el('div', 'agent-reply');
        writePublicText(answer, reply, bind);
        feed.append(answer);
        received = true;
      }
    }
    flush();
    const elapsed = seconds();
    const meta = el('div', 'live-end');
    const markdown = reply || text;
    if (markdown.trim()) meta.append(copyButton('复制回复', () => markdown, bind));
    const key = kind === 'stopped' ? '已停止 · {0} 秒' : kind === 'error' ? '请求失败 · {0} 秒' : '用时 {0} 秒';
    const timing = el('span');
    meta.append(bind(timing, () => {
      const parts = [kind === 'invalid' ? t('步骤校验未通过') + ' · ' + t('用时 {0} 秒', elapsed) : t(key, elapsed)];
      if (toolCount) parts.push(t('已完成 {0} 次工具调用', toolCount));
      if (usage) parts.push(usage.toLocaleString(locale()) + ' tokens');
      timing.textContent = parts.join(' · ');
    }));
    feed.append(meta);
    if (progress.contains(state)) progress.hidden = true;
  }
  return {
    onEvent, finish, hasText: () => received,
    reveal(node) {
      if (!follow || !message.isConnected) return;
      // 滚到方案开头而不是底部，长方案不会直接跳过前面的步骤和说明。
      const offset = node && node.getBoundingClientRect().top - log.getBoundingClientRect().top;
      log.scrollTop = node ? log.scrollTop + offset - 45 : log.scrollHeight;
    },
  };
}
