import { useLayoutEffect, useRef } from 'react';
import { Icon } from './ui.js';
import { kinds } from './model.js';
import { t } from './i18n.js';

function DocumentTabs({ tabs, actions }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const list = ref.current;
    function reveal() {
      const active = list.querySelector('.active');
      if (!active) return;
      if (active.offsetLeft < list.scrollLeft) list.scrollLeft = active.offsetLeft;
      else if (active.offsetLeft + active.offsetWidth > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = active.offsetLeft + active.offsetWidth - list.clientWidth;
      }
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    reveal();
    return () => observer.disconnect();
  }, [tabs]);
  useLayoutEffect(() => {
    const list = ref.current;
    function wheel(event) {
      if (!event.deltaY || list.scrollWidth <= list.clientWidth) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    }
    list.addEventListener('wheel', wheel);
    return () => list.removeEventListener('wheel', wheel);
  }, []);
  return <ul ref={ref} id="documents" aria-label="打开的文档">
    {tabs.map(({ session, name, active, dirty, preview, panel }) => {
      const suffix = dirty ? t('未保存') : preview ? t('预览，双击固定') : session?.stored ? t('本机草稿') : '';
      const status = session?.latest ? t('有新版') : session?.removed ? t('云端已删除') : '';
      const title = session ? [name, kinds[session.type].name, suffix, status].filter(Boolean).join(' · ') : name;
      const close = session ? () => actions.closeDocument(session) : actions.closeScenes;
      return <li key={session?.key ?? 'scenes'} className={[preview && 'preview', active && 'active', dirty && 'dirty'].filter(Boolean).join(' ')}>
        <button type="button" className="document-tab" aria-pressed={active} title={title}
          onClick={session ? event => { if (event.detail === 2) actions.pinDocument(session); actions.showDocument(session); } : actions.showScenes}
          onDoubleClick={() => session && actions.pinDocument(session)}
          onAuxClick={event => { if (event.button === 1) close(); }}>
          {session ? <><Icon spec={session.icon} fallback={kinds[session.type].icon} /><span className="document-title">{name}</span></>
            : <><Icon spec="fa:Solid_ThLarge" className="ui-icon" />{name}</>}
          {status && <span className="revision-flag">{status}</span>}
        </button>
        <button type="button" className="close-document" onClick={close}
          aria-label={session ? t(dirty ? '关闭 {0}（未保存）' : '关闭 {0}', name) : t(panel ? '关闭面板管理' : '关闭场景浏览')}>
          <Icon spec="fa:Solid_Times" className="ui-icon" />
        </button>
      </li>;
    })}
  </ul>;
}

export function Documents({ actions, tabs, active, latest }) {
  return (
    <section className="workspace" id="workspace" hidden aria-label="工作台">
      <div className="columns">
        <section className="editor-stack" id="editor-stack" aria-label="编辑区">
          <header className="document-bar">
            <DocumentTabs tabs={tabs} actions={actions} />
            <button type="button" className="button text-button" id="open-latest" hidden={!latest} title={latest ? t('另开云端 r{0}，保留当前版本和修改', latest.revision) : ''} onClick={actions.openLatest}>打开新版</button>
            <div className="st-actions" hidden={!active}>
              <button className="st-tool" id="st-undo" title="撤销 (Ctrl+Z)" aria-label="撤销"><Icon spec="fa:Solid_Undo" className="ui-icon" /></button>
              <button className="st-tool" id="st-redo" title="重做 (Ctrl+Y)" aria-label="重做"><Icon spec="fa:Solid_Redo" className="ui-icon" /></button>
              <span className="st-divider"></span>
              <button className="st-tool" id="action-positions" aria-label="面板位置" title="面板位置" hidden><Icon spec="fa:Solid_LocationCrosshairs" className="ui-icon" /><span>面板位置</span></button>
              <button className="st-tool" id="view-item" aria-controls="detail" aria-label="云端详情" title="查看云端原版和发布选项" hidden><Icon spec="fa:Solid_Cloud" className="ui-icon" /><span>云端详情</span></button>
              <button className="st-tool" id="publish-open" aria-label="发布动作" title="发布动作" hidden><Icon spec="fa:Solid_ShareAlt" className="ui-icon" /><span>发布动作</span></button>
              <button className="st-tool" id="st-export" aria-label="导出 JSON" title="导出 JSON"><Icon spec="fa:Solid_Download" className="ui-icon" /><span>导出</span></button>
              <button className="st-tool st-save" id="st-save" title="保存在此浏览器 (Ctrl+S)" aria-label="保存草稿"><Icon spec="fa:Solid_Save" className="ui-icon" /><span>保存草稿</span></button>
              <button className="st-tool" id="program-cloud" aria-label="保存到账号" title="保存到账号" hidden><Icon spec="fa:Solid_CloudUploadAlt" className="ui-icon" /><span data-button-label="">保存到账号</span></button>
            </div>
          </header>
          <section id="scene-browser" hidden aria-label="按场景浏览动作"></section>
          <section className="detail" id="detail" aria-labelledby="detail-title">
            <div className="detail-content">
              <div className="detail-navigation">
                <button id="back" type="button" className="button text-button back-button" hidden><Icon spec="fa:Solid_ArrowLeft" className="ui-icon" />上一条</button>
              </div>
              <div className="detail-header">
                <div className="detail-heading">
                  <div id="detail-icon" hidden></div>
                  <svg className="empty-documents" viewBox="0 0 64 60" width="64" height="60" fill="none" aria-hidden="true">
                    <rect x="10" y="9" width="35" height="44" rx="6" transform="rotate(-12 27.5 31)" fill="var(--accent-soft)" stroke="var(--accent-line)" strokeWidth="1.6"/>
                    <path d="M27 5h17l12 12v30a6 6 0 0 1-6 6H27a6 6 0 0 1-6-6V11a6 6 0 0 1 6-6Z" fill="var(--paper)" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/>
                    <path d="M44 6v8a3 3 0 0 0 3 3h8" stroke="currentColor" strokeWidth="1.8"/>
                    <path d="M36 20h7l-4 9h6L34 43l3-11h-6Z" fill="currentColor"/>
                  </svg>
                  <div className="detail-heading-copy">
                    <div className="detail-label"><span id="detail-type" hidden></span><span id="detail-meta" hidden></span></div>
                    <h2 id="detail-title" tabIndex="-1">未打开文档</h2>
                    <p className="muted" id="detail-description"></p>
                  </div>
                </div>
                <div className="detail-buttons" id="detail-buttons" hidden>
                  <button className="button primary" id="edit-item" type="button" hidden><Icon spec="fa:Solid_PenRuler" className="ui-icon" />打开设计器</button>
                  <a id="download" className="button secondary" hidden><Icon spec="fa:Solid_Download" className="ui-icon" />下载 JSON</a>
                  <button className="button secondary" id="prepare" type="button"><Icon spec="fa:Solid_CloudUploadAlt" className="ui-icon" /><span data-button-label="">准备发布</span></button>
                </div>
              </div>
              <div id="panel-locations" />
              <div id="editor-start">
                <button type="button" id="start-search" className="button secondary" aria-controls="quick-query">
                  <Icon spec="fa:Solid_Search" className="ui-icon" />搜索资源和草稿<kbd aria-hidden="true">Ctrl K</kbd>
                </button>
                <button type="button" id="start-new" className="button text-button"><Icon spec="fa:Solid_Plus" className="ui-icon" />新建动作</button>
                <button type="button" id="start-import" className="button text-button"><Icon spec="fa:Solid_FileImport" className="ui-icon" />导入 JSON</button>
              </div>
              <p id="viewer-status" className="viewer-status" role="status" hidden></p>
              <button className="button secondary" id="retry-view" type="button" hidden>重试读取</button>
              <div id="viewer"></div>
              <div className="release-success" id="release-result" hidden>
                <strong id="release-message"></strong>
                <a id="release-link" target="_blank" rel="noopener noreferrer">打开 Quicker 分享页 ↗</a>
              </div>
            </div>
          </section>
          <section id="studio" className="studio" aria-label="Quicker 设计器" hidden>
            <nav className="st-mobile" aria-label="设计器面板">
              <button data-pane="flow">流程</button>
              <button data-pane="variables">变量</button><button data-pane="inspector">属性</button>
            </nav>
            <section className="st-center" aria-label="程序">
              <nav className="st-scopes" id="st-scopes" aria-label="程序标签"></nav>
              <div className="st-toolbar" id="st-toolbar"></div>
              <div className="st-canvas" id="st-canvas" tabIndex="0" aria-label="步骤列表"></div>
              <section className="st-properties" id="st-meta" aria-label="程序属性" hidden></section>
            </section>
            <aside className="st-inspector" aria-label="变量和属性">
              <div className="pane-resizer" id="var-resizer" role="separator" aria-label="调整变量栏宽度" aria-orientation="vertical" tabIndex="0"></div>
              <section className="st-variables" id="st-variables" aria-label="变量列表"></section>
              <nav className="st-tabs" id="st-properties-tabs"></nav>
              <div className="st-properties" id="st-properties"></div>
            </aside>
            <p className="st-message" id="st-message" role="status" hidden></p>
          </section>
        </section>
      </div>
    </section>
  );
}
