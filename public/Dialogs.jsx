import { releaseView, manifestView } from './publishing-view.js';
import { Icon } from './ui.js';

function Release() {
  const view = releaseView.useView();
  return <dialog id="publish-dialog" aria-labelledby="publish-title" className={view.success ? 'release-small' : ''}>
    <header className="release-head">
      <div><h2 id="publish-title">{view.heading ?? '发布动作'}</h2><p id="publish-context">{view.context}</p></div>
      <button className="button text-button" id="cancel-publish" type="button" aria-label="关闭"><Icon spec="fa:Solid_Times" className="ui-icon" /></button>
    </header>
    <form id="publish-form" hidden={view.success} method="post" action="/api/publish/submit">
      <div className="release-grid">
        <div className="release-fields">
          <label><span className="release-caption"><span>分享标题</span><small id="title-count" aria-hidden="true">{view.counts?.title}</small></span>
            <input name="title" required maxLength="400" autoComplete="off" /></label>
          <label><span className="release-caption"><span>说明</span><small id="description-count" aria-hidden="true">{view.counts?.description}</small></span>
            <textarea name="description" rows="4" maxLength="20000"></textarea></label>
          <label><span className="release-caption"><span>更新日志</span><small id="log-count" aria-hidden="true">{view.counts?.log}</small></span>
            <textarea name="changeLog" rows="3" maxLength="2000"></textarea></label>
          <label className="checkbox"><input type="checkbox" name="isPublic" aria-describedby="publish-visibility" />公开分享</label>
          <p id="publish-visibility">{view.visibility}</p>
          <section id="release-deps" hidden={!view.dependencies?.length}>
            <strong>随动作分享的公共子程序</strong>
            <ul id="dependency-list">{view.dependencies?.map((ref, i) =>
              <li key={i}><span>{ref.name}</span><span>r{ref.revision}</span></li>)}</ul>
            <label className="checkbox"><input type="checkbox" name="includeDependencies" />允许将以上子程序正文嵌入分享</label>
          </section>
        </div>
        <aside className="release-preview">
          <div className="release-preview-title"><h3>分享预览</h3><span id="release-badge" className={view.isPublic ? 'public' : ''}>{view.badge}</span></div>
          <div className="release-card">
            <div><span id="release-icon">{view.id && <Icon spec={view.icon} fallback="fa:Solid_Bolt" className="large"/>}</span><strong id="preview-name">{view.title}</strong></div>
            <p id="preview-description">{view.description}</p>
            <section id="preview-changes" hidden={!view.log}><strong>更新日志</strong><p id="preview-log">{view.log}</p></section>
          </div>
          <dl><dt>发布来源</dt><dd id="release-source">{view.source}</dd><dt>发布格式</dt><dd>Quicker V2</dd><dt>正文大小</dt><dd id="release-bytes">{view.size}</dd></dl>
          <progress id="release-size" aria-label="正文大小" max={view.maxBytes} value={view.bytes}></progress>
          <div className="release-id"><span>分享 ID</span><code id="release-id">{view.id}</code></div>
          <button className="button text-button copy-request" type="button" id="copy-request" hidden={!view.canCopy}><Icon spec="fa:Solid_Copy" className="ui-icon" /><span>复制 API 更新模板</span></button>
          <button className="button text-button copy-request" type="button" id="manifest-open" aria-haspopup="dialog"><Icon spec="fa:Solid_FileImport" className="ui-icon" /><span>从依赖清单更新</span></button>
          <button className="button text-button copy-request" type="button" id="manifest-source-open" aria-haspopup="dialog"><Icon spec="fa:Solid_Code" className="ui-icon" /><span>导入动作源码</span></button>
          <input type="file" id="manifest-source" accept=".json" hidden />
          <span className="request-status" id="request-status" role="status">{view.requestStatus}</span>
        </aside>
      </div>
      <footer className="release-actions"><span id="release-hint">{view.hint}</span><button className="button secondary" type="button" id="reload-release" hidden>重新预览</button><button className="button primary" type="submit">确认提交</button></footer>
    </form>
    <section id="publish-success" hidden={!view.success}>
      <p id="success-revision">{view.resultVisibility}</p><a id="success-url" target="_blank" rel="noopener noreferrer" href={view.url}>{view.url}</a>
      <button className="button text-button copy-request" type="button" id="success-request" hidden={!view.canCopy}><Icon spec="fa:Solid_Copy" className="ui-icon" /><span>复制 API 更新模板</span></button>
      <footer className="release-actions"><span id="copy-status" role="status">{view.copyStatus}</span><button className="button secondary" id="copy-share" type="button">复制链接</button></footer>
    </section>
    <p className="notice" id="publish-notice" role="status" hidden></p>
  </dialog>;
}

function Manifest() {
  const view = manifestView.useView();
  return <dialog id="manifest-dialog" aria-labelledby="manifest-title">
    <header className="release-head">
      <div><h2 id="manifest-title">{view.title ?? '从依赖清单更新'}</h2><p>先预览变更，再分别确认保存到账号和更新分享。</p></div>
      <button className="button text-button" type="button" id="manifest-close" aria-label="关闭"><Icon spec="fa:Solid_Times" className="ui-icon" /></button>
    </header>
    <form id="manifest-form" method="dialog">
      <div className="release-grid">
        <fieldset className="release-fields" id="manifest-fields">
          <div>
            <div className="release-caption" id="manifest-toolbar">
              <strong>动作与入口</strong>
              <input type="file" id="manifest-config" accept=".json" multiple hidden />
              <button className="button text-button" type="button" id="manifest-import">导入模板 / 清单</button>
              <button className="button text-button" type="button" id="manifest-export" hidden>导出配置</button>
              <button className="button text-button" type="button" id="manifest-add"><Icon spec="fa:Solid_Plus" className="ui-icon" /><span>添加动作</span></button>
            </div>
            <div id="manifest-targets">{view.targets}</div>
          </div>
          <section id="manifest-clip" hidden>
            <strong>Clip · version.json</strong>
            <p>选择 x64 或 ARM64 宿主清单，也可选择 Clip 导出的依赖 JSON。支持两个架构。</p>
            <input type="file" name="clip" multiple accept=".json" aria-label="Clip 宿主依赖清单" />
            <label className="checkbox"><input type="checkbox" name="allowGlobals" />允许更新公共子程序，所有引用它们的动作都会受影响</label>
          </section>
          <section id="manifest-rai" hidden>
            <strong>RaiShot · manifest.json</strong>
            <p>选择 cea.rustshot 包内清单或 RaiShot 导出的依赖 JSON。</p>
            <input type="file" name="rai" accept=".json" aria-label="RaiShot 依赖清单" />
            <label className="checkbox"><input type="checkbox" name="raiseMinimum" required />将动作的最低依赖版本设为所选包版本</label>
          </section>
          <label><span>更新日志</span><textarea name="changeLog" rows="3" maxLength="2000" required placeholder="说明本次依赖更新"></textarea></label>
        </fieldset>
        <fieldset className="release-fields" id="manifest-file" hidden>
          <div className="release-caption">
            <strong id="manifest-file-title">复核更新文件</strong>
            <button type="button" className="button text-button" id="manifest-back">{view.back ?? '返回填写'}</button>
          </div>
          <section id="manifest-file-versions">{view.fileVersions}</section>
          <div><strong>更新日志</strong><p id="manifest-file-log">{view.fileLog}</p></div>
          <div hidden={!view.filePlan}><strong>计划摘要</strong><code id="manifest-file-plan">{view.filePlan}</code></div>
          <label className="checkbox"><input type="checkbox" id="manifest-globals" />允许更新公共子程序，所有引用它们的动作都会受影响</label>
          <label className="checkbox"><input type="checkbox" id="manifest-minimum" />将动作的最低依赖版本设为所选包版本</label>
        </fieldset>
        <section className="release-fields" id="manifest-review" hidden>
          <strong id="manifest-stage" tabIndex="-1">{view.stage}</strong>
          <div><strong>更新日志</strong><p id="manifest-log">{view.log}</p></div>
          <div id="manifest-dependencies">{view.dependencies}</div>
          <div id="manifest-receipts">{view.receipts}</div>
          <label className="checkbox" id="manifest-consent">
            <input type="checkbox" id="manifest-approve" />
            <span>{view.consent ?? '我已核对分享范围和更新日志，同意一并分享列出的公共子程序正文。'}</span>
          </label>
          <button type="button" className="button" id="manifest-report" hidden>下载处理记录</button>
        </section>
        <aside className="release-preview" aria-live="polite">
          <div className="release-preview-title"><h3 id="manifest-heading">{view.heading ?? '更新预览'}</h3><span id="manifest-count">{view.count}</span></div>
          <p id="manifest-empty">导入共享步骤模板源码（source.json）、依赖配置（targets.json）或更新文件（update.json），也可手动选择目标和依赖。</p>
          <p id="manifest-restart">依赖更新中断后，可同时导入 update.json 和 progress.json 继续发布。</p>
          <div id="manifest-result">{view.result}</div>
          <p id="manifest-scope">预览会发送目标、版本信息和更新日志。请另行核验安装包的来源与完整性。</p>
        </aside>
      </div>
      <p id="manifest-notice" className="notice" role="alert" hidden></p>
      <footer className="release-actions">
        <span id="manifest-status" role="status">{view.status}</span>
        <button type="submit" className="button primary" id="manifest-check">预览更新</button>
        <button type="button" className="button" id="manifest-download" hidden><Icon spec="fa:Solid_Download" className="ui-icon" /><span>下载更新文件</span></button>
        <button type="button" className="button primary" id="manifest-apply" hidden>确认保存到账号</button>
        <button type="button" className="button primary" id="manifest-publish" hidden disabled>确认发布</button>
        <button type="button" className="button primary" id="manifest-recheck" hidden>重新核对剩余分享</button>
        <button type="button" className="button primary" id="manifest-query" hidden>查询处理结果</button>
        <button type="button" className="button primary" id="manifest-finish" hidden>完成</button>
      </footer>
    </form>
  </dialog>;
}

export function PublishingDialogs() {
  return <><Release/><Manifest/></>;
}
