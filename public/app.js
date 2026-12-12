import { createExplorer, createQuickOpen } from './explorer.js';
import { createSceneBrowser, sceneIndex } from './scenes.js';
import { createDesigner } from './designer.js';
import { createStudio } from './studio.js';
import { newAction, newProgram, newCommand, newPage } from './studio-model.js';
import { icon, loadIconAssets } from './icons.js';
import { field, kinds, string, resourceInfo } from './model.js';
import { cloudKey, createSyncLoop, markVersions, mergeCatalog } from './sync.js';
import { createActionAgent } from './agent.js';
import { createAlinkoLink } from './alinko.js';
import { locale, localizedCatalog, preferredLanguage, setLocale, staticLabels, t } from './i18n.js';
import { languagePicker } from './language.js';

const translatePage = staticLabels(document);
await setLocale(preferredLanguage()).catch(() => false);
translatePage();
document.dispatchEvent(new Event('languagechange'));

const element = (id) => document.getElementById(id);
const loginForm = element('login-form');
const publishForm = element('publish-form');
const dialog = element('publish-dialog');
const state = {
  user: null, offline: false, items: [], selected: null, draft: null, syncedAt: null,
  session: '', version: '', scenesVersion: '', sceneRequest: null, reconnect: false,
  documents: new Map(), active: null, sceneTab: false, sceneData: {},
  history: [], cache: new Map(), readVersion: 0, moduleCatalog: {}, viewerStage: 2, pending: null,
};
let syncError = '';
const designer = createDesigner(element('viewer'), {
  items: () => state.items, open: (key) => openItem(key, { linked: true }), stage: () => state.viewerStage,
});
const workspace = element('workspace');
const view = new URLSearchParams(location.search).get('view');
const viewTypes = { designer: 1, subprogram: 2, pages: 11, commands: 3 };
const entryType = Object.hasOwn(viewTypes, view) ? viewTypes[view] : null;
const preferredType = view === 'scenes' ? 'scenes' : entryType;
const visible = () => !document.hidden && navigator.onLine !== false;
const blocked = () => Boolean(document.querySelector('dialog[open], #prepare[aria-busy=true], #logout[aria-busy=true]'));
const sync = createSyncLoop({ check: refreshCatalog, visible, blocked });
let { items: samples, scenes: sampleScenes } = createSamples();
const sceneData = () => state.user ? state.sceneData : sampleScenes;
const resources = () => state.user ? state.items : samples;
function directory() {
  return resources().map((item) => {
    const entry = state.documents.get(item.sample ? item.key : cloudKey(item));
    if (entry?.sample && !entry.dirty && !entry.stored) return item;
    return entry?.info ? { ...item, ...entry.info, title: entry.title } : item;
  });
}
const signIn = element('signin');
let actionAgent;
function useAccountModel(config) {
  actionAgent?.setAccount(config?.configured && state.session && state.user && !state.offline ? {
    provider: 'pingstream', baseURL: 'https://api.pingstream.online', model: config.model, sessionTag: state.session,
  } : null);
}
const alinko = createAlinkoLink({ api, onUpdate: useAccountModel });
const drawer = matchMedia('(max-width: 879px)');
const studio = createStudio(element('studio'), {
  selectionChanged: () => actionAgent?.refresh(),
  items: resources,
  catalog: () => state.moduleCatalog,
  prefix: () => 'quicker.studio.v1:' + JSON.stringify(state.user?.username ?? null) + ':',
  activate(session) {
    hideScenes();
    pauseStudio();
    state.readVersion++;
    if (session.preview) {
      for (const [key, previous] of state.documents) {
        if (previous.preview && !previous.dirty && key !== session.key) state.documents.delete(key);
      }
    }
    state.active = session;
    state.documents.set(session.key, session);
    element('detail').hidden = true;
    closeDrawer();
    window.scrollTo(0, 0);
  },
  changed(info) {
    const session = state.active;
    const outlineChanged = (session.cloud || session.sample) && JSON.stringify(session.outline) !== JSON.stringify(info.outline);
    const infoChanged = info.info && (session.title !== info.title || JSON.stringify(session.info) !== JSON.stringify(info.info));
    const changed = session.title !== info.title || session.icon !== info.icon || session.dirty !== info.dirty
      || session.stored !== info.stored;
    Object.assign(session, info);
    if (info.dirty || info.stored) session.preview = false;
    changeMode();
    if (changed) renderDocuments();
    if (outlineChanged || infoChanged) explorer.render();
  },
  removed(storageKey) {
    for (const session of state.documents.values()) {
      if (session.storageKey !== storageKey) continue;
      session.storageValue = null;
      session.stored = false;
      if (session.position) session.position.saved = null;
      session.dirty = true;
    }
    renderDocuments();
  },
  hasChanges,
  draftsChanged: updateDraftCount,
  openFile,
  closeDrawer,
  openToolbox: () => selectSidebar(true),
  openRelated(key) {
    pinDocument(state.active);
    openItem(key, { linked: true, edit: true, pin: true });
  },
});

const galleryHost = element('scene-browser');
const gallery = createSceneBrowser(galleryHost, {
  open(row) {
    explorer.choosePlacement(row);
    openItem(row.item.key, { pin: true, edit: true });
  },
  filters() {
    selectSidebar(false);
    explorer.showActions();
    explorer.focusSearch();
  },
  reset() { explorer.resetFilters(); },
});

function hideScenes() {
  gallery.hide();
  element('browse-scenes').setAttribute('aria-pressed', 'false');
}

function showScenes() {
  if (state.active) {
    pinDocument(state.active);
    pauseStudio();
  }
  state.readVersion++;
  state.pending = state.selected = null;
  state.history = [];
  designer.clear();
  showNotice('notice', '');
  element('detail').hidden = true;
  galleryHost.hidden = false;
  state.sceneTab = true;
  element('browse-scenes').setAttribute('aria-pressed', 'true');
  closeDrawer();
  changeMode();
  renderDocuments();
  explorer.showActions();
}

function sceneTab() {
  const row = document.createElement('li');
  row.classList.toggle('active', !galleryHost.hidden);
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'document-tab';
  tab.setAttribute('aria-pressed', String(!galleryHost.hidden));
  tab.append(icon('fa:Solid_ThLarge', '', 'ui-icon'), t('场景浏览'));
  tab.onclick = showScenes;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close-document';
  close.setAttribute('aria-label', t('关闭场景浏览'));
  close.append(icon('fa:Solid_Times', '', 'ui-icon'));
  close.onclick = () => {
    state.sceneTab = false;
    if (!galleryHost.hidden) {
      const last = [...state.documents.values()].at(-1);
      if (last) showDocument(last);
      else renderDetails();
    }
    renderDocuments();
  };
  row.append(tab, close);
  return row;
}
element('browse-scenes').onclick = showScenes;

function loadScenes() {
  if (!state.user || !state.syncedAt || state.offline) return;
  const version = state.scenesVersion;
  if (state.sceneRequest?.version === version) return;
  const request = { version };
  state.sceneRequest = request;
  // 保留已有筛选和滚动位置，成功后再一起替换场景和分组。
  if (!state.sceneData.scenes) {
    state.sceneData = { status: 'loading' };
    explorer.render();
  }
  serialize(async () => {
    if (state.sceneRequest !== request) return;
    let result;
    try {
      result = await api('/api/scenes?version=' + encodeURIComponent(version));
    } catch {
      result = { ...state.sceneData, status: 'error' };
    }
    if (state.sceneRequest !== request) return;
    state.sceneRequest = null;
    state.sceneData = result;
    explorer.render();
  });
}

const explorer = createExplorer(element('resource-tree'), {
  scenes: sceneData,
  retryScenes: loadScenes,
  showScenes: gallery.render,
  items: directory,
  selected: () => state.selected ?? state.active?.item,
  open: (key) => openItem(key),
  pin: (key) => openItem(key, { pin: true, edit: true }),
  children: (item) => state.documents.get(item.sample ? item.key : cloudKey(item))?.outline ?? state.cache.get(item.key)?.outline ?? [],
  openChild: (key, path) => openItem(key, { pin: true, edit: true, path }),
});

function makeResizable(id, panel, variable, min, max, direction = 1) {
  const handle = element(id);
  const setWidth = (value) => {
    const width = Math.max(min, Math.min(max, Math.round(value)));
    workspace.style.setProperty(variable, width + 'px');
    handle.setAttribute('aria-valuenow', String(width));
  };
  const save = () => {
    try { localStorage.setItem('quicker.layout.' + id, handle.getAttribute('aria-valuenow')); } catch { /* 仅当前页面生效 */ }
  };
  handle.setAttribute('aria-valuemin', min);
  handle.setAttribute('aria-valuemax', max);
  try {
    const previous = Number(localStorage.getItem('quicker.layout.' + id));
    if (previous) setWidth(previous);
  } catch { /* 沿用默认宽度 */ }
  handle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = event.clientX;
    const width = panel.getBoundingClientRect().width;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = (next) => setWidth(width + direction * (next.clientX - start));
    handle.onlostpointercapture = () => {
      handle.onpointermove = null;
      save();
    };
  };
  handle.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 12 : -12;
    setWidth(panel.getBoundingClientRect().width + delta * direction);
    save();
  };
  handle.ondblclick = () => {
    workspace.style.removeProperty(variable);
    handle.removeAttribute('aria-valuenow');
    try { localStorage.removeItem('quicker.layout.' + id); } catch { /* 已恢复本页默认宽度 */ }
  };
}
makeResizable('catalog-resizer', element('catalog'), '--catalog-width', 220, 345);
makeResizable('var-resizer', document.querySelector('.st-inspector'), '--var-width', 180, 480, -1);

function toggleCatalog(open) {
  workspace.classList.toggle('catalog-open', open);
  const toggle = element('catalog-toggle');
  toggle.setAttribute('aria-expanded', String(open));
  toggle.title = open ? t('收起侧栏') : t('展开侧栏');
  toggle.setAttribute('aria-label', toggle.title);
  element('editor-stack').inert = open && drawer.matches;
}

function closeDrawer() {
  if (drawer.matches) toggleCatalog(false);
}

function selectSidebar(tools, reveal = true) {
  const showTools = tools && Boolean(state.active);
  element('tools-tab').setAttribute('aria-pressed', String(showTools));
  element('resources-tab').setAttribute('aria-pressed', String(!showTools));
  element('tool-pane').hidden = !showTools;
  element('resource-pane').hidden = showTools;
  if (reveal) toggleCatalog(true);
}

element('resources-tab').onclick = () => selectSidebar(false);
element('tools-tab').onclick = () => selectSidebar(true);
element('catalog-toggle').onclick = () => toggleCatalog(!workspace.classList.contains('catalog-open'));
element('catalog-shade').onclick = closeDrawer;
drawer.addEventListener('change', () => toggleCatalog(!drawer.matches));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closeDrawer();
});

function hasChanges() {
  return [...state.documents.values()].some((session) => session.dirty);
}

function pauseStudio() {
  if (!state.active) return;
  const session = state.active;
  Object.assign(session, studio.suspend());
  state.active = null;
}

function changeMode() {
  actionAgent?.refresh();
  element('tools-tab').disabled = !state.active;
  if (!state.active) selectSidebar(false, false);
  const result = state.cache.get(state.selected?.key);
  element('view-item').hidden = !state.active?.cloud || !state.selected || state.offline || !result
    || state.active.key !== cloudKey(state.selected);
  element('edit-item').hidden = !result || result.truncated || Boolean(state.active);
}

element('open-latest').onclick = () => {
  const session = state.active;
  if (!session?.latest) return;
  pinDocument(session);
  openItem(session.latest.key, { pin: true, edit: true });
};

function showDocument(session) {
  if (state.active === session) {
    closeDrawer();
    studio.focusFlow();
    return;
  }
  const origin = session.cloud && state.items.find((item) => cloudKey(item) === session.key);
  if (origin) {
    openItem(origin.key, { edit: true });
    return;
  }
  studio.open(session);
  state.selected = null;
  state.pending = null;
  state.history = [];
  changeMode();
  designer.clear();
  showNotice('notice', '');
  renderList();
}

function openFile(content, item, storageKey, storageValue) {
  const existing = storageKey && [...state.documents.values()].find((entry) => entry.storageKey === storageKey);
  showDocument(existing || { key: crypto.randomUUID(), content, item, storageKey, storageValue });
  selectSidebar(state.active?.type !== 3, false);
}

function openEditor() {
  if (state.active || !state.selected) return;
  const item = state.selected;
  const result = state.cache.get(item.key);
  if (!result || result.truncated) return;
  const key = cloudKey(item);
  try {
    const pending = state.pending?.key === item.key ? state.pending : null;
    const session = state.documents.get(key) ?? { key, cloud: true, item, content: result.content, preview: !pending?.pin };
    if (pending?.pin) session.preview = false;
    studio.open(session);
    if (pending?.path) studio.goScope(pending.path);
    state.pending = null;
    renderDocuments();
  } catch (error) {
    showNotice('notice', error.message, true);
  }
}

element('edit-item').onclick = openEditor;
element('view-item').onclick = showCloudDetail;
function showCloudDetail() {
  closeDrawer();
  pauseStudio();
  element('detail').hidden = false;
  changeMode();
  renderDocuments();
  window.scrollTo(0, 0);
}

function closeDocument(session) {
  if (session.dirty && !window.confirm(t('放弃对「{0}」的修改并关闭吗？', session.title))) return;
  const active = state.active === session;
  const order = [...state.documents.values()];
  const index = order.indexOf(session);
  if (active) pauseStudio();
  state.documents.delete(session.key);
  if (session.info) explorer.render();
  if (active) {
    const adjacent = order[index + 1] ?? order[index - 1];
    if (adjacent) showDocument(adjacent);
    else if (state.sceneTab) showScenes();
    else if (state.selected) showCloudDetail();
    else renderDetails();
  }
  renderDocuments();
}

function pinDocument(session) {
  if (!session?.preview) return;
  session.preview = false;
  renderDocuments();
}

function documentName(session) {
  if (session.sample && !session.dirty && !session.stored) {
    return samples.find((item) => item.key === session.key)?.title ?? session.title;
  }
  return session.title;
}

function renderDocuments() {
  const tabs = element('documents');
  const fragment = document.createDocumentFragment();
  if (state.sceneTab) fragment.append(sceneTab());
  for (const session of state.documents.values()) {
    const row = document.createElement('li');
    row.classList.toggle('preview', Boolean(session.preview));
    row.classList.toggle('active', state.active === session);
    row.classList.toggle('dirty', Boolean(session.dirty));
    const button = document.createElement('button');
    button.className = 'document-tab';
    button.type = 'button';
    button.setAttribute('aria-pressed', String(session === state.active));
    const name = document.createElement('span');
    name.className = 'document-title';
    name.textContent = documentName(session);
    const suffix = session.dirty ? t('未保存') : session.preview ? t('预览，双击固定') : session.stored ? t('本机草稿') : '';
    const status = session.latest ? t('有新版') : session.removed ? t('云端已删除') : '';
    button.title = [documentName(session), kinds[session.type].name, suffix, status].filter(Boolean).join(' · ');
    button.append(icon(session.icon, kinds[session.type].icon), name);
    if (status) {
      const flag = document.createElement('span');
      flag.className = 'revision-flag';
      flag.textContent = status;
      button.append(flag);
    }
    button.onclick = (event) => {
      if (event.detail === 2) pinDocument(session);
      showDocument(session);
    };
    button.ondblclick = () => pinDocument(session);
    button.onauxclick = (event) => { if (event.button === 1) closeDocument(session); };
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'close-document';
    close.setAttribute('aria-label', t(session.dirty ? '关闭 {0}（未保存）' : '关闭 {0}', documentName(session)));
    close.append(icon('fa:Solid_Times', '', 'ui-icon'));
    close.onclick = () => closeDocument(session);
    row.append(button, close);
    fragment.append(row);
  }
  tabs.replaceChildren(fragment);
  const latest = state.active?.latest;
  element('open-latest').hidden = !latest || state.offline;
  element('open-latest').title = latest ? t('另开云端 r{0}，保留当前版本和修改', latest.revision) : '';
  document.querySelector('.st-actions').hidden = !state.active;
  revealActiveTab();
}

function revealActiveTab() {
  const tabs = element('documents');
  const active = tabs.querySelector('.active');
  if (active && active.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = active.offsetLeft;
  if (active && active.offsetLeft + active.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
    tabs.scrollLeft = active.offsetLeft + active.offsetWidth - tabs.clientWidth;
  }
}
new ResizeObserver(revealActiveTab).observe(element('documents'));

element('documents').onwheel = (event) => {
  const tabs = event.currentTarget;
  if (!event.deltaY || tabs.scrollWidth <= tabs.clientWidth) return;
  event.preventDefault();
  tabs.scrollLeft += event.deltaY;
};
function updateDraftCount() {
  const count = element('draft-count');
  const total = studio.listDrafts().drafts.length;
  count.hidden = !total;
  count.textContent = String(total);
}

function searchEntries() {
  const documents = [...state.documents.values()].reverse();
  const rows = documents.map((session) => ({
    ...session.item, title: documentName(session), icon: session.icon, type: session.type,
    session, source: session.dirty ? t('未保存') : session.stored ? t('已打开 · 草稿') : t('已打开'),
  }));
  const draftKeys = new Set(documents.map((session) => session.storageKey));
  for (const { key, data } of studio.listDrafts().drafts) {
    if (draftKeys.has(key)) continue;
    rows.push({ ...data.item, title: string(data.title) || t('未命名'), type: data.type ?? data.item?.type,
      draftKey: key, source: t('本机草稿') });
  }
  for (const item of directory()) {
    if (state.documents.has(item.sample ? item.key : cloudKey(item))) continue;
    rows.push({ ...item, source: item.sample ? t('示例') : t('云端') });
  }
  const placements = sceneIndex(resources(), sceneData().scenes).byAction;
  for (const row of rows) {
    if (row.type !== 1) continue;
    const list = placements.get(row.key || row.session?.item?.key);
    if (list?.length) {
      row.locations = list.map((p) => [p.path, p.sourcePath, p.scene.exe].join(' ')).join(' ');
      row.group = list[0].path;
    }
  }
  return rows;
}

const quickOpen = createQuickOpen({
  entries: searchEntries,
  open(entry) {
    closeDrawer();
    try {
      if (entry.draftKey) return studio.openDraft(entry.draftKey);
      if (entry.session) {
        pinDocument(entry.session);
        showDocument(entry.session);
      } else openItem(entry.key, { pin: true, edit: true });
      const item = entry.session?.item ?? entry;
      if (item.key && resources().some((resource) => resource.key === item.key)) {
        selectSidebar(false, false);
        explorer.reveal(item);
      }
    } catch (error) {
      showNotice('notice', error.message, true);
    }
  },
});

window.addEventListener('storage', (event) => {
  if (!event.key || event.key.startsWith('quicker.studio.v1:')) {
    quickOpen.close();
    updateDraftCount();
  }
});

const newButton = element('new-document');
const newMenu = element('new-menu');
const newOptions = [...newMenu.querySelectorAll('[data-create]')];
function showCreateMenu(open, index = 0) {
  newMenu.hidden = !open;
  newButton.setAttribute('aria-expanded', String(open));
  if (open) {
    closeDrawer();
    newOptions.at(index)?.focus();
  }
}
newButton.onclick = () => showCreateMenu(newMenu.hidden);
for (const button of newOptions) {
  button.onclick = () => {
    showCreateMenu(false);
    newButton.focus();
    studio.newResource(Number(button.dataset.create));
  };
}
newButton.parentElement.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !newMenu.hidden) {
    showCreateMenu(false);
    newButton.focus();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const index = newOptions.indexOf(event.target);
    showCreateMenu(true, index < 0 ? (step === 1 ? 0 : -1) : (index + step) % newOptions.length);
  } else return;
  event.preventDefault();
  event.stopPropagation();
});
function closeCreateMenu(event) {
  if (!newMenu.hidden && !newButton.parentElement.contains(event.target)) showCreateMenu(false);
}
document.addEventListener('pointerdown', closeCreateMenu);
document.addEventListener('focusin', closeCreateMenu);

const upload = element('upload-json');
element('st-import').onclick = () => upload.click();
upload.onchange = async () => {
  const file = upload.files[0];
  if (!file) return;
  upload.value = '';
  const user = state.user;
  try {
    if (file.size > 8_000_000) throw new Error(t('文件超过 8 MB。'));
    const text = await file.text();
    if (state.user === user) openFile(text);
  } catch (reason) {
    closeDrawer();
    showNotice('notice', reason.message, true);
  }
};

function createSamples() {
  const entries = [];
  const sampleId = (index) => 'd01ff000-ad83-4cb5-9add-' + String(index).padStart(12, '0');
  function add(type, title, icon, body) {
    // 示例动作页的引用在刷新后仍可解析，且绝不与云端条目混合。
    const id = sampleId(entries.length + 1);
    if (Object.hasOwn(body, 'id')) body.id = id;
    if (Object.hasOwn(body, 'Id')) body.Id = id;
    entries.push({ id, key: type + ':' + id, type, title, icon, sample: true, updated: '',
      description: field(body.presentation, 'description') ?? '', content: JSON.stringify(body), ...resourceInfo(type, body) });
    return id;
  }
  const action = newAction(true);
  const sub = action.operationPayload.subPrograms[0];
  sub.id = sampleId(2);
  action.operationPayload.steps[1].ifSteps[0].inputParams.subProgram.value = sub.id;
  const clean = add(1, action.presentation.title, action.presentation.icon, action);
  add(2, sub.name, sub.icon, sub);
  function simple(title, glyph, type, data) {
    const icon = 'fa:Solid_' + glyph;
    return add(1, title, icon, { id: crypto.randomUUID(), presentation: { title, icon }, operationType: type,
      operationPayload: { payloadType: type, ...data } });
  }
  const search = simple(t('搜索网页'), 'Search:#4486dc', 'Basic.Open.Url', { url: 'https://www.bing.com/' });
  const folder = simple(t('打开文件夹'), 'FolderOpen:#e4a22b', 'Basic.Open.Folder', { path: 'Documents' });
  const mail = simple(t('邮件签名'), 'Envelope:#1aada0', 'Input.SendText', { content: t('祝好！'), method: 'paste' });
  const docs = simple(t('Quicker 文档'), 'BookOpen:#8563d6', 'Basic.Open.Url', { url: 'https://getquicker.net/KC/' });
  const note = simple(t('插入待办'), 'Tasks:#389266', 'Input.SendText', { content: '- [ ] ', method: 'paste' });
  const paste = simple(t('粘贴纯文本'), 'Paste:#467cce', 'Input.SendText', { content: t('示例文本'), method: 'paste' });
  const wait = simple(t('等待一秒'), 'Stopwatch:#d47655', 'Input.WaitTime', { delayMs: 1000 });
  function page(title, exe, ids, order) {
    const data = newPage();
    data.ExeFile = exe;
    data.ListOrder = order;
    data.ActionRecords.splice(0, ids.length, ...ids);
    add(11, title, kinds[11].icon, data);
  }
  page(t('常用工具'), 'common', [clean, search, folder, docs, paste, note, mail, wait], 1);
  page(t('文本处理'), 'common', [clean, paste, null, mail, note], 2);
  page(t('网页浏览'), 'chrome.exe', [search, docs, null, folder, clean], 1);
  page('_global', '_global', [folder, search, note, wait], 0);
  const command = newCommand();
  command.CmdText = '/sign';
  command.Title = t('插入邮件落款');
  command.Group = t('常用短语');
  command.Operation.OperationPayload.Content = t('感谢你的来信。\n祝好！');
  add(3, command.CmdText, kinds[3].icon, command);
  add(3, '/clean', kinds[3].icon, { Id: crypto.randomUUID(), CmdText: '/clean', Title: t('清理所选文字'), Group: t('文本工具'),
    Operation: { OperationType: 'Quicker.RunAction', OperationPayload: { PayloadType: 'Quicker.RunAction', ActionId: clean } } });
  const scenes = [
    { exe: '_global', name: t('全局'), managed: true,
      groups: [{ id: 'files', name: t('常用工具'), markerColor: '#c89a44' }],
      entries: [{ actionId: folder, groupId: 'files', isPinned: true }, { actionId: search, groupId: 'files' }] },
    { exe: 'common', name: t('公共'), managed: true,
      groups: [{ id: 'text', name: t('文本处理'), markerColor: '#5593ed' },
        { id: 'work', name: t('日常办公'), markerColor: '#37a792' }],
      entries: [{ actionId: clean, groupId: 'text', isPinned: true }, { actionId: paste, groupId: 'text' },
        { actionId: mail, groupId: 'work' }, { actionId: note, groupId: 'work' }, { actionId: docs }] },
    { exe: 'chrome.exe', name: 'Chrome', managed: true,
      groups: [{ id: 'links', name: t('网页浏览'), markerColor: '#9374da' }],
      entries: [{ actionId: docs, groupId: 'links', isPinned: true }, { actionId: search, groupId: 'links' }] },
  ];
  return { items: entries, scenes: { scenes, skipped: 0 } };
}

function sampleSession({ content, ...item }) {
  return { ...item, item, content };
}

function examples(type = 1) {
  if (view === 'scenes') return showScenes();
  openItem(samples.find((item) => item.type === type).key);
  selectSidebar(false, false);
}

element('show-login').onclick = () => {
  showNotice('login-notice', '');
  signIn.showModal();
};
element('close-login').onclick = () => signIn.close();
signIn.addEventListener('close', () => {
  loginForm.elements.username.value = '';
  loginForm.elements.password.value = '';
  loginForm.elements.token.value = '';
});

let queued = Promise.resolve();

function serialize(task) {
  const result = queued.then(task);
  queued = result.catch(() => {});
  return result;
}

function showNotice(id, message, error = false) {
  const notice = element(id);
  const label = id === 'notice' ? element('notice-message') : notice;
  label.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', error);
}
element('close-notice').onclick = () => showNotice('notice', '');

async function api(path, body) {
  if (state.offline) throw new Error(t('登录已过期。请保存草稿后重新登录。'));
  const session = state.session;
  const headers = session ? { 'X-Quicker-Session': session } : {};
  let result;
  try {
    result = await fetch(path, body === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error(t('无法连接发布台，请检查服务是否正在运行。'));
  }
  const data = await result.json().catch(() => null);
  if (data?.error) {
    const http = /^Quicker 服务返回异常（HTTP (\d{3})）。$/.exec(data.error);
    data.error = http ? t('Quicker 服务返回异常（HTTP {0}）。', http[1]) : t(data.error);
  }
  if (session !== state.session) throw new Error(t('登录会话已切换。'));
  if (result.status === 401 && path !== '/api/login') {
    if (dialog.open) dialog.close();
    if (state.user && (state.documents.size || document.querySelector('dialog[open]'))) {
      actionAgent?.reset();
      alinko.reset();
      element('alinko-account').hidden = true;
      // 保持原账号的本机草稿归属，直到用户保存或明确放弃修改。
      sync.stop();
      state.offline = true;
      state.session = '';
      state.pending = state.draft = null;
      clearCloud();
      element('account-name').textContent = t('离线编辑');
      element('logout').querySelector('[data-button-label]').textContent = t('重新登录');
      element('sync-status').textContent = t('登录已过期');
      element('refresh').hidden = true;
      const message = t('登录已过期或账号已切换。当前文档仍在本页，请先保存草稿或导出，再点「重新登录」。');
      showNotice('notice', message, true);
      throw new Error(message);
    }
    setUser(null);
  }
  if (data?.clearCatalog && state.user) {
    clearCloud();
    if (result.status === 403) sync.stop();
    syncStatus(data.error || t('同步已停止'));
  }
  if (data?.refresh && result.status === 409) sync.wake();
  if (!result.ok) throw new Error(data?.error || (result.status === 429 ? t('请求过于频繁，请稍后重试。') : t('请求失败。')));
  if (!data) throw new Error(t('无法读取服务器返回的数据。'));
  if (path === '/api/login' || path === '/api/session') {
    data.session = result.headers.get('X-Quicker-Session') || '';
  }
  return data;
}

async function run(button, label, task, noticeId = 'notice') {
  const labelNode = button?.querySelector('[data-button-label]') ?? (button?.children.length === 0 ? button : null);
  const oldLabel = labelNode?.textContent;
  const logout = element('logout');
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (labelNode) labelNode.textContent = label;
    logout.disabled = true;
  }
  showNotice(noticeId, '');
  try {
    await task();
  } catch (error) {
    showNotice(noticeId === 'publish-notice' && !dialog.open ? 'notice' : noticeId, error.message, true);
  } finally {
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (labelNode) labelNode.textContent = oldLabel;
      logout.disabled = false;
    }
  }
}

function setUser(user, session = '') {
  alinko.reset();
  element('alinko-account').hidden = !user;
  if (state.user || user) actionAgent?.reset();
  sync.stop();
  state.session = session;
  state.version = state.scenesVersion = '';
  state.sceneRequest = null;
  state.reconnect = false;
  const wasSignedIn = Boolean(state.user);
  quickOpen.close();
  showCreateMenu(false);
  studio.clearClipboard();
  hideScenes();
  gallery.clear();
  state.sceneTab = false;
  state.sceneData = {};
  state.user = user;
  state.offline = false;
  element('logout').querySelector('[data-button-label]').textContent = t('退出');
  explorer.reset();
  selectSidebar(false, false);
  element('account').hidden = !user;
  element('workspace-title').textContent = user ? t('云端目录') : t('示例目录');
  element('cloud-catalog').setAttribute('aria-label', user ? t('云端条目') : t('示例条目'));
  element('sync-status').hidden = element('refresh').hidden = !user;
  element('show-login').hidden = Boolean(user);
  updateDraftCount();
  workspace.hidden = false;
  for (const id of ['catalog-toggle', 'new-document', 'quick-query']) element(id).disabled = false;
  element('account-initial').textContent = Array.from(user?.name?.trim() ?? '')[0]?.toUpperCase() ?? 'Q';
  element('account-name').textContent = user?.name ?? '';
  element('account-name').title = user?.username ?? '';
  if (user) {
    signIn.close();
    closeDrawer();
    if (!wasSignedIn) {
      pauseStudio();
      for (const [key, session] of state.documents) {
        if (session.sample && !session.dirty && !session.stored) state.documents.delete(key);
        else {
          session.storageKey = null;
          session.storageValue = null;
          session.stored = false;
        }
      }
    }
  } else {
    pauseStudio();
    state.documents.clear();
    element('studio-dialog').close();
    element('studio-dialog').replaceChildren();
    state.draft = null;
    clearCloud();
    if (wasSignedIn) examples();
  }
}

function syncStatus(error = '', busy = false) {
  const label = element('sync-status');
  const offline = navigator.onLine === false;
  syncError = error;
  const date = state.syncedAt && new Date(state.syncedAt);
  const options = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const formatted = date ? date.toLocaleString(locale(), { month: '2-digit', day: '2-digit', ...options }) : '';
  const time = date ? date.toLocaleTimeString(locale(), options) : '';
  const last = formatted ? t('上次成功 {0}', formatted) : t('尚未同步');
  label.textContent = offline ? t('网络离线') : error ? t('同步失败') : !formatted ? (busy ? t('正在同步…') : t('等待同步'))
    : t('已同步 {0}', time);
  label.title = [offline ? t('网络恢复后自动检查') : error || t('页面可见时每分钟检查更新'), last].join(' · ');
  label.classList.toggle('sync-error', !offline && Boolean(error));
  label.classList.toggle('sync-paused', offline);
  label.classList.toggle('is-synced', !error && !offline && Boolean(formatted));
  const button = element('refresh');
  button.disabled = busy;
  button.setAttribute('aria-busy', String(busy));
  button.title = busy ? t('正在检查更新…') : t('立即检查云端更新 · {0}', last);
}

function clearCloud() {
  state.version = state.scenesVersion = '';
  state.sceneData = {};
  state.items = [];
  state.history = [];
  state.selected = state.pending = state.sceneRequest = state.syncedAt = null;
  state.cache.clear();
  state.readVersion++;
  for (const doc of state.documents.values()) {
    doc.latest = null;
    doc.removed = false;
  }
  quickOpen.close();
  element('download').removeAttribute('href');
  element('prepare').disabled = true;
  designer.clear();
  if (!state.active && galleryHost.hidden) renderDetails();
  else changeMode();
  renderList();
  syncStatus();
}

function setCatalog(result, initialType = null, retryScenes = false) {
  const next = mergeCatalog(state, result);
  const itemsChanged = next.items !== state.items;
  const first = !state.syncedAt && Boolean(next.syncedAt);
  const scenesChanged = first || next.scenesVersion !== state.scenesVersion;
  state.version = next.version;
  state.scenesVersion = next.scenesVersion;
  state.syncedAt = next.syncedAt;
  state.items = next.items;
  syncStatus();

  if (itemsChanged) {
    const byKey = new Map(state.items.map((item) => [item.key, item]));
    for (const key of next.changed) state.cache.delete(key);
    state.history = state.history.filter((key) => byKey.has(key));
    // 不挂起编辑器。尚未应用的弹窗、撤销历史、选区和草稿都属于原来的版本。
    const tabsChanged = markVersions(state.documents.values(), state.active, next.changed, byKey);
    if (state.selected && !next.changed.has(state.selected.key)) {
      state.selected = byKey.get(state.selected.key);
    } else if (state.selected) {
      const latest = byKey.get(state.selected.key);
      const opening = Boolean(state.pending);
      state.readVersion++;
      state.selected = state.active ? null : latest ?? null;
      if (!state.selected) state.pending = null;
      if (state.active) {
        designer.clear();
        changeMode();
      } else {
        renderDetails();
        if (latest) readSelected(false, !opening);
        else setViewerStatus(t('云端条目已删除。'), false);
      }
    }
    if (tabsChanged) renderDocuments();
    // 场景索引也依赖动作集合，新增或删除动作时要重建引用关系。
    state.sceneData = { ...state.sceneData };
    explorer.render();
  }
  if (first && !state.active && !state.selected && galleryHost.hidden && !document.querySelector('dialog[open]')) {
    if (initialType === 'scenes') showScenes();
    else {
      const item = state.items.find((item) => item.type === (initialType || 1)) ?? (!initialType && state.items[0]);
      if (item) openItem(item.key, { edit: Boolean(initialType), pin: Boolean(initialType) });
      else if (initialType) {
        explorer.selectType(initialType);
        element('detail-title').textContent = t('暂无条目 · {0}', kinds[initialType].name);
        element('detail-description').textContent = t('可以从其他分类打开条目，或点击「新建」。');
      }
    }
  }
  if (scenesChanged || (retryScenes && (state.sceneData.skipped || state.sceneData.status === 'error'))) loadScenes();
}

function renderList() {
  renderDocuments();
  explorer.render();
}

function setViewerStatus(message, retry) {
  element('viewer-status').textContent = message;
  element('viewer-status').hidden = !message;
  element('retry-view').hidden = !retry;
}

function renderDetails() {
  hideScenes();
  pauseStudio();
  element('detail').hidden = false;
  changeMode();
  const item = state.selected;
  element('workspace').classList.toggle('showing-item', Boolean(item));
  element('detail-title').textContent = item?.title ?? t('选择一个条目');
  element('detail-description').textContent = item ? item.description : t('从左侧目录选择条目，或在顶部搜索资源和草稿。');
  element('detail-type').textContent = item ? kinds[item.type].name : '';
  element('detail-meta').textContent = item ? 'r' + item.revision : '';
  element('detail-meta').title = item ? t('同步版本 r{0} · {1}', item.revision, item.id) : '';
  for (const id of ['detail-icon', 'detail-type', 'detail-meta', 'detail-buttons']) element(id).hidden = !item;
  element('detail-icon').replaceChildren(...(item ? [icon(item.icon, kinds[item.type].icon, 'large')] : []));
  element('back').hidden = !state.history.length;
  element('prepare').disabled = true;
  element('prepare').hidden = item?.type !== 1;
  element('download').hidden = !item;
  if (item) element('download').href = '/api/item?' + new URLSearchParams({
    key: item.key, etag: item.etag ?? '', session: state.session, download: '1',
  });
  else element('download').removeAttribute('href');
  element('release-result').hidden = true;
  element('release-link').removeAttribute('href');
  setViewerStatus('', false);
  designer.clear();
}

function applyBody(item, result, edit, keepDetails) {
  const presentation = designer.set(item, result, state.moduleCatalog);
  result.outline = designer.outline();
  explorer.render();
  const title = string(field(presentation, 'title') ?? field(presentation, 'name'));
  const description = string(field(presentation, 'description'));
  const spec = string(field(presentation, 'icon'));
  if (title) element('detail-title').textContent = title;
  if (description) element('detail-description').textContent = description;
  if (spec) element('detail-icon').replaceChildren(icon(spec, kinds[item.type].icon, 'large'));
  element('prepare').disabled = false;
  element('download').hidden = false;
  setViewerStatus('', false);
  changeMode();
  const autoEdit = state.viewerStage >= 2 && (Object.hasOwn(kinds, item.type) || state.documents.has(cloudKey(item)));
  if (!keepDetails && !result.truncated && (edit || autoEdit)) openEditor();
  if (!state.active) state.pending = null;
}

function readSelected(edit = false, keepDetails = false) {
  const item = state.selected;
  if (!item) return;
  const version = ++state.readVersion;
  const cached = state.cache.get(item.key);
  if (cached) {
    applyBody(item, cached, edit, keepDetails);
    return;
  }
  setViewerStatus(t('正在读取云端正文…'), false);
  element('download').hidden = true;
  serialize(async () => {
    if (version !== state.readVersion) return;
    try {
      const result = await api('/api/item?' + new URLSearchParams({
        key: item.key, etag: item.etag ?? '', view: 'designer',
      }));
      if (version !== state.readVersion) return;
      if (state.cache.size === 5) state.cache.delete(state.cache.keys().next().value);
      state.cache.set(item.key, result);
      applyBody(item, result, edit, keepDetails);
    } catch (error) {
      if (version === state.readVersion) {
        element('download').hidden = false;
        setViewerStatus(error.message, true);
      }
    }
  });
}

function openItem(key, { linked = false, edit = false, pin = false, path } = {}) {
  if (!state.user) {
    const item = samples.find((entry) => entry.key === key);
    if (!item) return;
    const session = state.documents.get(key) ?? sampleSession(item);
    showDocument(session);
    if (path) studio.goScope(path);
    return;
  }
  const item = state.items.find((entry) => entry.key === key);
  if (!item) return;
  closeDrawer();
  state.pending = { key, pin, path };
  if (state.selected === item) {
    if (pin) pinDocument(state.active);
    if (path && state.active) studio.goScope(path);
    if ((edit || state.viewerStage >= 2) && !state.active) {
      if (state.cache.has(item.key)) openEditor();
      else readSelected(edit);
    }
    return;
  }
  if (linked && state.selected) state.history.push(state.selected.key);
  state.selected = item;
  showNotice('notice', '');
  renderDetails();
  renderList();
  readSelected(edit);
  window.scrollTo(0, 0);
}

for (const button of document.querySelectorAll('[data-method]')) {
  button.addEventListener('click', () => {
    for (const choice of document.querySelectorAll('[data-method]')) {
      const selected = choice === button;
      choice.setAttribute('aria-pressed', String(selected));
      const fields = element(choice.dataset.method + '-fields');
      fields.hidden = !selected;
      for (const input of fields.querySelectorAll('input')) {
        input.disabled = !selected;
        if (!selected && input.type === 'password') input.value = '';
      }
    }
  });
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const credentials = Object.fromEntries(new FormData(loginForm));
  credentials.remember = loginForm.elements.remember.checked;
  loginForm.elements.password.value = '';
  loginForm.elements.token.value = '';
  run(event.submitter, t('正在登录…'), async () => {
    const result = await api('/api/login', credentials);
    setUser(result.user, result.session);
    useAccountModel(result.agent);
    clearCloud();
    if (state.documents.size) showDocument([...state.documents.values()].at(-1));
    sync.start();
    if (view === 'alinko') alinko.show();
  }, 'login-notice');
});

element('logout').addEventListener('click', (event) => {
  if (hasChanges() && !window.confirm(t('退出将关闭所有未保存的修改。确认退出吗？'))) return;
  if (state.offline) {
    setUser(null);
    run(event.currentTarget, t('正在连接…'), async () => {
      const current = await api('/api/session');
      if (current.user) await restoreSession(current);
      else element('show-login').click();
    });
    return;
  }
  run(event.currentTarget, t('正在退出…'), async () => {
    await serialize(() => api('/api/logout', {}));
    setUser(null);
  });
});

async function restoreSession(result) {
  setUser(result.user, result.session);
  useAccountModel(result.agent);
  if (!result.user) return;
  try {
    if (result.syncedAt) setCatalog(await api('/api/catalog'), preferredType);
    else clearCloud();
  } finally {
    if (state.user === result.user && !state.offline) sync.start();
  }
}

function refreshCatalog(auto) {
  const user = state.user;
  return serialize(async () => {
    if (!user || user !== state.user || state.offline || (auto && (!visible() || blocked()))) return null;
    syncStatus('', true);
    try {
      const request = { version: state.version, auto };
      if (state.reconnect) request.reconnect = true;
      state.reconnect = false;
      const result = await api('/api/catalog/refresh', request);
      if (user !== state.user || state.offline) return null;
      setCatalog(result, preferredType, !auto);
      return true;
    } catch (error) {
      if (user !== state.user || state.offline) return null;
      syncStatus(error.message);
      if (!auto) showNotice('notice', error.message, true);
      return false;
    }
  });
}
element('refresh').addEventListener('click', () => {
  if (state.user && !state.offline) sync.refresh();
});
document.addEventListener('visibilitychange', sync.wake);
window.addEventListener('focus', sync.wake);
window.addEventListener('pageshow', sync.wake);
window.addEventListener('online', () => {
  if (!state.user || state.offline) return;
  state.reconnect = true;
  sync.online();
});
window.addEventListener('offline', () => {
  if (state.user && !state.offline) syncStatus();
  sync.wake();
});

element('retry-view').addEventListener('click', () => readSelected());
element('back').addEventListener('click', () => {
  const previous = state.history.pop();
  if (previous) openItem(previous);
});

function updateVisibility() {
  const isPublic = publishForm.elements.isPublic.checked;
  publishForm.elements.description.required = isPublic;
  element('publish-visibility').textContent = isPublic
    ? t('公开分享会进入 Quicker 动作库的审核流程。')
    : t('此分享不会列入公开动作库，请妥善保管分享链接。');
}

element('prepare').addEventListener('click', (event) => {
  const selected = state.selected;
  if (!selected) return;
  run(event.currentTarget, t('正在准备…'), async () => {
    const draft = await serialize(() => selected === state.selected
      ? api('/api/publish/prepare', { key: selected.key, etag: selected.etag }) : null);
    if (!draft || selected !== state.selected) return;
    state.draft = draft;
    publishForm.reset();
    publishForm.elements.title.value = draft.title;
    publishForm.elements.description.value = draft.description;
    publishForm.elements.isPublic.checked = draft.isPublic;
    publishForm.elements.changeLog.required = draft.revision > 0;
    element('publish-title').textContent = draft.revision ? t('更新分享') : t('新建分享');
    const context = draft.revision ? t('已有分享 r{0}', draft.revision) : t('新分享');
    element('publish-context').textContent = t('{0} · 云端动作 r{1} · {2}', context, draft.catalogRevision, draft.id);
    updateVisibility();
    showNotice('publish-notice', '');
    dialog.showModal();
  });
});

publishForm.elements.isPublic.addEventListener('change', updateVisibility);
element('cancel-publish').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { state.draft = null; });
dialog.addEventListener('cancel', (event) => {
  if (publishForm.querySelector('[type="submit"]').disabled) event.preventDefault();
});

publishForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const draft = state.draft;
  if (!draft) return;
  const fields = Object.fromEntries(new FormData(publishForm));
  const close = element('cancel-publish');
  run(event.submitter, t('正在提交…'), async () => {
    close.disabled = true;
    try {
      const result = await serialize(() => api('/api/publish/submit', {
        draftId: draft.draftId, title: fields.title, description: fields.description,
        changeLog: fields.changeLog, isPublic: fields.isPublic === 'on',
      }));
      state.draft = null;
      dialog.close();
      element('release-message').textContent = t('已提交分享 r{0}', result.revision);
      element('release-link').href = result.url;
      element('release-result').hidden = false;
    } finally {
      close.disabled = false;
    }
  }, 'publish-notice');
});

run(null, '', async () => {
  const [result, catalog] = await Promise.all([
    api('/api/session'),
    fetch('/assets/step-catalog.json').then((response) => response.ok ? response.json() : {}).catch(() => ({})),
    loadIconAssets(),
  ]);
  for (const node of document.querySelectorAll('[data-ui-icon]')) {
    node.replaceChildren(icon(node.dataset.uiIcon, '', 'ui-icon'));
    node.setAttribute('aria-hidden', 'true');
  }
  const refreshCatalogLabels = () => Object.assign(state.moduleCatalog, localizedCatalog(catalog));
  refreshCatalogLabels();
  state.viewerStage = view === 'catalog' ? 1 : result.viewerStage ?? 2;
  toggleCatalog(!drawer.matches);
  await restoreSession(result);
  if (!result.user) examples(entryType ?? 1);
  actionAgent = createActionAgent({
    studio, catalog, closeDrawer,
    saveAccountModel: async ({ model, sessionTag }) => {
      if (sessionTag !== state.session) throw new Error(t('登录会话已切换。'));
      await api('/api/agent/alinko/model', { model });
    },
  });
  useAccountModel(result.agent);
  languagePicker(() => {
    translatePage();
    document.dispatchEvent(new Event('languagechange'));
    refreshCatalogLabels();
    ({ items: samples, scenes: sampleScenes } = createSamples());
    toggleCatalog(workspace.classList.contains('catalog-open'));
    element('workspace-title').textContent = state.user ? t('云端目录') : t('示例目录');
    element('cloud-catalog').setAttribute('aria-label', state.user ? t('云端条目') : t('示例条目'));
    element('logout').querySelector('[data-button-label]').textContent = state.offline ? t('重新登录') : t('退出');
    if (state.offline) {
      element('account-name').textContent = t('离线编辑');
      element('sync-status').textContent = t('登录已过期');
    } else if (state.user) syncStatus(syncError, element('refresh').getAttribute('aria-busy') === 'true');
    if (state.selected) {
      element('detail-type').textContent = kinds[state.selected.type].name;
      element('detail-meta').title = t('同步版本 r{0} · {1}', state.selected.revision, state.selected.id);
    }
    if (state.active) studio.refreshLanguage();
    gallery.refreshLanguage();
    designer.refreshLanguage(state.moduleCatalog);
    explorer.refreshLanguage();
    quickOpen.refreshLanguage();
    renderDocuments();
    actionAgent.refreshLanguage();
    alinko.refreshLanguage();
  }, (message) => showNotice('notice', message, true));
  if (view === 'agent' || view === 'alinko') actionAgent.show();
  if (view === 'alinko' && state.user && !state.offline) alinko.show();
  if (!result.user && (view === 'catalog' || view === 'alinko')) element('show-login').click();
});
