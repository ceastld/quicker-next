import { setImmediate as yieldTurn, setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { record } from '../public/model.js';
import { ActionError, bindStep, createFrame, loadProgram, moduleInfo } from './program.mjs';
import { asText, convert } from './values.mjs';
import { runners } from './runners.mjs';
import { createMemoryHost } from './host.mjs';

export { ActionError, createMemoryHost };

export function supportedModules() {
  const flow = ['comment', 'delay', 'group', 'if', 'simpleif', 'break', 'continue', 'each', 'repeat',
    'subprogram', 'runaction', 'statestorage', 'stop'];
  return [...flow, ...runners.keys()].sort().map(moduleInfo);
}

const fatal = new Set(['CANCELLED', 'TIMEOUT', 'LIMIT', 'INVALID_ACTION']);

function limit(n, name) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) throw new Error(name + ' 必须是正整数且不超过 2147483647');
  return n;
}

function stateId(scope) {
  return scope.id || createHash('sha256').update(JSON.stringify(scope.data)).digest('hex');
}

export function compileAction(source, { library = [], actions = [], state = new Map() } = {}) {
  const program = loadProgram(source, library, actions);
  const running = new Map();
  return async function run(options = {}) {
    return execute(program, options, running, state);
  };
}

export async function runAction(source, options = {}) {
  return compileAction(source, options)(options);
}

async function execute(program, {
  inputs = {}, param = '', host = createMemoryHost(), signal, onStep,
  maxSteps = 100000, maxDepth = 32, timeoutMs = 30000,
}, running, state) {
  if (!record(inputs)) throw new ActionError('INVALID_INPUT', 'inputs 必须是 JSON 对象');
  limit(maxSteps, 'maxSteps');
  limit(maxDepth, 'maxDepth');
  limit(timeoutMs, 'timeoutMs');
  const deadline = performance.now() + timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const warnings = [];
  const eventStart = host.events?.length ?? 0;
  let steps = 0, work = 0;
  let changes = new Map();

  function storage(get, id) {
    const type = get('type');
    if (!['saveActionState', 'readActionState', 'saveGlobalState', 'readGlobalState'].includes(type)) {
      throw new Error('不支持的状态操作 ' + type);
    }
    const key = JSON.stringify([type.includes('Global') ? null : id, get('key')]);
    if (type.startsWith('save')) {
      const value = get('value');
      changes.set(key, value === '*NULL*' ? undefined : value);
      return { isSuccess: true };
    }
    const current = changes.has(key) ? changes.get(key) : state.get(key);
    const value = current ?? get('defaultValue');
    if (!value && get('inputIfEmpty')) throw new Error('无界面运行不支持交互输入');
    return { value, isSuccess: current != null, isEmpty: !value };
  }

  function check(location) {
    if (signal?.aborted) throw new ActionError('CANCELLED', '运行已取消', location);
    if (timeout.aborted || performance.now() >= deadline) throw new ActionError('TIMEOUT', '动作运行超时', location);
  }
  async function tick() {
    // 空循环也消耗预算。定期让出事件循环，保证外部取消能到达。
    if (++work > maxSteps) throw new ActionError('LIMIT', '超出步骤和循环次数上限');
    if (work % 128 === 0) await yieldTurn();
    check();
  }
  async function wait(ms) {
    if (!ms) return;
    limit(ms, '等待毫秒数');
    try { await sleep(ms, undefined, { signal: cancellation }); }
    catch (error) { check(); throw error; }
  }

  async function loop(step, frame, bound, depth) {
    const { get, publish } = bound;
    const each = step.key === 'each';
    if (each && get('useMultiThread') !== '0') throw new Error('尚不支持多线程 each');
    const items = each ? [...get('input')] : null;
    const count = each ? items.length : get('count');
    const start = each ? 0 : get('startIndex');
    const delay = each ? 0 : get('repeatDelayMs');
    for (let i = 0; count === -1 || i < count; i++) {
      await tick();
      publish({ count: i + start, item: items?.[i] });
      if (!each && get('stopCondition')) break;
      const flow = await block(step.body, frame, depth, true);
      if (flow?.kind === 'break') break;
      if (flow && flow.kind !== 'continue') return flow;
      if (delay && (count === -1 || i + 1 < count)) await wait(delay);
    }
  }

  async function call(frame, step, { get, publish }, depth) {
    if (depth >= maxDepth) throw new ActionError('LIMIT', '超出子程序调用深度上限');
    const target = get('subProgram');
    const scope = program.resolve(frame.scope, target);
    if (!scope) throw new Error('找不到子程序 ' + target);
    const args = Object.create(null);
    const definitions = new Map([...scope.definitions].map(([k, def]) => [k.toLowerCase(), def]));
    for (const key of step.inputs.keys()) {
      if (!step.parameters.has(key) && !definitions.get(key.replace(/^var:/, ''))?.input) {
        throw new Error('子程序没有输入参数 ' + key);
      }
    }
    for (const { key } of step.outputs) {
      const lower = key.toLowerCase();
      if (lower !== 'issuccess' && !definitions.get(lower.replace(/^var:/, ''))?.output) {
        throw new Error('子程序没有输出参数 ' + key);
      }
    }
    for (const { name, input } of scope.definitions.values()) {
      if (!input) continue;
      const key = name.toLowerCase();
      const binding = step.inputs.get('var:' + key) ?? (step.parameters.has(key) ? null : step.inputs.get(key));
      if (binding) args[name] = binding(frame.read);
    }
    const child = createFrame(scope, args, frame.param, host, undefined, frame.action);
    const flow = await block(scope.steps, child, depth + 1, false);
    if (flow?.kind === 'force') return flow;
    const results = Object.create(null);
    for (const { name, output } of scope.definitions.values()) {
      if (!output) continue;
      results['var:' + name] = child.read(name);
      if (name.toLowerCase() !== 'issuccess') results[name] = child.read(name);
    }
    publish(results);
  }

  // 动作和子程序共享整次调用的取消信号、深度和迭代预算。子动作失败时撤销该次调用的状态更新。
  async function invoke(action, args, inputParam, depth) {
    if (depth > maxDepth) throw new ActionError('LIMIT', '超出动作调用深度上限');
    const count = running.get(action) ?? 0;
    if (count && action.singleInstance) throw new ActionError('ALREADY_RUNNING', '此动作已在运行');
    const key = 'variables:' + stateId(action);
    const saved = changes.get(key) ?? state.get(key);
    const frame = createFrame(action, args, inputParam, host, new Map(saved));
    const previous = changes;
    changes = new Map(previous);
    running.set(action, count + 1);
    try {
      const flow = await block(action.steps, frame, depth, false);
      check();
      const vars = [...frame.values].filter(([key]) => action.definitions.get(key).save);
      if (vars.length) changes.set(key, structuredClone(vars));
      return { frame, returnValue: flow?.value ?? null };
    } catch (error) {
      changes = previous;
      throw error;
    } finally {
      running.set(action, running.get(action) - 1);
    }
  }

  async function runOther(frame, { get, publish }, depth) {
    const type = get('type');
    if (!['StartAction', 'StartCurrentAction', 'GetRunningActionCount'].includes(type)) throw new Error('不支持的动作操作 ' + type);
    const target = type === 'StartCurrentAction' ? frame.action : program.action(get('actionId'));
    if (type === 'GetRunningActionCount') return publish({ count: running.get(target) ?? 0, actionTitle: target.name });
    if (!get('wait')) throw new Error('暂不支持后台运行动作');
    const result = await invoke(target, {}, get('inputParam'), depth + 1);
    publish({ actionTitle: target.name, output: asText(result.returnValue) });
  }

  async function dispatch(step, frame, bound, depth, inLoop) {
    const { get, publish } = bound;
    switch (step.key) {
      case 'comment': return;
      case 'delay': return wait(get('delayMs'));
      case 'group':
        if (get('useMultiThread')) throw new Error('尚不支持多线程步骤组');
        return block(step.body, frame, depth, inLoop);
      case 'if': case 'simpleif':
        return block(get('condition') ? step.body : step.otherwise, frame, depth, inLoop);
      case 'break': case 'continue':
        if (!inLoop) throw new Error('循环外不能使用 ' + step.key);
        return { kind: step.key };
      case 'repeat': case 'each': return loop(step, frame, bound, depth);
      case 'subprogram': return call(frame, step, bound, depth);
      case 'runaction': return runOther(frame, bound, depth);
      case 'statestorage': return publish(storage(get, stateId(frame.action)));
      case 'stop': {
        const value = get('return');
        const message = get('showMessage');
        if (message) await host.notify({ type: get('isError') ? 'Error' : 'Info', message });
        if (get('isError')) throw new ActionError('ACTION_FAILED', asText(value) || message || '动作返回错误');
        return { kind: get('method') === 'forcestop' ? 'force' : 'return', value };
      }
      default: {
        const runner = runners.get(step.key);
        if (!runner) throw new ActionError('UNSUPPORTED_STEP', '不支持的步骤 sys:' + step.key);
        const results = await runner(get, { read: frame.read, host, signal: cancellation, param: frame.param,
          frame, trace: Boolean(onStep), publish, inputs: step.inputs, outputs: step.outputs });
        check();
        if (results) publish(results);
      }
    }
  }

  async function block(list, frame, depth, inLoop) {
    for (const step of list) {
      if (step.disabled) continue;
      const location = { scope: frame.scope.name || frame.scope.path, path: step.path, runner: 'sys:' + step.key };
      const bound = bindStep(step, frame);
      try {
        await tick();
        steps++;
        onStep?.({ ...location, depth, step: steps });
        step.validate(frame);
        const flow = await dispatch(step, frame, bound, depth, inLoop);
        if (flow) return flow;
        if (step.key !== 'statestorage') bound.publish({ isSuccess: true, errorMessage: step.key === 'group' ? '' : undefined });
      } catch (cause) {
        if (!cause.location?.path) check(location);
        const error = cause instanceof ActionError ? cause : new ActionError('STEP_FAILED', cause.message);
        if (!error.location.path) error.location = location;
        if (fatal.has(error.code)) throw error;
        const skip = step.key === 'group' ? bound.get('skipErr')
          : step.parameters.has('stopiffail') && !bound.get('stopIfFail');
        if (!skip) throw error;
        bound.publish({ isSuccess: false, errorMessage: error.message });
        warnings.push({ ...error.location, message: error.message });
      }
      await wait(convert('Integer', step.delay));
    }
  }

  check();
  const { frame: root, returnValue } = await invoke(program.main, structuredClone(inputs), param, 1);
  check();
  const outputs = Object.fromEntries([...root.values].filter(([key]) => root.scope.definitions.get(key).output));
  // 只有整个动作成功后才提交本次状态。与返回结果断开引用，避免调用方意外改写下次初值。
  for (const [key, value] of changes) {
    if (value === undefined) state.delete(key);
    else state.set(key, value);
  }
  return {
    returnValue, outputs, variables: Object.fromEntries(root.values),
    steps, warnings, events: host.events?.slice(eventStart) ?? [],
  };
}
