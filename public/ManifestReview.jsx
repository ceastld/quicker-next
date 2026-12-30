import { t } from './i18n.js';

export function Targets({ rows, choices, sourceKey, remove }) {
  return rows.map(({ key, first, preset }) =>
    <div key={key}>
      <select required aria-label={t('账号动作')} disabled={first} defaultValue={preset?.actionId ?? (first ? sourceKey.slice(2) : '')}>
        <option value="">{t('选择动作')}</option>
        {choices.filter((item) => (item.key === sourceKey) === first).map((item) =>
          <option key={item.id} value={item.id}>{item.title} · {item.id.slice(-8)}</option>)}
      </select>
      <select required aria-label={t('动作入口')} className="manifest-role" defaultValue={preset?.role ?? ''}>
        <option value="">{t('选择入口')}</option>
        <option value="clipboard">{t('Clip · 剪贴板')}</option>
        <option value="menu">{t('Clip · 超级菜单')}</option>
        <option value="raishot">{t('RaiShot · 截图')}</option>
      </select>
      {!first && <button type="button" className="text-button" aria-label={t('移除动作')} onClick={() => remove(key)}>×</button>}
    </div>);
}

export function SourceFile({ input, compiled, warnings = [] }) {
  return <>
    <strong>{t('版本 {0}', input.version)}</strong>
    <p>{t('这里只发布 Quicker 2.x 版本。需要兼容 1.x 时，请在桌面客户端发布。')}</p>
    {!compiled && <p>{t('编译时会将源码发送到服务器。请先检查文件中是否包含敏感信息。')}</p>}
    {(compiled ?? input).actions.some((row) => row.clipHost?.entry === 'compact') &&
      <p>{t('快捷入口首次转换时会替换启动步骤，改为独立启动，不修改公共子程序。后续校验通过后只升级 rust_version。')}</p>}
    {compiled?.actions.some((row) => row.steps) && <p>{t('保存时会替换标记动作的全部步骤，请核对编译结果。')}</p>}
    {warnings.map((warning, i) => <p key={i}>{t(warning)}</p>)}
    <details>
      <summary>{t('查看动作源码')}</summary>
      <pre tabIndex="0">{JSON.stringify(input, null, 2)}</pre>
    </details>
    {compiled && <details>
      <summary>{t('查看编译后的更新文件')}</summary>
      <pre tabIndex="0">{JSON.stringify(compiled, null, 2)}</pre>
    </details>}
  </>;
}

export function SourceTargets({ actions, choices }) {
  return actions.map(({ actionId, lastVersion }) => <section key={actionId}>
    <strong>{choices.find((v) => v.id === actionId)?.title ?? actionId}</strong>
    <p><code>{actionId}</code></p>
    {lastVersion && <b>{t('仅更新至 {0}（含）', lastVersion)}</b>}
  </section>);
}

function sourceChange(patch, item) {
  if (patch.steps) return t('替换全部步骤');
  if (!patch.clipHost) return t('仅更新变量默认值');
  const { entry, version } = patch.clipHost;
  if (entry !== 'compact') return t('宿主版本 {0} · 保留原步骤', version);
  if (item.details?.some((detail) => detail.kind === 'steps') || item.omitted) {
    return t('宿主版本 {0} · 替换启动步骤，改为独立启动', version);
  }
  return item.changes?.length ? t('独立启动 · 仅升级 rust_version 至 {0}', version) : t('独立启动 · 宿主版本 {0}', version);
}

export function Preview({ items, actions, phase, patches, changed, source, skipped, choices }) {
  return <>
    {actions.map((action) => {
      const item = items.find((v) => v.key === '1:' + action.actionId);
      const patch = patches.find((row) => row.actionId === action.actionId);
      const lastVersion = source?.actions.find((v) => v.actionId === action.actionId)?.lastVersion;
      return <section key={action.actionId}>
        <strong>{action.shareTitle || item.title}</strong>
        <p>{t(action.isPublic ? '公开' : '仅链接')} · {t('账号 r{0} · 分享 r{1} · 元数据 v{2}', item.revision, action.shareRevision, action.metadataVersion)}</p>
        <code>{action.sharedActionId}</code>
        {source ? <b>{sourceChange(patch, item)}</b>
          : <b>{patch.clipHost ? 'Clip ' + patch.clipHost.version + ' · ' + patch.clipHost.command
            : 'RaiShot ≥ ' + patch.defaults.package_version}</b>}
        {lastVersion && <p>{lastVersion === source.version ? t('这是最后一次更新。') : t('仅更新至 {0}（含）', lastVersion)}</p>}
      </section>;
    })}
    {phase !== 'ready' && (changed.length ? <>
      <strong>{t('将修改的资源')}</strong>
      {changed.map((item) =>
        <p key={item.key}>{item.title}{item.details?.map((detail, i) =>
          detail.beforeVersion && detail.afterVersion && <b key={i}>{detail.beforeVersion} → {detail.afterVersion}</b>)}</p>)}
    </> : <p>{source ? t('账号版本未变化') : t('依赖版本没有变化。')}</p>)}
    {!!skipped?.length && <>
      <strong>{t('已跳过 {0} 个动作，不会下架已有分享。', skipped.length)}</strong>
      <SourceTargets actions={skipped} choices={choices} />
    </>}
  </>;
}

export function FileVersions({ host, shot, completed, total, resume, pending }) {
  return <>
    {resume && <>
      <strong>{t('已确认发布 {0} / {1}', completed, total)}</strong>
      <p>{t('只核对剩余分享，不再写入账号。')}</p>
      {pending && <p>{t('分享结果未确认，请先核对远端记录。')}</p>}
    </>}
    {host && <>
      <strong>Clip {host.version}</strong><p>{t('启动器最低版本 {0}', host.minimumLauncherVersion)}</p>
      {!host.updateGlobals && !resume && <p>{t('此文件不允许修改公共子程序。')}</p>}
    </>}
    {shot && <strong>RaiShot ≥ {shot}</strong>}
  </>;
}

export function FileTargets({ actions, receipts, items, revisionOf, pending }) {
  return actions.map((row) => {
    const receipt = receipts.get(row.sharedActionId);
    return <section key={row.actionId}>
      <strong>{items.get(row.actionId).title}</strong>
      <p>{receipt ? t('已提交分享 r{0}', receipt)
        : t('账号 r{0} · 分享 r{1} · 元数据 v{2}', revisionOf(row), row.expectedShareRevision, row.expectedMetadataVersion)}</p>
      <code>{row.sharedActionId}</code><b>{row.clipHost ? 'Clip · ' + row.clipHost.command : 'RaiShot'}</b>
      {pending === row.sharedActionId && <p>{t('结果待核对')}</p>}
    </section>;
  });
}

export function Receipts({ published, pending, label }) {
  return <>
    {published.size > 0 && <>
      <strong>{label}</strong>
      {[...published].map(([id, revision]) => <a key={id} target="_blank" rel="noopener noreferrer"
        href={'https://getquicker.net/Sharedaction?code=' + encodeURIComponent(id)}>{id} · r{revision}</a>)}
    </>}
    {pending && <><p>{t('分享结果未确认，请先核对远端记录。')}</p><code>{pending}</code></>}
  </>;
}

export function Dependencies({ refs }) {
  return <>
    <strong>{t('将嵌入分享的公共子程序')}</strong>
    {[...refs.values()].map(({ id, name, revision }) => <p key={id}>{name} · r{revision}</p>)}
  </>;
}

export function Summary({ actions, choices, published, pending }) {
  return actions.map(({ sharedActionId: id, actionId }) => {
    const title = choices.find((item) => item.id === actionId)?.title ?? actionId;
    return <section key={actionId}>
      <strong>{title}</strong><p>{published.has(id) ? t('已提交分享 r{0}', published.get(id))
        : id === pending ? t('结果待核对') : t('未提交')}</p><code>{id}</code>
    </section>;
  });
}
