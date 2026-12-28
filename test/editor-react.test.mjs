import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandForm, CommandPreview } from '../public/command-form.js';
import { operationFields } from '../public/operation-form.js';
import { PagePreview } from '../public/panels.js';
import { Appearance, Settings, StepFields } from '../public/studio-fields.js';
import { newCommand, newAction, openDocument } from '../public/studio-model.js';
import { makeViewer } from '../public/model.js';
import { listDrafts } from '../public/drafts.js';

const render = (Component, props) => renderToStaticMarkup(h(Component, props));

test('React 指令预览和设置共用原文，保留非标准触发键和未知字段', () => {
  const data = newCommand();
  data.CmdText = '<img src=x>';
  data.TriggerKey = 249;
  data.Operation.OperationPayload.Content = '<script>alert(1)</script>';
  data.Unknown = { retained: 42 };
  const original = JSON.stringify(data);
  const doc = openDocument(original, { type: 3 }, {});
  const props = { doc, model: doc.model({}), items: [] };
  const preview = render(CommandPreview, props);
  assert.match(preview, /&lt;img src=x&gt;/);
  assert.match(preview, /&lt;script&gt;/);
  assert.doesNotMatch(preview, /<script>/);
  assert.match(render(CommandForm, props), /option value="249" selected=""/);
  assert.match(renderToStaticMarkup(operationFields({ payload: doc.payload, operationType: props.model.operationType })), /&lt;script&gt;/);
  assert.deepEqual(JSON.parse(doc.serialize()), data);
});

test('React 属性面板保留原始备注、禁用状态及延迟', () => {
  const data = newAction(true);
  Object.assign(data.operationPayload.steps[0], { note: '正文<&>', disabled: true, delayMs: 321 });
  const doc = openDocument(JSON.stringify(data), { type: 1 }, {});
  const model = doc.model({});
  const scope = model.scopes[0];
  const context = { doc, model, scope, step: scope.steps[0], items: [], title: data.presentation.title };
  const form = render(StepFields, { context });
  assert.match(form, /正文&lt;&amp;&gt;/);
  assert.match(form, /value="321"/);
  assert.match(form, /type="checkbox" checked=""/);
  assert.match(render(Appearance, context), /整理选中文本/);
  assert.match(render(Settings, context), /限制同时运行多个实例/);
  assert.deepEqual(JSON.parse(doc.serialize()), data);
});

test('唯一的条件输入直接显示，输入和输出并存时按方向恢复折叠', () => {
  const data = newAction(true);
  const step = data.operationPayload.steps[1];
  step.inputParams.condition.value = '$=var x = {选中文本};\r\nreturn x != null;';
  const collapsed = new Set(['input']);
  function fields() {
    const doc = openDocument(JSON.stringify(data), { type: 1 }, {});
    const model = doc.model({});
    const scope = model.scopes[0];
    const form = render(StepFields, { context: { step: scope.steps[1], scope, model, items: [], collapsed } });
    assert.deepEqual(JSON.parse(doc.serialize()), data);
    return form;
  }
  const single = fields();
  assert.doesNotMatch(single, /<details/);
  assert.match(single, /st-single-param/);
  step.inputParams.extra = { varKey: '选中文本' };
  step.outputParams = { output: '结果' };
  const multiple = fields();
  assert.match(multiple, /<details class="step-section"><summary[^>]*>输入参数<small>2<\/small>/);
  assert.match(multiple, /<details class="step-section" open=""><summary[^>]*>输出变量<small>1<\/small>/);
  step.inputParams['<test>'] = { value: 0 };
  assert.match(fields(), /<details class="step-section"><summary[^>]*>输入参数<small>3<\/small>.*&lt;test&gt;/);
});

test('React 动作页预览仅把已同步的动作显示为可打开按钮', () => {
  const model = makeViewer({ type: 11 }, JSON.stringify({ ActionRecords: ['A', 'B', null] }));
  const page = render(PagePreview, { model, items: [{ type: 1, id: 'a', title: '打开文件', key: '1:a' }] });
  assert.equal(page.match(/<button/g)?.length, 1);
  assert.match(page, /打开文件/);
  assert.match(page, /page-cell occupied missing/);
  assert.equal(page.match(/class="page-cell/g)?.length, 16);
});

test('无需加载编辑器即可列出所属账号的草稿，跳过损坏项', () => {
  const rows = {
    'one:old': '{"content":"a","time":1}',
    'one:broken': '{',
    'one:new': '{"content":"b","time":3}',
    'another:draft': '{"content":"other","time":5}',
  };
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { ...rows, getItem: (key) => rows[key] } });
    const result = listDrafts('one:');
    assert.equal(result.failed, true);
    assert.deepEqual(result.drafts.map(({ key }) => key), ['one:new', 'one:old']);
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  }
});
