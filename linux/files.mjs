import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, copyFile, cp, lstat, mkdir, readdir, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, resolve } from 'node:path';

function filename(value) {
  if (!value || value !== basename(value) || value === '.' || value === '..') throw new Error('需要不含目录的文件名');
  return value;
}

export function pathExtraction(get) {
  const path = get('path');
  if (!path) throw new Error('路径为空');
  const { dir, base, name, ext } = parse(path);
  let resultPath;
  switch (get('operation')) {
    case 'getInfo': resultPath = path; break;
    case 'changeExt': {
      const suffix = get('newExtension');
      resultPath = join(dir, filename(name + (suffix && !suffix.startsWith('.') ? '.' : '') + suffix));
      break;
    }
    case 'changeName': resultPath = join(dir, filename(get('newFileName'))); break;
    case 'changeNameWithoutExt': resultPath = join(dir, filename(get('newFileNameWithoutExt')) + ext); break;
    case 'changeDir': resultPath = join(get('newDir'), base); break;
    case 'combine':
      resultPath = ['path2', 'path3', 'path4'].map(get).filter(Boolean)
        .reduce((parent, next) => isAbsolute(next) ? next : join(parent, next), path);
      break;
    default: throw new Error('不支持的路径操作 ' + get('operation'));
  }
  return { resultPath, name: base, nameNoExt: name, path: dir, ext };
}

export function temporaryPath(get) {
  const ext = get('ext');
  if (ext && !/^\.?[\p{L}\d_-]+(?:\.[\p{L}\d_-]+)*$/u.test(ext)) throw new Error('无效的扩展名');
  return { filePath: join(tmpdir(), randomUUID() + (ext && !ext.startsWith('.') ? '.' : '') + ext) };
}

export function folderPath(get) {
  const home = homedir(), env = process.env;
  const data = env.XDG_DATA_HOME || join(home, '.local', 'share');
  const folders = {
    UserProfile: home, ApplicationData: env.XDG_CONFIG_HOME || join(home, '.config'), LocalApplicationData: data,
    Desktop: env.XDG_DESKTOP_DIR || join(home, 'Desktop'), Downloads: env.XDG_DOWNLOAD_DIR || join(home, 'Downloads'),
    MyDocuments: env.XDG_DOCUMENTS_DIR || join(home, 'Documents'), MyPictures: env.XDG_PICTURES_DIR || join(home, 'Pictures'),
    MyVideos: env.XDG_VIDEOS_DIR || join(home, 'Videos'), MyMusic: env.XDG_MUSIC_DIR || join(home, 'Music'),
    Templates: env.XDG_TEMPLATES_DIR || join(home, 'Templates'), Fonts: join(data, 'fonts'),
    InternetCache: env.XDG_CACHE_HOME || join(home, '.cache'), Programs: join(data, 'applications'),
    Startup: join(env.XDG_CONFIG_HOME || join(home, '.config'), 'autostart'),
  };
  folders.Personal = folders.MyDocuments;
  folders.DesktopDirectory = folders.Desktop;
  const key = get('folder');
  if (!Object.hasOwn(folders, key)) throw new Error('Linux 不支持目录 ' + key);
  return { path: folders[key] };
}

async function metadata(path, inspect = stat) {
  try { return await inspect(path); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

export async function pathInfo(path, { outputs, signal }) {
  const info = await metadata(path);
  const result = { isExists: Boolean(info), isFile: !!info?.isFile(), isFolder: !!info?.isDirectory(),
    fileLength: info?.isFile() ? info.size : 0, isHidden: basename(path).startsWith('.'),
    md5hash: '', sha1hash: '', sha256hash: '',
    isReadonly: Boolean(info && !(info.mode & 0o222)), editTime: info?.mtime, createTime: info?.birthtime };
  const names = new Set(outputs.map(({ key }) => key.toLowerCase()));
  const hashes = ['md5', 'sha1', 'sha256'].filter((key) => names.has(key + 'hash')).map((key) => [key, createHash(key)]);
  if (hashes.length && result.isFile) {
    for await (const chunk of createReadStream(path, { signal })) {
      for (const [, hash] of hashes) hash.update(chunk);
    }
    for (const [key, hash] of hashes) result[key + 'hash'] = hash.digest('hex');
  }
  return result;
}

function matcher(pattern) {
  if (pattern.startsWith('regex:')) return new RegExp(pattern.slice(6));
  const alternatives = pattern.split(';').filter(Boolean).map((part) => {
    if (part.startsWith('.') && !part.includes('*')) part = '*' + part;
    return part.replace(/[.+^$()|[\]{}\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  });
  return new RegExp('^(?:' + alternatives.join('|') + ')$', 'u');
}

async function enumerate(root, get, signal, dirs) {
  const pattern = matcher(get('searchPattern') || '*');
  const recursive = get('isAll'), timeout = get('timeoutSeconds');
  const end = timeout > 0 ? performance.now() + timeout * 1000 : Infinity;
  const files = [], pending = [root];
  while (pending.length) {
    signal.throwIfAborted();
    const folder = pending.pop();
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (performance.now() >= end) throw new Error('枚举目录超时');
      if (entry.isSymbolicLink()) continue;
      const full = join(folder, entry.name);
      if (recursive && entry.isDirectory()) pending.push(full);
      if ((dirs ? entry.isDirectory() : entry.isFile()) && pattern.test(entry.name)) files.push(full);
    }
  }
  return { files: files.sort() };
}

export async function fileOperation(get, { signal }) {
  const raw = get('path'), type = get('type');
  if (!raw) throw new Error('路径不能为空');
  const path = resolve(raw);
  if (type === 'enumFiles' || type === 'enumDirs') return enumerate(path, get, signal, type === 'enumDirs');
  const overwrite = get('overwrite');
  signal.throwIfAborted();
  if (type === 'makeDir') await mkdir(path, { recursive: true });
  else if (type === 'createFile') await writeFile(path, '', { flag: overwrite ? 'w' : 'wx', signal });
  else if (type === 'deleteFile') await unlink(path);
  else if (type === 'deleteEmptyFolder') await rmdir(path);
  else {
    if (!['copyTo', 'copyFile', 'copyInto', 'moveFile', 'moveInto', 'rename'].includes(type)) {
      throw new Error('不支持的文件操作 ' + type);
    }
    const dst = get('dstPath');
    if (!dst) throw new Error('目标路径不能为空');
    const source = await lstat(path);
    if (!source.isDirectory() && !source.isFile()) throw new Error('只可操作普通文件和目录');
    const into = type.endsWith('Into') || (type.endsWith('File') && (dst.endsWith('/') || (await metadata(dst))?.isDirectory()));
    if (into) await mkdir(dst, { recursive: true });
    const resultPath = into ? resolve(dst, basename(path)) : type === 'rename' ? resolve(dirname(path), dst) : resolve(dst);
    const existing = await metadata(resultPath, lstat);
    if (resultPath === path || (source.ino === existing?.ino && source.dev === existing.dev)) throw new Error('源和目标相同');
    if (existing && (!overwrite || !existing.isFile() || source.isDirectory())) throw new Error('目标已存在 ' + resultPath);
    if (type.startsWith('copy')) {
      if (source.isDirectory()) {
        await cp(path, resultPath, { recursive: true, force: false, errorOnExist: true,
          filter: async (entry) => {
            signal.throwIfAborted();
            const info = await lstat(entry);
            return info.isFile() || info.isDirectory();
          } });
      } else await copyFile(path, resultPath, overwrite ? 0 : constants.COPYFILE_EXCL);
    } else await rename(path, resultPath);
    return { resultPath };
  }
  return { resultPath: path };
}
