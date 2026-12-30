import { Icon, SymbolIcon } from './ui.js';
import { kinds } from './model.js';
import { t } from './i18n.js';

export function Sidebar({ actions, ready, busy, resources, view, chats, currentChat, recent, draftCount }) {
  const route = next => ({
    disabled: !ready,
    'aria-current': view === next ? 'page' : undefined,
    onClick: () => actions.navigate(next),
  });
  return <>
    <aside id="home-nav" aria-label="工作区">
      <nav className="home-links" aria-label="工作区">
        <div className="rail-chat">
          <button id="home-link" className="rail-action" type="button" onClick={actions.toChat} disabled={!ready} title="返回 Agent 首页"><Icon spec="fa:Regular_CommentDots" className="ui-icon" />返回对话</button>
          <button id="home-new" className="rail-action" type="button" onClick={actions.newChat} disabled={!ready || busy} title="新对话" aria-label="新对话"><SymbolIcon name="compose" /><span>新对话</span></button>
        </div>
        <div className="rail-editor">
          <button id="home-editor" className="rail-action" type="button" {...route('editor')}><SymbolIcon name="code" />编辑器</button>
          <div className="new-resource">
            <button type="button" id="new-document" aria-haspopup="menu" aria-expanded="false" aria-controls="new-menu" title="新建资源" aria-label="新建资源" disabled={!ready}><Icon spec="fa:Solid_Plus" className="ui-icon" /></button>
            <div id="new-menu" role="menu" aria-label="新建" hidden>
              <button role="menuitem" type="button" data-create="1"><Icon spec="fa:Solid_Bolt" className="ui-icon" />组合动作</button>
              <button role="menuitem" type="button" data-create="2"><Icon spec="fa:Solid_Cubes" className="ui-icon" />独立子程序</button>
              <button role="menuitem" type="button" data-create="11"><Icon spec="fa:Solid_Th" className="ui-icon" />动作页</button>
              <button role="menuitem" type="button" data-create="3"><Icon spec="fa:Solid_Terminal" className="ui-icon" />文本指令</button>
            </div>
          </div>
        </div>
        <button id="home-panels" className="rail-action" type="button" {...route('panels')} aria-controls="scene-browser"><SymbolIcon name="panels" />面板管理</button>
        <button id="home-scenes" className="rail-action" type="button" {...route('scenes')} aria-controls="scene-browser"><SymbolIcon name="layers" />场景浏览</button>
        <button id="mcp-open" {...route('mcp')} type="button" className="rail-action" aria-controls="mcp-workspace"><SymbolIcon name="plug" />MCP 工作台</button>
        <button id="home-batch" className="rail-action" type="button" disabled={!ready || busy} onClick={actions.openBatch} aria-haspopup="dialog"><Icon spec="fa:Solid_LayerGroup" className="ui-icon" />批量更新与发布</button>
        <a id="home-feedback" className="rail-action" href="/feedback" target="_blank" rel="noopener"><Icon spec="fa:Regular_CommentDots" className="ui-icon" />反馈与 Webhook</a>
        <button id="resources-tab" className="rail-action" type="button" aria-expanded={resources} disabled={!ready} onClick={() => actions.showResources(!resources)} aria-controls="catalog"><SymbolIcon name="folder" />资源管理<Icon spec="fa:Solid_ChevronDown" className="ui-icon" /></button>
      </nav>
      <div className="catalog" id="catalog" hidden={!resources}>
        <div id="resource-pane">
          <section id="cloud-catalog" aria-label="云端条目">
            <div className="catalog-heading">
              <div>
                <h1 id="workspace-title" tabIndex="-1">云端目录</h1>
                <p className="sync-status" id="sync-status" role="status">等待同步</p>
              </div>
              <button className="button secondary refresh-button" id="refresh" type="button" aria-label="刷新云端目录" title="立即检查云端更新">
                <Icon spec="fa:Solid_SyncAlt" className="ui-icon" />
              </button>
            </div>
            <div id="resource-tree"></div>
          </section>
        </div>
      </div>
      <div id="home-list" hidden={resources}>
        <section id="home-history" hidden={!chats.length}>
          <h2>最近对话</h2>
          <div id="home-threads">
            {chats.map((row, index) => <div className="home-thread" key={index}>
              <button title={row.title} disabled={busy} aria-current={row === currentChat} onClick={() => actions.selectChat(row)}>
                <Icon spec="fa:Regular_CommentDots" className="ui-icon" /><span className="home-name">{row.title}</span>
              </button>
              <button className="home-remove" disabled={busy} title={t('移除对话')} aria-label={t('移除对话「{0}」', row.title)}
                onClick={() => { if (window.confirm(t('移除对话「{0}」？此操作无法撤销。', row.title))) actions.removeChat(row); }}>
                <Icon spec="fa:Solid_Times" className="ui-icon" />
              </button>
            </div>)}
          </div>
        </section>
        <section id="home-recent" hidden={!recent?.rows.length}>
          <h2 id="home-section">{recent?.title}</h2>
          <div id="home-items">
            {recent?.rows.map(row => <button key={row.session?.key || row.key} type="button" title={row.title} onClick={() => actions.openEntry(row)}>
              <Icon spec={row.icon} fallback={kinds[row.type]?.icon || 'fa:Regular_File'} />
              <span className="home-name">{row.title}</span>
              {row.session?.dirty && <small className="home-dirty">{t('未保存')}</small>}
            </button>)}
          </div>
        </section>
      </div>
      <div className="local-files">
        <button type="button" id="st-import" disabled={!ready} className="button text-button" title="从本机导入 JSON 文件"><Icon spec="fa:Solid_FileImport" className="ui-icon" />导入 JSON</button>
        <input type="file" id="upload-json" accept=".json,application/json" hidden />
        <button type="button" id="st-files" disabled={!ready} className="button text-button" aria-haspopup="dialog"><Icon spec="fa:Solid_FolderOpen" className="ui-icon" />本机草稿<span id="draft-count" hidden={!draftCount}>{draftCount}</span></button>
        <button type="button" id="home-settings" disabled={!ready || busy} onClick={actions.settings} className="button text-button" title="模型设置" aria-label="模型设置"><Icon spec="fa:Solid_Sliders" className="ui-icon" /></button>
      </div>
      <div className="pane-resizer" id="catalog-resizer" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" tabIndex="0"></div>
    </aside>
    <button type="button" id="home-shade" onClick={actions.shade} aria-label="收起侧栏" tabIndex="-1"></button>
  </>;
}
