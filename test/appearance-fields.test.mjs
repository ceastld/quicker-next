import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appearanceField } from '../public/appearance-fields.js';

const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url)));

// 只模拟编辑器用到的节点事件，验证草稿边界、输入合并和生成值，不依赖 GUI。
class Node {
  constructor(tag) { this.tag = tag; }
  children = [];
  style = {};
  isConnected = true;
  setAttribute(key, value) { this[key] = value; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose(); }
  remove() { this.isConnected = false; }
  all() { return [this, ...this.children.flatMap((node) => node.all())]; }
  typeIn(value) { this.value = value; this.oninput(); }
}
function setup(ctx) {
  const body = new Node('body');
  globalThis.document = { createElement: (tag) => new Node(tag), body };
  globalThis.Option = class extends Node { constructor(text, value) { super('option'); this.value = value; } };
  ctx.after(() => { delete globalThis.document; delete globalThis.Option; });
  return (runner, key, value) => {
    const writes = [];
    const field = appearanceField({ runner, key, label: key, value, onChange: (...args) => writes.push(args) });
    const [raw, open] = field.children;
    return { raw, writes, open, edit() {
      open.onclick();
      const dialog = body.children.at(-1);
      const nodes = dialog.all();
      const get = (name) => nodes.find((node) => node['aria-label'] === name)
        ?? nodes.find((node) => node.textContent === name);
      return { dialog, nodes, get, apply: get('应用') };
    } };
  };
}

test('按目录的模块与键匹配，只接管明确支持的文本字段', (ctx) => {
  setup(ctx);
  const counts = {};
  for (const [runner, step] of Object.entries(catalog)) {
    for (const { key, type, defaultValue } of step.inputDefinitions || []) {
      const field = appearanceField({ runner, key, label: key, value: defaultValue ?? '' });
      if (!field) continue;
      assert.equal(type, 'Text', runner + '.' + key);
      const title = field.children[1].title;
      counts[title] = (counts[title] || 0) + 1;
    }
  }
  assert.deepEqual(counts, { 选择颜色: 19, 选择字体: 7, 编辑坐标: 7, 编辑区域: 11 });
  for (const [runner, key, value] of [
    ['custom:test', 'color', '#123456'], ['sys:aftereffectscontrol', 'font', 'ArialMT'],
    ['sys:showtext', 'fontSize', '18'], ['sys:pinimage', 'rect', '0,0\n10,10'],
    ['sys:color', 'colorStr', { expr: 'test' }], ['sys:mouse', 'bmpColorError', '10'],
  ]) assert.equal(appearanceField({ runner, key, value }), null);
});

test('ARGB 在 CSS 预览时转换顺序，取消或关闭不写回，连续输入携带原节点', (ctx) => {
  const { raw, open, writes, edit } = setup(ctx)('SYS:COLOR', 'colorStr', '#40123456');
  assert.equal(open.children[0].children[0].style.backgroundColor, '#12345640');
  const first = edit();
  first.get('#EF4444').onclick();
  first.get('取消').onclick();
  assert.equal(first.dialog.isConnected, false);
  assert.equal(raw.value, '#40123456');
  assert.deepEqual(writes, []);
  raw.typeIn('$={颜色}');
  raw.typeIn('rgba(12, 34, 56, 0.5)');
  assert.deepEqual(writes, [['$={颜色}', raw], [raw.value, raw]]);
  const second = edit();
  assert.equal(second.apply.disabled, true);
  assert.equal(second.get('不透明度（0–255）').value, '127');
  second.get('不透明度（0–255）').typeIn('0');
  second.get('#2563EB').onclick();
  second.apply.onclick();
  assert.equal(raw.value, '#002563EB');
  assert.deepEqual(writes.at(-1), ['#002563EB']);
  assert.equal(writes.length, 3);
});

test('二维码生成八位颜色，窗口边框只选择 RGB，也可隐藏；自定义值不被打开操作覆盖', (ctx) => {
  const field = setup(ctx);
  for (const [runner, key, original, button, expected] of [
    ['createqrcode', 'darkColor', '', '#FFFFFF', '#FFFFFFFF'],
    ['windowoperations', 'borderColor', '#33000000', '#FFFFFF', '#FFFFFF'],
    ['windowoperations', 'borderColor', '', '隐藏边框', 'none'],
    ['searchbmp', 'color', 'Red', '#FFFFFF', '#FFFFFF'],
  ]) {
    const { edit, writes } = field('sys:' + runner, key, original);
    const { get, apply } = edit();
    assert.equal(get('颜色值').value, original);
    if (runner !== 'createqrcode') assert.equal(get('不透明度（0–255）'), undefined);
    get(button).onclick();
    assert.deepEqual(writes, []);
    apply.onclick();
    assert.deepEqual(writes, [[expected]]);
  }
});

test('取色模块兼容两种 CMYK、简写 ARGB 与透明色，打开预览保持原文', (ctx) => {
  const field = setup(ctx);
  for (const [value, preview] of [
    ['CMYK(0,100,100,0)', '#FF0000FF'], ['cmyk:0,0,0,50', '#7F7F7FFF'],
    ['#8123', '#11223388'], ['Transparent', '#FFFFFF00'],
  ]) {
    const { edit, open, writes } = field('sys:color', 'colorStr', value);
    assert.equal(open.children[0].children[0].style.backgroundColor, preview);
    const { get, dialog } = edit();
    assert.equal(get('颜色值').value, value);
    dialog.close();
    assert.deepEqual(writes, []);
  }
});

test('多字体字段只替换首选字体，单字体不拼接，旧窗口不回写失效节点', (ctx) => {
  const field = setup(ctx);
  for (const [runner, expected] of [['sys:waitkeyboard', 'Consolas, 微软雅黑'], ['sys:pdf', 'Consolas']]) {
    const { edit, raw, writes } = field(runner, 'fontFamily', 'Arial, 微软雅黑');
    const { get, apply } = edit();
    get('Consolas').onclick();
    assert.equal(get('字体名称').value, expected);
    apply.onclick();
    assert.deepEqual(writes, [[expected]]);
    const next = edit();
    next.get('字体名称').typeIn('Some Font');
    raw.isConnected = false;
    next.apply.onclick();
    assert.equal(writes.length, 1);
  }
});

test('坐标逐轴区分整数和百分比，保留负值与四元区域；取色、截图拒绝百分比', (ctx) => {
  const field = setup(ctx);
  const mouse = field('sys:mouse', 'xyForWin', '-30，25.5%');
  const point = mouse.edit();
  assert.equal(point.get('Y 的单位').value, '%');
  point.get('X').typeIn('-15.5');
  assert.equal(point.apply.disabled, true);
  point.get('X').typeIn('-15');
  point.apply.onclick();
  assert.deepEqual(mouse.writes, [['-15,25.5%']]);
  const area = field('sys:windowoperations', 'area', '25%,25%,75%,75%').edit();
  area.get('左边界').typeIn('90');
  assert.equal(area.apply.disabled, true);
  area.get('左边界 的单位').value = '';
  area.get('左边界 的单位').onchange();
  assert.equal(area.apply.disabled, false);
  const capture = field('sys:longscreenshot', 'preSelectArea', '0,0,100,100').edit();
  capture.get('下边界').typeIn('0');
  assert.equal(capture.apply.disabled, true);
  capture.get('下边界').typeIn('1');
  assert.equal(capture.apply.disabled, false);
  for (const [runner, key, value, axis, expected] of [
    ['color', 'location', '0,0', 'X', '-5,0'],
    ['screencapturepro', 'preSelectArea', '0,0,50,60', '左边界', '-5,0,50,60'],
    ['pinimage', 'rect', '0,0,100,200', '左边界', '-5,0,100,200'],
  ]) {
    const { edit, writes } = field('sys:' + runner, key, value);
    const { get, apply } = edit();
    assert.equal(get(axis + ' 的单位'), undefined);
    for (const invalid of ['2%', '3.4', '2147483648', '']) {
      get(axis).typeIn(invalid);
      assert.equal(apply.disabled, true);
    }
    get(axis).typeIn('-5');
    apply.onclick();
    assert.deepEqual(writes, [[expected]]);
  }
});
