import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { describe, findModules, moduleHints } from '../agent/module-search.mjs';
import { clipboardPlan, clipboardPrompt } from '../fixtures/clipboard-urls.mjs';
import { compileProposal } from '../public/agent-plan.js';
import { openDocument } from '../public/studio-model.js';
import { flattenSteps } from '../public/model.js';

const catalog = JSON.parse(await readFile(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));
const keys = (query) => findModules(catalog, query).map((result) => result.key);
const task = clipboardPrompt;

test('整句、短词与多语言同义词能找到列表去重，独立枚举或参数词精确匹配真实模块', () => {
  for (const query of [
    '去重', '去除重复项', '去掉列表中重复的元素', '只保留第一次出现的值', '列表长度', '列表计数',
    'deduplicate', 'remove duplicates', 'unique', 'distinct', '重複を削除', '중복 제거',
    'filterByEnds', 'filterOutItems', 'sys:ListOperations', 'length',
  ]) assert.equal(keys(query)[0], 'sys:listoperations', query);
  for (const query of ['提取所有网址', '返回所有匹配的结果', '正则表达式', 'matches', 'getGroup', '所有匹配列表']) {
    assert.equal(keys(query)[0], 'sys:regexextract', query);
  }
  assert.equal(keys('重复执行')[0], 'sys:repeat');
  assert.equal(keys('打开网址')[0], 'sys:openurl');
  assert.equal(keys('读取剪贴板文本')[0], 'sys:getclipboardtext');
  assert.equal(keys('写回剪贴板')[0], 'sys:writeclipboard');
  assert.equal(keys('选中文本')[0], 'sys:getselectedtext');
  assert.deepEqual(moduleHints(catalog, '谢谢'), []);
});

test('自由演示使用目录中的通知参数，明确功能、缺少通知模块时不补入无关候选', () => {
  const demo = moduleHints(catalog, '随便写个测试动作');
  assert.deepEqual(demo.map((item) => item.key), ['sys:notify']);
  assert.equal(demo[0].inputs.msg, 'Text');
  assert.deepEqual(moduleHints({}, '随便写个测试动作'), []);
  const specific = moduleHints(catalog, '写个测试动作，先读取剪贴板文本');
  assert.ok(specific.some((item) => item.key === 'sys:getclipboardtext'));
  assert.ok(!specific.some((item) => item.key === 'sys:notify'));
});

test('查阅缺失的独立模块会建议目录候选，保留名称、参数和真实枚举，忽略非系统模块', () => {
  const unknown = describe(catalog, 'sys:distinct');
  assert.ok(unknown.error);
  assert.deepEqual(unknown.suggestions[0], { key: 'sys:listoperations', name: catalog['sys:listoperations'].name });
  const list = describe(catalog, ' ListOperations ');
  const options = list.inputs.find((p) => p.key === 'type').options;
  assert.ok(options.includes('distinct') && options.includes('filterByEnds'));
  assert.ok(list.outputs.some((p) => p.key === 'length' && p.type === 'Integer'));
  assert.equal(describe(catalog, 'csscript').inputs.find((p) => p.key === 'script').defaultValue, undefined);
  const small = { 'custom:distinct': { name: '去重' }, 'sys:other': {
    name: '其他', inputDefinitions: [{ key: 'uniqueParameter', type: 'Enum' }],
    inputEnums: { uniqueParameter: { actualOption: '特殊选项' } },
  } };
  for (const query of ['uniqueParameter', 'actualOption', '特殊选项']) {
    assert.deepEqual(findModules(small, query), [{ key: 'sys:other', name: '其他' }]);
  }
  assert.deepEqual(findModules(small, '去重'), []);
  assert.deepEqual(moduleHints(small, '去重'), []);
});

test('列表和剪贴板按所选操作说明并检查必填项', () => {
  const fields = (key) => Object.fromEntries(describe(catalog, key).inputs.map((p) => [p.key, p]));
  const list = fields('listoperations');
  assert.equal(list.list.required, true);
  assert.equal(list.list2.when, 'type=concat');
  assert.equal(list.list2.required, true);
  assert.match(describe(catalog, 'listoperations').note, /distinct.*value.*List.*length/);
  const copy = fields('writeclipboard');
  assert.equal(copy.input.when, 'type=auto');
  assert.equal(copy.html.when, 'type=html');
  assert.equal(copy.customFormat.when, 'type=custom');
  assert.equal(copy.imageVar.when, 'type=image');
  assert.equal(copy.imageVar.required, true);
  assert.equal(copy.successMsg.required, undefined);
  assert.match(copy.text.when, /html/);
  assert.equal(copy.text.requiredWhen, 'type=text|rtf|csv|custom');

  const compile = (runner, inputs) => compileProposal({
    title: '条件参数', variables: [{ name: '条目', type: 'List' }], steps: [{ runner, inputs }],
  }, catalog);
  const concat = { type: 'concat', list: { var: '条目' } };
  assert.throws(() => compile('sys:listoperations', concat), /list2/);
  assert.doesNotThrow(() => compile('sys:listoperations', { ...concat, list2: concat.list }));
  const write = (inputs) => compile('sys:writeclipboard', inputs);
  assert.doesNotThrow(() => write({ type: 'html', html: '<b>测试</b>' }));
  assert.doesNotThrow(() => write({ type: 'clearHistory' }));
  assert.throws(() => write({ type: 'custom', text: '值' }), /customFormat/);
  assert.throws(() => write({ type: 'custom', customFormat: '格式' }), /text/);
  assert.throws(() => write({ type: 'image' }), /imageVar/);
});

test('选中文本清理优先推荐内置文本模块，支持逐行裁剪后去空行和回填原选区', () => {
  const prompt = '获取选中的文本，删除空行和每行首尾的空格，再替换原文。';
  const hints = moduleHints(catalog, prompt);
  const byId = Object.fromEntries(hints.map((hint) => [hint.key, hint]));
  assert.ok(Buffer.byteLength(JSON.stringify(hints)) <= 3200);
  assert.deepEqual(new Set(Object.keys(byId)), new Set([
    'sys:getselectedtext', 'sys:strreplace', 'sys:stringprocess', 'sys:outputtext',
  ]));
  const get = byId['sys:getselectedtext'];
  assert.equal(get.outputs.output, 'Text');
  assert.equal(get.defaults.stopIfFail, 'true');
  const replace = byId['sys:strreplace'];
  assert.equal(replace.defaults.type, 'single');
  for (const key of ['input', 'old', 'new', 'useRegex', 'multiLine', 'escapeOld']) assert.ok(replace.inputs[key]);
  assert.equal(replace.outputs.output, 'Text');
  assert.match(replace.note, /multiLine=true/);
  const process = byId['sys:stringprocess'];
  assert.ok(process.options.method.includes('removeEmptyLine'));
  assert.match(process.note, /整段/);
  const paste = byId['sys:outputtext'];
  assert.equal(paste.defaults.method, 'paste');
  assert.equal(paste.inputs.content, 'Text');
  assert.match(paste.note, /空内容/);
  assert.equal(keys('删除空白行')[0], process.key);
  assert.equal(keys('按行去空格')[0], replace.key);
  assert.equal(keys('正则替换')[0], replace.key);
  assert.equal(keys('覆盖选区')[0], paste.key);
  assert.equal(keys('trim each line')[0], replace.key);
  assert.ok(!keys(prompt + '不用 C#').includes('sys:csscript'));

  const { steps } = compileProposal({
    title: '清理选中文字',
    variables: ['选文', '已修剪', '结果'].map((name) => ({ name, type: 'Text' })),
    steps: [
      { runner: get.key, outputs: { output: '选文' } },
      { runner: replace.key, inputs: { type: 'single', input: { var: '选文' },
        old: '^[^\\S\\r\\n]+|[^\\S\\r\\n]+(?=\\r?$)', new: '', useRegex: 'true', multiLine: 'true',
        escapeOld: 'false' }, outputs: { output: '已修剪' } },
      { runner: process.key, inputs: { data: { var: '已修剪' }, method: 'removeEmptyLine' }, outputs: { output: '结果' } },
      { runner: paste.key, inputs: { method: 'paste', content: { var: '结果' } } },
    ],
  }, catalog);
  const pattern = new RegExp(steps[1].inputParams.old.value, 'gm');
  const text = '  第一 行 \r\n \t \r\n\t第二行  \n\n  末行\t';
  const trimmed = text.replace(pattern, steps[1].inputParams.new.value);
  assert.equal(trimmed.split(/\r\n|\r|\n/).filter(Boolean).join('\r\n'), '第一 行\r\n第二行\r\n末行');
  assert.equal(steps[3].inputParams.content.varKey, steps[2].outputParams.output);
});

test('C# 查询能区分三种模式的输入和返回端口，不会建议虚构的 output 或下发脚本模板', () => {
  for (const query of ['C#', 'csharp', 'Roslyn', 'sys:csscript']) assert.equal(keys(query)[0], 'sys:csscript');
  const [summary] = moduleHints(catalog, 'C#');
  const info = describe(catalog, 'csscript');
  assert.doesNotMatch(info.description, /应包含主函数/);
  assert.equal(summary.defaults.mode, 'normal_roslyn');
  assert.equal(summary.defaults.waitResp, 'true');
  assert.equal(summary.outputs.output, undefined);
  assert.match(summary.note, /没有 output/);
  assert.match(summary.note, /waitResp=false/);
  for (const [mode, script, result, type] of [
    ['normal_roslyn', 'script', 'rtn', 'Any'],
    ['low_permission_roslyn', 'scriptForLp', 'resp', 'Text'],
    ['generate_assembly', 'scriptForAssembly', 'rtnAssembly', 'Object'],
    ['generate_assembly', 'scriptForAssembly', 'assemblyPath', 'Text'],
  ]) {
    assert.ok(summary.options.mode.includes(mode));
    assert.equal(summary.inputs[script], 'Text');
    assert.equal(summary.outputs[result], type);
    const input = info.inputs.find((port) => port.key === script);
    assert.equal(input.when, 'mode=' + mode);
    assert.equal(input.defaultValue, undefined);
    const output = info.outputs.find((port) => port.key === result);
    assert.equal(output.when, 'mode=' + mode);
    assert.ok(output.description);
  }
  const sample = { 'sys:csscript': { inputDefinitions: [{ key: 'script', type: 'Text', defaultValue: 'untrusted' }] } };
  assert.doesNotMatch(JSON.stringify(describe(sample, 'csscript')), /untrusted/);
  assert.doesNotMatch(JSON.stringify([summary, info]), /public static|using System|return new/);
});

test('查阅保留有界的参数说明和关键默认值，明确普通替换与批量替换的依赖', () => {
  const info = describe(catalog, 'strreplace');
  const inputs = Object.fromEntries(info.inputs.map((port) => [port.key, port]));
  assert.equal(inputs.old.when, 'type=single');
  assert.equal(inputs.batchReplaceData.when, 'type=batch');
  assert.equal(inputs.escapeOld.defaultValue, 'false');
  assert.equal(inputs.replaceEscapes.defaultValue, 'true');
  assert.match(inputs.multiLine.description, /行首/);
  for (const key of Object.keys(catalog).filter((key) => key.startsWith('sys:'))) {
    assert.ok(Buffer.byteLength(JSON.stringify(describe(catalog, key))) <= 8192, key);
  }
});

test('首轮候选只使用真实目录的键、类型与选项，不带用户原文和长模板', () => {
  for (const query of [
    task, '剪贴板网址提取去重写回通知',
    'Read clipboard, extract all URLs, remove duplicates, join with newlines, copy back and notify count',
    'クリップボードからURLを抽出して重複を削除し一行ずつコピーして通知',
    '클립보드에서 URL 추출, 중복 제거 후 한 줄씩 복사하고 알림',
  ]) {
    const hints = moduleHints(catalog, query + ' private-example');
    assert.ok(hints.length <= 6 && Buffer.byteLength(JSON.stringify(hints)) <= 3200);
    assert.doesNotMatch(JSON.stringify(hints), /private-example|defaultValue/);
    assert.deepEqual(new Set(hints.map((item) => item.key)), new Set([
      'sys:getclipboardtext', 'sys:regexextract', 'sys:listoperations', 'sys:joinlist', 'sys:writeclipboard', 'sys:notify',
    ]), query);
    for (const item of hints) {
      const source = catalog[item.key];
      assert.equal(item.name, source.name);
      for (const dir of ['input', 'output']) {
        for (const [key, type] of Object.entries(item[dir + 's'])) {
          assert.equal(source[dir + 'Definitions'].find((field) => field.key.trim() === key)?.type, type);
        }
      }
      for (const [key, options] of Object.entries(item.options ?? {})) {
        assert.ok(options.every((option) => Object.hasOwn(source.inputEnums[key], option)));
      }
    }
  }
  assert.ok(moduleHints(catalog, 'filterByEnds')[0].options.type.includes('filterByEnds'));
  assert.equal(moduleHints(catalog, 'filterOutItems')[0].outputs.filterOutItems, 'Any');
  assert.ok(keys(task).length <= 16);
  assert.ok(keys(task).includes('sys:listoperations'));
});

test('按提示可编译剪贴板网址提取、去重、分行写回和数量通知，无匹配分支保留原剪贴板', () => {
  const hints = Object.fromEntries(moduleHints(catalog, task).map((hint) => [hint.key, hint]));
  const list = hints['sys:listoperations'];
  const regex = hints['sys:regexextract'];
  assert.equal(list.outputs.length, 'Integer');
  assert.equal(list.outputs.value, 'Any');
  assert.equal(list.options.type[0], 'distinct');
  assert.match(list.note, /去重后数量/);
  assert.equal(regex.outputs.matches, 'List');
  assert.ok(regex.options.getGroup.includes('0'));
  assert.match(regex.note, /无匹配/);
  const compiled = compileProposal(clipboardPlan, catalog);
  const branch = compiled.steps[2];
  assert.deepEqual(branch.ifSteps.map((step) => step.stepRunnerKey),
    ['sys:listoperations', 'sys:joinlist', 'sys:writeclipboard', 'sys:notify']);
  assert.deepEqual(branch.elseSteps.map((step) => step.stepRunnerKey), ['sys:notify']);
});

test('示例 JSON 经真实导入和导出路径往返，步骤、变量与提议编译结果一致', async () => {
  const source = await readFile(new URL('../examples/剪贴板网址去重.json', import.meta.url), 'utf8');
  const doc = openDocument(source, undefined, catalog);
  assert.equal(doc.type, 1);
  assert.equal(doc.composite, true);
  const { title, description, variables, steps } = compileProposal(clipboardPlan, catalog);
  assert.equal(doc.root.presentation.title, title);
  assert.equal(doc.root.presentation.description, description);
  assert.deepEqual(doc.payload.variables, variables);
  assert.deepEqual(doc.payload.steps, steps);
  const scope = doc.model().scopes[0];
  assert.equal(scope.variables.length, 6);
  assert.equal(flattenSteps(scope.steps).length, 8);
  assert.deepEqual(JSON.parse(doc.serialize()), JSON.parse(source));
  const [, extract, branch] = steps;
  assert.equal(extract.inputParams.stopIfFail.value, 'false');
  assert.equal(branch.inputParams.condition.varKey, extract.outputParams.isSuccess);
  const [unique, join, write, notify] = branch.ifSteps;
  assert.equal(unique.inputParams.list.varKey, extract.outputParams.matches);
  assert.equal(unique.inputParams.type.value, 'distinct');
  assert.equal(join.inputParams.list.varKey, unique.outputParams.value);
  assert.equal(join.inputParams.separator.value, '\\r\\n');
  assert.equal(join.inputParams.escapeSeparator.value, 'true');
  assert.equal(write.inputParams.text.varKey, join.outputParams.output);
  assert.ok(notify.inputParams.msg.value.includes('{' + unique.outputParams.length + '}'));
  const pattern = new RegExp(extract.inputParams.pattern.value, 'gi');
  const input = 'https://example.com/a?b=1，https://example.com/a?b=1\nwww.example.org。HTTP://example.net/';
  const output = [...new Set(input.match(pattern))];
  assert.deepEqual(output, ['https://example.com/a?b=1', 'www.example.org', 'HTTP://example.net/']);
  assert.equal('没有链接'.match(pattern), null);
});
