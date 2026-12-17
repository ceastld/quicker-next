import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createLiveTurn, inlineParts, writePublicText } from '../public/agent-live.js';
import { bindings, purpose, failureExplanation } from '../public/agent-preview.js';
import { compileProposal } from '../public/agent-plan.js';
import { normalizeSteps } from '../public/model.js';
import { cleanPlan } from '../fixtures/clean-selection.mjs';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
test('流式正文中的强调、行内代码、裸链接和标点均按文本拆分', () => {
  const md = '读取 **选区** 再写入 ' + String.fromCharCode(96) + 'rtn' + String.fromCharCode(96) + '<img src=x>';
  assert.deepEqual(inlineParts(md), [{ text: '读取 ' }, { tag: 'strong', text: '选区' }, { text: ' 再写入 ' },
    { tag: 'code', text: 'rtn' }, { text: '<img src=x>' }]);
  assert.deepEqual(inlineParts('访问 https://example.com。'), [
    { text: '访问 ' }, { tag: 'a', href: 'https://example.com/', text: 'https://example.com' }, { text: '。' },
  ]);
  assert.deepEqual(inlineParts('<https://example.com/a>'), [{ tag: 'a', href: 'https://example.com/a', text: 'https://example.com/a' }]);
});

class Element {
  children = [];
  style = {};
  classList = { remove() {} };
  constructor(tag) { this.tagName = tag.toUpperCase(); }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  get textContent() { return this.children.map((c) => c.textContent ?? c).join(''); }
  set textContent(text) { this.replaceChildren(text); }
  set innerHTML(value) { assert.fail('模型文本不可交给 HTML 解析器'); }
  setAttribute(name, value) { this[name] = value; }
  append(...children) {
    for (const child of children) {
      if (child instanceof Element) {
        child.remove();
        child.parent = this;
      }
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  replaceWith(other) { other.parent = this.parent; this.parent.children[this.parent.children.indexOf(this)] = other; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  contains(child) { return this.children.includes(child); }
  all(tag) {
    const matches = this.tagName === tag || this.className?.split(' ').includes(tag);
    return [...(matches ? [this] : []), ...this.children.flatMap((c) => c instanceof Element ? c.all(tag) : [])];
  }
}

function view(t) {
  const copied = [];
  let frame, now = 0;
  for (const [name, value] of Object.entries({
    document: { createElement: (tag) => new Element(tag), createDocumentFragment: () => new Element('fragment') },
    navigator: { clipboard: { writeText: (text) => copied.push(text) } },
    requestAnimationFrame: (fn) => { frame = fn; return 1; },
    cancelAnimationFrame: () => { frame = undefined; },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, 'fetch', () => assert.fail('渲染回复不得发起网络请求'));
  t.mock.method(globalThis, 'setTimeout', () => 0);
  t.mock.method(performance, 'now', () => now);
  const message = new Element('div');
  const turn = () => {
    const live = createLiveTurn({
      message, progress: new Element('div'), catalog,
      log: { scrollTop: 0, scrollHeight: 200, clientHeight: 100, addEventListener() {}, removeEventListener() {} },
      bind(node, render) { render(); return node; },
      label(node, key) { node.textContent = key; return node; },
    });
    t.after(() => live.finish('stopped'));
    return live;
  };
  return { message, copied, turn, tick() { now += 55; frame?.(); } };
}

test('标题、引用、有序和嵌套列表、表格使用语义元素，原始标签和危险链接保持纯文本', (t) => {
  const { message } = view(t);
  const raw = '<img src="https://example.com/private" onerror="alert(1)">';
  const blocked = ['javascript:alert(1)', 'data:text/html,foo', '//example.com', 'https://user:pw@example.com',
    'https://example.com\\@test.com', 'ftp://example.com', '/relative'];
  writePublicText(message, [
    '## 标题', '', '段落 **重点**', '第二行', '> 引用', '> 第二行', '3. 项目甲', '   - 嵌套项目', '4. 项目乙', '',
    '| 名称 | 数值 |', '| :--- | ---: |', '| x\\|y | 1 |', '',
    '[文档](https://example.com/path(a)) [本地](http://127.0.0.1/)', '![图片](https://example.com/pixel)',
    raw, ...blocked.map((url) => '[危险](' + url + ')'),
  ].join('\n'));
  assert.deepEqual(message.children.map((node) => node.tagName), ['H2', 'P', 'BLOCKQUOTE', 'OL', 'DIV', 'P']);
  assert.equal(message.all('STRONG')[0].textContent, '重点');
  assert.equal(message.all('BLOCKQUOTE')[0].textContent, '引用\n第二行');
  assert.equal(message.all('OL')[0].start, 3);
  assert.equal(message.all('UL')[0].textContent, '嵌套项目');
  assert.deepEqual(message.all('TH').map((th) => th.textContent), ['名称', '数值']);
  assert.deepEqual(message.all('TD').map((td) => td.textContent), ['x|y', '1']);
  assert.equal(message.all('TD')[1].style.textAlign, 'right');
  assert.equal(message.all('IMG').length, 0);
  assert.ok(message.textContent.includes(raw));
  const links = message.all('A');
  assert.deepEqual(links.map((a) => a.href), ['https://example.com/path(a)', 'http://127.0.0.1/']);
  assert.ok(links.every((a) => a.target === '_blank' && a.rel.includes('noopener') && a.referrerPolicy === 'no-referrer'));
});

test('流式代码保留已完成的段落、代码容器和横向滚动，复制区分原始代码与完整回复', async (t) => {
  const { message, copied, turn, tick } = view(t);
  const live = turn();
  const part = '### 示例\n\n\x60\x60\x60js\nconst text = ';
  live.onEvent({ type: 'text', text: part });
  tick();
  const header = message.all('H3')[0], pre = message.all('PRE')[0];
  pre.scrollLeft = 23;
  const rest = '"<script>unsafe</script>";\n\x60\x60\x60\n\n**说明**';
  live.onEvent({ type: 'text', text: rest });
  tick();
  const paragraph = message.all('P')[0];
  live.finish('done', 256, part + rest);
  assert.equal(message.all('P')[0], paragraph);
  assert.equal(message.all('H3')[0], header);
  assert.equal(message.all('PRE')[0], pre);
  assert.equal(pre.scrollLeft, 23);
  assert.equal(message.all('SCRIPT').length, 0);
  assert.equal(message.all('agent-reply').length, 1);
  const buttons = message.all('BUTTON');
  assert.equal(buttons.length, 2);
  for (const button of buttons) await button.onclick();
  assert.deepEqual(copied, ['const text = "<script>unsafe</script>";', part + rest]);
  assert.ok(buttons.every((b) => b.title === '已复制'));
});

test('生成时工作过程默认展开，先显示模块，逐段展示公开说明，调用工具后说明仍然可见且不重复', (t) => {
  const { message, turn, tick } = view(t);
  const live = turn();
  live.onEvent({ type: 'expert', count: 178 });
  live.onEvent({ type: 'hints', items: [{ key: 'sys:notify', name: '提示消息', inputs: ['msg'] }] });
  live.onEvent({ type: 'round', round: 1 });
  const work = message.all('live-work')[0];
  assert.equal(work.open, true);
  assert.match(work.textContent, /写动作专家.*178.*提示消息.*msg/);
  const note = '我会用一条通知来演示。';
  live.onEvent({ type: 'text', text: note.slice(0, 4) });
  tick();
  assert.ok(message.textContent.includes(note.slice(0, 4)));
  live.onEvent({ type: 'text', text: note.slice(4) });
  live.onEvent({ type: 'tool', name: 'proposeAction' });
  assert.ok(work.open && work.textContent.includes(note));
  live.onEvent({ type: 'validated' });
  live.finish('done', 30, note);
  assert.equal(work.open, true);
  assert.match(work.textContent, /一条通知.*已检查步骤和变量/);
  assert.equal(message.all('agent-reply').length, 1);
});

test('补交、查阅和纠错实时可见，手动收起后不被下一轮强行展开', (t) => {
  const { message, turn } = view(t);
  const live = turn();
  live.onEvent({ type: 'text', text: '这就提交。' });
  live.onEvent({ type: 'resubmit' });
  live.onEvent({ type: 'round', round: 2 });
  live.onEvent({ type: 'modules', items: [{ name: '提示消息', key: 'sys:notify' }] });
  live.onEvent({ type: 'repair', repeated: 1, message: '缺少参数' });
  const work = message.all('live-work')[0];
  assert.equal(work.open, true);
  assert.match(work.textContent, /这就提交.*完整方案.*查阅了 提示消息.*缺少参数/);
  work.open = false;
  live.onEvent({ type: 'round', round: 3, correcting: true });
  live.onEvent({ type: 'validated', fromText: true });
  live.finish('done', 40);
  assert.equal(work.open, false);
  assert.match(message.textContent, /已完成 2 次工具调用/);
});

test('非流式回复共用正文与复制操作，纯文字答复结束后折叠查阅和修复记录', async (t) => {
  const { message, copied, turn } = view(t);
  const live = turn();
  live.onEvent({ type: 'round', round: 1 });
  live.onEvent({ type: 'text', text: '开始检查' });
  live.onEvent({ type: 'tool', name: 'searchModules' });
  live.onEvent({ type: 'search', query: '测试', matches: ['写入'] });
  live.onEvent({ type: 'repair', message: '缺少参数', repeated: 1 });
  live.onEvent({ type: 'round', round: 2 });
  live.finish('done', 123, '### 已完成');
  const group = message.all('live-work')[0];
  assert.equal(group.tagName, 'DETAILS');
  assert.ok(!group.open);
  assert.match(group.textContent, /工作过程.*开始检查.*写入.*缺少参数/);
  assert.equal(group.all('H3').length, 0);
  assert.equal(message.all('H3')[0].textContent, '已完成');
  await message.all('BUTTON')[0].onclick();
  assert.deepEqual(copied, ['### 已完成']);
  navigator.clipboard.writeText = () => { throw new Error('denied'); };
  await message.all('BUTTON')[0].onclick();
  assert.equal(message.all('BUTTON')[0].title, '复制失败');
});

test('没有公开回复的动作或失败轮次不展示复制回复按钮', (t) => {
  const { message, turn } = view(t);
  const live = turn();
  live.onEvent({ type: 'validated' });
  live.finish('done', 60);
  turn().finish('error');
  assert.equal(message.all('BUTTON').length, 0);
});

test('模型拒绝后工作过程保留展开状态或用户自己的折叠选择', (t) => {
  const { message, turn } = view(t);
  for (const open of [true, false]) {
    const live = turn();
    live.onEvent({ type: 'expert', count: 178 });
    const work = message.all('live-work').at(-1);
    if (!open) work.open = false;
    live.onEvent({ type: 'declined' });
    live.finish('error');
    assert.equal(work.open, open);
    assert.match(work.textContent, /拒绝/);
  }
});

test('未兑现的提交说明只归入工作过程，失败时不把它作为可复制的答复', (t) => {
  const { message, turn } = view(t);
  const live = turn();
  live.onEvent({ type: 'round', round: 1 });
  live.onEvent({ type: 'text', text: '马上提交。' });
  live.onEvent({ type: 'round', round: 2 });
  live.onEvent({ type: 'text', text: '已提交方案，请确认。' });
  live.onEvent({ type: 'incomplete' });
  live.finish('error');
  const work = message.all('live-work')[0];
  assert.equal(work.all('agent-reply').length, 2);
  assert.ok(!work.open);
  assert.equal(message.all('BUTTON').length, 0);
});

test('未闭合的围栏保持文本，长列表超出渲染预算后保留剩余正文', (t) => {
  const { message } = view(t);
  writePublicText(message, '~~~html\n<img src=x>\n[脚本](javascript:alert(1))');
  assert.equal(message.all('PRE')[0].textContent, '<img src=x>\n[脚本](javascript:alert(1))');
  assert.equal(message.all('IMG').length + message.all('A').length, 0);
  writePublicText(message, '- 项目\n'.repeat(1500) + '最后一行');
  assert.equal(message.all('LI').length, 1000);
  assert.ok(message.textContent.endsWith('最后一行'));
});
test('预览从编译结果读取输入输出和步骤用途，兼容表达式、变量去重与无备注情况', () => {
  const steps = normalizeSteps(compileProposal(cleanPlan, catalog).steps, catalog, { remaining: 80 });
  assert.deepEqual(bindings(steps[1]), { inputs: ['选中文本'], outputs: ['非空行', '有内容'] });
  assert.equal(purpose(steps[1]), cleanPlan.steps[1].note);
  const paste = steps[2].branches[0].steps[1];
  assert.equal(purpose({ ...paste, note: '' }), catalog['sys:outputtext'].inputEnums.method.paste);
  assert.deepEqual(bindings({ inputs: [{ value: '$$使用{数据}和{标题}' }, { variable: '数据' }, { value: '{字面量}' }],
    outputs: [] }), { inputs: ['数据', '标题'], outputs: [] });
});
test('失败提示解释 C# 运行模式、真实结果和正则匹配输出，隐藏内部地址', () => {
  const issue = { runner: 'sys:csscript', kind: 'mode', mode: 'normal_roslyn', field: 'resp', direction: 'outputs' };
  const message = failureExplanation(issue, catalog);
  assert.match(message, /普通模式.*resp.*rtn/);
  assert.doesNotMatch(message, /steps\[|normal_roslyn/);
  assert.match(failureExplanation({ ...issue, runner: 'sys:regexextract', field: 'output', kind: 'unknown',
    options: ['matches', 'match1'] }, catalog), /全部匹配.*matches.*match1/);
});
