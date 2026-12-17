import { t } from './i18n.js';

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

export async function exportActions(entries, options, active, progress) {
  if (!entries.length || entries.length > 50) throw new Error(t('每次最多选择 50 个动作。'));
  const files = [];
  const sample = options.sample();
  let bytes = 0;
  for (const item of entries) {
    if (sample !== options.sample() || !active()) return;
    progress(t('正在备份 {0}/{1}', files.length + 1, entries.length));
    const { content, truncated } = sample ? item : await options.actionApi('/api/item?' +
      new URLSearchParams({ key: item.key, etag: item.etag, view: 'designer' }));
    if (typeof content !== 'string' || truncated || (bytes += new Blob([content]).size) > 64 * 1024 * 1024) {
      throw new Error(t('备份内容过大，请减少选择或单独下载原文。'));
    }
    const name = Array.from(title(item).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).slice(0, 65).join('');
    files.push({ name: (files.length + 1) + '-' + name + '.json', content });
  }
  if (sample !== options.sample() || !active()) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(archiveActions(files));
  link.download = 'Quicker-' + new Date().toISOString().slice(0, 10) + '.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
