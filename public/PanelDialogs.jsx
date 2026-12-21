import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { Icon, renderInto, unmountFrom } from './ui.js';
import { kinds } from './model.js';
import { markerStyle, sceneTitle } from './scenes.js';
import { panelDelta, transferPreview } from './panel-model.js';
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

function Destination({ scenes, source, drafts, ids, selected, choose }) {
  const [query, filter] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/);
  const moving = new Set(ids);
  const rows = [];
  const ordered = source ? [source, ...scenes.filter((s) => s.exe !== source.exe)] : scenes;
  for (const scene of ordered) {
    const same = scene === source;
    const counts = new Map();
    let present = 0;
    for (const entry of scene.entries) {
      const group = entry.groupId ?? null;
      counts.set(group, (counts.get(group) || 0) + 1);
      if (moving.has(entry.actionId)) present++;
    }
    const conflict = !same && (source ? present > 0 : present === ids.length);
    const pending = source && !same && (drafts.get(scene.exe)?.count || drafts.get(source.exe)?.count);
    const name = sceneTitle(scene);
    const groups = [...scene.groups, { id: null, name: t('未分组') }].filter((group) => {
      const value = [name, scene.exe, group.name].join(' ').toLowerCase();
      return terms.every((term) => value.includes(term));
    });
    if (!groups.length) continue;
    const note = conflict ? t('已有所选动作') : pending ? t('请先保存面板修改') : '';
    rows.push(<section key={scene.exe}>
      <h3 title={scene.exe}>{name}{note && <small>{note}</small>}</h3>
      {groups.map((group) => {
        const current = same && scene.entries.every((entry) => !moving.has(entry.actionId) || (entry.groupId ?? null) === group.id);
        const checked = selected?.scene.exe === scene.exe && selected.group.id === group.id;
        return <button type="button" key={group.id ?? '~free'} title={name + ' / ' + group.name}
          aria-label={name + ' / ' + group.name} aria-pressed={checked} disabled={!!note || current}
          style={markerStyle(group)} onClick={() => choose({ scene, group })}>
          <span>{group.name}</span>
          <small>{current ? t('当前位置') : counts.get(group.id) ?? 0}</small>
          {checked && <Icon spec="fa:Solid_Check" className="ui-icon" />}
        </button>;
      })}
    </section>);
  }
  return <>
    <input type="search" placeholder={t('搜索面板或分组')} aria-label={t('搜索面板或分组')} data-focus=""
      value={query} onChange={(event) => { filter(event.target.value); choose(null); }} />
    <div className="pm-targets" key={query}>
      {rows.length ? rows : <p className="pm-muted">{t('没有匹配的面板或分组。')}</p>}
    </div>
  </>;
}

function AddToPanel({ scenes, ids, placeEdit }) {
  const [selected, choose] = useState(null);
  function submit() {
    const { scene, group } = selected;
    const existing = new Set(scene.entries.map((entry) => entry.actionId));
    const missing = ids.filter((id) => !existing.has(id));
    if (!missing.length) throw new Error(t('所选动作已在此面板。'));
    placeEdit(scene, { type: 'add', groupId: group.id, ids: missing });
  }
  return <Dialog title={t('添加到面板')} confirm={t('添加所选（{0}）', ids.length)} disabled={!selected} submit={submit}>
    <Destination scenes={scenes} ids={ids} selected={selected} choose={choose} />
    <small className="st-hint">{t('已在面板中的动作将跳过。')}</small>
  </Dialog>;
}

function Move({ ids, scene, scenes, placeEdit, options, drafts, transferred, ...modal }) {
  const [selected, choose] = useState(null);
  const [review, setReview] = useState(false);
  const items = new Map(options.items().filter((item) => item.type === 1).map((item) => [item.id.toLowerCase(), item]));
  const title = ids.length === 1 ? items.get(ids[0])?.title?.replaceAll('\\n', ' ') || ids[0] : t('已选 {0} 项', ids.length);
  const cross = selected && selected.scene.exe !== scene.exe;
  const groups = new Map(scene.groups.map((group) => [group.id, group.name]));
  const chosen = new Set(ids);
  const paths = new Set(scene.entries.filter((entry) => chosen.has(entry.actionId)).map((entry) => groups.get(entry.groupId) || t('未分组')));
  const origin = sceneTitle(scene) + ' / ' + [...paths].join('、');
  function submit() {
    if (cross) { setReview(true); return false; }
    placeEdit(scene, { type: 'move', ids, groupId: selected.group.id });
  }
  if (review) return <Transfer {...modal} source={scene} ids={ids} items={items} options={options}
    target={selected.scene} group={selected.group} transferred={transferred} />;
  return <Dialog title={t('移动动作')} confirm={t(cross ? '预览跨面板移动' : '移动')} submit={submit} disabled={!selected}>
    <div className="pm-origin">
      <Icon spec={ids.length === 1 ? items.get(ids[0])?.icon : 'fa:Solid_LayerGroup'} fallback={kinds[1].icon} />
      <div><strong>{title}</strong><span title={origin}>{origin}</span></div>
    </div>
    <Destination scenes={scenes} source={scene} ids={ids} drafts={drafts} selected={selected} choose={choose} />
    {selected && <p className="pm-destination" role="status">
      <Icon spec="fa:Solid_ArrowRight" className="ui-icon" />{sceneTitle(selected.scene) + ' / ' + selected.group.name}
    </p>}
  </Dialog>;
}

function Transfer({ ids, source, target, group, items, options, transferred, close, active }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sample = options.sample();
  useEffect(() => {
    async function prepare() {
      const plans = transferPreview(source, target, ids, group.id);
      if (!plans) throw new Error(t('面板分组或动作已变化，请刷新后重试。'));
      const reply = sample ? {} : await options.prepare(source.panelTag, undefined,
        { targetTag: target.panelTag, ids, groupId: group.id });
      if (!active()) return;
      if (!sample && (panelDelta(plans[0], reply.preview).length || panelDelta(plans[1], reply.targetPreview).length)) {
        throw new Error(t('面板分组或动作已变化，请刷新后重试。'));
      }
      setResult({ plans, ticket: reply.ticket });
    }
    prepare().catch((error) => { if (active()) setError(error.message); });
  }, []);
  async function apply() {
    setSaving(true);
    try {
      if (sample) options.saveSample(...result.plans);
      else await options.save(result.ticket, ...result.plans);
      if (!active()) return;
      close();
      transferred(target);
      if (!sample) options.notify(t('面板已保存到 Quicker。'));
    } catch (error) {
      setError(error.message);
      setSaving(false);
    }
  }
  const byId = new Map(source.entries.map((e) => [e.actionId, e]));
  const groups = new Map(source.groups.map((g) => [g.id, g.name]));
  return <Dialog title={t('确认跨面板移动')} busy={saving} disabled={!result}
    confirm={saving ? t('正在保存…') : sample ? t('应用到示例') : t('确认保存到 Quicker')}
    submit={error ? null : () => { apply(); return false; }}>
    {error ? <Failure error={error} options={options} close={close} /> : !result
      ? <p className="pm-summary">{t('正在核对云端版本…')}</p> : <>
        <p className="pm-summary">{t('从「{0}」移出 {1} 个动作，移入「{2}」。', sceneTitle(source), ids.length, sceneTitle(target) + ' / ' + group.name)}
          <strong>{sample ? t('示例面板，刷新后还原') : t('确认后将同时保存两个面板，其他位置不变。')}</strong>
        </p>
        <ul className="pm-diff">{ids.map((id) => <li key={id}>
          <strong>{items.get(id)?.title || id}</strong>
          <span>{(groups.get(byId.get(id).groupId) || t('未分组')) + ' → ' + group.name}</span>
        </li>)}</ul>
      </>}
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
  else if (delta.order) changes.push(group(next, b.groupId) + ' · ' + t('组内顺序 {0} → {1}', ...delta.order));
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
      {result?.diff.some((delta) => delta.order) && <small className="st-hint">{t('置顶与普通动作分别排序，保留桌面端的手动布局。')}</small>}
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
