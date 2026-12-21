import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { kinds } from './model.js';
import { markerStyle } from './scenes.js';
import { Icon, renderInto } from './ui.js';

const pageSize = 160;

function Tiles({ rows, open, panelMenu }) {
  return <div className="scene-grid">
    {rows.map((row) => {
      const { item } = row;
      return <button type="button" key={row.id} className="scene-tile" onClick={() => open(row)}
        onContextMenu={(event) => panelMenu(event, item, row.sceneExe)}
        title={[item.title, row.path, item.description, t('在设计器中打开')].filter(Boolean).join('\n')}
        aria-label={row.isPinned ? t('{0}（置顶）', item.title) : undefined}>
        <Icon spec={item.icon} fallback={kinds[1].icon} />
        <span className="scene-tile-label">{item.title.replaceAll('\\n', ' ')}</span>
        {row.isPinned && <Icon spec="fa:Solid_Thumbtack" className="ui-icon" />}
      </button>;
    })}
  </div>;
}

function SectionHeading({ section, manage }) {
  return <h3 className="scene-heading">
    <Icon spec={'fa:Solid_' + section.glyph} className="ui-icon" />
    <span>{section.title}</span><small>{section.count}</small>
    {section.scene && !section.scene.managed &&
      <small className="scene-source" title={t('该场景没有新版面板配置，按原动作页显示')}>{t('来自动作页')}</small>}
    {section.scene && <button type="button" className="scene-manage" aria-label={t('管理面板 · {0}', section.title)}
      onClick={() => manage(section.scene.exe)}>
      <Icon spec="fa:Solid_Pen" className="ui-icon" />{t('管理')}
    </button>}
  </h3>;
}

function SceneBrowser({ view, opts: { active, status }, actions, position }) {
  const [limit, setLimit] = useState(position.limit);
  const scroll = useRef(null);
  const focus = useRef(null);
  useLayoutEffect(() => {
    const node = scroll.current;
    node.scrollTop = position.scroll;
    return () => { position.scroll = node.scrollTop; };
  }, [position]);
  useLayoutEffect(() => {
    position.limit = limit;
    if (focus.current !== null) {
      scroll.current.querySelectorAll('.scene-tile')[focus.current]?.focus();
      focus.current = null;
    }
  }, [limit, position]);

  const loading = status === 'loading';
  const blocks = [];
  let shown = 0;
  function tiles(entries) {
    const rows = entries.slice(0, limit - shown);
    shown += rows.length;
    return <Tiles rows={rows} open={actions.open} panelMenu={actions.panelMenu} />;
  }
  for (const section of view.sections) {
    if (shown >= limit || loading) break;
    const own = section.rows.length ? tiles(section.rows) : null;
    const groups = [];
    for (const child of section.children) {
      if (shown >= limit) break;
      groups.push(<Fragment key={child.id}>
        <h4 className="scene-group-heading" style={markerStyle(child.group)}>
          <span>{child.title}</span><small>{child.count}</small>
        </h4>
        {tiles(child.rows)}
      </Fragment>);
    }
    blocks.push(<section className="scene-block" key={section.id}>
      {section.title && <SectionHeading section={section} manage={actions.manage} />}
      {own}{groups}
    </section>);
  }
  return <>
    <header className="scene-toolbar">
      <h2>{t('场景浏览')}</h2>
      <span className="scene-total">{t('{0} / {1} 个动作', view.unique, view.total)}</span>
      {active && <button type="button" className="button text-button" onClick={actions.reset}>{t('清除筛选')}</button>}
      <button type="button" className="button secondary" onClick={actions.filters}>
        <Icon spec="fa:Solid_Filter" className="ui-icon" />{t('筛选')}
      </button>
      <button type="button" className="button secondary" onClick={() => actions.manage()}>
        <Icon spec="fa:Solid_Th" className="ui-icon" />{t('面板管理')}
      </button>
    </header>
    <div className="scene-scroll" ref={scroll}>
      {(!view.unique || loading) && <p className="scene-empty">{loading ? t('正在读取场景和分组…')
        : active ? t('没有符合筛选条件的动作。') : t('当前目录中没有动作。')}</p>}
      {blocks}
      {shown < view.count && !loading && <button type="button" className="button secondary"
        onClick={() => { focus.current = shown; setLimit(limit + pageSize); }}>
        {t('显示更多（剩余 {0} 项）', view.count - shown)}
      </button>}
    </div>
  </>;
}

// 浏览和管理复用同一个文档宿主。筛选条件变化时才重置分页与滚动位置。
export function createSceneBrowser(host, actions) {
  let position, current;
  const active = () => !host.hidden && !host.classList.contains('managing-panels');
  function render(view, opts) {
    if (!active()) return;
    if (position?.signature !== opts.signature || !position) {
      position = { signature: opts.signature, limit: pageSize, scroll: 0 };
    }
    current = { view, opts };
    renderInto(host, <SceneBrowser key={opts.signature} actions={actions} view={view} opts={opts} position={position} />);
  }
  return {
    render,
    refreshLanguage() { if (current) render(current.view, current.opts); },
    clear() { if (active()) renderInto(host, null); position = current = null; },
    hide() {
      if (active()) renderInto(host, null);
      host.hidden = true;
    },
  };
}
