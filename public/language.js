import { languages, locale, setLocale, t } from './i18n.js';
import { icon } from './icons.js';

export function languagePicker(update, report) {
  const toggle = document.getElementById('language-toggle');
  const menu = document.getElementById('language-options');
  const holder = toggle.parentElement;
  const choices = [];
  function render() {
    document.getElementById('language-name').textContent = { 'zh-CN': '中文', en: 'EN', ja: '日本語', ko: '한국어' }[locale()];
    toggle.title = [t('语言'), languages[locale()]].join(' · ');
    toggle.setAttribute('aria-label', toggle.title);
    for (const item of choices) item.setAttribute('aria-checked', String(item.lang === locale()));
  }
  function show(open) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) choices.find((item) => item.lang === locale()).focus();
  }
  for (const [code, name] of Object.entries(languages)) {
    const item = document.createElement('button');
    item.type = 'button';
    item.lang = code;
    item.setAttribute('role', 'menuitemradio');
    item.append(name, icon('fa:Solid_Check', '', 'ui-icon'));
    item.onclick = async () => {
      show(false);
      toggle.focus();
      if (code === locale()) return;
      toggle.disabled = true;
      try {
        try { await setLocale(code, true); }
        catch { report(t('语言包加载失败，请重试。')); return; }
        render();
        update();
      } finally { toggle.disabled = false; }
    };
    choices.push(item);
    menu.append(item);
  }
  toggle.onclick = () => show(menu.hidden);
  holder.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      show(false);
      toggle.focus();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (menu.hidden) show(true);
      else choices[(choices.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  const dismiss = (event) => { if (!holder.contains(event.target) && !menu.hidden) show(false); };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  render();
}
