import { chatView } from './agent-view.js';
import { kinds } from './model.js';
import { t } from './i18n.js';
import { candidate } from './agent-picker.js';
import { matchMentions, mentionAt, replaceMention } from './agent-mentions.js';

// 输入框保留焦点，菜单只移动 aria-activedescendant，不打断中文输入或文本选区。
export function createCompletion({ prompt, add, mention, sources, getStudio, resources, contextName,
  attach, changeContext, browse, expert, hasExpert, removeExpert, busy, update }) {
  const form = prompt.form;
  let status = '', visible = false;
  let token, entries, results = [], index = -1, composing = false, loading = false;
  let session = 0, inserted;

  function candidates() {
    const remove = !token && hasExpert();
    const items = [{
      section: t('专家'), label: t('写动作专家'), detail: remove ? t('移除专家，本次只对话') : t('编写或修改 Quicker 动作'),
      keywords: 'action write-action 动作专家 写动作', key: '@' + t('写动作'), icon: 'bolt', run: remove ? removeExpert : expert,
    }];
    const context = t('上下文');
    const studio = getStudio();
    if (studio?.agentAvailable('append')) {
      for (const [kind, name, glyph] of [['append', '当前流程', 'list'], ['replace', '选中的步骤', 'step']]) {
        const ref = studio.agentTarget(kind);
        if (ref) items.push({ section: context, label: t(name), detail: contextName(ref), icon: glyph,
          run: () => changeContext(kind) });
      }
    }
    items.push({ section: context, label: t('选择动作或子程序'), detail: t('浏览全部资源'), icon: 'folder', run: browse });
    for (const row of studio?.agentSteps() ?? []) {
      items.push({ section: t('流程步骤'), label: row.name, detail: row.key, key: row.path,
        icon: 'step', step: true, keywords: row.path + ' ' + t('步骤'), run: () => { if (row.select()) changeContext('replace'); } });
    }
    for (const entry of resources().filter(candidate)) {
      const kind = kinds[entry.type].name;
      items.push({ section: t('动作与子程序'), label: entry.title || t('未命名'),
        detail: [kind, entry.group].filter(Boolean).join(' · '), key: entry.source, entry,
        keywords: [entry.id, entry.locations, entry.description, kind].filter(Boolean).join(' '),
        run: () => changeContext('append') });
    }
    return items;
  }

  function close() {
    session++;
    entries = token = null;
    results = [];
    index = -1;
    visible = loading = false;
    status = '';
    if (chatView.snapshot().menu) chatView.update({ menu: null });
    // 工具栏插入的临时 @ 在取消时撤回；手动输入的文字原样保留。
    if (inserted && prompt.value === inserted.value) {
      prompt.value = inserted.original;
      prompt.setSelectionRange(inserted.start, inserted.end);
      update();
    }
    inserted = null;
  }

  function position() {
    if (!visible) return;
    const area = form.getBoundingClientRect();
    const bounds = form.parentElement.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = Math.max(bounds.top, viewport?.offsetTop || 0);
    const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : innerHeight);
    const above = area.top - top - 16, below = bottom - area.bottom - 16;
    const down = above < 185 && below > above;
    sources.classList.toggle('open-down', down);
    sources.style.setProperty('--menu-room', Math.max(80, Math.floor(down ? below : above)) + 'px');
  }

  function render(scroll = false) {
    chatView.update({ menu: { results, index, query: token?.query, mention: Boolean(token), loading, status,
      position, choose, select, scroll } });
  }

  function select(i, scroll = false) {
    if (!results.length || loading) return;
    index = (i + results.length) % results.length;
    render(scroll);
  }

  async function choose(i) {
    const item = results[i];
    if (!item || busy() || loading) return;
    const current = session;
    if (item.entry) {
      loading = true;
      status = t('正在读取「{0}」…', item.label);
      render();
      try {
        await attach(item.entry);
      } catch (error) {
        if (current !== session) return;
        loading = false;
        status = error.message || t('无法打开所选条目，请重试。');
        render();
        return;
      }
      if (current !== session) return;
    }
    if (token) {
      const { text, caret } = replaceMention(prompt.value, token);
      prompt.value = text;
      prompt.setSelectionRange(caret, caret);
    }
    close();
    update();
    item.run();
  }

  function show(next) {
    if (busy() || loading || composing) return;
    if (next && token && token.start === next.start && token.end === next.end && token.query === next.query) return;
    if (Boolean(next) !== Boolean(token)) entries = null;
    token = next;
    entries ??= candidates();
    // 未输入搜索词时留出资源位置，长流程不能把整个菜单挤满。
    const query = next?.query || '';
    if (query) results = matchMentions(entries, query, 24);
    else {
      let steps = 0, shown = 0;
      results = entries.filter((item) => item.entry ? ++shown <= 6 : !item.step || ++steps <= (next ? 4 : 50));
    }
    const grouped = new Map();
    for (const item of results) {
      if (!grouped.has(item.section)) grouped.set(item.section, []);
      grouped.get(item.section).push(item);
    }
    results = [...grouped.values()].flat();
    index = results.length ? 0 : -1;
    status = results.length ? '' : t('没有匹配的专家或资源');
    visible = true;
    render();
  }

  const atCaret = () => mentionAt(prompt.value, prompt.selectionStart, prompt.selectionEnd);
  function input() {
    if (composing || loading) return;
    const next = atCaret();
    if (next) show(next);
    else if (visible) close();
  }
  function toggle() {
    if (visible) return close();
    prompt.focus({ preventScroll: true });
    show(atCaret());
  }
  function insertMention() {
    prompt.focus({ preventScroll: true });
    if (token) return close();
    if (visible) close();
    if (!atCaret()) {
      const offset = prompt.selectionStart;
      const prefix = prompt.value.slice(0, offset);
      const insert = mentionAt(prefix + '@', offset + 1) ? '@' : ' @';
      if (prompt.value.length + insert.length > prompt.maxLength) return;
      const original = prompt.value, end = prompt.selectionEnd;
      prompt.setRangeText(insert, offset, offset, 'end');
      inserted = { original, value: prompt.value, start: offset, end };
      update();
    }
    input();
  }
  prompt.addEventListener('compositionstart', () => { composing = true; });
  prompt.addEventListener('compositionend', () => { composing = false; input(); });
  prompt.addEventListener('click', input);
  prompt.addEventListener('keyup', (event) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) input();
  });
  function keydown(event) {
    if (composing || event.isComposing || event.keyCode === 229) return true;
    if (!visible || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (event.key === 'Escape') close();
    else if (event.shiftKey) return false;
    else if (event.key === 'ArrowDown') select(index + 1, true);
    else if (event.key === 'ArrowUp') select(index - 1, true);
    else if (event.key === 'Enter' || event.key === 'Tab') {
      if (results.length && !event.repeat) choose(index);
      else if (!results.length) {
        close();
        if (event.key === 'Tab') return false;
      }
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  function dismiss(event) {
    if (!visible || [sources, prompt, mention, add].some((node) => node.contains(event.target))) return;
    close();
  }
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  new ResizeObserver(position).observe(form);
  return { close, toggle, insertMention, input, keydown, loading: () => loading, visible: () => visible };
}
