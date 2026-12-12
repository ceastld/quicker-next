const element = (id) => document.getElementById(id);
const loginForm = element('login-form');
const publishForm = element('publish-form');
const dialog = element('publish-dialog');
const state = { user: null, items: [], kind: 1, selected: null, draft: null, syncedAt: null };
const typeNames = { 1: '动作', 2: '子程序' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function showNotice(id, message, error = false) {
  const notice = element(id);
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', error);
}

async function api(path, body) {
  let result;
  try {
    result = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('无法连接发布台，请检查服务是否正在运行。');
  }
  const data = await result.json();
  if (result.status === 401 && path !== '/api/login') {
    setUser(null);
    if (dialog.open) dialog.close();
  }
  if (data.clearCatalog) setCatalog({ items: [], syncedAt: null });
  if (!result.ok) throw new Error(data.error || '请求失败。');
  return data;
}

async function run(button, label, task, noticeId = 'notice') {
  const oldLabel = button?.textContent;
  const logout = element('logout');
  if (button) {
    button.disabled = true;
    button.textContent = label;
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
      button.textContent = oldLabel;
      logout.disabled = false;
    }
  }
}

function setUser(user) {
  state.user = user;
  element('signin').hidden = Boolean(user);
  element('account').hidden = !user;
  element('workspace').hidden = !user;
  element('account-name').textContent = user?.name ?? '';
  element('account-name').title = user?.username ?? '';
  if (!user) {
    state.draft = null;
    element('search').value = '';
    setCatalog({ items: [], syncedAt: null });
  }
}

function setCatalog(result) {
  state.items = result.items;
  state.syncedAt = result.syncedAt;
  state.selected = null;
  const formatted = state.syncedAt ? dateFormat.format(new Date(state.syncedAt)) : '';
  element('sync-status').textContent = formatted ? '上次刷新 · ' + formatted : '等待同步';
  element('count-actions').textContent = state.items.filter((item) => item.type === 1).length;
  element('count-programs').textContent = state.items.filter((item) => item.type === 2).length;
  renderDetails();
  renderList();
}

function renderList() {
  const query = element('search').value.trim().toLowerCase();
  const visible = state.items.filter((item) => item.type === state.kind
    && (item.title.toLowerCase().includes(query) || item.id.includes(query)));
  visible.sort((a, b) => b.updated.localeCompare(a.updated) || a.title.localeCompare(b.title, 'zh-CN'));
  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'item-row';
    button.dataset.key = item.key;
    button.setAttribute('aria-pressed', String(state.selected?.key === item.key));
    const title = document.createElement('span');
    title.className = 'row-title';
    title.textContent = item.title;
    const revision = document.createElement('span');
    revision.className = 'row-revision';
    revision.textContent = 'r' + item.revision;
    button.append(title, revision);
    li.append(button);
    fragment.append(li);
  }
  element('items').replaceChildren(fragment);
  const empty = element('list-empty');
  empty.hidden = visible.length > 0;
  empty.textContent = state.syncedAt ? '没有匹配的' + typeNames[state.kind] + '。' : '刷新云端目录后可以选择条目。';
}

function renderDetails() {
  const item = state.selected;
  element('detail-title').textContent = item?.title ?? '条目详情';
  element('detail-description').textContent = item ? item.description : '从目录选择一个动作或子程序。';
  element('detail-type').textContent = item ? typeNames[item.type] : '';
  element('detail-meta').textContent = item ? '同步版本 r' + item.revision + ' · ' + item.id : '';
  for (const id of ['detail-type', 'detail-meta', 'detail-buttons']) element(id).hidden = !item;
  element('prepare').hidden = item?.type !== 1;
  element('content-view').hidden = true;
  element('content-view').open = false;
  element('content-json').textContent = '';
  element('download').hidden = true;
  element('download').removeAttribute('href');
  element('release-result').hidden = true;
  element('release-link').removeAttribute('href');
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
  loginForm.elements.password.value = '';
  loginForm.elements.token.value = '';
  run(event.submitter, '正在登录…', async () => {
    setUser((await api('/api/login', credentials)).user);
  });
});

element('logout').addEventListener('click', (event) => {
  run(event.currentTarget, '正在退出…', async () => {
    await api('/api/logout', {});
    setUser(null);
  });
});

element('refresh').addEventListener('click', (event) => {
  run(event.currentTarget, '正在刷新…', async () => setCatalog(await api('/api/catalog/refresh', {})));
});

for (const button of document.querySelectorAll('[data-kind]')) {
  button.addEventListener('click', () => {
    state.kind = Number(button.dataset.kind);
    for (const choice of document.querySelectorAll('[data-kind]')) {
      choice.setAttribute('aria-pressed', String(choice === button));
    }
    state.selected = null;
    renderDetails();
    renderList();
  });
}

element('search').addEventListener('input', renderList);
element('items').addEventListener('click', (event) => {
  const button = event.target.closest('[data-key]');
  if (!button) return;
  state.selected = state.items.find((item) => item.key === button.dataset.key);
  for (const row of element('items').querySelectorAll('button')) {
    row.setAttribute('aria-pressed', String(row === button));
  }
  showNotice('notice', '');
  renderDetails();
});

element('load-item').addEventListener('click', (event) => {
  const selected = state.selected;
  if (!selected) return;
  const route = '/api/item?key=' + encodeURIComponent(selected.key);
  run(event.currentTarget, '正在同步…', async () => {
    const result = await api(route);
    if (selected !== state.selected) return;
    element('content-json').textContent = result.content;
    element('truncated').hidden = !result.truncated;
    element('content-view').hidden = false;
    element('download').href = route + '&download=1';
    element('download').hidden = false;
    showNotice('notice', '已同步「' + selected.title + '」r' + selected.revision + '。');
  });
});

function updateVisibility() {
  const isPublic = publishForm.elements.isPublic.checked;
  publishForm.elements.description.required = isPublic;
  element('publish-visibility').textContent = isPublic
    ? '公开分享会进入 Quicker 动作库的审核流程。'
    : '此分享不会列入公开动作库，请妥善保管分享链接。';
}

element('prepare').addEventListener('click', (event) => {
  const selected = state.selected;
  if (!selected) return;
  run(event.currentTarget, '正在准备…', async () => {
    const draft = await api('/api/publish/prepare', { key: selected.key });
    if (selected !== state.selected) return;
    state.draft = draft;
    publishForm.reset();
    publishForm.elements.title.value = draft.title;
    publishForm.elements.description.value = draft.description;
    publishForm.elements.isPublic.checked = draft.isPublic;
    publishForm.elements.changeLog.required = draft.revision > 0;
    element('publish-title').textContent = draft.revision ? '更新分享' : '新建分享';
    const context = draft.revision ? '已有分享 r' + draft.revision : '新分享';
    element('publish-context').textContent = context + ' · 云端动作 r' + draft.catalogRevision + ' · ' + draft.id;
    updateVisibility();
    showNotice('publish-notice', '');
    dialog.showModal();
  });
});

publishForm.elements.isPublic.addEventListener('change', updateVisibility);
element('cancel-publish').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => {
  if (publishForm.querySelector('[type="submit"]').disabled) event.preventDefault();
});

publishForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const draft = state.draft;
  if (!draft) return;
  const fields = Object.fromEntries(new FormData(publishForm));
  const close = element('cancel-publish');
  run(event.submitter, '正在提交…', async () => {
    close.disabled = true;
    try {
      const result = await api('/api/publish/submit', {
        draftId: draft.draftId, title: fields.title, description: fields.description,
        changeLog: fields.changeLog, isPublic: fields.isPublic === 'on',
      });
      state.draft = null;
      dialog.close();
      element('release-message').textContent = '已提交分享 r' + result.revision;
      element('release-link').href = result.url;
      element('release-result').hidden = false;
    } finally {
      close.disabled = false;
    }
  }, 'publish-notice');
});

run(null, '', async () => {
  const result = await api('/api/session');
  setUser(result.user);
  if (result.user) setCatalog(await api('/api/catalog'));
});
