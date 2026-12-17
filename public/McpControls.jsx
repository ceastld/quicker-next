import { useEffect, useRef, useState } from 'react';
import { t, locale } from './i18n.js';

const paths = {
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 12h8m-8 4h5',
  user: 'M15 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 21v-2a5 5 0 0 1 5-5h3m2 7 1-4 6-6 3 3-6 6-4 1Z',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  sliders: 'M4 7h8m4 0h4M4 17h4m4 0h8M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  plug: 'M9 3v5m6-5v5M5 8h14m-12 0v4a5 5 0 0 0 10 0V8m-5 9v4',
  key: 'M14 13a5.5 5.5 0 1 0-3-3L3 18v3h4v-3h3v-2zM17 7h.01',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16H3V5a2 2 0 0 1 2-2h10v2',
  plus: 'M12 5v14M5 12h14', arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 6 6 6-6 6',
  check: 'm5 12 5 5L20 7', link: 'm10 14 4-4M8 11l-3 3a4 4 0 0 0 6 6l3-3M16 13l3-3a4 4 0 0 0-6-6l-3 3',
  reload: 'M20 9a8.5 8.5 0 1 0 .2 5M20 4v5h-5', code: 'm6 7-5 5 5 5m12-10 5 5-5 5M14 4l-4 16',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z', shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM9 12l2 2 4-5',
  eye: 'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  close: 'M6 6l12 12M6 18 18 6', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
};

export function Glyph({ name }) {
  return <svg viewBox="0 0 24 24" className="mcp-line" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function stamp(time, full = false) {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', ...(full && { timeStyle: 'short' }) }).format(time);
}

export function Button({ className = '', icon, label, children, ...props }) {
  return <button type="button" className={'mc-btn ' + className} {...props}>
    {icon && <Glyph name={icon} />}{label && t(label)}{children}
  </button>;
}

export function Card({ title, action, className = '', children }) {
  return <div className={'mc-card ' + className}>
    <div className="mc-heading"><h2>{t(title)}</h2>{action}</div>{children}
  </div>;
}

export function Copy({ label, text, report, className = 'mc-quiet' }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      report(t('已复制'));
      setCopied(true);
    } catch { report(t('复制失败，请检查剪贴板权限。')); }
  }
  return <Button label={label} title={t(label)} className={className} onClick={copy} icon={copied ? 'check' : 'copy'} />;
}

export function Confirm({ label, text, confirm, disabled }) {
  const [asked, setAsked] = useState(false);
  const trigger = useRef(null);
  if (!asked) return <button disabled={disabled} ref={trigger} type="button" className="mc-btn mc-danger" onClick={() => setAsked(true)}>{t(label)}</button>;
  return <div className="mc-confirm"><span>{t(text)}</span>
    <Button autoFocus label="取消" onClick={() => { setAsked(false); requestAnimationFrame(() => trigger.current?.focus()); }} />
    <Button disabled={disabled} label="确认" className="mc-danger" onClick={() => { setAsked(false); confirm(); }} />
  </div>;
}
