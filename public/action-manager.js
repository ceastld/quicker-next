import { t } from './i18n.js';
import { element as el } from './icons.js';
import { sceneTitle } from './scenes.js';
import { check, dialog, tool } from './studio-fields.js';

const title = (item) => item.title || item.id;

// ZIP 使用存储模式，每个文件均为可单独导入的原始动作 JSON。
export function archiveActions(files) {
  const encoder = new TextEncoder();
  const parts = [], directory = [];
  let offset = 0, directoryLength = 0;
  const table = Array.from({ length: 256 }, (_, value) => {
    for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
  });
  for (const { name, content } of files) {
    const path = encoder.encode(name);
    const data = encoder.encode(content);
    let crc = -1;
    for (const byte of data) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x800, true);
    header.setUint16(12, 33, true);
    header.setUint32(14, ~crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, path.length, true);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    new Uint8Array(record.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    record.setUint32(42, offset, true);
    parts.push(header, path, data);
    directory.push(record, path);
    offset += 30 + path.length + data.length;
    directoryLength += 46 + path.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directoryLength, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

export async function exportActions(entries, options, button) {
  if (!entries.length || entries.length > 50) return options.notify(t('每次最多选择 50 个动作。'), true);
  const caption = button.querySelector(':scope > span:last-child');
  const errorBox = button.closest('form')?.querySelector('[role=alert]');
  const original = caption?.textContent;
  if (errorBox) errorBox.hidden = true;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const files = [];
  const sample = options.sample();
  try {
    let bytes = 0;
    for (const item of entries) {
      if (sample !== options.sample() || !button.isConnected || button.closest('dialog:not([open])')) return;
      if (caption) caption.textContent = t('正在备份 {0}/{1}', files.length + 1, entries.length);
      const { content, truncated } = sample ? item : await options.actionApi('/api/item?' +
        new URLSearchParams({ key: item.key, etag: item.etag, view: 'designer' }));
      if (typeof content !== 'string' || truncated || (bytes += new Blob([content]).size) > 64 * 1024 * 1024) {
        throw new Error(t('备份内容过大，请减少选择或单独下载原文。'));
      }
      const name = Array.from(title(item).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).slice(0, 65).join('');
      files.push({ name: (files.length + 1) + '-' + name + '.json', content });
    }
    if (sample !== options.sample() || !button.isConnected || button.closest('dialog:not([open])')) return;
    const link = el('a');
    link.href = URL.createObjectURL(archiveActions(files));
    link.download = 'Quicker-' + new Date().toISOString().slice(0, 10) + '.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) {
    if (errorBox) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } else options.notify(error.message, true);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (caption) caption.textContent = original;
  }
}

export async function deleteCloudActions(entries, options, done) {
  if (options.sample() || !entries.length) return;
  if (entries.length > 50) return options.notify(t('每次最多选择 50 个动作。'), true);
  const selection = entries.map(({ id, etag }) => ({ id, etag }));
  let submitting = false;
  let ticket;
  const body = dialog(t('删除云端动作'), () => {
    if (!submitting && ticket && !submit.disabled && consent.checked) apply();
    return false;
  }, t('确认删除 {0} 个动作', entries.length));
  const modal = body.closest('dialog');
  const submit = modal.querySelector('[type=submit]');
  submit.disabled = true;
  const status = el('p', 'pm-summary', t('正在检查云端版本和关联位置…'));
  const list = el('ul', 'pm-diff');
  const agree = check(t('我已核对清单，确认从所有同步设备删除这些动作。'), false,
    (value) => { submit.disabled = !value || !ticket; });
  const consent = agree.querySelector('input');
  const prevent = (event) => { if (submitting) event.preventDefault(); };
  modal.addEventListener('cancel', prevent);
  modal.addEventListener('close', () => modal.removeEventListener('cancel', prevent), { once: true });
  body.append(status);
  const active = () => body.isConnected && modal.open;
  function failed(error) {
    submitting = false;
    if (!active()) return;
    for (const node of modal.querySelectorAll('button')) node.disabled = false;
    submit.hidden = submit.disabled = true;
    consent.disabled = true;
    status.className = 'notice error';
    status.textContent = error.message;
    body.append(tool(t('刷新'), 'SyncAlt', () => { modal.close(); options.refresh(); }));
  }
  async function apply() {
    submitting = true;
    for (const control of modal.querySelectorAll('button,input')) control.disabled = true;
    status.textContent = t('正在处理关联位置和云端动作…');
    try {
      const result = await options.actionApi('/api/actions/apply', { ticket, count: selection.length, confirmed: true });
      modal.close();
      done();
      options.notify(t('已删除 {0} 个云端动作。', result.count));
    } catch (error) { failed(error); }
  }
  try {
    const result = await options.actionApi('/api/actions/prepare', { selection });
    if (!active()) return;
    const { targets, panels, pages, blockers } = result.preview;
    const add = (name, value, style) => {
      const row = el('li');
      row.append(el('strong', '', name), el('span', style, value));
      list.append(row);
    };
    for (const item of targets) add(title(item) + ' · ' + item.id.slice(0, 8), t('删除云端动作'), 'pm-danger');
    for (const panel of panels) {
      const scene = options.data().scenes?.find((entry) => entry.exe === panel.sceneExe.toLowerCase());
      add(sceneTitle(scene ?? { exe: panel.sceneExe }), t('移出面板 · {0} 项', panel.ids.length));
    }
    for (const page of pages) add(title(page), t('从动作页移除 {0} 个位置', page.slots));
    for (const block of blockers) add(block.title || block.id || t('引用检查'), t(block.reason), 'pm-danger');
    body.append(list, el('small', 'st-hint', t('检查范围为已同步数据。仅按名称引用或未同步的本地规则可能无法识别。')));
    const backup = tool(t('下载所选动作备份'), 'Download', async () => {
      submit.disabled = consent.disabled = true;
      await exportActions(entries, options, backup);
      consent.disabled = false;
      submit.disabled = !ticket || !consent.checked;
    }, 'st-tool st-tint');
    body.append(backup);
    if (!result.ticket || blockers.length) {
      submit.hidden = true;
      status.className = 'notice error';
      status.textContent = t('仍有依赖或未能核实的引用，请先处理后再删除。');
      return;
    }
    ticket = result.ticket;
    status.textContent = t('删除无法在网页撤销。会先清理关联位置，再删除动作。');
    if ([...targets, ...pages].some(({ id }) => options.changedLocally(id))) {
      status.append(el('strong', '', t('部分条目有未保存的本地修改，清单按云端版本生成。')));
    }
    body.append(agree);
    submit.classList.add('pm-confirm-delete');
  } catch (error) { failed(error); }
}
