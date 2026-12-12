import { t, preferredLanguage, setLocale, locale } from './i18n.js';

const query = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
const message = document.getElementById('result');
await setLocale(preferredLanguage()).catch(() => false);
document.documentElement.lang = locale();
try {
  const code = query.get('code');
  const state = query.get('state');
  if (!code || !state || query.has('error')) throw new Error();
  const reply = await fetch('/api/agent/alinko/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
    referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
    body: JSON.stringify({ code, state }),
  });
  if (!reply.ok || !(await reply.json()).ready) throw new Error();
  message.textContent = t('授权成功，请返回 Quicker 工作台确认关联。');
  window.close();
} catch {
  message.textContent = t('授权未完成，请关闭此窗口并返回工作台重试。');
}
