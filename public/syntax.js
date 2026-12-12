import { sourceLabel } from './i18n.js';
import Prism from './prism.js';

const formats = new Map([
  ['csharp', 'csharp'], ['c#', 'csharp'], ['cs', 'csharp'], ['javascript', 'javascript'], ['js', 'javascript'],
  ['typescript', 'typescript'], ['ts', 'typescript'], ['jsx', 'jsx'], ['tsx', 'tsx'], ['html', 'markup'],
  ['xml', 'markup'], ['xaml', 'markup'], ['json', 'json'], ['python', 'python'], ['py', 'python'],
  ['vb', 'vbnet'], ['vbscript', 'vbnet'], ['vbnet', 'vbnet'], ['vba', 'vbnet'], ['vbs', 'vbnet'],
  ['ps', 'powershell'], ['powershell', 'powershell'], ['ps1', 'powershell'], ['bat', 'batch'], ['cmd', 'batch'],
  ['sh', 'bash'], ['bash', 'bash'], ['ruby', 'ruby'], ['rb', 'ruby'],
]);
const format = (name) => formats.get(String(name ?? '').trim().toLowerCase().replace(/^\./, '')) || 'auto';

export function parameterLanguage(step, definition) {
  const runner = step.key.toLowerCase();
  const key = definition.key.toLowerCase();
  if (runner === 'sys:reactui' && key === 'source') return 'tsx';
  if (definition.defaultHighlightType) return format(definition.defaultHighlightType);
  if (runner === 'sys:customwindow' && key === 'windowmarkup') return 'markup';
  if (runner === 'sys:customwindow' && key === 'cscode') return 'csharp';
  if (key === 'script' && runner === 'sys:runscript') {
    const option = (name) => step.inputs?.find((item) => item.key.toLowerCase() === name)?.value;
    const type = option('type') || 'CMD_K';
    if (/^CMD_/i.test(type)) return 'batch';
    return format(/^custom$/i.test(type) ? option('ext') : type);
  }
  if (runner === 'sys:csscript' && /^script(forlp|forassembly)?$/.test(key)
      || runner === 'sys:csharpfileapp' && key === 'code' || key === 'entrysource') return 'csharp';
  if (runner === 'sys:pythonscript' && key === 'script') return 'python';
  if (['sys:jsscript', 'sys:automationscript', 'sys:chromecontrol', 'sys:adobesoftscontrol', 'sys:webview2'].includes(runner)
      && key === 'script') return 'javascript';
  if (runner === 'sys:jsonextract' && key === 'data' || key.endsWith('json') || key === 'jsonschema') return 'json';
  if (runner === 'sys:htmlextract' && key === 'source' || /^(html|xaml|xml|headcode|bodycode)$/.test(key)) return 'markup';
  if (/^(python|ruby|vba|javascript|csharp)code$/.test(key)) return format(key.slice(0, -4));
  if (/^(code|source|scriptcode|script)$/.test(key)) {
    const language = /TSX|JSX|JavaScript|TypeScript|ExtendScript|Python|C#|VBA|VBScript|PowerShell|HTML|XAML/i;
    const hint = definition.name?.match(language) ?? sourceLabel(definition.name)?.match(language);
    if (hint) return format(hint[0].replace(/ExtendScript/i, 'javascript'));
  }
  return 'auto';
}

const tokenColors = new Map([
  ['comment', 'comment'], ['prolog', 'comment'], ['doctype', 'comment'],
  ['keyword', 'keyword'], ['boolean', 'keyword'], ['null', 'keyword'], ['builtin', 'keyword'],
  ['operator', 'operator'], ['number', 'number'], ['constant', 'number'],
  ['string', 'string'], ['char', 'string'], ['attr-value', 'string'], ['regex', 'string'],
  ['property', 'property'], ['attr-name', 'property'], ['variable', 'property'], ['literal-property', 'property'],
  ['function', 'function'], ['function-name', 'function'], ['class-name', 'type'], ['namespace', 'type'],
  ['tag', 'keyword'], ['punctuation', 'punctuation'], ['interpolation-punctuation', 'keyword'],
]);
const limit = 120_000;
const expressionPrefix = /^\$(?:=|\$)/;
const placeholder = /\{([\p{L}_][\p{L}\p{Nd}_]*)\}/gu;
const globals = new Set(['_qk', '_context', '_eval']);

// 始终返回原文片段。脚本、标签和变量均以纯文本写入页面。
export function syntaxParts(text, language = 'auto', scope) {
  if (!text || text.length > limit) return [['', text]];
  const expression = language !== 'json' && expressionPrefix.test(text);
  const grammar = expression ? Prism.languages.csharp : Object.hasOwn(Prism.languages, language) && Prism.languages[language];
  if (!grammar && language !== 'binding') return [['', text]];
  const parts = [];
  function add(type, value) {
    if (!value) return;
    if (parts.length && parts.at(-1)[0] === type) parts.at(-1)[1] += value;
    else parts.push([type, value]);
  }
  function visit(token, type = '') {
    if (typeof token === 'string') return add(type, token);
    if (Array.isArray(token)) {
      for (const child of token) visit(child, type);
    } else visit(token.content, tokenColors.get(token.type) ?? tokenColors.get(token.alias) ?? type);
  }
  try {
    if (!expression && language !== 'binding') {
      visit(Prism.tokenize(text, grammar));
      return parts;
    }
    // Quicker 的变量可出现在字符串里，按原文偏移覆盖语言自身的词法着色。
    const names = scope?.variables && new Set(scope.variables.map((entry) => entry.name));
    const code = expression ? text.slice(2) : text;
    if (expression) add('keyword', text.slice(0, 2));
    if (expression && text[1] === '=') visit(Prism.tokenize(code, grammar));
    else add('', code);
    const tokens = parts.splice(0);
    const refs = text.matchAll(placeholder);
    let ref = refs.next().value;
    let offset = 0;
    let end = 0;
    for (const [type, value] of tokens) {
      end += value.length;
      while (ref && ref.index < end) {
        if (ref.index > offset) add(type, text.slice(offset, ref.index));
        const known = !names || names.has(ref[1]) || globals.has(ref[1]);
        add(known ? 'reference' : 'unknown', ref[0]);
        offset = ref.index + ref[0].length;
        ref = refs.next().value;
      }
      if (offset < end) {
        add(type, text.slice(offset, end));
        offset = end;
      }
    }
    return parts;
  } catch {
    return [['', text]];
  }
}

export function highlight(node, text, language = 'auto', scope) {
  const fragment = document.createDocumentFragment();
  for (const [type, part] of syntaxParts(text, language, scope)) {
    if (!type) fragment.append(part);
    else {
      const token = document.createElement('span');
      token.className = 'syntax-' + type;
      token.textContent = part;
      fragment.append(token);
    }
  }
  node.replaceChildren(fragment);
  return node;
}

// 保留原生 textarea 的光标、选区、撤销和中文输入法，高亮层不参与交互或表单提交。
export function syntaxEditor(input, language = 'auto', scope) {
  const wrapper = document.createElement('span');
  wrapper.className = 'syntax-editor';
  const view = document.createElement('span');
  view.className = 'syntax-window';
  view.setAttribute('aria-hidden', 'true');
  const layer = document.createElement('span');
  layer.className = 'syntax-layer';
  view.append(layer);
  const numbered = input.classList.contains('st-code') || input.rows >= 6;
  let gutter;
  if (numbered) {
    input.wrap = 'off';
    input.setSelectionRange(0, 0);
    wrapper.classList.add('has-lines');
    gutter = document.createElement('span');
    gutter.className = 'syntax-lines';
    gutter.setAttribute('aria-hidden', 'true');
    wrapper.append(gutter);
  }
  wrapper.append(input, view);
  let composing = false;
  let count = 0;
  function align() {
    if (view.hidden) return;
    layer.style.transform = 'translate(' + -input.scrollLeft + 'px,' + -input.scrollTop + 'px)';
    if (gutter) gutter.scrollTop = input.scrollTop;
  }
  function update() {
    const text = input.value;
    const active = !composing && text.length <= limit && (language !== 'auto' || expressionPrefix.test(text));
    wrapper.classList.toggle('is-highlighted', active);
    view.hidden = !active;
    if (gutter) gutter.hidden = !active;
    if (!active) {
      layer.replaceChildren();
      return;
    }
    input.spellcheck = false;
    highlight(layer, text, language, scope);
    if (gutter) {
      const lines = text.split('\n').length;
      if (count !== lines) {
        count = lines;
        gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
        wrapper.style.setProperty('--line-space', Math.max(2, String(lines).length) + 'ch');
      }
    }
    align();
  }
  input.addEventListener('scroll', align);
  input.addEventListener('input', update);
  input.addEventListener('compositionstart', () => { composing = true; update(); });
  input.addEventListener('compositionend', () => { composing = false; update(); });
  update();
  return wrapper;
}
