import { flushSync } from 'react-dom';
import { chatView } from './agent-view.js';
import { createCompletion } from './agent-completion.js';
import { createAgentSettings } from './agent-settings.js';
import { conversations } from './agent-home.js';
import { decideTurn, resolveIntent } from './agent-intent.js';
import { insertionLabel } from './step-target.js';
import { locale, localizedCatalog, t } from './i18n.js';

const byId = (name) => document.getElementById('agent-' + name);
const separator = () => ['en', 'ko'].includes(locale()) ? ', ' : '、';
const translations = new WeakMap();

// 对话中的系统提示随界面语言切换，用户输入、模型回复和提议内容始终保留原文。
function bind(node, render) {
  node.dataset.agentI18n = '';
  translations.set(node, render);
  render();
  return node;
}

function label(node, key, ...args) {
  return bind(node, () => {
    const values = args.map((value) => Array.isArray(value) ? value.map((name) => t(name)).join(separator()) : value);
    node.textContent = key ? t(key, ...values) : '';
  });
}

function requestWorker(payload, signal, onActivity) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/agent-worker.js', { type: 'module' });
    const timeout = setTimeout(() => finish(null, '模型响应超时，请缩短需求或稍后重试。'),
      ['models', 'route'].includes(payload.kind) ? 21_000 : 155_000);
    const stop = () => finish(null, '已停止生成。');
    function finish(result, key, args = [], info = {}) {
      worker.terminate();
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      if (key) reject(Object.assign(new Error(t(key, ...args)), {
        key, args, status: info.status, issue: info.issue, repeated: info.repeated, interrupted: info.interrupted,
      }));
      else resolve(result);
    }
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      finish(null, '助手启动失败，请刷新网页后重试。');
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'activity') onActivity?.(data.event);
      else if (data.type === 'done') finish(data.result);
      else finish(null, data.key || data.message || '模型请求失败。', data.args, data);
    };
    worker.postMessage({ ...payload, locale: locale() });
  });
}

export function createActionAgent({ getStudio, ensureEditor, catalog, closeDrawer, saveAccountModel, loadAccount, linkAccount, resources, attach, applied, updateChats }) {
  const toggle = byId('toggle');
  const prompt = byId('prompt');
  const log = byId('log');
  let turns = [], nextId = 0, problem, compiler;
  let generation = 0;
  const progress = byId('progress');
  const add = byId('add'), sources = byId('sources');
  let pending, context, targets, target, plan, history = [], endpoint = '';
  let planState, lastCard, retry;
  // 手动选择或排除专家只对一条草稿生效。上一轮只为明确的修改请求提供线索。
  let selection = null, followUp = false;
  let applying = false;
  const chats = conversations();
  const atHome = () => document.body.classList.contains('agent-home');
  let visible = atHome();
  const identity = (config) => config ? [config.provider, config.sessionTag, config.baseURL].join('|') : '';
  let renderSettings;
  async function openSettings(options) {
    if (!renderSettings) {
      const current = generation;
      try {
        const { settingsRenderer } = await import('./AgentSettings.jsx');
        if (generation !== current) return;
        renderSettings ??= settingsRenderer();
      } catch (error) {
        if (generation === current) report(error.message);
        return;
      }
    }
    settings.open(options);
  }
  const settings = createAgentSettings({
    render: (view) => renderSettings(view),
    saveAccountModel, loadAccount, linkAccount,
    listModels: (config, signal) => requestWorker({ kind: 'models', config }, signal),
    changed() {
      const next = identity(settings.get());
      if (endpoint && endpoint !== next) {
        chats.clear();
        clearThread(true);
      }
      endpoint = next;
      refresh();
    },
  });
  endpoint = identity(settings.get());

  function report(message = '') {
    problem = message;
    if (message) {
      flushSync(refresh);
      log.scrollTop = log.scrollHeight;
    }
  }

  function stop() {
    if (!pending) return;
    pending.abort();
    pending = null;
    progress.hidden = true;
    refresh();
  }

  function clearThread(keepPrompt = false) {
    generation++;
    stop();
    chatView.update({ dialog: null });
    context = targets = target = plan = planState = lastCard = retry = null;
    closeSources();
    history = [];
    selection = null;
    followUp = false;
    if (!keepPrompt) prompt.value = '';
    turns = [];
    report();
    refresh();
  }

  // 仅在切换对话时暂存当前记录和原始目标，避免按名称重新绑定到另一份文档。
  function selectChat(next = null) {
    if (pending || next && !chats.rows.includes(next)) return;
    if (!chats.current() && (prompt.value.trim() || context)) {
      chats.touch(prompt.value.trim() || contextName(context));
    }
    if (next !== chats.current()) {
      const saved = chats.switchTo(next, { context, targets, target, plan, history, planState, lastCard, retry, selection, followUp,
        turns, text: prompt.value, scroll: log.scrollTop });
      clearThread();
      if (saved) {
        ({ context, targets, target, plan, history, planState, lastCard, retry, selection, followUp } = saved);
        turns = saved.turns;
        for (const turn of turns) {
          for (const node of turn.feed?.querySelectorAll('[data-agent-i18n]') ?? []) translations.get(node)?.();
        }
        prompt.value = saved.text;
        flushSync(refresh);
        log.scrollTop = saved.scroll;
      }
    } else if (!next) clearThread();
    prompt.focus({ preventScroll: true });
  }
  function removeChat(row) {
    if (pending) return;
    const current = chats.current() === row;
    chats.remove(row);
    if (current) clearThread();
    else updateChats(chats, false);
  }

  // 附件锁定生成时的文档与选区。模型只能选择附件允许的操作。
  const mention = byId('mention');
  const completions = createCompletion({
    prompt, add, mention, sources, getStudio, resources, contextName,
    attach, changeContext, browse: browseResources,
    expert: addExpert, removeExpert, hasExpert: () => showExpert(intent()),
    busy: () => Boolean(pending), update: updateDraft,
  });
  const closeSources = completions.close;
  function changeContext(kind) {
    if (pending) return;
    const studio = getStudio();
    const next = kind ? studio.agentTarget(kind) : null;
    if (kind && !next) return closeSources();
    closeSources();
    if (context || plan) {
      history = [];
      plan = target = planState = lastCard = null;
    }
    retry = null;
    followUp = false;
    context = next;
    targets = { new: studio.agentTarget('new') };
    if (context) targets.append = kind === 'append' ? next : studio.agentTarget('append');
    if (kind === 'replace') targets.replace = next;
    report();
    refresh();
    prompt.focus();
  }
  function ask(ref, query = '') {
    if (pending || !ref || !getStudio()?.agentCurrent(ref)) return;
    // 从插入点或选中步骤发起的请求只有一个允许的目标。未提交的草稿留在原会话。
    if (plan || context || history.length || prompt.value.trim() && query) selectChat();
    retry = null;
    context = ref;
    selection = 'write';
    targets = { [ref.mode]: ref };
    if (query) prompt.value = query;
    report();
    show();
  }
  function contextName(ref) {
    const studio = getStudio();
    const current = studio.agentCurrent(ref) ? studio.agentTarget(ref.mode) : ref;
    const data = current.context;
    if (ref.context.insertion) return insertionLabel(data.scope || data.title || t('当前动作'), ref.context.insertion);
    if (ref.mode === 'replace') {
      const runner = localizedCatalog(catalog)[data.selected.runner];
      return t('步骤 {0} · {1}', current.path, runner?.name || data.selected.runner);
    }
    return [data.title, data.scope].filter(Boolean).join(' · ') || t('当前动作');
  }
  async function browseResources() {
    closeSources();
    const current = generation;
    try {
      const { AgentPicker } = await import('./AgentPicker.jsx');
      if (generation !== current || !visible || pending) return;
      showDialog(AgentPicker, {
        entries: resources(),
        async open(entry) {
          await attach(entry);
          if (generation === current) changeContext('append');
        },
        restoreFocus() { if (visible) prompt.focus({ preventScroll: true }); },
      });
    } catch (error) {
      if (generation === current) report(error.message);
    }
  }

  function intent() {
    const text = prompt.value.trim();
    return resolveIntent(text, { expert: selection === 'write', chatOnly: selection === 'chat', followUp, attached: Boolean(context) });
  }
  // 只有 @ 前缀时，候选还未确认，避免同时出现输入文字、候选和重复的标签。
  function showExpert(draft) {
    return draft.kind === 'write' && Boolean(draft.prompt || selection === 'write');
  }
  function addExpert() {
    if (pending) return;
    closeSources();
    selection = 'write';
    refresh();
    prompt.focus();
  }
  function removeExpert() {
    if (pending) return;
    closeSources();
    // 删除标签同时移除显式 @ 引用，保留用户正文，允许覆盖自动识别。
    prompt.value = intent().prompt;
    selection = prompt.value ? 'chat' : null;
    refresh();
    prompt.focus();
  }
  const isStale = () => Boolean(context && !getStudio().agentCurrent(context));

  function refresh() {
    const busy = Boolean(pending);
    toggle.classList.toggle('agent-busy', busy);
    updateChats(chats, busy);
    if (applying) return;
    const config = settings.get();
    const studio = getStudio();
    // 新草稿尚未提交时跟随当前流程。已发送的请求、步骤和插入点始终按快照检查。
    if (visible && !busy && !plan && isStale()) {
      const next = studio.refreshedScope(context);
      if (next) {
        context = next;
        targets = { new: studio.agentTarget('new'), append: context };
      }
    }
    const stale = isStale();
    const draft = intent();
    const writing = showExpert(draft);
    const attachment = context && {
      name: contextName(context), icon: context.mode === 'replace' ? 'step' : 'list',
      omission: context.omission && (stale ? context.omission : studio.agentTarget(context.mode).omission),
    };
    const disclosure = config?.sessionTag ? t('Alinko 账号') : config ? t('本机配置') : t('请先配置模型');
    const placeholder = !writing ? t('问点什么，或输入 @ 引用专家和资源…')
      : plan ? t('还要修改什么？') : context?.context.insertion ? t('描述要在这里添加的步骤…')
        : context ? t('描述希望如何修改…') : t('描述你想自动完成的操作…');
    let review;
    if (!busy && stale) review = { state: 'stale' };
    else if (!busy && plan && (followUp || writing)) {
      const insertion = target.context.insertion;
      review = {
        state: planState, mode: target.mode, insertion: Boolean(insertion),
        position: insertion ? contextName(target) : studio.agentTarget(target.mode)?.label || target.label,
      };
    }
    chatView.update({
      actions, busy, turns, review, stale, hidden: !visible, home: atHome(), language: locale(),
      error: problem && t(problem), context: attachment, writing, model: config?.model, placeholder, disclosure,
      inspect: Boolean(context || history.length || (writing && retry)), disabled: !draft.prompt || stale,
      hasPrompt: Boolean(writing || context || prompt.value.trim()),
    });
  }

  function show(focus = true) {
    closeDrawer();
    closeSources();
    visible = true;
    document.body.classList.toggle('agent-open', !atHome());
    toggle.setAttribute('aria-expanded', 'true');
    if (focus) flushSync(refresh);
    else refresh();
    if (focus) prompt.focus({ preventScroll: true });
  }
  function hide(focus = true) {
    closeSources();
    visible = false;
    chatView.update({ hidden: true });
    document.body.classList.remove('agent-open');
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus({ preventScroll: true });
  }

  function applyPlan() {
    if (pending || !plan || planState !== 'ready' || !target || isStale()) return;
    applying = true;
    try {
      const studio = getStudio();
      const proposal = compiler.compileProposal(plan, catalog, target.context);
      studio.applyAgent(target, proposal);
      plan = target = planState = lastCard = null;
      context = studio.agentTarget('append');
      targets = context ? { new: studio.agentTarget('new'), append: context } : null;
      history = history.slice(-6);
      turns = [...turns, { id: ++nextId, applied: true }];
      applied();
      studio.focusFlow();
    } catch (e) {
      report(e.message);
    } finally {
      applying = false;
      refresh();
    }
  }

  function contextData(draft = intent()) {
    if (draft.kind !== 'write') {
      return { history: history.slice(-6), ...(context && { context: context.context }) };
    }
    return {
      mode: 'auto', allowedModes: targets ? Object.keys(targets) : ['new'],
      ...(retry?.text === draft.prompt ? { previousIssue: retry.issue } : {}),
      context: (context ?? getStudio().agentTarget('new')).context,
      previous: plan ?? undefined, previousOperation: target?.mode, history: history.slice(-6),
    };
  }

  function showDialog(Component, props) {
    const dialog = { Component, ...props, close() {
      if (chatView.snapshot().dialog === dialog) chatView.update({ dialog: null });
    } };
    chatView.update({ dialog });
  }

  async function inspect() {
    const current = generation;
    try {
      const draft = intent();
      const [{ DataDialog }] = await Promise.all([
        import('./AgentPreview.jsx'),
        draft.kind === 'write' ? ensureEditor() : null,
      ]);
      if (generation === current) showDialog(DataDialog, { title: '随需求发给模型的上下文', value: contextData(draft) });
    } catch (error) {
      if (generation === current) report(error.message);
    }
  }

  async function generate() {
    if (pending || completions.loading()) return;
    const draft = intent();
    if (!draft.prompt) return prompt.focus();
    const config = settings.get();
    if (!config) return openSettings();
    const text = prompt.value.trim();
    if (isStale()) return refresh();
    let writing = draft.kind === 'write';
    closeSources();
    const controller = new AbortController();
    const { signal } = controller;
    pending = controller;
    report();
    const message = { id: ++nextId, prompt: draft.prompt, expert: writing, feed: document.createElement('div') };
    const id = message.id;
    const publish = (fields) => {
      turns = turns.map((row) => row.id === id ? { ...row, ...fields } : row);
      flushSync(refresh);
    };
    chats.touch(chats.current()?.title || draft.prompt);
    turns = [...turns.slice(-11), message];
    const chosen = selection;
    selection = null;
    prompt.value = '';
    flushSync(refresh);
    log.scrollTop = log.scrollHeight;
    let stream, preview, reveal;
    try {
      // 只有发送后才加载流式排版和高亮。普通聊天始终无需下载编辑器和步骤目录。
      const live = await import('./agent-live.js');
      signal.throwIfAborted();
      stream = live.createLiveTurn({ message: message.feed, progress, log, catalog, bind, label });
      if (draft.kind === 'route') stream.onEvent({ type: 'routing' });
      const turn = await decideTurn(draft, config, signal, requestWorker);
      signal.throwIfAborted();
      writing = turn.kind === 'write';
      if (writing) {
        if (draft.kind === 'route') publish({ expert: true });
        stream.onEvent({ type: 'loading' });
        const [editor, planModule, components] = await Promise.all([
          ensureEditor(), import('./agent-plan.js'), import('./AgentPreview.jsx'),
        ]);
        signal.throwIfAborted();
        compiler = planModule;
        preview = components;
        if (!catalog['sys:assign']) throw new Error(t('模块目录加载失败，请刷新页面后重试。'));
        if (isStale()) throw new Error(t('编辑内容或选择已变化。'));
        targets ??= { new: editor.agentTarget('new') };
        if (planState === 'ready') planState = 'previous';
      }
      const current = targets;
      const payload = { ...turn, config, streaming: true, ...contextData(turn), ...(writing && { catalog }) };
      const result = await requestWorker(payload, signal, stream.onEvent);
      signal.throwIfAborted();
      if (!writing && result.plan) throw new Error(t('不支持的助手请求。'));
      retry = null;
      stream.finish('done', result.usage, result.reply);
      if (result.plan) {
        if (!Object.hasOwn(current, result.operation)) throw new Error(t('请先添加需要修改的上下文。'));
        const destination = current[result.operation];
        const proposal = compiler.compileProposal(result.plan, catalog, destination.context);
        lastCard = { Component: preview.PlanCard, target: destination, proposal, catalog,
          changes: result.changes, localExample: result.localExample, card: { current: null } };
        plan = result.plan;
        target = destination;
        planState = getStudio().sameReplacement(destination, proposal) ? 'same' : 'ready';
        publish({ preview: lastCard });
      }
      followUp = writing;
      history.push({ role: 'user', text: draft.prompt }, { role: 'assistant', text: result.plan ? t('已生成 {0}', plan.title) : result.reply });
      history = history.slice(-6);
      reveal = result.plan ? lastCard.card.current : null;
    } catch (error) {
      stream?.finish(signal.aborted ? 'stopped' : error.issue ? 'invalid' : 'error');
      const ref = { current: null };
      if (!signal.aborted && error.issue && preview) {
        // 仅携带校验位置与字段，不附失败方案、脚本或配置值。
        const { path, runner, mode, kind, direction, field } = error.issue;
        retry = { text: draft.prompt, issue: { path, runner, mode, kind, direction, field } };
        publish({ preview: { Component: preview.Failure, issue: error.issue, repeated: error.repeated, catalog, card: ref } });
      } else if (!signal.aborted) {
        const key = stream?.hasText() && error.interrupted ? (writing
          ? '已收到部分回复，连接中断，本次没有应用任何更改。' : '连接中断，已保留收到的回复。')
          : error.key || error.message;
        publish({ failure: { key, args: error.args || [], ref } });
      }
      if (!signal.aborted) reveal = ref.current;
      if (turns.some((row) => row.id === id) && !prompt.value && (!pending || pending === controller)) {
        selection = chosen;
        prompt.value = text;
      }
    } finally {
      stream?.finish('stopped');
      if (pending === controller) {
        pending = null;
        progress.hidden = true;
      }
      // 确认栏会占用对话区高度。等它和恢复的输入框都渲染后，再定位到本轮结果。
      if (reveal !== undefined && stream) {
        flushSync(refresh);
        stream.reveal(reveal);
      } else refresh();
    }
  }

  function updateDraft() {
    if (!prompt.value.trim() && selection === 'chat') selection = null;
    const draft = intent();
    const writing = showExpert(draft);
    if (writing !== chatView.snapshot().writing) return refresh();
    chatView.update({ hasPrompt: Boolean(writing || context || prompt.value.trim()), disabled: !draft.prompt || isStale() });
  }
  const actions = {
    send: generate, stop, inspect, removeExpert, apply: applyPlan, toggle: completions.toggle, mention: completions.insertMention,
    hide: () => hide(), clear: () => selectChat(), configure: () => openSettings(), detach: () => changeContext(null),
    previous() {
      planState = 'ready';
      if (!lastCard.card.current) turns = [{ id: ++nextId, preview: lastCard }, ...turns];
      flushSync(refresh);
      lastCard.card.current?.scrollIntoView({ block: 'start' });
    },
    input() {
      updateDraft();
      completions.input();
    },
    keydown(event) {
      if (event.nativeEvent.isComposing || completions.keydown(event)) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) generate();
      }
    },
    panelKey(event) {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        if (completions.visible()) { closeSources(); add.focus(); }
        else if (!atHome()) hide();
      }
      if ((event.ctrlKey || event.metaKey) && ['s', 'z', 'y'].includes(event.key.toLowerCase())) event.stopPropagation();
    },
  };
  toggle.disabled = false;
  toggle.onclick = () => visible ? hide() : show();
  refresh();
  return {
    show, hide, refresh, selectChat, removeChat, newChat: () => selectChat(), settings: openSettings,
    ask, addExpert, busy: () => Boolean(pending),
    attachCurrent() {
      if (pending) return;
      if (!prompt.value.trim() && (history.length || plan || turns.length)) selectChat();
      changeContext('append');
    },
    suggest(text) {
      if (pending || prompt.value.trim()) return;
      prompt.value = text;
      actions.input();
      prompt.focus();
    },
    setAccount: settings.setAccount,
    refreshLanguage() {
      settings.refreshLanguage();
      closeSources();
      for (const node of document.querySelectorAll('[data-agent-i18n]')) translations.get(node)?.();
      refresh();
    },
    reset() {
      closeSources();
      chats.clear();
      clearThread();
      settings.reset();
      if (visible && !atHome()) hide(false);
    },
  };
}
