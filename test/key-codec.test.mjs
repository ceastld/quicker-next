import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeKeys, encodeKeys, keyFromEvent, keyLabel, keyOptions, modifierKey, modifierKeys,
} from '../public/key-codec.js';

const stroke = (keys = [], ctrlKeys = []) => ({ ctrlKeys, keys });

test('模拟按键 A 保存按键顺序、重复键、左右修饰键及单独 Win', () => {
  const data = stroke([75, 67, 67, 284], [162, 161]);
  const raw = '{"CtrlKeys":[162,161],"Keys":[75,67,67,284]}';
  assert.equal(encodeKeys('sequence', data), raw);
  assert.deepEqual(decodeKeys('sequence', raw), data);
  assert.equal(encodeKeys('sequence', stroke([], [91])), '{"CtrlKeys":[91],"Keys":[]}');
  assert.equal(encodeKeys('sequence', stroke()), '{"CtrlKeys":[],"Keys":[]}');
  assert.deepEqual(decodeKeys('sequence', { Keys: [88] }), stroke([88]));
  assert.deepEqual([162, 161, 165, 92].map(modifierKey), modifierKeys);
  assert.equal(modifierKey(65), null);
});

test('动作对象和 JSON 字符串保持原字段大小写，编辑键值时保留其余配置', () => {
  const payload = { ctrlKeys: [17], keys: [67], repeat: 3, extra: { nested: true } };
  const original = '  ' + JSON.stringify(payload, null, 2);
  const value = decodeKeys('sequence', payload);
  assert.equal(encodeKeys('sequence', value, original), original);
  value.keys.push(86);
  for (const input of [payload, original]) {
    assert.deepEqual(JSON.parse(encodeKeys('sequence', value, input)), { ...payload, keys: [67, 86] });
  }
  assert.deepEqual(payload.keys, [67]);
});

test('编辑按键序列时保留扩展字段里的 64 位整数，不能转成字符串或舍入', () => {
  const original = '{"CtrlKeys":[17],"Keys":[67],"Extra":{"ids":[9223372036854775807,-9223372036854775808]}}';
  const edited = encodeKeys('sequence', stroke([86], [17]), original);
  assert.equal(edited, original.replace('[67]', '[86]'));
  assert.deepEqual(decodeKeys('sequence', edited), stroke([86], [17]));
});

test('单键和等待按键使用 WinForms Keys 名称，数字字符串按虚拟键值解释', () => {
  assert.equal(encodeKeys('single', stroke([49])), 'D1');
  assert.equal(encodeKeys('single', stroke([17])), 'ControlKey');
  assert.deepEqual(decodeKeys('single', '1'), stroke([1]));
  assert.deepEqual(decodeKeys('single', '0x41'), stroke([65]));
  assert.deepEqual(decodeKeys('single', 65), stroke([65]));
  assert.deepEqual(decodeKeys('single', 'Return'), stroke([13]));
  const data = stroke([13, 65, 66, 67, 49, 2, -1]);
  const raw = 'enter, A，66,0x43,D1,RButton,wheel';
  assert.deepEqual(decodeKeys('list', raw), data);
  assert.equal(encodeKeys('list', data, raw), raw);
  assert.equal(encodeKeys('list', data), 'Enter,A,B,C,D1,RButton,wheel');
  assert.deepEqual(decodeKeys('modifiers', 'Control，shift, ALT, win'), stroke([], modifierKeys));
  assert.equal(encodeKeys('modifiers', stroke([], modifierKeys)), 'ctrl,shift,alt,win');
});

test('Input.Hotkey 使用 Alt=1、Ctrl=2、Shift=4、Win=8 和一个主键', () => {
  assert.equal(encodeKeys('hotkey', stroke([122], [17])), '2|122');
  assert.equal(encodeKeys('hotkey', stroke([75], [91, 18])), '9|75');
  assert.deepEqual(decodeKeys('hotkey', '0|0'), stroke());
  assert.deepEqual(decodeKeys('hotkey', '15|67'), stroke([67], modifierKeys));
  for (let mask = 0; mask < 16; mask++) {
    const value = mask + '|67';
    assert.equal(encodeKeys('hotkey', decodeKeys('hotkey', value)), value);
  }
});

test('模拟按键 B 按桌面顺序输出 ^+%，多键必须在共同修饰键的分组内', () => {
  assert.equal(encodeKeys('sendkeys', stroke([67], [17])), '^c');
  assert.equal(encodeKeys('sendkeys', stroke([115], [18])), '%{F4}');
  assert.equal(encodeKeys('sendkeys', stroke([65, 13, 66], [18, 16, 17])), '^+%(a{ENTER}b)');
  assert.equal(encodeKeys('sendkeys', stroke([8, 9, 46, 27, 32, 37])), '{BS}{TAB}{DEL}{ESC} {LEFT}');
  assert.deepEqual(decodeKeys('sendkeys', '^(k{enter}c)'), stroke([75, 13, 67], [17]));
  assert.deepEqual(decodeKeys('sendkeys', ' '), stroke([32]));
  assert.deepEqual(decodeKeys('sendkeys', 'a1,[]'), stroke([65, 49, 188, 219, 221]));
});

test('未知格式、混合语法和表达式交回原文编辑器，不能静默清空或丢失不支持的键', () => {
  const invalid = {
    sequence: ['bad', 'null', '{}', '[]', { Keys: [67, '68'] }, { Keys: [67], keys: [68] },
      { CtrlKeys: [65] }, { Keys: [1] }, { Keys: [65, null] }, { keys: null }, { keys: 'abc' }],
    single: ['wheel', 'A,B', 'Ctrl+C', '1e2', '=key'],
    list: ['F3,,A', 'F2,未知', '{key}'],
    modifiers: ['shift,other', 'ctrl+alt'],
    hotkey: ['Ctrl+Alt+T', '16|67', '2|0', '1|2|3', '2|1'],
    sendkeys: ['^a^c', '{ENTER 3}', '^(ab%{F4})', '^ab', '^^a', '+', '({ENTER}', '{xyz}', '文本'],
  };
  for (const [mode, values] of Object.entries(invalid)) {
    for (const raw of values) {
      assert.equal(decodeKeys(mode, raw), null, mode + ' ' + JSON.stringify(raw));
      assert.equal(encodeKeys(mode, stroke(), raw), null);
    }
    assert.deepEqual(decodeKeys(mode, ''), stroke());
    if (mode !== 'sequence') assert.equal(encodeKeys(mode, stroke()), '');
  }
  assert.equal(encodeKeys('single', stroke([65, 66])), null);
  assert.equal(encodeKeys('list', stroke([65], [16])), null);
  assert.equal(encodeKeys('sequence', stroke([1])), null);
  assert.equal(encodeKeys('hotkey', stroke([65, 66])), null);
  assert.equal(encodeKeys('sendkeys', stroke([65], [91])), null);
  assert.equal(encodeKeys('sendkeys', stroke([128])), null);
  assert.equal(encodeKeys('modifiers', stroke([67], [17])), null);
});

test('所有可选键按模式编码后均能解码', () => {
  assert.equal(new Set(keyOptions.map((key) => key.vk)).size, keyOptions.length);
  for (const { vk, label } of keyOptions) {
    assert.equal(keyLabel(vk), label);
    for (const mode of ['single', 'list', 'sequence', 'sendkeys', 'hotkey']) {
      const encoded = encodeKeys(mode, stroke([vk]));
      if (encoded !== null) assert.deepEqual(decodeKeys(mode, encoded), stroke([vk]), mode + ' ' + label);
    }
  }
});

test('只从传入事件提取按键，区分数字区及主回车，忽略输入法、重复和单独修饰键事件', () => {
  assert.deepEqual(keyFromEvent({ code: 'KeyC', ctrlKey: true, shiftKey: true }), stroke([67], [17, 16]));
  assert.deepEqual(keyFromEvent({ key: 'x', altKey: true, metaKey: true }), stroke([88], [18, 91]));
  assert.deepEqual(keyFromEvent({ code: 'NumpadEnter', keyCode: 13 }), stroke([284]));
  assert.deepEqual(keyFromEvent({ key: 'Enter' }), stroke([13]));
  assert.deepEqual(keyFromEvent({ code: 'Numpad1' }), stroke([97]));
  assert.deepEqual(keyFromEvent({ code: 'Digit1' }), stroke([49]));
  assert.deepEqual(keyFromEvent({ code: 'ArrowDown' }), stroke([40]));
  assert.deepEqual(keyFromEvent({ keyCode: 112 }), stroke([112]));
  for (const event of [{ keyCode: 229, code: 'KeyX' }, { keyCode: 17 }, { code: 'KeyX', repeat: true },
    { isComposing: true, code: 'KeyY' }, { code: 'Unidentified' }, { code: 'MetaRight' }]) {
    assert.equal(keyFromEvent(event), null);
  }
});
