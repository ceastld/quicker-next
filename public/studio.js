import { subprogramTarget } from './subprogram-target.js';
import { createElement as h, Fragment } from 'react';
import { renderInto, unmountFrom } from './ui.js';
import { Dropdown, Field, NativeField, Toggle, Tool } from './editor-ui.js';
import { ScopeTabs, FlowCanvas, FlowToolbar, OperationPreview, Variables, Drafts, Programs } from './studio-view.jsx';
import { listDrafts as readDrafts } from './drafts.js';
import { trackDraft, trackField } from './editor-guards.js';
import { t } from './i18n.js';
import { element as el } from './icons.js';
import { array, displayPath, field, flattenSteps, kinds, operationLabel, rawVariableTypes, record, resolveStepTarget, resourceInfo, string } from './model.js';
import {
  branches, canCreateAccountAction, duplicateStep, newCommand, newPage, list, moveStep, newAction, newProgram, newStep,
  openDocument, put, readJson, restoreDocument, setParam,
} from './studio-model.js';
import { Appearance, dialog, editStep, editVariable, renderDialog, Settings, StepFields, textInput } from './studio-fields.js';
import { createPageEditor } from './panels.js';
import { applyPageEdit, pageLayoutKey } from './page-management.js';
import { operationFields } from './operation-form.js';
import { processPicker } from './process-picker.js';
import { CommandForm, CommandPreview } from './command-form.js';
import { createStepCommands } from './step-commands.js';
import { captureInsertion, insertionCurrent, insertionLabel, insertAt } from './step-target.js';
import { syntaxEditor } from './syntax.js';

const byId = (id) => document.getElementById('st-' + id);
const modal = document.getElementById('studio-dialog');
const groups = [
  ['常用', 'getselectedtext outputtext notify msgbox assign delay if subprogram run openurl comment'],
  ['流程控制', 'if simpleif group each repeat break continue stop subprogram runaction comment delay'],
  ['文本处理', 'getselectedtext outputtext splitstring joinlist regexextract strreplace stringprocess formatstring charinfo textcounter jsonextract enc'],
  ['变量与计算', 'assign compute computetime numberprocess numcompare strcompare managelist listoperations dictoperations tableoperation randomnum newguid statestorage'],
  ['交互与窗口', 'msgbox notify select userinput showtext form showmenu showwaitwin selectfile selectfolder custompanel customwindow webview2 reactui windowoperations uiautomation'],
  ['剪贴板', 'getclipboardimage getclipboardtext getclipboardfiles writeclipboard filetoclipboard waitclipboardchange'],
  ['文件与系统', 'run openurl activateprocessmainwindow checkprocessexists getwindowtitle waitwindow readfile writetextfile fileoperation getselectedfiles checkpathexists everythingsearch zip shelloperation getsysinfo getcurrenttime'],
  ['键盘与鼠标', 'keyinput sendkeys mouse keyoperation inputscript waitkeyboard record playrecords'],
  ['图像与屏幕', 'screencapture screencapturepro screenrecording searchbmp imgprocess imageinfo showimage color createqrcode readqrcode'],
  ['网络与脚本', 'http download htmlextract runscript jsscript pythonscript csscript ai aichat'],
];

// 只投影目录中已知的简单参数。脚本、请求正文、凭据和不透明内容不进入模型上下文。
const privateField = /password|passwd|pwd|secret|token|credential|auth|cookie|headers?|account|user.?(?:name|id)|(?:api|access|private|secret)[-_ ]?key|密码|口令|密钥|令牌|授权|凭据|账号|帐号|用户名|验证码|私钥|パスワード|秘密鍵|認証|トークン|アカウント|ユーザー名|비밀번호|암호|토큰|인증|계정|사용자\s*이름|개인\s*키/i;
const privateValue = /bearer\s|[^\s@]+@[^\s@]+\.|:\/\/[^/\s]+@|[\\/]users?[\\/]|[a-z0-9_+/=-]{32,}|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)|(?:^|[?\s&"'])(?:key|sig|user|login)\s*["']?\s*[:=]|-----BEGIN /i;
function contextText(value, limit = 128) {
  return typeof value === 'string' && value.length <= limit && !privateField.test(value)
    && !privateValue.test(value) ? value : '';
}

// Agent 协议使用固定类型名称，不跟随界面语言变化。
function agentVariableType(entry) {
  const type = field(entry.data, 'type') ?? field(entry.data, 'varType') ?? 0;
  if (Object.hasOwn(rawVariableTypes, type)) return rawVariableTypes[type][0];
  return contextText(string(type)) || 'Object';
}

function selectedContext(entry) {
  const inputs = {};
  const outputs = {};
  for (const [params, definitions, dest] of [
    [entry.inputs, entry.runner?.inputDefinitions, inputs],
    [entry.outputs, entry.runner?.outputDefinitions, outputs],
  ]) {
    for (const param of params) {
      const def = definitions?.find((d) => d.key.toLowerCase() === param.key.toLowerCase());
      if (!def || privateField.test(def.key + ' ' + (def.sourceName ?? def.name))
        || /^(?:key|arg|body|envVariables|summary|note|remark|entrySource|script.*|.*code|systemPrompt|senderName|sender|to|cc|bcc)$/i.test(def.key)
        || (entry.key.toLowerCase() === 'sys:reactui' && def.key === 'source')) continue;
      if (param.variable) {
        const name = contextText(param.variable);
        if (name) put(dest, def.key, dest === inputs ? { var: name } : name);
      } else if (dest === inputs && ['string', 'number', 'boolean'].includes(typeof param.value)) {
        const text = contextText(String(param.value), 512);
        if (text && !/^\s*(?:\{|\[)\s*(?:"|\{|\[)/.test(text)) put(inputs, def.key, text);
      }
    }
  }
  return { runner: contextText(entry.key) || 'unknown', inputs, outputs };
}

function tabs(element, entries, selected, change) {
  renderInto(element, entries.map(([value, label, glyph]) =>
    h(Tool, { key: value, label, glyph, className: 'st-tab', 'aria-pressed': value === selected, onClick: () => change(value) })));
}

export function createStudio(host, options) {
  const agentTargets = new WeakMap();
  let documentSession, sourceSession, cloudBaseline;
  let doc, model, scope, selected, selectedList, baseline, saved, storageKey, storageValue;
  let inspector, find, drag, slotIndex, lastInput, timeout;
  const undo = [];
  const redo = [];
  const folded = new Set();
  const collapsedParameters = new WeakMap();
  const scopePositions = new Map();
  let metaOpen = false;
  let variableQuery = '';
  let sideVariables = false;
  try { sideVariables = localStorage.getItem('quicker.layout.variables') === 'side'; } catch { /* 使用底部变量栏 */ }
  let copiedStep;
  const canvas = byId('canvas');
  const properties = byId('properties');
  const nav = byId('scopes');
  const compact = () => matchMedia('(max-width: 759px)').matches;
  const items = () => options.items();
  let pageOther, cloudLayout;
  const otherSettings = (root) => JSON.stringify(Object.entries(root)
    .filter(([key]) => !/^(actionRecords|actionArrangeType|arrangeType)$/i.test(key)));
  const scenes = () => options.scenes?.() ?? [];
  const step = () => scope && flattenSteps(scope.steps).find((entry) => entry.data === selected);
  const title = () => string(doc.type === 3 ? field(doc.root, 'cmdText')
    : field(model.presentation, 'title') ?? field(model.presentation, 'name')) || doc.item?.title || t('未命名');
  const page = createPageEditor({
    state: () => ({ doc, model, index: slotIndex, items: items(), cloudLayout,
      saveApi: options.cloudPage?.(doc.item) ? options.saveApi : null }),
    onSaved(catalog, entry) {
      if (!options.savedPage(catalog, entry)) return;
      doc.item = entry;
      cloudLayout = pageLayoutKey(model);
      if (otherSettings(doc.root) === pageOther) saved = baseline;
      render();
    },
    canvas, notify, openRelated: options.openRelated,
    showPane(name) {
      options.closeDrawer();
      pane(name);
    },
    selectIndex(index) {
      slotIndex = index;
      inspector = 'step';
      renderInspector();
    },
    write(target, operation) {
      inspector = 'step';
      commit(() => { slotIndex = applyPageEdit(model, target, operation); });
    },
  });
  const isDirty = () => doc && baseline !== saved;
  const stepCommands = createStepCommands(host, {
    catalog: options.catalog,
    programs: () => [
      ...model.scopes.slice(1).map((entry) => ({ id: entry.id || entry.name, name: entry.name, icon: entry.icon })),
      ...items().filter((item) => item.type === 2).map((entry) => ({ id: '%%' + entry.id, name: entry.title, icon: entry.icon })),
    ],
    insert(key, before, point, preset) {
      const runner = options.catalog()[key];
      const data = newStep(key, runner);
      if (preset && Object.hasOwn(runner.inputEnums?.type ?? {}, preset)) setParam(data, 'input', 'type', 'value', preset);
      insert(data, point, before);
    },
    call: insertCall,
    get ask() { return agentAvailable('append') ? askInsert : undefined; },
    commands: stepMenu,
  });

  function notify(message) {
    clearTimeout(timeout);
    byId('message').textContent = message;
    byId('message').hidden = false;
    timeout = setTimeout(() => { byId('message').hidden = true; }, 3500);
  }

  function pane(name) {
    host.dataset.pane = name;
    for (const button of host.querySelectorAll('.st-mobile button')) {
      button.setAttribute('aria-pressed', String(button.dataset.pane === name));
    }
  }

  function updateHeader() {
    byId('save').title = (isDirty() ? t('保存修改到本机') : storageValue ? t('已保存到本机') : t('将草稿保存到本机')) + ' (Ctrl+S)';
    byId('undo').disabled = !undo.length;
    byId('redo').disabled = !redo.length;
    host.classList.toggle('is-page', doc.type === 11);
    host.classList.toggle('is-command', doc.type === 3);
    host.querySelector('.st-mobile [data-pane=flow]').textContent = doc.type === 11 ? t('动作页') : doc.composite ? t('流程') : t('预览');
    canvas.setAttribute('aria-label', doc.type === 11 ? t('动作面板') : doc.composite ? t('步骤列表') : t('操作预览'));
    options.changed({ title: title(), icon: field(model.presentation, 'icon') || doc.item?.icon,
      type: doc.type, dirty: isDirty(), stored: Boolean(storageValue), storageKey,
      accountCreatable: canCreateAccountAction(doc, sourceSession, items()),
      cloudPending: cloudBaseline != null && cloudBaseline !== baseline,
      info: doc.type === 11 || doc.type === 3 ? resourceInfo(doc.type, doc.root) : undefined,
      outline: model.scopes?.slice(1).map(({ path, name, level, icon }) => ({ path, name, level, icon })) ?? [] });
  }

  function snapshot() {
    return { content: baseline, scope: scope?.path, path: step()?.path, slotIndex };
  }

  function locate(data = selected) {
    const steps = scope ? flattenSteps(scope.steps) : [];
    const chosen = steps.find((entry) => entry.data === data) || steps[0];
    selected = chosen?.data;
    selectedList = undefined;
    if (!doc.composite || !selected) return;
    for (const owner of [scope.data, ...steps.map((entry) => entry.data)]) {
      for (const name of ['steps', 'ifSteps', 'elseSteps']) {
        const children = field(owner, name);
        if (array(children).includes(selected)) {
          selectedList = children;
          return;
        }
      }
    }
  }

  function restore(snapshot, opened) {
    doc = opened ?? restoreDocument(snapshot.content, doc, options.catalog());
    model = doc.model(options.catalog());
    baseline = doc.serialize();
    slotIndex = snapshot.slotIndex;
    scope = model.scopes?.find((entry) => entry.path === snapshot.scope) ?? model.scopes?.[0];
    selected = scope && flattenSteps(scope.steps).find((entry) => entry.path === snapshot.path)?.data;
    locate();
    lastInput = null;
    folded.clear();
    render();
  }

  function commit(mutate, input, propagate = false) {
    const previous = snapshot();
    const previousStep = selected;
    const scroll = properties.scrollTop;
    try {
      mutate();
      const next = doc.serialize();
      if (next === baseline) return;
      const updated = doc.model(options.catalog());
      if (updated.truncated) throw new Error(t('操作会超出网页设计器的步骤数量或嵌套上限。'));
      model = updated;
      scope = model.scopes?.find((entry) => entry.data === scope?.data) ?? model.scopes?.[0];
      locate();
      if (!input || input !== lastInput) undo.push(previous);
      const limit = Math.min(60, Math.max(2, Math.floor(24_000_000 / next.length)));
      if (undo.length > limit) undo.splice(0, undo.length - limit);
      lastInput = input;
      redo.length = 0;
      baseline = next;
      if (!input) {
        render();
        if (selected === previousStep) properties.scrollTop = scroll;
      } else {
        updateHeader();
        renderScopes();
        if (doc.type === 11) renderToolbar();
        renderCanvas();
      }
    } catch (error) {
      restore(previous);
      if (propagate || document.querySelector('dialog[open]')) throw error;
      notify(error.message);
    }
  }

  function history(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    restore(from.pop());
    if (doc.type === 11) canvas.querySelector('.page-cell[aria-pressed=true]')?.focus({ preventScroll: true });
    if (doc.composite && !metaOpen && host.dataset.pane === 'flow') focusSelected();
  }

  function chooseStep(data, focus = false) {
    selected = data;
    locate();
    options.selectionChanged?.();
    inspector = 'step';
    renderCanvas();
    renderToolbar();
    renderInspector();
    if (focus && compact()) {
      if (doc.composite) editCurrent();
      else pane('inspector');
    }
  }

  function completions(before = false, target, anchor, title) {
    const point = captureInsertion(scope, selected, before, target);
    if (!point) return notify(t('无法定位插入点，请重新选择步骤。'));
    stepCommands.quickInsert(before, { anchor, target: point, title: title || (!selected ? t('添加步骤') : undefined),
      groups: groups.map(([name, keys]) => [t(name), keys]) });
  }

  function askInsert(query, before, point) {
    if (!insertionCurrent(scope, point)) return notify(t('无法定位插入点，请重新选择步骤。'));
    options.askAgent(agentTarget('append', point), query);
  }

  function askEdit() {
    if (agentAvailable('replace')) options.askAgent(agentTarget('replace'));
    else askInsert('', false, captureInsertion(scope, selected, false));
  }

  function insertCall(id, before = false, point) {
    const data = newStep('sys:subprogram', options.catalog()['sys:subprogram']);
    setParam(data, 'input', 'subProgram', 'value', id);
    insert(data, point, before);
  }

  function insert(data, point, before = false) {
    metaOpen = false;
    commit(() => {
      if (point) {
        insertAt(scope, point, [data]);
        folded.delete(point.parent);
      } else {
        const destination = selectedList ?? list(scope.data, 'steps');
        const index = selectedList ? selectedList.indexOf(selected) + (before ? 0 : 1) : destination.length;
        destination.splice(index, 0, data);
      }
      selected = data;
      inspector = 'step';
      find = '';
    });
    pane('flow');
    options.closeDrawer();
    focusSelected();
  }

  // 子程序的管理保留在程序页签，插入调用统一走步骤补全。
  function managePrograms() {
    const body = dialog(t('内嵌子程序'));
    renderDialog(body, h(Programs, {
      scopes: model.scopes,
      open(path) { modal.close(); goScope(path); },
      call(id) { modal.close(); insertCall(id); },
      remove(entry) { modal.close(); removeSub(entry); },
      create() { modal.close(); createSub(); },
    }));
  }

  function createSub() {
    let input;
    const body = dialog(t('新建内嵌子程序'), () => {
      const name = input.value.trim();
      if (!name || model.scopes.some((entry) => entry.parent === scope.path && entry.name === name)) {
        throw new Error(t('请填写唯一的子程序名称。'));
      }
      const data = newProgram(name);
      commit(() => list(scope.data, 'subPrograms').push(data));
      goScope(model.scopes.find((entry) => entry.data === data).path);
    }, t('创建并编辑'));
    renderDialog(body, h(Field, { label: t('子程序名称'), value: t('新子程序'), required: true, autoFocus: true,
      hint: t('所属程序 · {0}', scope.name) }));
    input = body.querySelector('input');
    trackField(input);
    input.select();
  }

  function removeSub(entry) {
    const parent = model.scopes.find((candidate) => candidate.path === entry.parent);
    const inUse = model.scopes.some((owner) => flattenSteps(owner.steps).some((step) =>
      resolveStepTarget(step, owner, model, items())?.scope === entry.path));
    if (inUse) return notify(t('请先移除对此子程序的调用。'));
    const body = dialog(t('删除子程序'), () => commit(() => {
      const children = list(parent.data, 'subPrograms');
      children.splice(children.indexOf(entry.data), 1);
    }), t('删除'));
    body.append(el('p', '', t('删除「{0}」及其全部步骤和内嵌子程序？', entry.name)));
  }


  function rememberScope() {
    if (!scope) return;
    scopePositions.set(scope.path, { selectedPath: step()?.path, find, scroll: canvas.scrollTop, variableQuery });
  }

  function goScope(path) {
    rememberScope();
    scope = model.scopes.find((entry) => entry.path === path) ?? model.scopes[0];
    const position = scopePositions.get(scope.path);
    selected = flattenSteps(scope.steps).find((entry) => entry.path === position?.selectedPath)?.data ?? scope.steps[0]?.data;
    locate();
    inspector = 'step';
    metaOpen = false;
    find = position?.find ?? '';
    variableQuery = position?.variableQuery ?? '';
    render();
    options.closeDrawer();
    pane('flow');
    canvas.scrollTop = position?.scroll ?? 0;
    canvas.focus({ preventScroll: true });
  }

  function renderScopes() {
    renderInto(nav, h(ScopeTabs, {
      doc, title: title(), scope, scopes: model.scopes, positions: scopePositions, metaOpen, goScope,
      manage: managePrograms, create: createSub,
      meta() {
        metaOpen = true;
        renderScopes();
        renderInspector();
        pane('flow');
      },
      close(entry) {
        if (entry === scope) goScope('main');
        scopePositions.delete(entry.path);
        renderScopes();
      },
    }));
    nav.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function toggleDisabled() {
    const enabled = field(selected, 'enabled');
    const disabled = step()?.disabled;
    commit(() => {
      if (enabled !== undefined) put(selected, 'enabled', disabled);
      if (enabled === undefined || field(selected, 'disabled') !== undefined) put(selected, 'disabled', !disabled);
    });
  }


  function focusSelected() {
    const line = canvas.querySelector('.st-node[aria-pressed=true]') ?? canvas;
    line.focus({ preventScroll: true });
    line.scrollIntoView({ block: 'nearest' });
  }

  function editCurrent() {
    const entry = step();
    if (!entry || !selectedList) return;
    const owner = selectedList;
    const index = owner.indexOf(entry.data);
    editStep({
      step: entry, scope, model, items: items(), scenes: scenes(), catalog: options.catalog(), goScope,
      loadSubprogram: options.loadSubprogram,
      apply(data, variables) {
        if (owner[index] !== entry.data || selected !== entry.data) throw new Error(t('当前步骤已变化，请重新打开。'));
        commit(() => {
          if (variables.length) list(scope.data, 'variables').push(...variables);
          owner[index] = data;
          if (folded.delete(entry.data)) folded.add(data);
          if (collapsedParameters.has(entry.data)) collapsedParameters.set(data, collapsedParameters.get(entry.data));
          selected = data;
        });
      },
    });
    document.getElementById('step-dialog')?.addEventListener('close', () => {
      if (doc?.composite && !metaOpen && host.dataset.pane === 'flow') focusSelected();
    }, { once: true });
  }

  function foldStep(data) {
    if (!data) return;
    find = '';
    if (folded.has(data)) folded.delete(data);
    else folded.add(data);
    renderToolbar();
    renderCanvas();
    canvas.querySelector('.st-node[aria-pressed=true]')?.focus({ preventScroll: true });
  }

  function moveCurrent(delta) {
    const index = selectedList?.indexOf(selected) ?? -1;
    if (index < 0 || index + delta < 0 || index + delta >= selectedList.length) return;
    commit(() => moveStep(selectedList, selected, selectedList, index + (delta > 0 ? 2 : -1)));
    focusSelected();
  }

  function removeCurrent() {
    if (!selectedList || !selected) return;
    const index = selectedList.indexOf(selected);
    commit(() => {
      selectedList.splice(index, 1);
      selected = selectedList[index] ?? selectedList[index - 1];
    });
    focusSelected();
  }

  function wrapStep(key) {
    if (!selectedList) return;
    commit(() => {
      const wrapper = newStep(key, options.catalog()[key]);
      wrapper.ifSteps = [selected];
      selectedList.splice(selectedList.indexOf(selected), 1, wrapper);
      selected = wrapper;
    });
    focusSelected();
  }

  function ungroup() {
    if (step()?.key.toLowerCase() !== 'sys:group') return;
    commit(() => {
      const children = array(field(selected, 'ifSteps'));
      selectedList.splice(selectedList.indexOf(selected), 1, ...children);
      selected = children[0];
    });
    focusSelected();
  }

  function copyCurrent() {
    if (!selected) return;
    copiedStep = duplicateStep(selected);
    notify(t('已复制步骤，可在其他位置按 Ctrl+V 粘贴。'));
  }

  function stepMenu() {
    const index = selectedList?.indexOf(selected) ?? -1;
    const disabled = step()?.disabled;
    const command = (label, glyph, shortcut, run, disabled = false) =>
      ({ label, icon: 'fa:Solid_' + glyph, shortcut, run, disabled });
    return [
      ...(agentAvailable('replace') ? [command(t('让 Agent 修改此步骤'), 'CommentDots', 'Ctrl+Enter', askEdit)] : []),
      command(t('编辑步骤'), 'Pen', t('双击'), editCurrent),
      command(t('在前面插入'), 'ArrowUp', 'A', () => completions(true)),
      command(t('在后面插入'), 'ArrowDown', 'B', () => completions()),
      command(t('复制'), 'Copy', 'Ctrl+C', copyCurrent),
      command(t('粘贴'), 'Paste', 'Ctrl+V', () => insert(duplicateStep(copiedStep), null), !copiedStep),
      command(t('上移'), 'ArrowUp', 'Alt+↑', () => moveCurrent(-1), index <= 0),
      command(t('下移'), 'ArrowDown', 'Alt+↓', () => moveCurrent(1), index < 0 || index >= selectedList.length - 1),
      command(disabled ? t('启用') : t('禁用'), disabled ? 'Play' : 'Ban', t('Alt+单击'), toggleDisabled),
      command(t('放入步骤组'), 'LayerGroup', 'Ctrl+G', () => wrapStep('sys:group')),
      command(t('放入重复'), 'Redo', 'Ctrl+Alt+R', () => wrapStep('sys:repeat')),
      command(t('放入如果/否则'), 'CodeBranch', 'Ctrl+I', () => wrapStep('sys:if')),
      ...(step()?.key === 'sys:group' ? [command(t('解散步骤组'), 'ObjectUngroup', 'Ctrl+Shift+G', ungroup)] : []),
      command(t('编辑步骤 JSON'), 'Code', '', editStepJson),
      command(t('删除步骤'), 'TrashAlt', 'Del', removeCurrent),
    ];
  }

  function stepKeys(event) {
    if (event.isComposing || !doc?.composite || metaOpen || host.hidden || host.inert ||
        document.querySelector('dialog[open]') || event.target.closest('input,select,textarea,[contenteditable],.step-commands')) return;
    if (!canvas.contains(event.target) && event.target !== host) return;
    if (event.target.closest('button:not(.st-node)')) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (event.target === host && (ctrl && ![' ', 'enter'].includes(key) || ['delete', 'backspace'].includes(key))) return;
    if (event.altKey && !(ctrl && key === 'r') && !['arrowup', 'arrowdown'].includes(key)) return;
    let action;
    if (ctrl) {
      if (key === ' ' && !event.shiftKey) action = () => completions();
      if (key === 'enter' && agentAvailable('append')) action = askEdit;
      if (key === 'c' && selected) action = copyCurrent;
      if (key === 'v' && copiedStep) action = () => insert(duplicateStep(copiedStep), null);
      if (key === 'g' && selected) action = event.shiftKey ? ungroup : () => wrapStep('sys:group');
      if (key === 'r' && event.altKey && selected) action = () => wrapStep('sys:repeat');
      if (key === 'i' && selected) action = () => wrapStep(event.shiftKey ? 'sys:simpleif' : 'sys:if');
    } else if (key === 'arrowup' || key === 'arrowdown') {
      const delta = key === 'arrowup' ? -1 : 1;
      action = () => {
        if (event.altKey) return moveCurrent(delta);
        const rows = [...canvas.querySelectorAll('.st-node')];
        const index = rows.findIndex((line) => line.getAttribute('aria-pressed') === 'true');
        const next = rows[index + delta];
        const entry = next && flattenSteps(scope.steps).find((candidate) => candidate.path === next.dataset.path);
        if (entry) chooseStep(entry.data);
        focusSelected();
      };
    } else if (key === 'arrowleft' || key === 'arrowright') {
      action = () => {
        const row = canvas.querySelector('.st-node[aria-pressed=true]');
        if (!row) return;
        const unfold = key === 'arrowright';
        if (branches(step()).length && folded.has(selected) === unfold) return foldStep(selected);
        const parent = row.closest('.st-branch');
        if (unfold) {
          const branch = row.parentElement.nextElementSibling;
          if (branch?.matches('.st-branch')) branch.querySelector('.st-node')?.click();
        } else {
          let previous = parent?.previousElementSibling;
          while (previous?.matches('.st-branch')) previous = previous.previousElementSibling;
          previous?.querySelector('.st-node')?.click();
        }
        focusSelected();
      };
    } else if (key === 'a' || key === 'b' || key === 'enter' || key === '/') {
      action = () => completions(key === 'a');
    } else if (key === 'f2' && selected && branches(step()).length) action = () => foldStep(selected);
    else if (key === 'delete' || key === 'backspace') action = removeCurrent;
    if (!action) return;
    event.preventDefault();
    action();
  }

  function showHelp() {
    const body = dialog(t('设计器快捷键'));
    const shortcuts = [
      [t('双击步骤'), t('打开参数编辑窗口')], ['A / B', t('在步骤前面或后面插入')], ['Enter', t('在步骤后面插入')],
      ['/ · Ctrl + Space', t('添加步骤')], ['Ctrl + Enter', t('交给 Agent')],
      ['Enter / Tab', t('插入选中的补全项')], ['↑ / ↓', t('选择上一步或下一步')], ['Alt + ↑ / ↓', t('移动步骤')],
      ['F2', t('展开或折叠分支')], [t('Alt + 单击'), t('禁用或启用步骤')], ['Ctrl + C / V', t('复制或粘贴步骤')],
      ['Ctrl + G / I', t('放入步骤组或条件分支')], ['Ctrl + Alt + R', t('放入重复')],
      ['Enter / Shift + Enter', t('查找框内跳到下一处或上一处')], ['Alt + S', t('应用步骤修改')],
      ['Ctrl + S', t('保存本机草稿')], ['Ctrl + Z / Y', t('撤销或重做')],
    ];
    renderDialog(body, shortcuts.map(([keys, label]) => h('div', { className: 'st-help-row', key: keys },
      h('span', null, label), h('kbd', null, keys))));
  }

  function jumpToMatch(delta, input) {
    const rows = [...canvas.querySelectorAll('.st-match')];
    if (!rows.length) return;
    const current = rows.findIndex((row) => row.getAttribute('aria-pressed') === 'true');
    const start = current < 0 && delta < 0 ? 0 : current;
    const row = rows[(start + delta + rows.length) % rows.length];
    const entry = flattenSteps(scope.steps).find((step) => step.path === row.dataset.path);
    chooseStep(entry.data);
    row.scrollIntoView({ block: 'nearest' });
    if (input) {
      const box = byId('toolbar').querySelector('input');
      box.focus({ preventScroll: true });
      box.setSelectionRange(input.selectionStart, input.selectionEnd);
    }
  }

  function renderToolbar() {
    const toolbar = byId('toolbar');
    if (doc.type === 11) return page.toolbar(toolbar);
    if (!doc.composite) return renderInto(toolbar, h('strong', null, operationLabel(model.operationType) || t('操作参数')));
    const branchSteps = flattenSteps(scope.steps).filter((entry) => branches(entry).length);
    const expand = branchSteps.some((entry) => folded.has(entry.data));
    renderInto(toolbar, h(FlowToolbar, {
      selected, index: selectedList?.indexOf(selected) ?? -1, length: selectedList?.length ?? 0, disabled: step()?.disabled,
      canAsk: agentAvailable('append'), ask: askEdit, append: () => completions(), find, jump: jumpToMatch,
      edit: editCurrent, move: moveCurrent, duplicate: () => insert(duplicateStep(selected), null),
      toggle: toggleDisabled, remove: removeCurrent, expand, canFold: branchSteps.length > 0, help: showHelp,
      search(value) {
        find = value;
        renderCanvas();
        canvas.querySelector('.st-match')?.scrollIntoView({ block: 'nearest' });
      },
      foldAll() {
        find = '';
        for (const { data } of branchSteps) {
          if (expand) folded.delete(data);
          else folded.add(data);
        }
        renderToolbar();
        renderCanvas();
      },
    }));
  }

  const flowActions = {
    jump: jumpToMatch,
    reset() {
      find = '';
      renderToolbar();
      renderCanvas();
    },
    select(data, alt) {
      chooseStep(data, !alt);
      if (alt) toggleDisabled();
    },
    doubleClick() { if (!compact()) editCurrent(); },
    menu(data, event) {
      chooseStep(data);
      stepCommands.menu(event);
    },
    edit(data) { chooseStep(data); editCurrent(); },
    fold(data) {
      if (find) folded.delete(data);
      foldStep(data);
    },
    follow(target) {
      if (target.scope) goScope(target.scope);
      else options.openRelated(target.key);
    },
    append: (at, anchor, label) => completions(false, at, anchor, label),
    startDrag(event, entry, rows) {
      event.dataTransfer.setData('text/plain', entry.name);
      event.dataTransfer.effectAllowed = 'move';
      drag = { data: entry.data, from: rows };
    },
    dropEvents({ parent, key, index }) {
      // 在整行上拖动时仍高亮行前的插入位置。
      const zone = (node) => node.matches('.st-node') ? node.parentElement.previousElementSibling : node;
      return {
        onDragOver(event) {
          if (!drag) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          zone(event.currentTarget).classList.add('st-over');
        },
        onDragLeave(event) { zone(event.currentTarget).classList.remove('st-over'); },
        onDrop(event) {
          event.preventDefault();
          zone(event.currentTarget).classList.remove('st-over');
          if (drag) commit(() => {
            moveStep(drag.from, drag.data, list(parent, key), index);
            selected = drag.data;
          });
          drag = null;
        },
      };
    },
  };

  function showInspector(panel) {
    inspector = panel;
    renderInspector();
    if (compact()) pane('inspector');
    else properties.querySelector('input, textarea, select')?.focus();
  }

  const lookups = new WeakMap();
  function renderCanvas() {
    const pos = canvas.scrollTop;
    if (doc.type === 11) {
      page.render();
    } else if (doc.type === 3 && !doc.composite) {
      renderInto(canvas, h(CommandPreview, { doc, model, items: items(), openRelated: options.openRelated,
        editTrigger: () => showInspector('trigger'), editOperation: () => showInspector('step') }));
    } else if (doc.composite) {
      // 选择变化不重建步骤索引。提交修改后新生成的作用域自然使用新的索引。
      if (!lookups.has(scope)) lookups.set(scope, new Map(flattenSteps(scope.steps).map((entry) => [entry.data, entry])));
      const lookup = lookups.get(scope);
      renderInto(canvas, h(FlowCanvas, { scope, model, items: items(), lookup, selected, folded, find, actions: flowActions }));
      // 折叠分支后，让工具栏和参数栏指向仍可见的父步骤。
      if (selected && !canvas.querySelector('.st-node[aria-pressed=true]')) {
        const path = lookup.get(selected)?.path;
        const ancestor = [...lookup.values()].find((entry) => folded.has(entry.data)
          && (path?.startsWith(entry.path + '.') || path?.startsWith(entry.path + '·否则.')));
        if (ancestor) chooseStep(ancestor.data);
      }
    } else {
      renderInto(canvas, h(OperationPreview, {
        doc, model, scope, selected, title: title(), items: items(), choose: chooseStep,
        edit: () => showInspector('step'), follow: options.openRelated,
      }));
    }
    canvas.scrollTop = pos;
  }

  function addVariable() {
    variableQuery = '';
    editVariable(scope, null, commit, model);
  }

  function renderVariables() {
    const dock = byId('variables');
    const side = sideVariables && !compact();
    host.classList.toggle('st-side-vars', side);
    if (side && dock.nextElementSibling !== byId('properties-tabs')) byId('properties-tabs').before(dock);
    if (!side && dock.parentElement !== canvas.parentElement) canvas.parentElement.append(dock);
    dock.hidden = !doc.composite;
    if (!doc.composite) return unmountFrom(dock);
    renderInto(dock, h(Variables, {
      variables: scope.variables, query: variableQuery, side, add: addVariable,
      filter(value) { variableQuery = value; renderVariables(); },
      toggle() {
        sideVariables = !sideVariables;
        try { localStorage.setItem('quicker.layout.variables', sideVariables ? 'side' : 'bottom'); } catch { /* 仅当前页面生效 */ }
        renderVariables();
      },
      edit: (entry) => editVariable(scope, entry, commit, model),
      locate(entry) {
        find = entry.name;
        metaOpen = false;
        pane('flow');
        renderScopes();
        renderInspector();
        renderToolbar();
        renderCanvas();
        const first = canvas.querySelector('.st-match');
        if (first) first.scrollIntoView({ block: 'nearest' });
        else notify(t('当前程序没有匹配的步骤。'));
      },
      remove(entry) {
        const body = dialog(t('删除变量'), () => commit(() => {
          const variables = list(scope.data, 'variables');
          variables.splice(variables.indexOf(entry.data), 1);
        }), t('删除'));
        body.append(el('p', '', t('删除变量「{0}」？步骤中已有的引用需要手动调整。', entry.name)));
      },
    }));
  }

  function editJson(target, apply, title) {
    const input = el('textarea', 'st-code');
    input.setAttribute('aria-label', title);
    input.spellcheck = false;
    input.value = JSON.stringify(target, null, 2);
    const body = dialog(title, () => {
      const value = readJson(input.value);
      if (!record(value)) throw new Error(t('请输入有效的 JSON 对象。'));
      apply(value);
    }, t('应用修改'));
    body.append(syntaxEditor(input, 'json'));
    trackField(input);
    input.focus();
  }

  function editStepJson() {
    editJson(selected, (data) => {
      if (!field(data, 'stepRunnerKey') && !field(data, 'key')) throw new Error(t('缺少步骤模块标识。'));
      commit(() => {
        selectedList[selectedList.indexOf(selected)] = data;
        selected = data;
      });
    }, t('编辑步骤 JSON'));
  }

  function renderOperation() {
    const multi = Array.isArray(field(doc.payload, 'steps'));
    const data = multi && selected ? field(selected, 'operationPayload') : doc.payload;
    const target = multi && selected ? selected : doc.operation;
    const header = h('h3', null, step()?.name ?? operationLabel(model.operationType));
    const fields = () => {
      if (typeof data === 'string') {
        return h(Field, { label: t('操作内容'), value: data, rows: 12,
          onEdit: (next, input) => commit(() => put(target, 'operationPayload', next), input) });
      }
      if (!record(data)) return h('p', { className: 'st-empty' }, t('该操作没有可编辑的载荷。'));
      const operationType = multi ? string(field(target, 'operationType')) : model.operationType;
      const specialized = (!multi || selected) && operationFields({
        payload: data, operationType, commit, items: items(), scenes: scenes(), openRelated: options.openRelated,
      });
      const edit = () => editJson(data, (value) => commit(() => {
        for (const key of Object.keys(data)) delete data[key];
        for (const [key, entry] of Object.entries(value)) put(data, key, entry);
      }), t('编辑载荷 JSON'));
      return h(Fragment, null, specialized || Object.entries(data).map(([key, value]) => {
        if (key.toLowerCase() === 'payloadtype') return null;
        if (typeof value === 'boolean') {
          return h(Toggle, { key, label: key, value, onEdit: (next) => commit(() => put(data, key, next)) });
        }
        if (typeof value !== 'number' && typeof value !== 'string') return null;
        const label = ({ entrysource: t('脚本源码'), text: t('文本'), url: t('网址'), path: t('路径'), arguments: t('参数'),
          content: t('内容'), delayms: t('等待毫秒数'), hotkey: t('快捷键') })[key.toLowerCase()] || key;
        const onEdit = (next, input) => {
          if (typeof value === 'number' && (!next || !Number.isFinite(Number(next)))) return;
          commit(() => put(data, key, typeof value === 'number' ? Number(next) : next), input);
        };
        if (typeof value === 'number') return h(Field, { key, label, value, type: 'number', onEdit });
        const code = key.toLowerCase() === 'entrysource';
        return h(NativeField, { key, label,
          create: () => syntaxEditor(textInput(label, value, onEdit, code ? 16 : 3), code ? 'csharp' : 'auto', scope) });
      }), h(Tool, { label: t('编辑载荷 JSON'), glyph: 'Code', onClick: edit, className: 'st-tool st-tint' }));
    };
    return h(Fragment, { key: inspectorVersion }, header, fields());
  }

  let inspectorVersion = 0;
  function renderInspector() {
    inspectorVersion++;
    const context = {
      step: step(), doc, model, scope, title: scope?.parent ? scope.name : title(), items: items(),
      scenes: scenes(), loadSubprogram: options.loadSubprogram, commit, addVariable, goScope, toggleDisabled, editStepJson,
    };
    const meta = byId('meta');
    meta.hidden = !metaOpen;
    canvas.hidden = byId('toolbar').hidden = metaOpen;
    host.classList.toggle('st-meta-open', metaOpen);
    if (metaOpen) {
      renderInto(meta, [h('section', { key: 'look' }, h(Appearance, { ...context, key: inspectorVersion })),
        h('section', { key: 'options' }, h(Settings, { ...context, key: inspectorVersion }))]);
    } else unmountFrom(meta);
    const entries = [['step', doc.type === 11 ? t('位置') : doc.composite ? t('步骤参数') : t('操作参数'), 'SlidersH']];
    if (doc.type === 3) entries.unshift(['trigger', t('触发设置'), 'Terminal']);
    if (doc.type !== 11 && doc.type !== 3) entries.push(['appearance', t('外观'), 'Palette']);
    if (doc.type !== 3 || doc.composite) entries.push(['options', doc.type === 11 ? t('页面设置') : t('选项'), 'Cog']);
    tabs(byId('properties-tabs'), entries, inspector, (key) => {
      inspector = key;
      renderInspector();
    });
    const props = { key: inspectorVersion, ...context };
    let view;
    if (inspector === 'trigger') view = h(CommandForm, props);
    else if (inspector === 'appearance') view = h(Appearance, props);
    else if (inspector === 'options') view = h(Settings, props);
    else if (doc.type === 11) view = page.inspector();
    else if (doc.composite) {
      if (context.step) {
        const { data } = context.step;
        if (!collapsedParameters.has(data)) collapsedParameters.set(data, new Set());
        context.collapsed = collapsedParameters.get(data);
        context.target = subprogramTarget(context);
      }
      view = h(StepFields, { key: inspectorVersion, context, edit: editCurrent });
    } else view = renderOperation();
    renderInto(properties, view);
    properties.scrollTop = 0;
  }

  function render() {
    host.classList.toggle('st-simple', !doc.composite);
    updateHeader();
    stepCommands.close(false);
    renderScopes();
    renderToolbar();
    renderCanvas();
    renderVariables();
    renderInspector();
  }

  function refreshLanguage() {
    if (!doc) return;
    // 只重建派生视图。保留原始对象引用、草稿、选择、折叠状态及撤销历史。
    stepCommands.close(false);
    const path = scope?.path;
    const selectedPath = step()?.path;
    const regions = [canvas, properties, nav, byId('toolbar'), byId('variables')];
    const scrolls = regions.map((el) => [el.scrollLeft, el.scrollTop]);
    const details = [...host.querySelectorAll('details')].map((el) => el.open);
    const inputs = 'input, textarea, select';
    const focused = document.activeElement;
    const index = [...host.querySelectorAll(inputs)].indexOf(focused);
    model = doc.model(options.catalog());
    scope = model.scopes?.find((entry) => entry.path === path) ?? model.scopes?.[0];
    selected = scope && flattenSteps(scope.steps).find((entry) => entry.path === selectedPath)?.data;
    locate();
    render();
    host.querySelectorAll('details').forEach((el, i) => { if (i < details.length) el.open = details[i]; });
    regions.forEach((el, i) => { [el.scrollLeft, el.scrollTop] = scrolls[i]; });
    if (index >= 0) {
      const input = host.querySelectorAll(inputs)[index];
      if (input?.tagName !== focused.tagName || input.type !== focused.type) return;
      input.focus({ preventScroll: true });
      if (focused.selectionStart != null) input.setSelectionRange(focused.selectionStart, focused.selectionEnd);
    }
  }

  function load(opened, session) {
    documentSession = Symbol();
    sourceSession = session;
    doc = opened;
    model = doc.model(options.catalog());
    scopePositions.clear();
    variableQuery = '';
    metaOpen = false;
    scope = model.scopes?.[0];
    selected = scope?.steps[0]?.data;
    locate();
    baseline = saved = doc.serialize();
    cloudBaseline = session.cloud ? (session.cloudBaseline ??= baseline) : null;
    pageOther = doc.type === 11 ? session.position?.pageOther ?? otherSettings(doc.root) : null;
    cloudLayout = doc.type === 11 ? session.position?.cloudLayout ?? pageLayoutKey(model) : null;
    page.reset(session.position?.pageCapacity);
    storageKey = session.storageKey || options.prefix() + crypto.randomUUID();
    storageValue = session.storageValue;
    inspector = doc.type === 3 && !doc.composite ? 'trigger' : 'step';
    find = '';
    lastInput = drag = null;
    slotIndex = 0;
    folded.clear();
    undo.length = redo.length = 0;
    pane('flow');
    if (session.position) {
      const position = session.position;
      variableQuery = position.variableQuery;
      metaOpen = position.metaOpen;
      for (const [key, value] of position.scopes) scopePositions.set(key, value);
      model.scopes?.forEach((entry, index) => {
        const paths = new Set(position.folded?.[index]);
        for (const step of flattenSteps(entry.steps)) if (paths.has(step.path)) folded.add(step.data);
      });
      saved = position.saved;
      scope = model.scopes?.find((entry) => entry.path === position.scope) ?? scope;
      selected = scope && flattenSteps(scope.steps).find((entry) => entry.path === position.path)?.data;
      locate();
      slotIndex = position.slotIndex;
      undo.push(...position.undo);
      redo.push(...position.redo);
      inspector = position.inspector;
      find = position.find;
    }
    render();
    canvas.scrollTop = session.position?.scroll ?? 0;
  }

  function save() {
    try {
      const previous = localStorage.getItem(storageKey);
      if (previous !== (storageValue ?? null)) {
        notify(t('此草稿已在其他页面更改，请导出当前版本。'));
        return;
      }
      const value = JSON.stringify({ title: title(), type: doc.type, item: doc.item, content: baseline, time: Date.now(),
        ...(sourceSession.imported && { imported: true }) });
      localStorage.setItem(storageKey, value);
      storageValue = value;
      saved = baseline;
      options.draftsChanged();
      updateHeader();
      notify(t('草稿已保存到此浏览器，可从侧栏「本机草稿」重新打开。'));
    } catch {
      notify(t('浏览器存储不可用或空间不足，请使用导出。'));
    }
  }

  function download() {
    const link = el('a');
    const url = URL.createObjectURL(new Blob([baseline], { type: 'application/json' }));
    link.href = url;
    link.download = title().replace(/[<>:"/\\|?*\x00-\x1F]/g, '_') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function agentAvailable(mode) {
    if (mode === 'new') return true;
    if (!doc?.composite || ![1, 2].includes(doc.type) || !scope) return false;
    return mode === 'append' || (mode === 'replace' && Boolean(step() && selectedList?.includes(selected)));
  }

  // 供「添加上下文」就地选择。只展示步骤路径和名称，参数在选定后才投影。
  function agentSteps() {
    if (!agentAvailable('append')) return [];
    const owner = scope.data;
    return flattenSteps(scope.steps).filter((row) => row.data !== selected).map((row) => ({
      name: row.name,
      path: displayPath(row.path),
      key: row.key,
      select() {
        if (owner !== scope?.data || !flattenSteps(scope.steps).some((s) => s.data === row.data)) return false;
        chooseStep(row.data);
        canvas.querySelector('.st-node[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
        return true;
      },
    }));
  }

  function agentTarget(mode, point) {
    if (!agentAvailable(mode)) return null;
    if (mode === 'new') return Object.freeze({
      mode, label: t('新建组合动作'), path: '', context: { title: '', scope: '', variables: [], steps: [] },
      hasChildren: false, omitted: 0, omission: '',
    });
    const entry = mode === 'replace' ? step() : null;
    const name = contextText(title()) || kinds[doc.type].name;
    const context = {
      title: name,
      scope: scope.parent ? contextText(scope.name) || t('子程序') : doc.type === 2 ? t('子程序主体') : t('主程序'),
      variables: scope.variables.map((v) => ({ name: contextText(v.name), type: agentVariableType(v) }))
        .filter((v) => v.name),
      steps: scope.steps.map((s) => ({ runner: contextText(s.key) || 'unknown' })),
    };
    if (point) context.insertion = point.address;
    let omitted = 0;
    if (entry) {
      context.selected = selectedContext(entry);
      omitted = entry.inputs.length + entry.outputs.length
        - Object.keys(context.selected.inputs).length - Object.keys(context.selected.outputs).length;
    }
    const target = Object.freeze({
      mode, context, omitted, omission: omitted ? t('已省略 {0} 项敏感、过长或复杂参数。', omitted) : '',
      label: point ? insertionLabel(scope.parent ? context.scope : name, point.address) : entry ? t('替换第 {0} 步「{1}」', displayPath(entry.path), entry.runner?.name || context.selected.runner)
        : t('追加到「{0}」末尾', scope.parent ? context.scope : name),
      path: entry ? displayPath(entry.path) : '',
      hasChildren: Boolean(entry?.branches.length),
    });
    // 文档、原文、绑定位置仅驻留在当前编辑器，不能随请求或草稿序列化。
    agentTargets.set(target, { doc, documentSession, baseline, scope: scope.data, main: scope === model.scopes[0],
      selected, owner: selectedList, point });
    return target;
  }

  // 撤销会重建文档对象。只有同一次打开的主程序或仍是原对象的子程序可以跟随编辑。
  function refreshedScope(target) {
    const ref = agentTargets.get(target);
    if (target?.mode !== 'append' || !ref || ref.point || ref.documentSession !== documentSession
      || !agentAvailable('append') || !(ref.scope === scope.data || ref.main && scope === model.scopes[0])) return null;
    return agentTarget('append');
  }

  function agentCurrent(target) {
    if (target?.mode === 'new') return true;
    const ref = agentTargets.get(target);
    return Boolean(ref && ref.doc === doc && ref.baseline === baseline && ref.scope === scope?.data
      && (!ref.point || insertionCurrent(scope, ref.point))
      && ref.selected === selected && ref.owner === selectedList
      && (target.mode !== 'replace' || selectedList?.includes(selected)));
  }

  function sameReplacement(target, proposal) {
    if (target.mode !== 'replace' || !agentCurrent(target) || proposal.variables.length || proposal.steps.length !== 1) return false;
    const candidate = { ...proposal.steps[0] };
    const id = field(selected, 'stepId');
    if (id) put(candidate, 'stepId', id);
    return JSON.stringify(candidate) === JSON.stringify(selected);
  }

  function applyAgent(target, proposal) {
    if (!agentCurrent(target)) throw new Error(t('文档、作用域或选中步骤已变化，请重新生成。'));
    if (!Array.isArray(proposal?.variables) || !Array.isArray(proposal.steps) || !proposal.steps.length
        || !proposal.steps.every((s) => string(field(s, 'stepRunnerKey')).trim())) {
      throw new Error(t('建议中缺少可应用的步骤或变量列表。'));
    }
    const point = agentTargets.get(target)?.point;
    const creating = target.mode === 'new';
    const replacing = target.mode === 'replace';
    const names = new Set(creating ? [] : scope.variables.map((v) => v.name.trim().toLowerCase()));
    for (const variable of proposal.variables) {
      const key = string(field(variable, 'key')).trim();
      if (!key || /[{}\r\n]/.test(key)) throw new Error(t('建议中存在无效变量名。'));
      if (names.has(key.toLowerCase())) throw new Error(t('变量「{0}」重名，请调整后重新生成。', key));
      names.add(key.toLowerCase());
    }
    // 使用独立副本，避免在属性栏继续修改时改变已生成的建议。
    const variables = readJson(JSON.stringify(proposal.variables));
    const steps = proposal.steps.map(duplicateStep);
    if (replacing) {
      const id = field(selected, 'stepId');
      if (id) put(steps[0], 'stepId', id);
      if (sameReplacement(target, proposal)) {
        throw new Error(t('建议与选中步骤相同，无需替换。'));
      }
    }
    if (creating) {
      const previous = doc;
      newResource(1);
      if (!doc?.composite || doc.type !== 1 || doc === previous) throw new Error(t('未能创建新的组合动作。'));
    }
    commit(() => {
      if (creating) {
        put(model.presentation, 'title', string(proposal.title).trim() || t('新组合动作'));
        put(model.presentation, 'description', string(proposal.description));
      }
      if (variables.length) list(scope.data, 'variables').push(...variables);
      if (replacing) {
        selectedList.splice(selectedList.indexOf(selected), 1, ...steps);
        folded.delete(selected);
      } else if (point) {
        insertAt(scope, point, steps);
        folded.delete(point.parent);
      } else list(scope.data, 'steps').push(...steps);
      selected = steps[0];
      inspector = 'step';
      metaOpen = false;
      variableQuery = find = '';
    }, undefined, true);
    pane('flow');
    options.closeDrawer();
    focusSelected();
    return true;
  }

  function newResource(type) {
    if (type === 1 || type === 2) {
      options.openFile(JSON.stringify(type === 1 ? newAction() : newProgram()));
      return;
    }
    const isPage = type === 11;
    const label = isPage ? t('动作页名称') : t('缩写词');
    const operations = [['Input.SendText', t('发送文本')], ['Quicker.RunAction', t('运行动作')],
      ['Input.KeyInput', t('键盘输入')], ['Input.Hotkey', t('发送快捷键')], ['Input.SendKeys', t('模拟按键 B')],
      ['Basic.Open.Url', t('打开网址')]];
    let exe = 'common';
    let name;
    const body = dialog(isPage ? t('新建动作页') : t('新建文本指令'), () => {
      const title = name.value.trim();
      if (!title) throw new Error(t('请填写{0}。', label));
      if (isPage) {
        const data = newPage();
        data.ExeFile = exe.trim() || 'common';
        options.openFile(JSON.stringify(data), { type, title });
      } else {
        const data = newCommand();
        data.CmdText = title;
        const kind = body.querySelector('select').value;
        if (kind !== data.Operation.OperationType) {
          data.Operation = { OperationType: kind, OperationPayload: { PayloadType: kind } };
        }
        options.openFile(JSON.stringify(data));
        showInspector('step');
      }
    }, t('创建'));
    renderDialog(body, h(Fragment, null,
      h(Field, { label, value: isPage ? t('新动作页') : '', maxLength: isPage ? 100 : 350, required: true,
        autoFocus: true, placeholder: isPage ? t('例如 常用工具') : t('例如 /sign') }),
      isPage ? h(NativeField, {
        label: t('关联程序'), hint: t('common 表示通用面板，_global 表示全局面板，也可填写程序名。'),
        create: () => processPicker({
          label: t('关联程序'), kind: 'exe', value: exe, items: items(), scenes: scenes(), onChange: (value) => { exe = value; },
        }),
      }) : h(Dropdown, { label: t('执行操作'), options: operations, value: 'Input.SendText' })));
    name = body.querySelector('input');
    trackField(name);
    if (isPage) trackDraft(body, () => exe !== 'common');
    else trackField(body.querySelector('select'));
    name.select();
  }

  const listDrafts = () => readDrafts(options.prefix());

  function openDraft(key) {
    if (!key.startsWith(options.prefix())) return;
    const value = localStorage.getItem(key);
    if (!value) throw new Error(t('草稿已在其他页面删除。'));
    const data = JSON.parse(value);
    options.openFile(data.content, data.item, key, value, data.imported === true);
  }

  function files() {
    const body = dialog(t('本机草稿'));
    renderDialog(body, h(Drafts, {
      read: listDrafts,
      open(key) { openDraft(key); modal.close(); },
      remove(key, value) {
        if (localStorage.getItem(key) !== value) return;
        localStorage.removeItem(key);
        options.removed(key);
        if (doc && key === storageKey) {
          storageValue = saved = null;
          updateHeader();
        }
        options.draftsChanged();
      },
    }));
  }

  function suspend() {
    if (!doc) return null;
    stepCommands.close(false);
    document.getElementById('step-dialog')?.close();
    rememberScope();
    const position = {
      scopes: [...scopePositions], variableQuery, metaOpen, pageCapacity: page.capacity(), pageOther, cloudLayout,
      folded: model.scopes?.map((entry) => flattenSteps(entry.steps).filter((step) => folded.has(step.data)).map((step) => step.path)),
      scope: scope?.path, path: step()?.path, slotIndex, saved, inspector, find,
      scroll: canvas.scrollTop,
      undo: undo.splice(0), redo: redo.splice(0),
    };
    const data = { content: baseline, position, storageValue };
    host.hidden = true;
    doc = model = scope = selected = selectedList = lastInput = drag = null;
    saved = storageValue = baseline = cloudBaseline = sourceSession = null;
    folded.clear();
    clearTimeout(timeout);
    byId('message').hidden = true;
    for (const node of [canvas, nav, properties, byId('meta'), byId('variables'), byId('toolbar'),
      byId('properties-tabs')]) {
      unmountFrom(node);
      node.replaceChildren();
    }
    return data;
  }

  byId('export').onclick = download;
  byId('save').onclick = save;
  byId('undo').onclick = () => history(undo, redo);
  byId('redo').onclick = () => history(redo, undo);
  matchMedia('(max-width: 759px)').addEventListener('change', () => { if (doc) renderVariables(); });
  host.addEventListener('keydown', stepKeys);
  for (const button of host.querySelectorAll('.st-mobile button')) {
    button.onclick = () => pane(button.dataset.pane);
  }
  host.addEventListener('dragend', () => {
    drag = null;
    canvas.querySelectorAll('.st-over').forEach((zone) => zone.classList.remove('st-over'));
  });
  window.addEventListener('beforeunload', (event) => {
    if (options.hasChanges()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  window.addEventListener('keydown', (event) => {
    if (host.closest('[hidden]') || document.querySelector('dialog[open]') || event.isComposing) return;
    if (event.key === 'F1') {
      event.preventDefault();
      showHelp();
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      save();
    } else if (['z', 'y'].includes(key) && !event.target.matches('input, textarea, select')) {
      event.preventDefault();
      if (key === 'y' || event.shiftKey) history(redo, undo);
      else history(undo, redo);
    }
  });

  return {
    suspend,
    content: () => baseline,
    acceptCloud(entry, content) {
      const opened = openDocument(content, entry, options.catalog());
      if (cloudBaseline == null && !doc.item && storageValue) {
        // 首次绑定后保留独立的原稿。以后 Ctrl+S 保存的是账号动作的本地副本。
        storageKey = options.prefix() + crypto.randomUUID();
        storageValue = null;
      }
      saved = cloudBaseline = opened.serialize();
      restore(snapshot(), opened);
      return cloudBaseline;
    },
    refreshLanguage,
    goScope,
    agentAvailable,
    pageDrag(key) {
      if (doc?.type !== 11 || model.alias) return false;
      return page.dragResource(key);
    },
    agentSteps,
    agentTarget,
    sameReplacement,
    agentCurrent,
    refreshedScope,
    applyAgent,
    newResource,
    files,
    listDrafts,
    openDraft,
    clearClipboard() { copiedStep = undefined; },
    focusFlow() {
      if (metaOpen) {
        metaOpen = false;
        renderScopes();
        renderInspector();
      }
      pane('flow');
      host.focus({ preventScroll: true });
    },
    open(session) {
      const opened = openDocument(session.content, session.item, options.catalog());
      options.activate(session);
      host.hidden = false;
      load(opened, session);
      host.tabIndex = -1;
      host.focus({ preventScroll: true });
    },
  };
}
