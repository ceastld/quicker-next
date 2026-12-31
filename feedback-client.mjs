import { Problem } from './quicker.mjs';

const web = 'https://getquicker.net';
const api = 'https://api.getquicker.net';
const maxBytes = 4 * 1024 * 1024;
const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const ignored = new Set(['form', 'button', 'script', 'style']);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, k) => {
  if (k[0] !== '#') return entities[k.toLowerCase()] ?? m;
  const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
  return n <= 0x10ffff && n > 0 ? String.fromCodePoint(n) : m;
});
const has = (node, cls) => (node.attrs.class ?? '').split(/\s+/).includes(cls);
const normalize = s => s.replace(/\s+/g, ' ').trim();
function* walk(node) {
  yield node;
  for (const child of node.children) if (typeof child !== 'string') yield* walk(child);
}
const first = (node, predicate) => [...walk(node)].find(predicate);
const text = node => ignored.has(node.tag) ? '' : normalize(node.children.map(c => typeof c === 'string' ? c : text(c)).join(' '));

// A small tree parser for server-rendered notification markup, not page execution.
function tree(source) {
  const root = { tag: 'root', attrs: {}, children: [] }, stack = [root];
  const markup = source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  for (const m of markup.matchAll(/<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][^>"']*(?:"[^"]*"[^>"']*|'[^']*'[^>"']*)*>|[^<]+|</gi)) {
    const v = m[0];
    if (v.startsWith('<!')) continue;
    const end = /^<\/([a-z][\w-]*)/i.exec(v);
    if (end) {
      const i = stack.findLastIndex(n => n.tag === end[1].toLowerCase());
      if (i > 0) stack.length = i;
      continue;
    }
    const start = /^<([a-z][\w-]*)/i.exec(v);
    if (!start) {
      stack.at(-1).children.push(decode(v));
      continue;
    }
    const tag = start[1].toLowerCase(), attrs = {};
    for (const [, name, double, single, unquoted] of v.slice(start[0].length, -1)
      .matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g)) {
      attrs[name.toLowerCase()] = decode(double ?? single ?? unquoted ?? '');
    }
    const node = { tag, attrs, children: [] };
    stack.at(-1).children.push(node);
    if (!voidTags.has(tag) && !v.endsWith('/>')) stack.push(node);
  }
  return root;
}

function query(value, path) {
  try {
    const url = new URL(value, web);
    return url.origin === web && url.pathname.toLowerCase() === path.toLowerCase()
      ? url.searchParams : null;
  } catch { return null; }
}
const positive = s => /^\d+$/.test(s ?? '') && Number.isSafeInteger(Number(s)) && Number(s) > 0 ? Number(s) : null;
const malformed = () => new Problem(502, 'Quicker 反馈接口返回格式有变，请检查上游。');

export function parseNotifications(source) {
  const root = tree(source), rows = [...walk(root)].filter(n => has(n, 'notification-item'));
  const notices = rows.map(row => {
    const links = [...walk(row)].filter(n => n.tag === 'a')
      .map(n => [query(n.attrs.href, '/member/NotifyRedirect'), text(n)])
      .filter(([q]) => positive(q?.get('id')));
    if (!links.length) throw malformed();
    const id = positive(links[0][0].get('id'));
    if (links.some(([q]) => positive(q.get('id')) !== id)) throw malformed();
    const topic = links.find(([q]) => q.get('ot') === 'QaQuestion');
    if (!topic) return { id, type: 'other' };
    const [q, title] = topic, topicId = positive(q.get('oid'));
    if (!topicId) throw malformed();
    const action = links.find(([q]) => q.get('ot') === 'SharedAction');
    const preview = first(row, n => has(n, 'contification-content'));
    return { id, type: 'topic', topicId, commentId: positive(q.get('anchor')),
      actionId: action?.[0].get('oid') ?? null, title, preview: preview ? text(preview) : '',
      url: web + '/Common/Topics/ViewTopic/' + topicId };
  });
  if (!rows.length && !/共有\s*0\s*条通知/.test(text(root))) throw malformed();
  const next = first(root, n => n.tag === 'a' && text(n) === '下一页');
  return { notices, next: positive(query(next?.attrs.href, '/Member/Notifications')?.get('p')) };
}

export function parseMessages(source) {
  const root = tree(source), list = first(root, n => has(n, 'session-list'));
  if (!list) throw malformed();
  return list.children.filter(n => typeof n !== 'string' && has(n, 'border-bottom')).map(row => {
    const link = [...walk(row)].filter(n => n.tag === 'a').map(n => [query(n.attrs.href, '/Member/Msg/MsgWithUser'), text(n)])
      .find(([q, nick]) => positive(q?.get('serial')) && nick);
    const preview = first(row, n => has(n, 'text-black-50') && has(n, 'font14'));
    if (!link || !preview) throw malformed();
    return { serial: positive(link[0].get('serial')), nickname: link[1], preview: text(preview),
      unread: has(row, 'has-new') };
  });
}

export function parseTopic(source) {
  const root = tree(source), title = first(root, n => n.tag === 'title');
  if (!title || !text(title).endsWith(' - Quicker')) throw malformed();
  const body = first(root, n => n.tag === 'body') ?? root;
  const nodes = [...walk(body)], targets = {};
  for (const node of nodes) {
    const match = /^showAddComment\(\s*(\d+)\s*,\s*(\d+)\s*,/.exec(node.attrs['v-on:click'] ?? '');
    const answerId = positive(match?.[1]), commentId = positive(match?.[2]);
    if (answerId && commentId) targets[commentId] = { answerId, commentId };
  }
  const anchors = new Set(nodes.map(n => positive(n.attrs.id?.replace(/^comment-/, ''))).filter(Boolean));
  for (const id of Object.keys(targets)) anchors.add(Number(id));
  const attachments = new Set();
  for (const node of nodes) {
    if (node.tag !== 'img' || attachments.size >= 30) continue;
    try {
      const u = new URL(node.attrs.src, web);
      if (u.origin === 'https://files.getquicker.net' && u.pathname.startsWith('/_sitefiles/kb/') && !u.search && !u.hash)
        attachments.add(u.href);
    } catch {}
  }
  // Comment notifications sometimes omit SharedAction. The actual discussion
  // breadcrumb links identify the owning action without relying on the notification.
  const actionCodes = new Set(nodes.filter(n => n.tag === 'a')
    .map(n => query(n.attrs.href, '/Share/Actions/Topics')?.get('code'))
    .filter(code => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(code ?? ''))
    .map(code => code.toLowerCase()));
  const actionId = actionCodes.size === 1 ? [...actionCodes][0] : null;
  return { title: text(title).replace(/ - Quicker$/, ''), actionId, content: text(body).slice(0, 60_000),
    anchors: [...anchors], targets, attachments: [...attachments] };
}

// Only the actual same-origin, per-topic moderation form is accepted.
export function parseArchiveForm(source, topicId) {
  if (!Number.isSafeInteger(topicId) || topicId <= 0) throw malformed();
  const root = tree(source), expected = '/QA/AdminQuestion';
  const matches = [...walk(root)].filter(n => n.tag === 'form' && n.attrs.method?.toLowerCase() === 'post')
    .flatMap(form => [...walk(form)].filter(n => n.tag === 'button').map(button => ({form, button})))
    .filter(({button}) => {
      const q = query(button.attrs.formaction, expected);
      return q?.get('id') === String(topicId) && q.get('handler') === 'Archive'
        && [...q.keys()].length === 2;
    });
  if (matches.length !== 1) throw malformed();
  const {form, button} = matches[0];
  const label = text({...button,tag:'span'});
  if (label !== '归档' && label !== '取消归档') throw malformed();
  const tokens = [...walk(form)].filter(n => n.tag === 'input' && n.attrs.type === 'hidden'
    && n.attrs.name === '__RequestVerificationToken');
  if (tokens.length !== 1 || !tokens[0].attrs.value) throw malformed();
  return {archived: label === '取消归档', token: tokens[0].attrs.value};
}

async function body(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Problem(502, 'Quicker 反馈响应过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const field = (obj, key) => obj && typeof obj === 'object'
  ? obj[Object.keys(obj).find(k => k.toLowerCase() === key.toLowerCase())] : undefined;
const json = value => {
  try { return JSON.parse(value); } catch { throw malformed(); }
};
const upstream = status => new Problem(status === 401 || status === 403 ? 401 : 502, 'Quicker 反馈上游请求失败。');

export function createFeedbackClient({ fetcher = fetch, now = Date.now } = {}) {
  // Cookies are used only inside the same fixed upstream origin and for the current account.
  let cookies = new Map(), accountToken = '', ready = false;
  async function request(url, opts = {}) {
    try {
      return await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(25_000),
        ...opts, headers: { 'User-Agent': 'quicker-next/0.1', ...opts.headers } });
    } catch { throw new Problem(502, 'Quicker 反馈上游暂时不可达。'); }
  }
  async function website(path, { method = 'GET', data, form } = {}) {
    let url = new URL(path, web);
    for (let i = 0; i < 5; i++) {
      if (url.origin !== web) throw malformed();
      const response = await request(url.href, { method,
        ...(form === undefined ? (data === undefined ? {} : { body: JSON.stringify(data) }) : { body: form.toString() }),
        headers: { Accept: data === undefined ? 'text/html' : 'application/json',
          ...(form === undefined ? (data === undefined ? {} : { 'Content-Type': 'application/json', Origin: web }) : { 'Content-Type': 'application/x-www-form-urlencoded', Origin: web }),
          ...(cookies.size ? { Cookie: [...cookies].map(([k,v]) => k + '=' + v).join('; ') } : {}) },
      });
      for (const value of response.headers.getSetCookie?.() ?? []) {
        const [pair, ...attrs] = value.split(';'), eq = pair.indexOf('=');
        if (eq < 1) continue;
        const name = pair.slice(0, eq).trim(), content = pair.slice(eq + 1);
        const domain = attrs.map(s => s.trim()).find(s => /^domain=/i.test(s))?.slice(7).toLowerCase().replace(/^\./,'');
        if (domain && domain !== 'getquicker.net') continue;
        if (!content || attrs.some(s => /^\s*max-age=0\s*$/i.test(s))) cookies.delete(name);
        else cookies.set(name, content);
      }
      if ([301,302,303,307,308].includes(response.status)) {
        const target = response.headers.get('location');
        if (!target) throw malformed();
        if (method !== 'GET') throw upstream(response.status); // never replay a write after a redirect
        url = new URL(target, url);
        continue;
      }
      if (!response.ok) throw upstream(response.status);
      if (/\/Identity\/Account\/Login/i.test(url.pathname)) throw upstream(401);
      return { value: await body(response), path: url.pathname };
    }
    throw malformed();
  }
  async function ensure(session) {
    if (session.token === accountToken && ready) return;
    cookies = new Map(); ready = false; accountToken = session.token;
    const ticks = BigInt(now()) * 10_000n + 621355968000000000n;
    const response = await request(api + '/api/Account/GetTempToken?tick=' + ticks, {
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + session.token },
    });
    if (!response.ok) throw upstream(response.status);
    const result = json(await body(response));
    const token = typeof result === 'string' ? result : field(result, 'data');
    if (field(result, 'isSuccess') === false || typeof token !== 'string' || !token) throw upstream(401);
    const resultPage = await website('/member/redirect?' + new URLSearchParams({ token, go: '/Member/Notifications' }));
    if (resultPage.path.toLowerCase() !== '/member/notifications') throw upstream(401);
    parseNotifications(resultPage.value);
    ready = true;
  }
  async function read(session, path, parser) {
    await ensure(session);
    try {
      return parser((await website(path)).value);
    } catch (e) {
      if (e.status !== 401) throw e;
      ready = false;
      await ensure(session);
      return parser((await website(path)).value);
    }
  }
  return {
    notifications: (session, page) => read(session, '/Member/Notifications?p=' + page, parseNotifications),
    messages: session => read(session, '/Member/Msg', parseMessages),
    topic: (session, topicId) => read(session, '/Common/Topics/ViewTopic/' + topicId, parseTopic),
    async reply(session, topicId, content, target) {
      await ensure(session);
      const escaped = content.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
      const contentHtml = '<p>' + escaped.replace(/\r?\n/g, '<br>') + '</p>';
      const result = json((await website(target ? '/site/AddQuestionComment' : '/site/CreateAnswer?questionId=' + topicId, {
        method: 'POST', data: target ? { anserId: target.answerId, questionId: topicId, contentHtml,
          parentCommentId: null, replyToCommentId: target.commentId }
          : { contentHtml, parentCommentId: null, replyToCommentId: null },
      })).value);
      const id = positive(String(field(field(result,'data'),target ? 'commentId' : 'id') ?? ''));
      if (field(result,'isSuccess') !== true || !id) throw malformed();
      return { id };
    },
    async archive(session, topicId) {
      if (!Number.isSafeInteger(topicId) || topicId <= 0) throw malformed();
      const path = '/QA/AdminQuestion?id=' + topicId;
      const readForm = () => read(session, path, value => parseArchiveForm(value, topicId));
      const before = await readForm();
      if (before.archived) return {archived:true, changed:false};
      // The upstream handler toggles. Submit only once, then verify using a new GET,
      // including an ambiguous POST response. Never replay the toggle on a redirect/error.
      try {
        await website(path + '&handler=Archive', {method:'POST',
          form:new URLSearchParams({__RequestVerificationToken:before.token})});
      } catch {}
      const after = await readForm();
      if (!after.archived) throw new Problem(409, 'Archive not confirmed; inspect topic before retrying');
      return {archived:true, changed:true};
    },
    clear() { cookies.clear(); ready = false; accountToken = ''; },
  };
}
