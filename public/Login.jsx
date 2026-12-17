import { useState } from 'react';
import { Icon } from './ui.js';

export function Login({ actions }) {
  const [method, setMethod] = useState('password');
  const token = method === 'token';
  function choose(next) {
    const fields = document.getElementById('login-form').elements;
    fields[next === 'password' ? 'token' : 'password'].value = '';
    setMethod(next);
  }
  return (
    <dialog className="signin" id="signin" aria-labelledby="signin-title">
      <div className="signin-content">
        <div className="dialog-header">
          <h1 id="signin-title">登录 Quicker</h1>
          <button type="button" id="close-login" className="button text-button" aria-label="关闭登录"><Icon spec="fa:Solid_Times" className="ui-icon" /></button>
        </div>
        <p className="muted">登录以查看云端动作与子程序。</p>
        <div className="switcher" aria-label="登录方式">
          <button type="button" data-method="password" aria-pressed={!token} onClick={() => choose('password')}>账号密码</button>
          <button type="button" data-method="token" aria-pressed={token} onClick={() => choose('token')}>临时令牌</button>
        </div>
        <form id="login-form" onSubmit={event => { event.preventDefault(); actions.login?.(event.nativeEvent.submitter); }} method="post" action="/api/login">
          <div className="form-fields" id="password-fields" hidden={token}>
            <label>Quicker 账号 <input name="username" disabled={token} required maxLength="256" autoComplete="username" placeholder="邮箱或用户名" /></label>
            <label>密码 <input type="password" name="password" disabled={token} required maxLength="1024" autoComplete="current-password" /></label>
          </div>
          <div className="form-fields" id="token-fields" hidden={!token}>
            <label>Quicker 临时登录令牌 <input type="password" name="token" required maxLength="8192" autoComplete="off" disabled={!token} /></label>
          </div>
          <label className="checkbox remember-session">
            <input type="checkbox" name="remember" defaultChecked aria-describedby="remember-note" />
            最长保持登录 90 天
          </label>
          <p id="remember-note">仅在个人设备上勾选。Quicker 授权过期后需重新登录。</p>
          <p id="login-notice" className="notice" role="status" hidden></p>
          <button className="button primary sign-button" type="submit"><span data-button-label="">登录</span><Icon spec="fa:Solid_ArrowRight" className="ui-icon" /></button>
        </form>
        <p className="signin-note">个人工具 · 登录请求发送给 Quicker</p>
      </div>
    </dialog>
  );
}
