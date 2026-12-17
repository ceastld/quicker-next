import { keyEditor, keyPreview } from './key-editor.js';
import { processPicker } from './process-picker.js';
import { appearanceField } from './appearance-fields.js';

// 同名参数的含义随模块变化。只接管已核对的固定值，子程序、字典键和表达式走原编辑器。
const keys = new Map([
  ['sys:keyinput.keys', 'sequence'],
  ['sys:keyoperation.key', 'single'],
  ['sys:waitkeyboard.waitingkeys', 'list'],
  ['sys:waitkeyboard.modifierkeys', 'modifiers'],
  ['sys:sendkeys.keys', 'sendkeys'],
  ['sys:run.activatewindowhotkey', 'sendkeys'],
  ['sys:activateprocessmainwindow.hotkey', 'sendkeys'],
]);
const processes = new Map([
  ['sys:getwindowtitle.procidorname', 'nameOrPid'],
  ['sys:checkprocessexists.process', 'nameOrPid'],
  ['sys:activateprocessmainwindow.process', 'nameOrPid'],
  ['sys:waitwindow.processname', 'name'],
  ['sys:custompanel.bindproc', 'name'],
  ['sys:chromecontrol.mainprocessid', 'pid'],
  ['sys:quickeroperations.exe', 'exe'],
]);

export function stepEditorType(runner, key) {
  const name = (runner + '.' + key).toLowerCase();
  if (keys.has(name)) return { mode: keys.get(name) };
  if (processes.has(name)) return { kind: processes.get(name) };
  return null;
}

export function stepInputEditor({ runner, key, label, value, type, items, scenes, onChange }) {
  const spec = stepEditorType(runner, key);
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value);
  if (raw.startsWith('$=') || raw.startsWith('$$')) return null;
  if (spec?.mode || type === 'Keyboard') return keyEditor({ label, value: raw, mode: spec?.mode ?? 'sequence', onChange });
  if (spec?.kind) return processPicker({ label, value: raw, kind: spec.kind, items, scenes, onChange });
  return appearanceField({ runner: runner.toLowerCase(), key, label, value: raw, onChange });
}

export function stepInputPreview(step) {
  const runner = step.key.toLowerCase();
  if (!/^sys:(keyinput|keyoperation|waitkeyboard|sendkeys|checkprocessexists|activateprocessmainwindow|waitwindow|getwindowtitle)$/.test(runner)) return '';
  const parts = [];
  for (const param of step.inputs) {
    const spec = stepEditorType(runner, param.key);
    if (!spec) continue;
    const raw = param.variable ? '{' + param.variable + '}' : String(param.value ?? '');
    if (!raw) continue;
    const text = spec.mode && !param.variable ? keyPreview(spec.mode, raw) : raw;
    if (spec.mode === 'modifiers' || spec.kind) parts.unshift(text);
    else parts.push(text);
  }
  return parts.join(runner === 'sys:waitkeyboard' ? ' + ' : ' · ');
}
