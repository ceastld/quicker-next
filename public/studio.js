import { locale, sourceLabel, t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { array, displayPath, field, flattenSteps, kinds, operationLabel, rawVariableTypes, record, resolveStepTarget, resourceInfo, string } from './model.js';
import {
  branches, duplicateStep, editPageSlots, newCommand, newPage, list, moveStep, newAction, newProgram, newStep, openDocument, put, readJson, setParam,
} from './studio-model.js';
import { appearance, check, control, dialog, editStep, editVariable, select, settings, stepFields, textInput, tool } from './studio-fields.js';
import { createPageEditor } from './panels.js';
import { renderOperationForm } from './operation-form.js';
import { renderCommandForm, renderCommandPreview } from './command-form.js';
import { createStepCommands } from './step-commands.js';
import { highlight, parameterLanguage, syntaxEditor } from './syntax.js';

const byId = (id) => document.getElementById('st-' + id);
const modal = document.getElementById('studio-dialog');
const groups = [
  ['常用', 'getselectedtext outputtext notify msgbox assign delay if subprogram run openurl comment'],
  ['流程控制', 'if simpleif group each repeat break continue stop subprogram runaction comment delay'],
  ['文本处理', 'getselectedtext outputtext splitstring joinlist regexextract strreplace stringprocess formatstring charinfo textcounter jsonextract enc'],
  ['变量与计算', 'assign compute computetime numberprocess numcompare strcompare managelist listoperations dictoperations tableoperation randomnum newguid statestorage'],
  ['交互与窗口', 'msgbox notify select userinput showtext form showmenu showwaitwin selectfile selectfolder custompanel customwindow webview2 reactui windowoperations uiautomation'],
  ['剪贴板', 'getclipboardimage getclipboardtext getclipboardfiles writeclipboard filetoclipboard waitclipboardchange'],
  ['文件与系统', 'run openurl readfile writetextfile fileoperation getselectedfiles checkpathexists everythingsearch zip shelloperation getsysinfo getcurrenttime'],
  ['键盘与鼠标', 'keyinput sendkeys mouse keyoperation inputscript waitkeyboard record playrecords'],
  ['图像与屏幕', 'screencapture screencapturepro screenrecording searchbmp imgprocess imageinfo showimage color createqrcode readqrcode'],
  ['网络与脚本', 'http download htmlextract runscript jsscript pythonscript csscript ai aichat'],
];
const grouped = new Set(groups.flatMap(([, names]) => names.split(' ')));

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
  element.replaceChildren();
  for (const [value, label, glyph] of entries) {
    const button = tool(label, glyph, () => change(value), 'st-tab');
    button.setAttribute('aria-pressed', String(value === selected));
    element.append(button);
  }
}

function summary(step, scope, model, items) {
  const target = resolveStepTarget(step, scope, model, items);
  const output = step.outputs.map((p) => p.variable).filter(Boolean).join(locale() === 'zh-CN' || locale() === 'ja' ? '、' : ', ');
  const value = (param) => param.variable ? '{' + param.variable + '}' : string(param.value) || String(param.value ?? '');
  const primary = step.inputs.find((param) => /^(condition|msg|input|content|delayms|url|note|count|text)$/i.test(param.key))
    ?? step.inputs.find((param) => value(param) && !/^(stopIfFail|skipDebugOutput|summary)$/i.test(param.key));
  const parts = [target?.title || (primary && value(primary)), output && '→ ' + output].filter(Boolean);
  const text = step.note || parts.join('  ') || step.runner?.description || step.key;
  if (step.note || target || !primary) return { text };
  const definition = step.runner?.inputDefinitions?.find((def) => def.key.toLowerCase() === primary.key.toLowerCase());
  const language = primary.variable ? 'binding' : parameterLanguage(step, definition ?? primary);
  return { text, language };
}

function buttonIcon(label, glyph, action, disabled = false) {
  const button = tool(label, glyph, action, 'st-tool', true);
  button.disabled = disabled;
  return button;
}

export function createStudio(host, options) {
  const agentTargets = new WeakMap();
  let doc, model, scope, selected, selectedList, baseline, saved, storageKey, storageValue;
  let library, inspector, group, search, find, insertion, drag, slotIndex, lastInput, timeout;
  const undo = [];
  const redo = [];
  const folded = new Set();
  const scopePositions = new Map();
  let metaOpen = false;
  let variableQuery = '';
  let sideVariables = false;
  try { sideVariables = localStorage.getItem('quicker.layout.variables') === 'side'; } catch { /* 使用底部变量栏 */ }
  let copiedStep;
  const canvas = byId('canvas');
  const properties = byId('properties');
  const tools = byId('library-body');
  const nav = byId('scopes');
  const compact = () => matchMedia('(max-width: 759px)').matches;
  const items = () => options.items();
  const step = () => scope && flattenSteps(scope.steps).find((entry) => entry.data === selected);
  const title = () => string(doc.type === 3 ? field(doc.root, 'cmdText')
    : field(model.presentation, 'title') ?? field(model.presentation, 'name')) || doc.item?.title || t('未命名');
  const page = createPageEditor({
    state: () => ({ doc, model, index: slotIndex, items: items() }),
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
      commit(() => { slotIndex = editPageSlots(model, target, operation); });
    },
  });
  const isDirty = () => doc && baseline !== saved;
  const stepCommands = createStepCommands(host, {
    catalog: options.catalog,
    programs: () => [
      ...model.scopes.slice(1).map((entry) => ({ id: entry.id || entry.name, name: entry.name, icon: entry.icon })),
      ...items().filter((item) => item.type === 2).map((entry) => ({ id: '%%' + entry.id, name: entry.title, icon: entry.icon })),
    ],
    insert: (key, before) => insert(newStep(key, options.catalog()[key]), null, before),
    call: (id, before) => insertCall(id, before),
    commands: stepMenu,
  });

  function notify(message) {
    clearTimeout(timeout);
    byId('message').textContent = message;
    byId('message').hidden = false;
    timeout = setTimeout(() => { byId('message').hidden = true; }, 3500);
  }

  function pane(name) {
    if (name === 'library') {
      options.openToolbox();
      return;
    }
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

  function restore(snapshot) {
    doc = openDocument(snapshot.content, doc.item, options.catalog());
    model = doc.model(options.catalog());
    baseline = snapshot.content;
    slotIndex = snapshot.slotIndex;
    scope = model.scopes?.find((entry) => entry.path === snapshot.scope) ?? model.scopes?.[0];
    selected = scope && flattenSteps(scope.steps).find((entry) => entry.path === snapshot.path)?.data;
    locate();
    lastInput = insertion = null;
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
      insertion = null;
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
    insertion = null;
    inspector = 'step';
    const path = step()?.path;
    for (const row of canvas.querySelectorAll('.st-node')) {
      row.setAttribute('aria-pressed', String(row.dataset.path === path));
    }
    if (!doc.composite) renderCanvas();
    renderToolbar();
    updateMatchCount();
    renderInspector();
    if (focus && compact()) {
      if (doc.composite) editCurrent();
      else pane('inspector');
    }
  }

  function insertCall(id, before = false) {
    const data = newStep('sys:subprogram', options.catalog()['sys:subprogram']);
    setParam(data, 'input', 'subProgram', 'value', id);
    insert(data, null, before);
  }

  function insert(data, target = insertion, before = false) {
    metaOpen = false;
    commit(() => {
      const destination = target ? list(target.parent, target.key) : selectedList ?? list(scope.data, 'steps');
      const index = target ? target.index : selectedList ? selectedList.indexOf(selected) + (before ? 0 : 1) : destination.length;
      if (target) folded.delete(target.parent);
      destination.splice(index, 0, data);
      selected = data;
      inspector = 'step';
      find = '';
    });
    pane('flow');
    options.closeDrawer();
    focusSelected();
  }

  function moduleRow(key, runner) {
    const button = tool(t('添加 {0}', runner.name), '', () => insert(newStep(key, runner)), 'st-module', true);
    button.title = runner.description || runner.name;
    button.append(icon(runner.icon, 'fa:Solid_Cube'), el('span', '', runner.name),
      icon('fa:Solid_Plus', '', 'ui-icon'));
    button.draggable = true;
    button.ondragstart = (event) => {
      event.dataTransfer.setData('text/plain', key);
      event.dataTransfer.effectAllowed = 'copy';
      drag = { key, runner };
    };
    return button;
  }

  function renderLibrary() {
    const choices = doc.composite ? [['modules', t('模块'), 'Shapes'], ['subs', t('子程序'), 'Cubes']]
      : [[doc.type === 11 ? 'actions' : 'outline', doc.type === 11 ? t('可用动作') : t('操作列表'), 'List']];
    if (!choices.some(([key]) => key === library)) library = choices[0][0];
    tabs(byId('library-tabs'), choices, library, (key) => {
      library = key;
      search = '';
      renderLibrary();
    });
    const scroll = tools.querySelector('.st-tools')?.scrollTop ?? 0;
    const result = el('div', 'st-tools');
    const filters = el('div', 'st-filters');
    const filter = textInput(t('搜索工具箱'), search, (value, input) => {
      if (!input.composing) { search = value; fill(); }
    });
    filter.oncompositionstart = () => { filter.composing = true; };
    filter.oncompositionend = () => {
      filter.composing = false;
      filter.dispatchEvent(new Event('input'));
    };
    filter.ondblclick = () => {
      filter.value = search = '';
      fill();
    };
    filter.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing && search.trim()) result.querySelector('.st-module')?.click();
    };
    filter.type = 'search';
    filter.placeholder = library === 'modules' ? t('搜索模块或功能…') : t('按名称搜索…');
    filters.append(filter);
    if (library === 'modules') {
      const categories = [['all', t('全部模块')], ...groups.map(([name]) => [name, t(name)]), ['其他', t('其他模块')]];
      const picker = select(t('模块分类'), categories, group, (value) => {
        group = value;
        search = filter.value = '';
        fill();
      });
      filters.append(picker);
    }
    if (library === 'subs') filters.append(tool(t('新建子程序'), 'Plus', createSub, 'st-tool st-tint'));
    tools.replaceChildren(filters, result);
    function fill() {
      const query = search.trim().toLowerCase();
      result.replaceChildren();
      if (library === 'modules') {
        const catalog = options.catalog();
        const all = Object.entries(catalog).filter(([key]) => key.startsWith('sys:'));
        const addGroup = (name, pairs) => {
          if (!pairs.length) return;
          const heading = el('div', 'st-group');
          heading.append(el('strong', '', name), el('small', '', pairs.length));
          result.append(heading, ...pairs.map(([key, runner]) => moduleRow(key, runner)));
        };
        if (query) addGroup(t('匹配模块'), all.filter(([key, runner]) =>
          [key, runner.name, runner.description, runner.sourceName ?? sourceLabel(runner.name)].join(' ').toLowerCase().includes(query)));
        else {
          for (const [name, keys] of groups) {
            if (group !== 'all' && group !== name) continue;
            addGroup(t(name), keys.split(' ').map((name) => ['sys:' + name, catalog['sys:' + name]]).filter(([, runner]) => runner));
          }
          if (group === 'all' || group === '其他') addGroup(t('其他'), all.filter(([key]) => !grouped.has(key.slice(4))));
        }
      } else if (library === 'subs') {
        const appendSub = (entry, external) => {
          const label = external ? entry.title : entry.name;
          if (!label.toLowerCase().includes(query)) return;
          const row = el('div', 'st-sub-row');
          const call = () => insertCall((external ? '%%' : '') + (entry.id || label));
          const open = tool(label, '', external ? () => options.openRelated(entry.key) : () => goScope(entry.path), 'st-module');
          open.prepend(icon(entry.icon, kinds[2].icon));
          row.append(open, buttonIcon(t('插入调用 · {0}', label), 'Plus', call));
          if (!external) row.append(buttonIcon(t('删除 · {0}', label), 'TrashAlt', () => removeSub(entry)));
          result.append(row);
        };
        result.append(el('h4', 'st-group', t('内嵌子程序')));
        model.scopes.slice(1).forEach((entry) => appendSub(entry, false));
        if (model.scopes.length === 1) result.append(el('p', 'st-empty', t('当前没有内嵌子程序。')));
        result.append(el('h4', 'st-group', t('公共子程序')));
        const all = items().filter((item) => item.type === 2);
        all.forEach((entry) => appendSub(entry, true));
        if (!all.length) result.append(el('p', 'st-empty', t('登录并同步目录后可插入公共子程序。')));
      } else if (library === 'actions') {
        for (const item of items().filter((entry) => entry.type === 1 && entry.title.toLowerCase().includes(query))) {
          if (!model.alias) result.append(page.libraryRow(item));
        }
      } else {
        for (const entry of scope.steps.filter((entry) => entry.name.toLowerCase().includes(query))) {
          result.append(tool(entry.name, 'Bolt', () => chooseStep(entry.data, true), 'st-module'));
        }
      }
      if (!result.children.length) result.append(el('p', 'st-empty', t('没有匹配条目。')));
    }
    fill();
    result.scrollTop = scroll;
  }

  function createSub() {
    const input = textInput(t('子程序名称'), t('新子程序'), () => {});
    input.required = true;
    const body = dialog(t('新建内嵌子程序'), () => {
      const name = input.value.trim();
      if (!name || model.scopes.some((entry) => entry.parent === scope.path && entry.name === name)) {
        throw new Error(t('请填写唯一的子程序名称。'));
      }
      const data = newProgram(name);
      commit(() => list(scope.data, 'subPrograms').push(data));
      goScope(model.scopes.find((entry) => entry.data === data).path);
    }, t('创建并编辑'));
    body.append(control(t('子程序名称'), input, t('所属程序 · {0}', scope.name)));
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
    insertion = null;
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
    nav.replaceChildren();
    if (!doc.composite) {
      nav.append(icon(doc.item?.icon, kinds[doc.type].icon, 'ui-icon'), el('strong', 'st-only-title', title()));
      return;
    }
    const main = tool(doc.type === 2 ? t('子程序主体') : t('主程序'), doc.type === 2 ? 'Cubes' : 'Bolt', () => goScope('main'), 'st-scope');
    main.setAttribute('aria-pressed', String(!scope.parent && !metaOpen));
    const meta = tool(t('属性'), 'SlidersH', () => {
      metaOpen = true;
      renderScopes();
      renderInspector();
      pane('flow');
    }, 'st-scope');
    meta.setAttribute('aria-pressed', String(metaOpen));
    nav.append(main, meta);
    for (const entry of model.scopes.slice(1)) {
      if (entry !== scope && !scopePositions.has(entry.path)) continue;
      const group = el('div', 'st-scope-group');
      const button = tool(entry.name, 'Cubes', () => goScope(entry.path), 'st-scope');
      button.setAttribute('aria-pressed', String(entry === scope && !metaOpen));
      const close = buttonIcon(t('关闭标签 {0}', entry.name), 'Times', () => {
        if (entry === scope) goScope('main');
        scopePositions.delete(entry.path);
        renderScopes();
      });
      group.append(button, close);
      nav.append(group);
    }
    nav.append(buttonIcon(t('新建内嵌子程序'), 'Plus', createSub));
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
      step: entry, scope, model, items: items(), catalog: options.catalog(), goScope,
      apply(data, variables) {
        if (owner[index] !== entry.data || selected !== entry.data) throw new Error(t('当前步骤已变化，请重新打开。'));
        commit(() => {
          if (variables.length) list(scope.data, 'variables').push(...variables);
          owner[index] = data;
          if (folded.delete(entry.data)) folded.add(data);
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
      command(t('编辑步骤'), 'Pen', t('双击'), editCurrent),
      command(t('在前面插入'), 'ArrowUp', 'A', () => stepCommands.quickInsert(true)),
      command(t('在后面插入'), 'ArrowDown', 'B', () => stepCommands.quickInsert()),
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
    if (event.target === host && (ctrl || ['delete', 'backspace'].includes(key))) return;
    if (event.altKey && !(ctrl && key === 'r') && !['arrowup', 'arrowdown'].includes(key)) return;
    let action;
    if (ctrl) {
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
    } else if (key === 'a' || key === 'b' || key === 'enter') {
      action = () => stepCommands.quickInsert(key === 'a');
    } else if (key === 'f2' && selected && branches(step()).length) action = () => foldStep(selected);
    else if (key === 'delete' || key === 'backspace') action = removeCurrent;
    if (!action) return;
    event.preventDefault();
    action();
  }

  function showHelp() {
    const body = dialog(t('设计器快捷键'));
    for (const [keys, label] of [
      [t('双击步骤'), t('打开参数编辑窗口')], ['A / B', t('在步骤前面或后面插入')], ['Enter', t('在步骤后面插入')],
      ['Tab', t('在快速插入中切换模块和子程序')], ['↑ / ↓', t('选择上一步或下一步')], ['Alt + ↑ / ↓', t('移动步骤')],
      ['F2', t('展开或折叠分支')], [t('Alt + 单击'), t('禁用或启用步骤')], ['Ctrl + C / V', t('复制或粘贴步骤')],
      ['Ctrl + G / I', t('放入步骤组或条件分支')], ['Ctrl + Alt + R', t('放入重复')],
      ['Enter / Shift + Enter', t('查找框内跳到下一处或上一处')], ['Alt + S', t('应用步骤修改')],
      ['Ctrl + S', t('保存本机草稿')], ['Ctrl + Z / Y', t('撤销或重做')],
    ]) {
      const row = el('div', 'st-help-row');
      row.append(el('span', '', label), el('kbd', '', keys));
      body.append(row);
    }
  }

  function updateMatchCount() {
    const counter = canvas.querySelector('.st-find-count');
    if (!counter) return;
    const rows = [...canvas.querySelectorAll('.st-match')];
    const current = rows.findIndex((row) => row.getAttribute('aria-pressed') === 'true');
    counter.textContent = !rows.length ? t('无匹配') : current < 0 ? t('匹配数 {0}', rows.length) : (current + 1) + ' / ' + rows.length;
    for (const button of canvas.querySelectorAll('.st-find-nav')) button.disabled = !rows.length;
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
    toolbar.replaceChildren();
    if (!doc.composite) {
      if (doc.type === 11) page.toolbar(toolbar);
      else toolbar.append(el('strong', '', operationLabel(model.operationType) || t('操作参数')));
      return;
    }

    const searchBox = textInput(t('搜索流程'), find, (value, input) => {
      if (input.composing) return;
      find = value;
      renderCanvas();
      canvas.querySelector('.st-match')?.scrollIntoView({ block: 'nearest' });
    });
    searchBox.type = 'search';
    searchBox.placeholder = t('查找步骤…');
    searchBox.title = t('Enter 下一处，Shift+Enter 上一处');
    searchBox.onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing || searchBox.composing) return;
      event.preventDefault();
      jumpToMatch(event.shiftKey ? -1 : 1, searchBox);
    };
    searchBox.oncompositionstart = () => { searchBox.composing = true; };
    searchBox.oncompositionend = () => {
      searchBox.composing = false;
      searchBox.dispatchEvent(new Event('input'));
    };
    searchBox.ondblclick = () => {
      searchBox.value = '';
      searchBox.dispatchEvent(new Event('input'));
    };
    const index = selectedList?.indexOf(selected) ?? -1;
    const disabled = step()?.disabled;
    const add = tool(t('插入'), 'Plus', () => stepCommands.quickInsert(), 'st-tool st-tint');
    const branchSteps = flattenSteps(scope.steps).filter((entry) => branches(entry).length);
    const expand = branchSteps.some((entry) => folded.has(entry.data));
    add.title = t('快速插入步骤（A 在前，B 在后）');
    toolbar.append(searchBox, el('span', 'st-spacer'), add,
      buttonIcon(t('编辑步骤'), 'Pen', editCurrent, !selected),
      buttonIcon(t('上移步骤'), 'ArrowUp', () => moveCurrent(-1), index <= 0),
      buttonIcon(t('下移步骤'), 'ArrowDown', () => moveCurrent(1), index < 0 || index >= selectedList.length - 1),
      buttonIcon(t('复制为新步骤'), 'Copy', () => insert(duplicateStep(selected), null), !selected),
      buttonIcon(disabled ? t('启用步骤') : t('禁用步骤'), disabled ? 'Play' : 'Ban', toggleDisabled, !selected),
      buttonIcon(t('删除步骤'), 'TrashAlt', removeCurrent, !selected),
      buttonIcon(expand ? t('展开全部') : t('折叠全部'), expand ? 'ExpandAlt' : 'CompressAlt', () => {
        find = '';
        for (const { data } of branchSteps) {
          if (expand) folded.delete(data);
          else folded.add(data);
        }
        renderToolbar();
        renderCanvas();
      }, !branchSteps.length), buttonIcon(t('快捷键说明'), 'QuestionCircle', showHelp));
  }

  function dropZone(parent, key, index, full = false) {
    const target = { parent, key, index };
    const label = key === 'elseSteps' ? t('添加到否则分支') : key === 'ifSteps' ? t('添加到子步骤') : t('添加步骤');
    const zone = tool(label, 'Plus', () => {
      insertion = target;
      library = 'modules';
      search = '';
      renderLibrary();
      pane('library');
      tools.querySelector('input').focus();
      canvas.querySelector('.st-inserting')?.classList.remove('st-inserting');
      zone.classList.add('st-inserting');
    }, 'st-drop' + (full ? ' st-add' : ''), !full);
    zone.ondragover = (event) => {
      if (!drag) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = drag.key ? 'copy' : 'move';
      zone.classList.add('st-over');
    };
    zone.ondragleave = () => zone.classList.remove('st-over');
    zone.ondrop = (event) => {
      event.preventDefault();
      zone.classList.remove('st-over');
      if (drag?.key) insert(newStep(drag.key, drag.runner), target);
      else if (drag) commit(() => {
        moveStep(drag.from, drag.data, list(parent, key), index);
        selected = drag.data;
      });
      drag = null;
    };
    return zone;
  }

  function drawSteps(parent, key, lookup, depth = 0) {
    const block = el('div', 'st-steps');
    const data = array(field(parent, key));
    for (const [index, raw] of data.entries()) {
      const entry = lookup.get(raw);
      if (!entry) continue;
      block.append(dropZone(parent, key, index));
      const row = el('div', 'st-node-row');
      const line = tool(entry.name + ' · ' + displayPath(entry.path), '', (event) => {
        chooseStep(raw, !event.altKey);
        if (event.altKey) toggleDisabled();
      }, 'st-node', true);
      line.ondblclick = (event) => { if (!compact() && !event.altKey) editCurrent(); };
      line.oncontextmenu = (event) => {
        chooseStep(raw);
        stepCommands.menu(event);
      };
      line.dataset.path = entry.path;
      line.setAttribute('aria-pressed', String(raw === selected));
      line.classList.toggle('st-disabled', entry.disabled);
      const badge = el('span', 'st-number', String(index + 1));
      const text = el('div', 'st-step-text');
      const { text: detail, language } = summary(entry, scope, model, items());
      const hint = el('span');
      if (language && (language !== 'auto' || /^\$[=$]/.test(detail))) {
        highlight(hint, detail.slice(0, 350), language, scope);
      } else hint.textContent = detail;
      text.append(el('strong', '', entry.name), hint);
      line.title = detail + '\n' + t('双击编辑参数 · 右键更多操作');
      if (find && (entry.name + entry.key + JSON.stringify(raw, (key, value) =>
        /^(if|else)steps$/i.test(key) ? undefined : value)).toLowerCase().includes(find.toLowerCase())) {
        line.classList.add('st-match');
      }
      const parts = branches(entry);
      line.dataset.kind = parts.length ? 'branch' : entry.key === 'sys:subprogram' ? 'sub' : 'step';
      line.append(badge, icon(entry.icon, 'fa:Solid_Cube'), text);
      if (entry.disabled) line.append(el('span', 'st-disabled-note', t('禁用')));
      if (entry.delay) line.append(el('small', 'st-delay', entry.delay + ' ms'));
      row.append(line);
      const target = resolveStepTarget(entry, scope, model, items());
      if (target) {
        const open = tool(t('打开'), 'ExternalLinkAlt', () => {
          if (target.scope) goScope(target.scope);
          else options.openRelated(target.key);
        }, 'st-link st-follow');
        open.title = t('打开 {0}', target.title);
        row.append(open);
      }
      const edit = buttonIcon(t('编辑 {0} · {1}', entry.name, displayPath(entry.path)), 'Pen', () => {
        chooseStep(raw);
        editCurrent();
      });
      edit.classList.add('st-row-edit');
      row.append(edit);
      if (parts.length) {
        const closed = folded.has(raw) && !find;
        const toggle = buttonIcon(closed ? t('展开分支') : t('折叠分支'), closed ? 'ChevronRight' : 'ChevronDown', () => {
          if (find) folded.delete(raw);
          foldStep(raw);
        });
        toggle.classList.add('st-fold');
        row.prepend(toggle);
      }
      line.draggable = true;
      line.ondragstart = (event) => {
        event.dataTransfer.setData('text/plain', entry.name);
        event.dataTransfer.effectAllowed = 'move';
        drag = { data: raw, from: data };
      };
      const before = block.lastElementChild;
      line.ondragover = before.ondragover;
      line.ondragleave = before.ondragleave;
      line.ondrop = before.ondrop;
      block.append(row);
      if (folded.has(raw) && !find) continue;
      for (const [branchKey, label] of parts) {
        const branch = el('div', 'st-branch' + (depth > 3 ? ' st-deep' : ''));
        const heading = el('div', 'st-branch-title');
        const children = drawSteps(raw, branchKey, lookup, depth + 1);
        heading.append(el('strong', '', label), el('small', '', array(field(raw, branchKey)).length));
        if (array(field(raw, branchKey)).length) {
          heading.append(buttonIcon(t('在「{0}」末尾添加步骤', label), 'Plus', () => children.lastElementChild.click()));
        }
        branch.append(heading, children);
        block.append(branch);
      }
    }
    block.append(dropZone(parent, key, data.length, !data.length || depth === 0));
    return block;
  }

  function showInspector(panel) {
    inspector = panel;
    renderInspector();
    if (compact()) pane('inspector');
    else properties.querySelector('input, textarea, select')?.focus();
  }

  function renderCanvas() {
    const pos = canvas.scrollTop;
    canvas.replaceChildren();
    if (doc.type === 11) {
      page.render();
    } else if (doc.type === 3 && !doc.composite) {
      renderCommandPreview(canvas, { doc, model, items: items(), openRelated: options.openRelated,
        editTrigger: () => showInspector('trigger'), editOperation: () => showInspector('step') });
    } else if (doc.composite) {
      const lookup = new Map(flattenSteps(scope.steps).map((entry) => [entry.data, entry]));
      const sheet = el('div', 'st-sheet');
      const label = el('div', 'st-flow-caption');
      label.append(icon('fa:Solid_Sitemap', '', 'ui-icon'), el('strong', '', t('执行流程')), el('small', '', t('步骤数 {0}', lookup.size)));
      if (find) {
        const counter = el('small', 'st-find-count');
        counter.setAttribute('aria-live', 'polite');
        label.append(counter);
        for (const [delta, name, glyph] of [[-1, t('上一处'), 'ChevronUp'], [1, t('下一处'), 'ChevronDown']]) {
          const button = buttonIcon(name, glyph, () => jumpToMatch(delta));
          button.classList.add('st-find-nav');
          label.append(button);
        }
        const reset = tool(t('清除查找'), 'Times', () => {
          find = '';
          renderToolbar();
          renderCanvas();
        }, 'st-link');
        label.append(reset);
      }
      sheet.append(label, drawSteps(scope.data, 'steps', lookup));
      canvas.append(sheet);
      updateMatchCount();
      // 折叠分支后，让工具栏和参数栏指向仍可见的父步骤。
      if (selected && !canvas.querySelector('.st-node[aria-pressed=true]')) {
        const path = lookup.get(selected)?.path;
        const ancestor = [...lookup.values()].find((entry) => folded.has(entry.data)
          && (path?.startsWith(entry.path + '.') || path?.startsWith(entry.path + '·否则.')));
        if (ancestor) chooseStep(ancestor.data);
      }
    } else {
      const card = el('div', 'st-operation');
      card.append(icon(field(model.presentation, 'icon') || doc.item?.icon, kinds[1].icon, 'large'),
        el('h2', '', title()));
      if (scope.steps.length > 1 || /multistep/i.test(model.operationType)) {
        for (const [index, entry] of scope.steps.entries()) {
          const row = tool((index + 1) + ' · ' + entry.name, 'Bolt', () => chooseStep(entry.data, true), 'st-module');
          row.setAttribute('aria-pressed', String(entry.data === selected));
          card.append(row);
        }
      } else {
        const detail = string(field(model.presentation, 'description'));
        if (detail) card.append(el('p', 'muted', detail));
        const label = operationLabel(model.operationType) || t('操作参数');
        const first = ['content', 'text', 'url', 'fileName', 'path', 'keys', 'command', 'entrySource', 'data']
          .map((name) => field(doc.payload, name)).find((value) => typeof value === 'string' && value);
        const actionId = string(field(doc.payload, 'actionId') ?? field(doc.payload, 'data')).toLowerCase();
        const target = /^(quicker\.(run|link)action)$/i.test(model.operationType) &&
          items().find((item) => item.type === 1 && item.id.toLowerCase() === actionId);
        const header = el('header', 'op-preview-title');
        header.append(el('strong', '', label), tool(t('编辑参数'), 'Pen', () => showInspector('step'), 'st-link'));
        card.append(header);
        if (target) card.append(tool(target.title, 'ExternalLinkAlt', () => options.openRelated(target.key), 'st-link'));
        else if (first) card.append(highlight(el('pre', 'op-content'), first.slice(0, 8000),
          first === field(doc.payload, 'entrySource') ? 'csharp' : 'auto', scope));
        else if (field(doc.payload, 'delayMs') != null) card.append(el('p', '', t('{0} 毫秒', field(doc.payload, 'delayMs'))));
        const details = el('details', 'op-source');
        details.append(el('summary', '', t('查看操作 JSON')), highlight(el('pre'), JSON.stringify(doc.payload, null, 2)?.slice(0, 8000) ?? '', 'json'));
        card.append(details);
      }
      canvas.append(card);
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
    if (side) byId('properties-tabs').before(dock);
    else canvas.parentElement.append(dock);
    const previousScroll = dock.querySelector('.st-var-table')?.scrollTop ?? 0;
    dock.replaceChildren();
    dock.hidden = !doc.composite;
    if (!doc.composite) return;
    const heading = el('div', 'st-dock-title');
    const table = el('div', 'st-var-table');
    const placement = buttonIcon(side ? t('移到底部') : t('移到右侧'), side ? 'ArrowDown' : 'ArrowRight', () => {
      sideVariables = !sideVariables;
      try { localStorage.setItem('quicker.layout.variables', sideVariables ? 'side' : 'bottom'); } catch { /* 仅当前页面生效 */ }
      renderVariables();
    });
    placement.classList.add('st-var-placement');
    const filter = textInput(t('搜索变量'), variableQuery, (value, input) => {
      if (input.composing) return;
      variableQuery = value;
      fill();
    });
    filter.type = 'search';
    filter.placeholder = t('搜索变量…');
    filter.oncompositionstart = () => { filter.composing = true; };
    filter.oncompositionend = () => {
      filter.composing = false;
      filter.dispatchEvent(new Event('input'));
    };
    filter.ondblclick = () => {
      filter.value = variableQuery = '';
      fill();
    };
    heading.append(icon('fa:Solid_LayerGroup', '', 'ui-icon'), el('strong', '', t('变量')),
      el('small', '', scope.variables.length), filter, el('span', 'st-spacer'), tool(t('新建变量'), 'Plus', addVariable, 'st-link'), placement);
    function fill() {
      table.replaceChildren();
      for (const entry of scope.variables) {
        if (![entry.name, entry.description, entry.type, entry.group].some((part) =>
          part.toLowerCase().includes(variableQuery.toLowerCase()))) continue;
        const row = el('div', 'st-var-row');
        const edit = tool(t('编辑变量 {0}', entry.name), '', () => editVariable(scope, entry, commit, model), 'st-var-edit', true);
        edit.title = [entry.name, entry.type, entry.description, entry.group, entry.defaultValue].filter(Boolean).join(' · ');
        edit.append(icon(entry.icon, 'fa:Solid_Cube'), el('strong', '', entry.name), el('span', '', entry.type),
          el('span', '', entry.description || entry.defaultValue), el('small', '', entry.flags.join(' · ')));
        const locate = buttonIcon(t('查找变量引用 {0}', entry.name), 'Search', () => {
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
        });
        const remove = buttonIcon(t('删除变量 {0}', entry.name), 'TrashAlt', () => {
          const body = dialog(t('删除变量'), () => commit(() => {
            const variables = list(scope.data, 'variables');
            variables.splice(variables.indexOf(entry.data), 1);
          }), t('删除'));
          body.append(el('p', '', t('删除变量「{0}」？步骤中已有的引用需要手动调整。', entry.name)));
        });
        row.append(edit, locate, remove);
        table.append(row);
      }
      if (!table.children.length) table.append(el('p', 'st-empty', variableQuery ? t('没有匹配变量。') : t('此作用域暂无变量。')));
    }
    fill();
    dock.append(heading, table);
    table.scrollTop = previousScroll;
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
    properties.append(el('h3', '', step()?.name ?? operationLabel(model.operationType)));
    if (record(data)) {
      const specialized = !multi && renderOperationForm(properties, { doc, model, commit, items: items(), openRelated: options.openRelated });
      for (const [key, value] of specialized ? [] : Object.entries(data)) {
        if (key.toLowerCase() === 'payloadtype') continue;
        if (typeof value === 'boolean') {
          properties.append(check(key, value, (next) => commit(() => put(data, key, next))));
        } else if (typeof value === 'string' || typeof value === 'number') {
          const label = ({ entrysource: t('脚本源码'), text: t('文本'), url: t('网址'), path: t('路径'), arguments: t('参数'),
            content: t('内容'), delayms: t('等待毫秒数'), hotkey: t('快捷键') })[key.toLowerCase()] || key;
          const input = textInput(label, value, (next, input) => {
            if (typeof value === 'number' && (!next || !Number.isFinite(Number(next)))) return;
            commit(() => put(data, key, typeof value === 'number' ? Number(next) : next), input);
          }, typeof value === 'string' ? (key.toLowerCase() === 'entrysource' ? 16 : 3) : 0);
          if (typeof value === 'number') input.type = 'number';
          properties.append(control(label, typeof value === 'number' ? input
            : syntaxEditor(input, key.toLowerCase() === 'entrysource' ? 'csharp' : 'auto', scope)));
        }
      }
      properties.append(tool(t('编辑载荷 JSON'), 'Code', () => editJson(data, (value) =>
        commit(() => {
          for (const key of Object.keys(data)) delete data[key];
          for (const [key, entry] of Object.entries(value)) put(data, key, entry);
        }), t('编辑载荷 JSON')), 'st-tool st-tint'));
    } else if (typeof data === 'string') {
      properties.append(control(t('操作内容'), textInput(t('操作内容'), data, (next, input) =>
        commit(() => put(target, 'operationPayload', next), input), 12)));
    } else {
      properties.append(el('p', 'st-empty', t('该操作没有可编辑的载荷。')));
    }
  }

  function renderInspector() {
    const context = {
      step: step(), doc, model, scope, title: scope?.parent ? scope.name : title(), items: items(),
      commit, addVariable, goScope, toggleDisabled, editStepJson,
    };
    const meta = byId('meta');
    meta.hidden = !metaOpen;
    canvas.hidden = byId('toolbar').hidden = metaOpen;
    host.classList.toggle('st-meta-open', metaOpen);
    meta.replaceChildren();
    if (metaOpen) {
      const info = el('section');
      const config = el('section');
      appearance(info, context);
      settings(config, context);
      meta.append(info, config);
    }
    const entries = [['step', doc.type === 11 ? t('位置') : doc.composite ? t('步骤参数') : t('操作参数'), 'SlidersH']];
    if (doc.type === 3) entries.unshift(['trigger', t('触发设置'), 'Terminal']);
    if (doc.type !== 11 && doc.type !== 3) entries.push(['appearance', t('外观'), 'Palette']);
    if (doc.type !== 3 || doc.composite) entries.push(['options', doc.type === 11 ? t('页面设置') : t('选项'), 'Cog']);
    tabs(byId('properties-tabs'), entries, inspector, (key) => {
      inspector = key;
      renderInspector();
    });
    properties.replaceChildren();
    if (inspector === 'trigger') renderCommandForm(properties, context);
    else if (inspector === 'appearance') appearance(properties, context);
    else if (inspector === 'options') settings(properties, context);
    else if (doc.type === 11) page.inspector(properties);
    else if (doc.composite) {
      stepFields(properties, context);
      if (selected) properties.querySelector('.st-step-heading')?.append(buttonIcon(t('弹窗编辑步骤'), 'ExpandAlt', editCurrent));
    } else renderOperation();
    properties.scrollTop = 0;
  }

  function render() {
    host.classList.toggle('st-simple', !doc.composite);
    updateHeader();
    renderLibrary();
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
    const regions = [canvas, properties, nav, tools, byId('toolbar'), byId('variables')];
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
    doc = opened;
    model = doc.model(options.catalog());
    scopePositions.clear();
    variableQuery = '';
    metaOpen = false;
    scope = model.scopes?.[0];
    selected = scope?.steps[0]?.data;
    locate();
    baseline = saved = doc.serialize();
    page.reset(session.position?.pageCapacity);
    storageKey = session.storageKey || options.prefix() + crypto.randomUUID();
    storageValue = session.storageValue;
    inspector = doc.type === 3 && !doc.composite ? 'trigger' : 'step';
    library = 'modules';
    group = 'all';
    search = find = '';
    insertion = lastInput = drag = null;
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
      library = position.library;
      group = position.group;
      search = position.search;
      find = position.find;
    }
    render();
    canvas.scrollTop = session.position?.scroll ?? 0;
    tools.querySelector('.st-tools').scrollTop = session.position?.toolScroll ?? 0;
  }

  function save() {
    try {
      const previous = localStorage.getItem(storageKey);
      if (previous !== (storageValue ?? null)) {
        notify(t('此草稿已在其他页面更改，请导出当前版本。'));
        return;
      }
      const value = JSON.stringify({ title: title(), type: doc.type, item: doc.item, content: baseline, time: Date.now() });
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

  function agentTarget(mode) {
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
    let omitted = 0;
    if (entry) {
      context.selected = selectedContext(entry);
      omitted = entry.inputs.length + entry.outputs.length
        - Object.keys(context.selected.inputs).length - Object.keys(context.selected.outputs).length;
    }
    const target = Object.freeze({
      mode, context, omitted, omission: omitted ? t('已省略 {0} 项敏感、过长或复杂参数。', omitted) : '',
      label: entry ? t('替换第 {0} 步「{1}」', displayPath(entry.path), entry.runner?.name || context.selected.runner)
        : t('追加到「{0}」末尾', scope.parent ? context.scope : name),
      path: entry ? displayPath(entry.path) : '',
      hasChildren: Boolean(entry?.branches.length),
    });
    // 文档、原文、绑定位置仅驻留在当前编辑器，不能随请求或草稿序列化。
    agentTargets.set(target, { doc, baseline, scope: scope.data, selected, owner: selectedList });
    return target;
  }

  function agentCurrent(target) {
    if (target?.mode === 'new') return true;
    const ref = agentTargets.get(target);
    return Boolean(ref && ref.doc === doc && ref.baseline === baseline && ref.scope === scope?.data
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
    const name = textInput(label, isPage ? t('新动作页') : '', () => {});
    name.maxLength = isPage ? 100 : 350;
    name.required = true;
    name.placeholder = isPage ? t('例如 常用工具') : t('例如 /sign');
    const exe = textInput(t('关联程序'), 'common', () => {});
    const operation = select(t('执行操作'), [['Input.SendText', t('发送文本')], ['Quicker.RunAction', t('运行动作')],
      ['Basic.Open.Url', t('打开网址')]], 'Input.SendText', () => {});
    const body = dialog(isPage ? t('新建动作页') : t('新建文本指令'), () => {
      const title = name.value.trim();
      if (!title) throw new Error(t('请填写{0}。', label));
      if (isPage) {
        const data = newPage();
        data.ExeFile = exe.value.trim() || 'common';
        options.openFile(JSON.stringify(data), { type, title });
      } else {
        const data = newCommand();
        data.CmdText = title;
        const kind = operation.value;
        if (kind !== data.Operation.OperationType) {
          data.Operation = { OperationType: kind, OperationPayload: { PayloadType: kind } };
        }
        options.openFile(JSON.stringify(data));
        showInspector('step');
      }
    }, t('创建'));
    body.append(control(label, name), isPage
      ? control(t('关联程序'), exe, t('common 表示通用面板，_global 表示全局面板，也可填写程序名。'))
      : control(t('执行操作'), operation));
    name.select();
    name.focus();
  }

  function listDrafts() {
    const drafts = [];
    let failed = false;
    try {
      const prefix = options.prefix();
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix)) continue;
        try {
          const value = localStorage.getItem(key);
          const data = JSON.parse(value);
          if (typeof data?.content === 'string') drafts.push({ key, value, data });
        } catch { failed = true; }
      }
    } catch { failed = true; }
    return { drafts: drafts.sort((a, b) => b.data.time - a.data.time), failed };
  }

  function openDraft(key) {
    if (!key.startsWith(options.prefix())) return;
    const value = localStorage.getItem(key);
    if (!value) throw new Error(t('草稿已在其他页面删除。'));
    const data = JSON.parse(value);
    options.openFile(data.content, data.item, key, value);
  }

  function files() {
    const body = dialog(t('本机草稿'));
    const error = el('p', 'notice error');
    error.hidden = true;
    body.append(error);
    const { drafts, failed } = listDrafts();
    if (failed) body.append(el('p', 'muted', t('部分本机草稿无法读取。')));
    if (!drafts.length) body.append(el('p', 'muted', t('还没有草稿。编辑时按 Ctrl+S 保存到此浏览器。')));
    for (const { key, value, data } of drafts) {
      const row = el('div', 'st-draft');
      const open = tool(data.title, '', () => {
        try {
          openDraft(key);
          modal.close();
        } catch (reason) {
          error.hidden = false;
          error.textContent = reason.message;
        }
      });
      open.prepend(icon(data.item?.icon, kinds[data.type ?? data.item?.type]?.icon || 'fa:Solid_FileAlt', 'ui-icon'));
      const remove = buttonIcon(t('删除草稿 {0}', data.title), 'TrashAlt', () => {
        if (!window.confirm(t('从此浏览器删除草稿「{0}」？', data.title))) return;
        if (localStorage.getItem(key) !== value) {
          files();
          return;
        }
        localStorage.removeItem(key);
        options.removed(key);
        if (doc && key === storageKey) {
          storageValue = saved = null;
          updateHeader();
        }
        options.draftsChanged();
        files();
      });
      row.append(open, el('small', 'muted', new Date(data.time).toLocaleString(locale())), remove);
      body.append(row);
    }
  }

  function suspend() {
    if (!doc) return null;
    stepCommands.close(false);
    document.getElementById('step-dialog')?.close();
    rememberScope();
    const position = {
      scopes: [...scopePositions], variableQuery, metaOpen, pageCapacity: page.capacity(),
      folded: model.scopes?.map((entry) => flattenSteps(entry.steps).filter((step) => folded.has(step.data)).map((step) => step.path)),
      scope: scope?.path, path: step()?.path, slotIndex, saved, inspector, library, group, search, find,
      scroll: canvas.scrollTop, toolScroll: tools.querySelector('.st-tools').scrollTop,
      undo: undo.splice(0), redo: redo.splice(0),
    };
    const data = { content: baseline, position, storageValue };
    host.hidden = true;
    doc = model = scope = selected = selectedList = lastInput = insertion = drag = null;
    saved = storageValue = baseline = null;
    folded.clear();
    clearTimeout(timeout);
    byId('message').hidden = true;
    for (const node of [canvas, nav, tools, properties, byId('meta'), byId('variables'), byId('toolbar'),
      byId('library-tabs'), byId('properties-tabs')]) node.replaceChildren();
    return data;
  }

  byId('files').onclick = files;
  byId('export').onclick = download;
  byId('save').onclick = save;
  byId('undo').onclick = () => history(undo, redo);
  byId('redo').onclick = () => history(redo, undo);
  matchMedia('(max-width: 759px)').addEventListener('change', () => { if (doc) renderVariables(); });
  host.addEventListener('keydown', stepKeys);
  byId('library-body').addEventListener('dragend', () => {
    drag = null;
    canvas.querySelectorAll('.st-over').forEach((zone) => zone.classList.remove('st-over'));
  });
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
    if (host.hidden || document.querySelector('dialog[open]') || event.isComposing) return;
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
    refreshLanguage,
    goScope,
    agentAvailable,
    agentSteps,
    agentTarget,
    sameReplacement,
    agentCurrent,
    applyAgent,
    newResource,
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
