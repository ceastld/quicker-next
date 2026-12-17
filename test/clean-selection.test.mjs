import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { cleanPlan, cleanPrompt } from '../fixtures/clean-selection.mjs';
import { compileProposal } from '../public/agent-plan.js';
import { flattenSteps } from '../public/model.js';
import { openDocument } from '../public/studio-model.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const example = await readFile(new URL('../examples/清理选中文本.json', import.meta.url), 'utf8');
const proposal = compileProposal(cleanPlan, catalog);
const [read, extract, guard] = proposal.steps;
const [join, paste] = guard.ifSteps;

test('清理选中文本样例可直接导入，变量、步骤和备注与目录编译结果一致', () => {
  assert.equal(cleanPrompt, '获取选中的文本，删除空行和每行首尾的空格，再替换原文。');
  const doc = openDocument(example, undefined, catalog);
  assert.equal(doc.type, 1);
  assert.equal(doc.composite, true);
  assert.equal(doc.root.presentation.title, proposal.title);
  assert.equal(doc.root.presentation.description, proposal.description);
  assert.deepEqual(doc.payload.variables, proposal.variables);
  assert.deepEqual(doc.payload.steps, proposal.steps);
  assert.deepEqual(JSON.parse(doc.serialize()), JSON.parse(example));
  const steps = flattenSteps(doc.model().scopes[0].steps);
  assert.deepEqual(steps.map((step) => step.key), [
    'sys:getselectedtext', 'sys:regexextract', 'sys:simpleif', 'sys:joinlist', 'sys:outputtext',
  ]);
  for (const step of steps) assert.ok(step.data.note.trim());
});

test('读取纯文本，按匹配值取列表，有内容才粘贴且不追加回车', () => {
  assert.equal(read.inputParams.format.value, 'UnicodeText');
  assert.equal(read.inputParams.tryNoClipboard.value, 'false');
  assert.equal(read.inputParams.useActionParam.value, 'false');
  assert.equal(read.inputParams.stopIfFail.value, 'true');
  assert.equal(extract.inputParams.data.varKey, read.outputParams.output);
  assert.equal(extract.inputParams.getGroup.value, '0');
  assert.equal(extract.inputParams.rightToLeft.value, 'false');
  assert.equal(extract.inputParams.stopIfFail.value, 'false');
  assert.equal(guard.inputParams.condition.varKey, extract.outputParams.isSuccess);
  assert.equal(join.inputParams.list.varKey, extract.outputParams.matches);
  assert.equal(join.inputParams.escapeSeparator.value, 'true');
  assert.equal(paste.inputParams.content.varKey, join.outputParams.output);
  assert.equal(paste.inputParams.method.value, 'paste');
  assert.equal(paste.inputParams.appendReturn.value, 'false');
});

// 只模拟此样例使用的正则取值与分隔符转义。null 表示不进入粘贴分支。
function pasteContent(text) {
  const lines = text.match(new RegExp(extract.inputParams.pattern.value, 'gu'));
  if (!lines) return null;
  const separator = join.inputParams.separator.value.replaceAll('\\r', '\r').replaceAll('\\n', '\n');
  return lines.join(separator);
}

test('兼容 CRLF、LF 和混合换行，去除首尾空白及空白行，保留单字、行内空格和重复行', () => {
  for (const newline of ['\r\n', '\n', '\r']) {
    const input = ['', '   甲   乙 \t', '\t', '　单　', '', '　甲   乙', '  A\tB ', ''].join(newline);
    assert.equal(pasteContent(input), '甲   乙\r\n单\r\n甲   乙\r\nA\tB');
  }
  assert.equal(pasteContent(' \t a \n\n b \r\n \r\n c\t\r'), 'a\r\nb\r\nc');
  assert.equal(pasteContent('  只保留一行  '), '只保留一行');
});

test('空内容及纯空白选区不触发粘贴', () => {
  for (const text of ['', ' ', '\t\r\n　\n', '\r\n\r\n', '\u00a0　\t   ']) {
    assert.equal(pasteContent(text), null);
  }
});
