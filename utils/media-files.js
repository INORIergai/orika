'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const config = require('./config');

const extensions = new Set([
  ...(config.allowedVideoExt || []), '.mp4', '.mkv', '.avi', '.mov', '.ts', '.m2ts', '.webm', '.m4v',
  '.flv', '.wmv', '.rmvb', '.mpg', '.mpeg', '.iso', '.strm', '.pdf', '.epub', '.mobi', '.azw3',
  '.txt', '.doc', '.docx', '.rtf', '.cbz', '.cbr', '.zip', '.rar'
].map(x => x.toLowerCase()));
const roots = ['scanFolders', 'animeFolders', 'filmFolders', 'cartoonFolders', 'comicFolders', 'novelFolders'];
const key = s => process.platform === 'win32' ? s.toLowerCase() : s;
const posterSuffix = /^(.*?)(-poster)?\.(jpg|jpeg|png|webp|gif)$/i;

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// 只允许操作已登记的真实媒体文件，缓存目录、链接和扫描根本身不在范围内。
function mediaFiles(file, keys = roots) {
  if (!file || !path.isAbsolute(file) || !extensions.has(path.extname(file).toLowerCase()))
    throw new Error('仅支持扫描目录中的本地媒体文件');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error('原文件不存在或不是普通文件，请检查磁盘或重新扫描');
  const real = fs.realpathSync.native(file);
  const allowed = keys.some(k => [].concat(config[k] || []).some(root => {
    if (!root || !path.isAbsolute(root) || !inside(root, file)) return false;
    try { return inside(fs.realpathSync.native(root), real); } catch { return false; }
  }));
  if (!allowed) throw new Error('文件不在已配置的媒体目录内');

  const { dir, name, base, ext } = path.parse(file);
  const entries = fs.readdirSync(dir);
  if (/^(poster|folder|cover|fanart)$/i.test(name) && entries.some(x => x !== base && extensions.has(path.extname(x).toLowerCase())))
    throw new Error('当前文件名与共享封面同名，无法区分归属');
  const other = new Set(entries.filter(f => key(f) !== key(base) && extensions.has(path.extname(f).toLowerCase()))
    .map(f => key(path.parse(f).name)));
  const sides = [], associated = new Set();
  for (const f of entries) {
    const match = posterSuffix.exec(f) || /^(.*)\.nfo$/i.exec(f);
    if (!match) continue;
    const stem = path.parse(f).name;
    associated.add(key(stem));
    associated.add(key(match[1]));
    if (key(stem) !== key(name) && key(match[1]) !== key(name)) continue;
    if (other.has(key(stem)) || other.has(key(match[1])) || other.has(key(name)))
      throw new Error('多部作品可能共用 ' + f + '，请先分开存放');
    const source = path.join(dir, f);
    if (!fs.lstatSync(source).isFile()) throw new Error('关联文件不是普通文件：' + f);
    sides.push({ source, suffix: f.slice(name.length), nfo: /\.nfo$/i.test(f) });
  }
  return { file, name, dir, ext, sides, other, associated };
}

// 同目录暂存旧文件，SQLite 写入或磁盘操作失败时按相反顺序恢复。
function editFiles(db, action) {
  const undo = [], retired = [];
  function move(from, to) {
    if (fs.lstatSync(to, { throwIfNoEntry: false })) throw new Error('目标文件已存在：' + path.basename(to));
    fs.renameSync(from, to);
    undo.push(() => fs.renameSync(to, from));
  }
  function remove(file) {
    const temp = path.join(path.dirname(file), '.orika-' + randomUUID() + '.tmp');
    move(file, temp);
    retired.push(temp);
  }
  function write(file, data) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile()) throw new Error('不能覆盖目录或链接');
      remove(file);
    }
    const fd = fs.openSync(file, 'wx');
    undo.push(() => fs.unlinkSync(file));
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
  }
  let result;
  try {
    const run = () => action({ move, remove, write });
    result = db ? db.transaction(run)() : run();
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { restore(); } catch (e) { error.message += '；恢复失败：' + e.message; }
    }
    throw error;
  }
  for (const file of retired) {
    try { fs.unlinkSync(file); } catch (e) { throw new Error('更改已提交，清理暂存文件失败：' + e.message); }
  }
  return result;
}

function renameFiles(files, media, stem) {
  if (typeof stem !== 'string' || !stem || stem.length > 180 || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(stem) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem))
    throw new Error('文件名无效');
  const next = path.join(media.dir, stem + media.ext);
  if (next === media.file) return next;
  if (media.other.size && /^(poster|folder|cover|fanart)$/i.test(stem)) throw new Error('目标名称可能与共享海报冲突');
  if (media.other.has(key(stem))) throw new Error('目标名称与同目录其他作品冲突');
  if (media.associated.has(key(stem))) throw new Error('目标名称已有海报或 NFO，请更换名称');
  if (!files) return next; // 预览与执行共用同一套冲突检查。
  files.move(media.file, next);
  for (const side of media.sides) files.move(side.source, path.join(media.dir, stem + side.suffix));
  return next;
}

function updatePosterReference(files, media, name) {
  const nfo = media.sides.find(s => s.nfo);
  if (!nfo) return;
  const { editNfo } = require('./nfo_utils');
  files.write(nfo.source, editNfo(nfo.source, { posterPath: name }, ['posterPath']));
}

function savePoster(file, buffer, db, update) {
  const media = mediaFiles(file);
  const format = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff ? 'jpg'
    : buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png'
    : buffer.toString('ascii', 0, 3) === 'GIF' ? 'gif'
    : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : '';
  if (!format) throw new Error('无效的海报图片');
  if (media.other.has(key(media.name))) throw new Error('同名作品共用封面，请先分开存放');
  const dest = path.join(media.dir, media.name + '.' + format);
  return editFiles(db, files => {
    for (const s of media.sides) if (!s.nfo && s.source !== dest) files.remove(s.source);
    files.write(dest, buffer);
    updatePosterReference(files, media, path.basename(dest));
    if (update) update();
    return dest;
  });
}

module.exports = { mediaFiles, editFiles, renameFiles, savePoster, updatePosterReference };
