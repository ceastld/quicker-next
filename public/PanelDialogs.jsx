import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { Icon, renderInto, unmountFrom } from './ui.js';
import { kinds } from './model.js';
import { sceneTitle } from './scenes.js';
import { panelDelta, previewPanel } from './panel-model.js';
import { exportActions } from './action-manager.js';

export function PanelButton({ label, glyph, run, compact, style = '', disabled, busy }) {
  return <button type="button" title={label} aria-label={label} className={'pm-button ' + style}
    onClick={run} disabled={disabled || busy} aria-busy={busy || undefined}>
    {glyph && <Icon spec={'fa:Solid_' + glyph} fallback="fa:Solid_Circle" className="ui-icon" />}
    {!compact && <span>{label}</span>}
  </button>;
}

export function Backup({ entries, options, disabled, onBusy, onError }) {
  const [caption, setCaption] = useState('');
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function backup(event) {
    const button = event.currentTarget;
    onBusy?.(true);
    onError?.('');
    try {
      await exportActions(entries, options, () => mounted.current && button.isConnected && !button.closest('dialog:not([open])'), setCaption);
    } catch (error) {
      if (onError) onError(error.message);
      else options.notify(error.message, true);
    } finally {
      setCaption('');
      onBusy?.(false);
    }
  }
  return <PanelButton label={caption || t(onBusy ? '下载所选动作备份' : '下载备份')} glyph="Download"
    disabled={disabled} run={backup} busy={!!caption} style={onBusy ? 'st-tool st-tint' : ''} />;
}

function Dialog({ title, submit, confirm = t('确定'), busy, disabled, danger, children }) {
  const [error, setError] = useState('');
  const modal = document.getElementById('studio-dialog');
  function close() { modal.close(); }
  useLayoutEffect(() => {
    if (!busy) return;
    function prevent(event) { event.preventDefault(); }
    modal.addEventListener('cancel', prevent);
    return () => modal.removeEventListener('cancel', prevent);
  }, [busy, modal]);
  function save(event) {
    event.preventDefault();
    if (!submit || busy || disabled) return;
    try {
      if (submit(new FormData(event.currentTarget)) !== false) close();
    } catch (error) { setError(error.message); }
  }
  return <>
    <div className="dialog-header">
      <h2 id="st-dialog-title">{title}</h2>
      <button type="button" className="st-tool" disabled={busy} aria-label={t('关闭')} title={t('关闭')} onClick={close}>
        <Icon spec="fa:Solid_Times" className="ui-icon" />
      </button>
    </div>
    <form onSubmit={save}>
      <div className="st-dialog-body">{children}</div>
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button type="button" className="st-tool" disabled={busy} onClick={close}>{t('取消')}</button>
        {submit && <button type="submit" disabled={busy || disabled} className={'button primary' + (danger ? ' pm-confirm-delete' : '')}>
          {confirm}
        </button>}
      </div>
    </form>
  </>;
}

function Name({ group, shown, clearFilter, edit }) {
  function submit(form) {
    const value = form.get('name').trim().replace(/\s+/g, ' ');
    if (!value) throw new Error(t('分组名称不能为空或超过 400 个字符。'));
    if (shown.groups.some((entry) => entry.id !== group?.id && entry.name.toLowerCase() === value.toLowerCase())) {
      throw new Error(t('此场景已有同名分组。'));
    }
    clearFilter();
    edit({ type: group ? 'renameGroup' : 'createGroup', groupId: group?.id ?? crypto.randomUUID(), name: value });
  }
  return <Dialog title={group ? t('重命名分组') : t('新建分组')} submit={submit}>
    <label className="st-field"><span>{t('分组名称')}</span>
      <input name="name" required maxLength={400} defaultValue={group?.name ?? ''} data-focus="" />
    </label>
  </Dialog>;
}

function DeleteGroup({ group, shown, edit }) {
  const count = shown.entries.filter((entry) => entry.groupId === group.id).length;
  return <Dialog title={t('删除分组')} confirm={t('删除分组')} submit={() => edit({ type: 'deleteGroup', groupId: group.id })}>
    <p>{t('删除「{0}」分组？其中 {1} 个动作将转入未分组。', group.name, count)}</p>
  </Dialog>;
}

function GroupPicker({ scene, initial, focus }) {
  return <label className="st-field"><span>{t('目标分组')}</span>
    <select name="group" defaultValue={initial ?? ''} data-focus={focus ? '' : undefined}>
      {scene.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
      <option value="">{t('未分组')}</option>
    </select>
  </label>;
}

function Move({ ids, shown, edit }) {
  const byId = new Map(shown.entries.map((entry) => [entry.actionId, entry.groupId]));
  const next = shown.groups.find((group) => group.id !== byId.get(ids[0]))?.id;
  function submit(form) {
    const groupId = form.get('group') || null;
    if (ids.every((id) => byId.get(id) === groupId)) throw new Error(t('所选动作已在这个分组。'));
    edit({ type: 'move', ids, groupId });
  }
  return <Dialog title={t('移动到分组')} confirm={t('移动')} submit={submit}>
    <GroupPicker scene={shown} initial={next} focus />
  </Dialog>;
}

function AddToPanel({ scenes, canWrite, drafts, ids, chooseScene, edit }) {
  const targets = scenes.filter(canWrite);
  const [exe, setExe] = useState(targets[0].exe);
  const scene = targets.find((s) => s.exe === exe);
  const record = drafts.get(exe);
  const plan = record ? previewPanel(record.base, record.changes) : scene;
  function submit(form) {
    if (record && record.base.panelTag !== scene.panelTag) throw new Error(t('云端面板已更新，请放弃旧预览后重新编辑。'));
    const existing = new Set(plan.entries.map((entry) => entry.actionId));
    const missing = ids.filter((id) => !existing.has(id));
    if (!missing.length) throw new Error(t('所选动作已在此面板。'));
    chooseScene(exe);
    edit({ type: 'add', groupId: form.get('group') || null, ids: missing });
  }
  return <Dialog title={t('添加到面板')} submit={submit}>
    <label className="st-field"><span>{t('目标面板')}</span>
      <select value={exe} onChange={(event) => setExe(event.target.value)}>
        {targets.map((scene) => <option key={scene.exe} value={scene.exe}>{sceneTitle(scene)}</option>)}
      </select>
    </label>
    <GroupPicker key={exe} scene={plan} />
    <small className="st-hint">{t('已在面板中的动作将跳过。')}</small>
  </Dialog>;
}

function Add({ items, shown, group, clearFilter, edit }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(80);
  const [picking, setPicking] = useState(new Set());
  const used = new Set(shown.entries.map((entry) => entry.actionId));
  const q = query.trim().toLowerCase();
  const matches = [...items.values()].filter((item) => !used.has(item.id.toLowerCase()) &&
    [item.title, item.description, item.id, ...(item.tags ?? [])].some((text) => text?.toLowerCase().includes(q)));
  function submit(form) {
    clearFilter();
    edit({ type: 'add', ids: [...picking], groupId: form.get('group') || null });
  }
  return <Dialog title={t('添加动作')} confirm={t('添加所选（{0}）', picking.size)} disabled={!picking.size} submit={submit}>
    <GroupPicker scene={shown} initial={group?.id} />
    <input type="search" aria-label={t('搜索可用动作')} placeholder={t('搜索名称、说明、标签或 ID')} data-focus=""
      value={query} onChange={(event) => { setQuery(event.target.value); setLimit(80); }} />
    <div className="pm-candidates" key={query}>
      {matches.slice(0, limit).map((item) => {
        const id = item.id.toLowerCase();
        return <label key={id} className="pm-candidate" title={item.description || item.id}>
          <input type="checkbox" checked={picking.has(id)} onChange={(event) => {
            const ids = new Set(picking);
            if (event.target.checked) ids.add(id);
            else ids.delete(id);
            setPicking(ids);
          }} />
          <Icon spec={item.icon} fallback={kinds[1].icon} /><span>{item.title?.replaceAll('\\n', ' ') || t('未同步的动作')}</span>
        </label>;
      })}
      {limit < matches.length && <PanelButton label={t('显示更多')} glyph="ChevronDown" run={() => setLimit(limit + 80)} />}
      {!matches.length && <p className="pm-muted">{t('没有匹配的动作。')}</p>}
    </div>
  </Dialog>;
}

function Change({ delta, items, before, next }) {
  const group = (scene, id) => scene.groups.find((g) => g.id === id)?.name || t('未分组');
  const { id, before: a, after: b } = delta;
  const isGroup = delta.kind === 'groups';
  const title = isGroup ? (a || b).name : items.get(id)?.title?.replaceAll('\\n', ' ') || id;
  const changes = [];
  if (isGroup) changes.push(!b ? t('删除分组') : !a ? t('新建分组') : a.name + ' → ' + b.name);
  else if (!b) changes.push(t('移出面板'));
  else {
    if (!a || a.groupId !== b.groupId) changes.push((a ? group(before, a.groupId) : t('添加动作')) + ' → ' + group(next, b.groupId));
    if (!!a?.isPinned !== !!b.isPinned) changes.push(b.isPinned ? t('置顶') : t('取消置顶'));
  }
  return <li><strong>{title}</strong><span className={!b ? 'pm-danger' : ''}>{changes.join(' · ')}</span></li>;
}

function Failure({ error, options, close }) {
  return <>
    <p className="notice error" role="alert">{error}</p>
    {!options.sample() && <PanelButton label={t('刷新')} glyph="SyncAlt" run={() => { close(); options.refresh(); }} />}
  </>;
}

function Save({ source, shown, record, options, items, changed, drafts, active, close }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sample = options.sample();
  const original = record.base;
  useEffect(() => {
    async function prepare() {
      const result = await (sample ? { preview: shown } : options.prepare(original.panelTag, record.changes.slice()));
      if (!active()) return;
      const diff = panelDelta(original, result.preview);
      if (!diff.length || panelDelta(shown, result.preview).length) throw new Error(t('面板分组或动作已变化，请刷新后重试。'));
      setResult({ ...result, diff });
    }
    prepare().catch((error) => setError(error.message));
  }, []);
  async function apply() {
    setSaving(true);
    try {
      if (sample) options.saveSample(shown);
      else await options.save(result.ticket, shown);
      drafts.delete(source.exe);
      close();
      changed();
      if (!sample) options.notify(t('面板已保存到 Quicker。'));
    } catch (error) {
      setError(error.message);
      setSaving(false);
    }
  }
  return <Dialog title={t('确认面板修改')} submit={error ? null : () => { apply(); return false; }}
    busy={saving} disabled={!result} confirm={saving ? t('正在保存…') : sample ? t('应用到示例') : t('确认保存到 Quicker')}>
    {error ? <Failure error={error} options={options} close={close} /> : <>
      <p className="pm-summary">
        {result ? t('「{0}」共 {1} 处改动。移除入口不会删除动作本体。', sceneTitle(original), result.diff.length) : t('正在核对云端版本…')}
        {result && !sample && <strong>{t('确认后会同步到其他设备。')}</strong>}
      </p>
      <ul className="pm-diff">
        {result?.diff.map((delta) => <Change key={delta.kind + delta.id} delta={delta}
          items={items} before={original} next={result.preview} />)}
      </ul>
    </>}
  </Dialog>;
}

function DeleteCloudActions({ entries, options, changed, active, close }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [backupError, setBackupError] = useState('');
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    const selection = entries.map(({ id, etag }) => ({ id, etag }));
    options.actionApi('/api/actions/prepare', { selection })
      .then((result) => { if (active()) setResult(result); })
      .catch((error) => setError(error.message));
  }, []);
  async function apply() {
    if (!consent || !allowed || saving || backingUp) return;
    setSaving(true);
    try {
      const reply = await options.actionApi('/api/actions/apply', { ticket: result.ticket, count: entries.length, confirmed: true });
      close();
      changed();
      options.notify(t('已删除 {0} 个云端动作。', reply.count));
    } catch (error) {
      setError(error.message);
      setSaving(false);
    }
  }
  const { targets, panels, pages, blockers } = result?.preview || {};
  const allowed = result?.ticket && !blockers.length;
  const title = (item) => item.title || item.id;
  return <Dialog title={t('删除云端动作')} confirm={t('确认删除 {0} 个动作', entries.length)}
    submit={allowed && !error ? () => { apply(); return false; } : null} disabled={!consent || backingUp} busy={saving} danger>
    {error ? <Failure error={error} options={options} close={close} /> : !result ?
      <p className="pm-summary">{t('正在检查云端版本和关联位置…')}</p> : <>
      {allowed ? <p className="pm-summary">
        {saving ? t('正在处理关联位置和云端动作…') : t('删除无法在网页撤销。会先清理关联位置，再删除动作。')}
        {[...targets, ...pages].some(({ id }) => options.changedLocally(id)) &&
          <strong>{t('部分条目有未保存的本地修改，清单按云端版本生成。')}</strong>}
      </p> : <p className="notice error">{t('仍有依赖或未能核实的引用，请先处理后再删除。')}</p>}
      <ul className="pm-diff">
        {targets.map((item) => <li key={item.id}>
          <strong>{title(item) + ' · ' + item.id.slice(0, 8)}</strong><span className="pm-danger">{t('删除云端动作')}</span>
        </li>)}
        {panels.map((panel) => {
          const scene = options.data().scenes?.find((entry) => entry.exe === panel.sceneExe.toLowerCase());
          return <li key={panel.sceneExe}><strong>{sceneTitle(scene ?? { exe: panel.sceneExe })}</strong>
            <span>{t('移出面板 · {0} 项', panel.ids.length)}</span></li>;
        })}
        {pages.map((page) => <li key={page.id}><strong>{title(page)}</strong><span>{t('从动作页移除 {0} 个位置', page.slots)}</span></li>)}
        {blockers.map((block, i) => <li key={i}><strong>{block.title || block.id || t('引用检查')}</strong>
          <span className="pm-danger">{t(block.reason)}</span></li>)}
      </ul>
      <small className="st-hint">{t('仅检查已同步的数据。动态调用、名称引用和本机规则可能无法识别。')}</small>
      <Backup entries={entries} options={options} disabled={saving} onBusy={setBackingUp} onError={setBackupError} />
      {backupError && <p className="notice error" role="alert">{backupError}</p>}
      {allowed && <label className="st-check">
        <input type="checkbox" checked={consent} disabled={saving || backingUp} onChange={(event) => setConsent(event.target.checked)} />
        <span>{t('我已核对清单，确认从所有同步设备删除这些动作。')}</span>
      </label>}
    </>}
  </Dialog>;
}

const dialogs = { name: Name, deleteGroup: DeleteGroup, move: Move, add: Add, panel: AddToPanel, save: Save, delete: DeleteCloudActions };

export function openPanelDialog(type, props) {
  const View = dialogs[type];
  const modal = document.getElementById('studio-dialog');
  const mount = document.createElement('div');
  modal.replaceChildren(mount);
  const active = () => modal.open && mount.isConnected;
  const close = () => { if (active()) modal.close(); };
  modal.addEventListener('close', () => {
    unmountFrom(mount);
    mount.remove();
  }, { once: true });
  renderInto(mount, <View {...props} active={active} close={close} />);
  modal.showModal();
  const field = mount.querySelector('[data-focus]');
  field?.focus();
  field?.select?.();
}
