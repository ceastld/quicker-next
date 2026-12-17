import { asset } from './assets.js';
// 只有显式标为界面资源的字符串才查表。脚本、用户文档、表单值和模型答复原样保留。
export const languages = Object.freeze({ 'zh-CN': '简体中文', en: 'English', ja: '日本語', ko: '한국어' });
const preference = 'quicker.layout.language';
let current = 'zh-CN';
let messages = {};
let reverse = new Map();
let version = 0;
export const locale = () => current;
export const sourceLabel = (value) => reverse.get(value) ?? value;

export function t(key, ...values) {
  const text = Object.hasOwn(messages, key) ? messages[key] : key;
  if (!values.length || typeof text !== 'string') return text;
  return text.replace(/\{(\d+)\}/g, (part, n) => n < values.length ? String(values[n] ?? '') : part);
}

export function preferredLanguage(hints = globalThis.navigator?.languages ?? []) {
  try {
    const saved = localStorage.getItem(preference);
    if (Object.hasOwn(languages, saved)) return saved;
  } catch { /* 无本地存储时使用浏览器语言。 */ }
  for (const hint of hints) {
    const lang = hint.toLowerCase().split(/[-_]/)[0];
    if (lang === 'zh') return 'zh-CN';
    if (Object.hasOwn(languages, lang)) return lang;
  }
  return 'zh-CN';
}

export async function setLocale(code, persist = false) {
  if (!Object.hasOwn(languages, code)) return false;
  const request = ++version;
  if (code !== current) {
    let next = {};
    if (code !== 'zh-CN') {
      const reply = await fetch(asset('locale-' + code + '.json'), { credentials: 'omit' });
      if (!reply.ok) throw new Error(t('语言包加载失败，请重试。'));
      next = await reply.json();
    }
    if (request !== version) return false;
    messages = next;
    reverse = new Map(Object.entries(next).map(([zh, label]) => [label, zh]));
    current = code;
  }
  if (persist) {
    try { localStorage.setItem(preference, code); } catch { /* 仅本页生效。 */ }
  }
  return true;
}

// 只记录初始页面中已有的静态节点，不扫描后续渲染的用户数据。
export function staticLabels(root) {
  const bindings = [];
  function bind(node, key) {
    const original = node[key];
    if (!/\p{Script=Han}/u.test(original)) return;
    const source = original.trim();
    let previous = original;
    bindings.push(() => {
      if (node[key] !== previous) return;
      previous = original.replace(source, () => t(source));
      node[key] = previous;
    });
  }
  for (const element of root.querySelectorAll('*')) {
    for (const attr of ['title', 'placeholder', 'aria-label']) {
      const node = element.getAttributeNode(attr);
      if (node) bind(node, 'value');
    }
    for (const child of element.childNodes) if (child.nodeType === 3) bind(child, 'nodeValue');
  }
  return () => {
    root.documentElement.lang = current;
    for (const update of bindings) update();
  };
}

// 只翻译目录的展示字段。键、默认输入、枚举值和模块 ID 是 Quicker 的数据协议。
const translated = new WeakMap();
export function localizedCatalog(original) {
  if (current === 'zh-CN') return original;
  const cached = translated.get(original);
  if (cached?.language === current) return cached.catalog;
  const labels = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, t(v)]));
  const describe = (item) => {
    const data = { ...item };
    if (item.name) {
      data.sourceName = item.name;
      data.name = t(item.name);
    }
    if (item.description) data.description = t(item.description.trim());
    return data;
  };
  const catalog = {};
  for (const [id, entry] of Object.entries(original)) {
    const runner = describe(entry);
    for (const dir of ['input', 'output']) {
      const defs = dir + 'Definitions', keys = dir + 'Labels', enums = dir + 'Enums';
      if (entry[defs]) runner[defs] = entry[defs].map(describe);
      if (entry[keys]) runner[keys] = labels(entry[keys]);
      if (entry[enums]) runner[enums] = Object.fromEntries(
        Object.entries(entry[enums]).map(([key, data]) => [key, labels(data)]));
    }
    if (Array.isArray(entry.summaryParts)) runner.summaryParts = entry.summaryParts.map((part) => t(part));
    catalog[id] = runner;
  }
  translated.set(original, { language: current, catalog });
  return catalog;
}
