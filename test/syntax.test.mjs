import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parameterLanguage, syntaxParts } from '../public/syntax.js';
import { parameterLayout } from '../public/parameter-code.js';

const scope = { variables: [{ name: '原文' }, { name: '结果_2' }] };
const catalog = JSON.parse(readFileSync(new URL('../public/assets/step-catalog.json', import.meta.url), 'utf8'));

test('参数按原文逻辑行数布局，表达式、长单行和脚本使用整行宽度', () => {
  assert.deepEqual(parameterLayout('短文本'), { wide: false, lines: 1, rows: 2 });
  assert.equal(parameterLayout('$={原文}').wide, true);
  assert.equal(parameterLayout('$$模板 {原文}').wide, true);
  assert.deepEqual(parameterLayout('$=a\r\nb\rc\n'), { wide: true, lines: 4, rows: 4 });
  assert.deepEqual(parameterLayout('x'.repeat(900)), { wide: true, lines: 1, rows: 10 });
  assert.deepEqual(parameterLayout('x\n'.repeat(3000)), { wide: true, lines: 3001, rows: 20 });
  assert.deepEqual(parameterLayout('', 'csharp'), { wide: true, lines: 1, rows: 8 });
});

function tokenize(source, language = 'auto', context = scope) {
  const parts = syntaxParts(source, language, context);
  assert.equal(parts.map(([, text]) => text).join(''), source, language + ' 原文不应有增删或重排');
  return (color) => parts.filter(([type]) => type === color).map(([, text]) => text);
}

test('$= 表达式跨越字符串和多段中文变量后继续高亮，不吞掉相邻字符', () => {
  const source = '$="前🧩{原文} / {结果_2} / {未知} / {0} / {} 后" + {原文}.Trim()\r\n + Math.Max(42, 17)';
  const tokens = tokenize(source);
  assert.ok(tokens('keyword').includes('$='));
  assert.deepEqual(tokens('reference'), ['{原文}', '{结果_2}', '{原文}']);
  assert.deepEqual(tokens('unknown'), ['{未知}']);
  assert.ok(tokens('string').some((part) => part.includes('{0} / {} 后')));
  assert.deepEqual(tokens('function'), ['Trim', 'Max']);
  assert.deepEqual(tokens('number'), ['42', '17']);
  assert.deepEqual(tokens('operator'), ['+', '+']);
});

test('$$ 模板和绑定文本区分已知、内置与未定义变量，普通文本保留原样', () => {
  const text = '{原文}{结果_2}→{未定义}\n{_qk} / {_context} / {_eval} + 123';
  for (const [prefix, language] of [['$$', 'auto'], ['', 'binding']]) {
    const tokens = tokenize(prefix + text, language);
    assert.equal(tokens('reference').join(''), '{原文}{结果_2}{_qk}{_context}{_eval}');
    assert.deepEqual(tokens('unknown'), ['{未定义}']);
    assert.deepEqual(tokens('keyword'), prefix ? ['$$'] : []);
    assert.deepEqual(tokens('number'), []);
  }
  assert.deepEqual(syntaxParts(text, 'auto', scope), [['', text]]);
  assert.deepEqual(syntaxParts('{未定义}', 'binding'), [['reference', '{未定义}']]);
});

test('JSON 保留转义、长整数、缩进及字符串中的表达式字面量', () => {
  const literal = '"$={原文}\\n\\"路径\\\\\\u4e2d\\""';
  const source = '{\r\n  "编号": 900719925474099312345, "内容": ' + literal + ', "启用": true\r\n}';
  const tokens = tokenize(source, 'json');
  assert.deepEqual(tokens('number'), ['900719925474099312345']);
  assert.deepEqual(tokens('property'), ['"编号"', '"内容"', '"启用"']);
  assert.deepEqual(tokens('reference'), []);
  assert.deepEqual(tokens('string'), [literal]);
});

test('输入中未闭合的变量、引号与标签保留已输入的字符', () => {
  for (const source of ['$=', '$$', '$={原文}.Replace("{结果_2}', '$$文档 {原文} {未完']) tokenize(source);
  tokenize('{"内容":"{原文}', 'json');
  tokenize('<span title="{原文}', 'markup');
});

test('脚本与标签只做分词，不执行代码，不把语言自身的花括号当作绑定', () => {
  const marker = 'globalThis.__quickerSyntaxProbe = true';
  const cases = [
    ['csharp', 'var text = "{原文}"; // ' + marker, 'var'],
    ['javascript', 'const text = "{原文}";\n' + marker, 'const'],
    ['tsx', 'const el = <span title="原文">{原文}</span>;\n' + marker, 'span'],
    ['python', 'def show():\n    print("{原文}")\n# ' + marker, 'def'],
    ['markup', '<div title="{原文}"><script>' + marker + '</script></div>', 'script'],
  ];
  for (const [language, source, keyword] of cases) {
    const tokens = tokenize(source, language);
    assert.ok(tokens('keyword').includes(keyword), language);
    assert.deepEqual(tokens('reference'), []);
    assert.deepEqual(tokens('unknown'), []);
    assert.equal(globalThis.__quickerSyntaxProbe, undefined);
  }
});

test('空文本、未知语言和超长内容安全退回纯文本', () => {
  const long = '$=' + '{原文} + '.repeat(25_000) + '0';
  for (const [text, language] of [['', 'json'], ['a < b', 'constructor'], [long, 'csharp']]) {
    assert.deepEqual(syntaxParts(text, language, scope), [['', text]]);
  }
});

test('按模块与参数共同选择语言，文本、尺寸、引用和来源选项不误判为代码', () => {
  const cases = {
    tsx: ['reactui.source'],
    csharp: ['csscript.script', 'csscript.scriptForLp', 'csscript.scriptForAssembly', 'csharpfileapp.code', 'customwindow.cscode'],
    javascript: ['jsscript.script', 'aftereffectscontrol.scriptCode', 'webview2.script'],
    python: ['pythonscript.script', 'blendercontrol.pythonCode'],
    markup: ['htmlextract.source', 'customwindow.windowMarkup', 'httpserver.bodyCode'],
    json: ['jsonextract.data', 'aftereffectscontrol.argumentsJson', 'aiextract.jsonSchema'],
    auto: ['createqrcode.code', 'showimage.source', 'getcurrenttime.source', 'customwindow.csReference',
      'webview2.url', 'pinimage.htmlMaxWidth', 'runscript.scriptParams'],
  };
  for (const [expected, ids] of Object.entries(cases)) {
    for (const id of ids) {
      const [module, key] = id.split('.');
      const runner = 'sys:' + module;
      const definition = catalog[runner].inputDefinitions.find((item) => item.key === key);
      assert.ok(definition, id);
      assert.equal(parameterLanguage({ key: runner.toUpperCase() }, definition), expected, id);
    }
  }
  assert.equal(parameterLanguage({ key: 'custom' }, { key: 'text', defaultHighlightType: 'C#' }), 'csharp');
});

test('运行脚本根据脚本类型和自定义扩展名切换语言', () => {
  for (const [type, ext, expected] of [[undefined, '', 'batch'], ['CMD_C', '', 'batch'], ['PS', '', 'powershell'],
    ['CUSTOM', '.py', 'python'], ['custom', '.JS', 'javascript'], ['CUSTOM', 'unknown', 'auto']]) {
    const step = { key: 'sys:runscript', inputs: [{ key: 'Type', value: type }, { key: 'Ext', value: ext }] };
    assert.equal(parameterLanguage(step, { key: 'Script' }), expected, String(type) + ext);
  }
});
