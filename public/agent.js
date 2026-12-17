import { element as el, icon } from './icons.js';
import { displayPath } from './model.js';
import { renderPlan, renderFailure } from './agent-preview.js';
import { compileProposal } from './agent-plan.js';
import { createAgentSettings } from './agent-settings.js';
import { conversations } from './agent-home.js';
import { pickAgentResource } from './agent-picker.js';
import { insertionLabel } from './step-target.js';
import { highlight } from './syntax.js';
import { locale, localizedCatalog, t } from './i18n.js';

const byId = (name) => document.getElementById('agent-' + name);
const glyph = (name) => icon('fa:Solid_' + name, '', 'ui-icon');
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

function actionButton(label, type, onClick) {
  const button = el('button', type, label);
  button.type = 'button';
  button.onclick = onClick;
  return button;
}

function requestWorker(payload, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/agent-worker.js', { type: 'module' });
    const timeout = setTimeout(() => finish(null, '模型响应超时，请缩短需求或稍后重试。'),
      payload.kind === 'models' ? 21_000 : 155_000);
    const stop = () => finish(null, '已停止生成。');
    function finish(result, key, args = [], info = {}) {
      worker.terminate();
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      if (key) reject(Object.assign(new Error(t(key, ...args)), { key, args, issue: info.issue, repeated: info.repeated }));
      else resolve(result);
    }
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      finish(null, '动作助手启动失败，请刷新网页后重试。');
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress?.(data.key || data.label, ...(data.args || []));
      else if (data.type === 'done') finish(data.result);
      else finish(null, data.key || data.message || '模型请求失败。', data.args, data);
    };
    worker.postMessage({ ...payload, locale: locale() });
  });
}

function showData(title, value) {
  const dialog = el('dialog', 'agent-data');
  const header = el('header', 'agent-header');
  const close = actionButton('', 'agent-icon', () => dialog.close());
  close.append(glyph('Times'));
  header.append(label(el('h2'), title), close);
  bind(dialog, () => {
    close.setAttribute('aria-label', t('关闭详情'));
    dialog.setAttribute('aria-label', t(title));
  });
  dialog.append(header, highlight(el('pre'), JSON.stringify(value, null, 2), 'json'));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function planCard(raw, target, catalog, changes) {
  const card = el('article', 'agent-card');
  return bind(card, () => {
    const opened = [...card.querySelectorAll('details')].map((item) => item.open);
    const proposal = compileProposal(raw, catalog, target.context);
    card.replaceChildren();
    renderPlan(card, { proposal, target, catalog: localizedCatalog(catalog), changes, showData });
    card.querySelectorAll('details').forEach((item, i) => { item.open = Boolean(opened[i]); });
  });
}

export function createActionAgent({ studio, catalog, closeDrawer, saveAccountModel, resources, attach, applied, updateChats }) {
  const panel = document.getElementById('action-agent');
  const toggle = byId('toggle');
  const prompt = byId('prompt');
  const send = byId('send');
  const log = byId('log');
  const turns = byId('turns');
  const review = byId('review');
  const error = byId('error');
  const progress = byId('progress');
  const add = byId('add'), sources = byId('sources'), attachments = byId('attachments');
  let pending, context, targets, target, plan, history = [], endpoint = '';
  let planState, lastCard;
  let applying = false;
  let picker;
  const chats = conversations();
  const atHome = () => document.body.classList.contains('agent-home');
  const identity = (config) => config ? [config.provider, config.sessionTag, config.baseURL].join('|') : '';
  const settings = createAgentSettings({
    saveAccountModel,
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

  function report(message = '', ...args) {
    error.hidden = !message;
    label(error, message, ...args);
    if (message) log.scrollTop = log.scrollHeight;
  }

  function stop() {
    if (!pending) return;
    pending.abort();
    pending = null;
    progress.hidden = true;
    refresh();
  }

  function clearThread(keepPrompt = false) {
    stop();
    context = targets = target = plan = planState = lastCard = null;
    closeSources();
    history = [];
    if (!keepPrompt) prompt.value = '';
    turns.replaceChildren();
    review.replaceChildren();
    report();
    refresh();
  }

  // 仅在切换对话时暂存 DOM 和原始目标，避免按名称重新绑定到另一份文档。
  function selectChat(next = null) {
    if (pending || next && !chats.rows.includes(next)) return;
    if (!chats.current() && (prompt.value.trim() || context)) {
      chats.touch(prompt.value.trim() || contextName(context));
    }
    if (next !== chats.current()) {
      const saved = chats.switchTo(next, { context, targets, target, plan, history, planState, lastCard,
        nodes: [...turns.childNodes], text: prompt.value, scroll: log.scrollTop });
      clearThread();
      if (saved) {
        ({ context, targets, target, plan, history, planState, lastCard } = saved);
        turns.replaceChildren(...saved.nodes);
        prompt.value = saved.text;
        for (const node of turns.querySelectorAll('[data-agent-i18n]')) translations.get(node)?.();
        refresh();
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
  function closeSources() {
    sources.hidden = true;
    add.setAttribute('aria-expanded', 'false');
  }
  function changeContext(kind) {
    if (pending) return;
    const next = kind ? studio.agentTarget(kind) : null;
    if (kind && !next) return closeSources();
    closeSources();
    if (context || plan) {
      history = [];
      plan = target = planState = lastCard = null;
    }
    context = next;
    targets = { new: studio.agentTarget('new') };
    if (context) targets.append = kind === 'append' ? next : studio.agentTarget('append');
    if (kind === 'replace') targets.replace = next;
    report();
    refresh();
    prompt.focus();
  }
  function ask(ref, query = '') {
    if (pending || !ref || !studio.agentCurrent(ref)) return;
    // 从插入点或选中步骤发起的请求只有一个允许的目标。未提交的草稿留在原会话。
    if (plan || context || history.length || prompt.value.trim() && query) selectChat();
    context = ref;
    targets = { [ref.mode]: ref };
    if (query) prompt.value = query;
    report();
    show();
  }
  function contextName(ref) {
    const current = studio.agentCurrent(ref) ? studio.agentTarget(ref.mode) : ref;
    const data = current.context;
    if (ref.context.insertion) return insertionLabel(data.scope || data.title || t('当前动作'), ref.context.insertion);
    if (ref.mode === 'replace') {
      const runner = localizedCatalog(catalog)[data.selected.runner];
      return t('步骤 {0} · {1}', current.path, runner?.name || data.selected.runner);
    }
    return [data.title, data.scope].filter(Boolean).join(' · ') || t('当前动作');
  }
  function browseResources() {
    closeSources();
    picker = pickAgentResource({
      entries: resources(),
      async open(entry) {
        await attach(entry);
        changeContext('append');
      },
    });
    picker.addEventListener('close', () => {
      picker = null;
      if (!panel.hidden) prompt.focus({ preventScroll: true });
    }, { once: true });
  }
  function openSources() {
    if (!sources.hidden) return closeSources();
    if (!studio.agentAvailable('append')) return browseResources();
    sources.replaceChildren();
    const browse = actionButton('', 'agent-source agent-browse', browseResources);
    browse.append(glyph('FolderOpen'), el('strong', '', t('选择动作或子程序')));
    sources.append(browse);
    for (const [kind, name, symbol] of [['append', '当前流程', 'ListCheck'], ['replace', '选中的步骤', 'Cube']]) {
      const ref = studio.agentTarget(kind);
      if (!ref) continue;
      const option = actionButton('', 'agent-source', () => changeContext(kind));
      const caption = el('span');
      caption.append(el('strong', '', t(name)), el('small', '', contextName(ref)));
      option.append(glyph(symbol), caption);
      sources.append(option);
    }
    const steps = studio.agentSteps();
    if (steps.length) {
      const list = el('div', 'agent-source-list');
      const display = (query = '') => {
        const filter = query.trim().toLowerCase();
        const fragment = document.createDocumentFragment();
        let count = 0;
        for (const row of steps) {
          if (filter && ![row.path, row.name, row.key].join(' ').toLowerCase().includes(filter)) continue;
          const pick = actionButton('', 'agent-pick', () => {
            closeSources();
            if (row.select()) changeContext('replace');
          });
          pick.append(el('small', '', row.path), el('span', '', row.name));
          pick.title = row.name;
          fragment.append(pick);
          count++;
        }
        if (!count) fragment.append(el('p', '', t('未找到匹配的步骤')));
        list.replaceChildren(fragment);
      };
      if (steps.length > 8) {
        const input = el('input');
        input.type = 'search';
        input.placeholder = t('查找步骤…');
        input.setAttribute('aria-label', input.placeholder);
        input.oninput = () => display(input.value);
        input.onkeydown = (event) => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          list.querySelector('button')?.click();
        };
        sources.append(input);
      }
      display();
      sources.append(list);
    }
    sources.hidden = false;
    if (atHome()) {
      const box = add.getBoundingClientRect();
      sources.classList.toggle('open-down', box.top < innerHeight - box.bottom);
      sources.style.setProperty('--menu-room', Math.max(box.top, innerHeight - box.bottom) - 20 + 'px');
    }
    add.setAttribute('aria-expanded', 'true');
    sources.querySelector('button')?.focus({ preventScroll: true });
    sources.scrollTop = 0;
  }
  function renderContext() {
    attachments.hidden = !context;
    attachments.replaceChildren();
    if (!context) return;
    const chip = el('div', 'agent-chip');
    const name = contextName(context);
    const inspect = actionButton('', '', () => byId('context').click());
    inspect.title = name;
    inspect.append(glyph(context.mode === 'replace' ? 'Cube' : 'ListCheck'), el('span', '', name));
    const remove = actionButton('', '', () => changeContext(null));
    remove.title = t('移除上下文');
    remove.setAttribute('aria-label', remove.title);
    remove.disabled = Boolean(pending);
    remove.append(glyph('Times'));
    chip.append(inspect, remove);
    attachments.append(chip);
    if (context.omission) attachments.append(el('small', '', studio.agentCurrent(context)
      ? studio.agentTarget(context.mode).omission : context.omission));
  }
  const isStale = () => Boolean(context && !studio.agentCurrent(context));

  function refresh() {
    toggle.classList.toggle('agent-busy', Boolean(pending));
    updateChats(chats, Boolean(pending));
    if (panel.hidden || applying) return;
    const busy = Boolean(pending);
    const config = settings.get();
    // 仅在下一条消息尚未发送时跟随当前流程。已发出的请求、步骤和指定插入点始终按原快照检查。
    if (!busy && !plan && isStale()) {
      const next = studio.refreshedScope(context);
      if (next) {
        context = next;
        targets = { new: studio.agentTarget('new'), append: context };
      }
    }
    const stale = isStale();
    add.disabled = busy;
    add.setAttribute('aria-haspopup', studio.agentAvailable('append') ? 'true' : 'dialog');
    renderContext();
    byId('intro').hidden = Boolean(turns.childElementCount);
    panel.classList.toggle('empty-chat', !turns.childElementCount && error.hidden && !stale);
    panel.classList.toggle('has-prompt', Boolean(context || prompt.value.trim()));
    byId('clear').hidden = !turns.childElementCount || busy;
    byId('configure').disabled = busy;
    byId('model-name').textContent = config?.model || t('配置模型');
    byId('configure').title = config ? config.model + ' · ' + new URL(config.baseURL).host : t('配置 OpenAI 兼容接口');
    byId('disclosure').textContent = config?.provider === 'pingstream' ? t('Alinko 账号 · 服务端转发')
      : config ? t('直连 {0}', new URL(config.baseURL).host) : t('需配置支持工具调用的模型');
    byId('disclosure').title = byId('disclosure').textContent;
    byId('context').hidden = !context && !history.length;
    byId('send-label').textContent = t('发送');
    send.hidden = busy || (!config && !atHome());
    send.disabled = !prompt.value.trim() || Boolean(stale);
    byId('stop').hidden = !busy;
    prompt.placeholder = plan ? t('还要修改什么？') : context?.context.insertion ? t('描述要在这里添加的步骤…')
      : context ? t('描述希望如何修改…') : t('描述你想自动完成的操作…');
    review.hidden = busy || (!plan && !stale);
    review.replaceChildren();
    if (stale) {
      review.append(el('span', '', t('编辑内容或选择已变化。')),
        actionButton(t('重新选择'), 'button secondary', openSources));
    } else if (planState === 'same') {
      review.append(el('span', '', t('与选中步骤相同，无需替换。可继续描述要改动的内容。')));
    } else if (planState === 'previous') {
      review.append(el('span', '', t('本轮没有新方案')),
        actionButton(t('回看上一版'), 'button secondary', () => {
          planState = 'ready';
          if (!turns.contains(lastCard)) turns.prepend(lastCard);
          refresh();
          lastCard.scrollIntoView({ block: 'start' });
        }));
    } else if (plan) {
      const label = target.context.insertion ? '确认插入' : { new: '创建并打开', append: '追加到末尾', replace: '确认替换' }[target.mode];
      const apply = actionButton(t(label), 'button primary', applyPlan);
      apply.disabled = busy;
      const info = el('span');
      const destination = studio.agentTarget(target.mode);
      const position = target.context.insertion ? contextName(target) : destination?.label || target.label;
      info.append(el('strong', '', position), el('small', '', t('应用后可撤销，需手动保存')));
      review.append(info, apply);
    }
  }

  function show(focus = true) {
    closeDrawer();
    closeSources();
    panel.hidden = false;
    document.body.classList.toggle('agent-open', !atHome());
    toggle.setAttribute('aria-expanded', 'true');
    refresh();
    if (focus) prompt.focus({ preventScroll: true });
  }
  function hide(focus = true) {
    closeSources();
    panel.hidden = true;
    document.body.classList.remove('agent-open');
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus({ preventScroll: true });
  }

  function applyPlan() {
    if (pending || !plan || planState !== 'ready' || !target || isStale()) return;
    applying = true;
    try {
      const proposal = compileProposal(plan, catalog, target.context);
      studio.applyAgent(target, proposal);
      plan = target = planState = lastCard = null;
      context = studio.agentTarget('append');
      targets = context ? { new: studio.agentTarget('new'), append: context } : null;
      history = history.slice(-6);
      turns.append(label(el('p', 'agent-applied'), '已应用到设计器，可用 Ctrl+Z 撤销。'));
      applied();
      studio.focusFlow();
    } catch (e) {
      report(e.message);
    } finally {
      applying = false;
      refresh();
    }
  }

  function contextData() {
    return {
      mode: 'auto', allowedModes: targets ? Object.keys(targets) : ['new'],
      context: (context ?? studio.agentTarget('new')).context,
      previous: plan ?? undefined, previousOperation: target?.mode, history: history.slice(-6),
    };
  }
  async function generate() {
    if (pending) return;
    const config = settings.get();
    if (!config) return settings.open();
    const text = prompt.value.trim();
    if (!text) return prompt.focus();
    if (isStale()) return refresh();
    targets ??= { new: studio.agentTarget('new') };
    const current = targets;
    closeSources();
    if (!catalog['sys:assign']) {
      report('模块目录加载失败，请刷新页面后重试。');
      return refresh();
    }
    const controller = new AbortController();
    pending = controller;
    if (planState === 'ready') planState = 'previous';
    report();
    const message = el('section', 'agent-turn');
    const user = el('p', 'agent-user', text);
    const activity = el('details', 'agent-activity');
    const summary = label(el('summary'), '正在编写');
    activity.append(summary);
    message.append(user, activity);
    chats.touch(chats.current()?.title || text);
    turns.append(message);
    while (turns.childElementCount > 12) turns.firstElementChild.remove();
    prompt.value = '';
    label(progress, '正在连接模型…');
    progress.hidden = false;
    refresh();
    log.scrollTop = log.scrollHeight;
    try {
      const result = await requestWorker({ kind: 'write', config, catalog, prompt: text, ...contextData() },
        controller.signal, (key, ...args) => {
          activity.append(label(el('div'), key, ...args));
          label(progress, key, ...args);
        });
      if (pending !== controller) return;
      if (result.usage) label(summary, '编写过程 · {0} tokens', result.usage);
      else label(summary, '编写过程');
      if (result.plan) {
        if (!Object.hasOwn(current, result.operation)) throw new Error(t('请先添加需要修改的上下文。'));
        const destination = current[result.operation];
        const next = compileProposal(result.plan, catalog, destination.context);
        lastCard = planCard(result.plan, destination, catalog, result.changes);
        message.append(lastCard);
        plan = result.plan;
        target = destination;
        planState = studio.sameReplacement(destination, next) ? 'same' : 'ready';
      } else message.append(el('p', 'agent-reply', result.reply));
      history.push({ role: 'user', text }, { role: 'assistant', text: result.reply || t('已生成 {0}', plan.title) });
      history = history.slice(-6);
      log.scrollTop = Math.max(0, message.offsetTop - 12);
    } catch (e) {
      if (controller.signal.aborted) {
        label(summary, '已停止生成');
      } else if (e.issue) {
        label(summary, '未通过校验 · 第 {0} 步', displayPath(e.issue.path));
        const box = el('div', 'proposal-failure');
        box.setAttribute('role', 'alert');
        message.append(bind(box, () => renderFailure(box, e.issue, e.repeated, localizedCatalog(catalog))));
        log.scrollTop = Math.max(0, message.offsetTop - 12);
      } else {
        label(summary, '本轮未生成方案');
        report(e.key || e.message, ...(e.args || []));
      }
      if (targets === current && !prompt.value) prompt.value = text;
    } finally {
      if (pending === controller) {
        pending = null;
        progress.hidden = true;
      }
      refresh();
    }
  }

  toggle.disabled = false;
  toggle.onclick = () => {
    if (!panel.hidden) return hide();
    if (!context && !pending && !plan && !history.length && studio.agentAvailable('append')) changeContext('append');
    show();
  };
  byId('close').onclick = () => hide();
  byId('clear').onclick = () => selectChat();
  byId('context').onclick = () => showData('随需求发给模型的上下文', contextData());
  add.onclick = openSources;
  const dismiss = (event) => {
    if (!sources.hidden && !add.parentElement.contains(event.target) && !review.contains(event.target)) closeSources();
  };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  byId('configure').onclick = () => settings.open();
  byId('composer').onsubmit = (event) => {
    event.preventDefault();
    generate();
  };
  byId('stop').onclick = stop;
  prompt.oninput = () => {
    panel.classList.toggle('has-prompt', Boolean(context || prompt.value.trim()));
    send.disabled = !prompt.value.trim() || isStale();
  };
  prompt.onkeydown = (event) => {
    if (!event.isComposing && event.key === 'Enter' && !event.shiftKey && event.keyCode !== 229) {
      event.preventDefault();
      generate();
    }
  };
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.stopPropagation();
      if (sources.hidden) { if (!atHome()) hide(); }
      else { closeSources(); add.focus(); }
    }
    if ((event.ctrlKey || event.metaKey) && ['s', 'z', 'y'].includes(event.key.toLowerCase())) event.stopPropagation();
  });
  return {
    show, hide, refresh, selectChat, removeChat, newChat: () => selectChat(), settings: settings.open,
    ask, busy: () => Boolean(pending),
    attachCurrent() {
      if (pending) return;
      if (!prompt.value.trim() && (history.length || plan || turns.childElementCount)) selectChat();
      changeContext('append');
    },
    suggest(text) {
      if (pending || prompt.value.trim()) return;
      prompt.value = text;
      prompt.oninput();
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
      picker?.close();
      sources.replaceChildren();
      chats.clear();
      clearThread();
      settings.reset();
      if (!panel.hidden && !atHome()) hide(false);
    },
  };
}
