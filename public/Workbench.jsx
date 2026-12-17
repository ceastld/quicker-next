import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Toolbar } from './Toolbar.jsx';
import { Login } from './Login.jsx';
import { Sidebar } from './Sidebar.jsx';
import { Documents } from './Documents.jsx';
import { PublishingDialogs } from './Dialogs.jsx';
import { Chat } from './Chat.jsx';
import { Icon } from './ui.js';

export function Workbench({ start }) {
  const actions = useRef({}).current;
  const [state, setState] = useState({ expanded: true, ready: false, chats: [], tabs: [], view: 'agent' });
  useEffect(() => {
    const update = patch => setState(previous => ({ ...previous, ...patch }));
    start(actions, update).catch(error => update({ notice: error.message, error: true, loading: false }));
  }, [start, actions]);
  useLayoutEffect(() => {
    document.body.classList.toggle('home-expanded', state.expanded);
    document.body.classList.toggle('opening', !!state.loading);
  }, [state.expanded, state.loading]);
  return <>
    <Toolbar {...state} actions={actions} />
    <main>
      <div className={'notice' + (state.error ? ' error' : '')} id="notice" hidden={!state.notice}>
        <span id="notice-message" role="status">{state.notice}</span>
        <button type="button" id="close-notice" aria-label="关闭提示" onClick={() => actions.dismiss?.()}>
          <Icon spec="fa:Solid_Times" className="ui-icon" />
        </button>
      </div>
      <Login actions={actions} />
      <Sidebar {...state} actions={actions} />
      <section id="mcp-workspace" aria-labelledby="mcp-title" hidden />
      <Documents {...state} actions={actions} />
      <Chat ready={state.ready} onStarter={actions.starter} />
    </main>
    <dialog id="studio-dialog" aria-labelledby="st-dialog-title" />
    <PublishingDialogs />
  </>;
}
