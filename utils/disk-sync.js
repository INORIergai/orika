'use strict';

const { mediaFiles, editFiles, renameFiles } = require('./media-files');
const path = require('path');
const VIDEO_TYPES = new Set(['jav', 'film', 'cartoon', 'anime']);
const { editNfo } = require('./nfo_utils');
const { getMovieById, getMovieActresses, db } = require('./db');


// round133：真实文件名里有大量「非标准连字符」（U+2011 不断行连字符最常见，
// 形如 `WAAA‑674`），只认 ASCII `-` 会导致番号前缀认不出来、生成 `WAAA‑674 WAAA‑674 …`
// 这种重复名。统一归一成 ASCII `-`（U+2015 长破折号保留，它在日文标题里是正常标点）。
const DASH_NORM = /[\u2010\u2011\u2012\u2013\u2014\u2212\uFF0D]/g;

function sanitizeStem(s) {
    return String(s == null ? '' : s)
        .replace(DASH_NORM, '-')
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** 标题开头若自带番号（"MNGS-072 片名"），返回番号正文结束位置 + 其后分隔符结束位置 */
function avidPrefixPos(value, avid) {
    const s = String(value || '');
    const na = String(avid || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s || !na) return null;
    if (s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, na.length) !== na) return null;
    let seen = 0, end = 0;
    for (let i = 0; i < s.length; i++) {
        if (/[A-Z0-9]/i.test(s[i])) { seen++; if (seen === na.length) { end = i + 1; break; } }
    }
    if (!end) return null;
    let after = end;
    while (after < s.length && /[\s\-–—_·|]/.test(s[after])) after++;
    return { end, after };
}

/**
 * 生成「番号 标题」文件名主干，规则与前端 suggestFileNameStem / round47 自动重命名一致。
 * 缺谁都行：有番号没标题 → 只要番号；只有标题 → 只要标题。
 *
 * ★ round133：真实库里有 610 条标题自带 `[番号]` 前缀（形如
 *   `[ABP-367](ABP-367)俺だけの尻コス娘`），旧逻辑只砍「开头裸番号」，
 *   结果生成 `ABP-367 ](ABP-367)俺だけ...` 这种更糟的名字（批量改名预演里
 *   535 条番号重复、446 条括号残片）。这里先在标题里把番号的各种包裹形态剥干净。
 */
function planStem(avidRaw, titleRaw) {
    const avid = sanitizeStem(avidRaw);
    let title = stripAvidNoise(sanitizeStem(titleRaw), avid);
    if (avid && title) {
        const p = avidPrefixPos(title, avid);
        if (p) title = title.slice(p.end).replace(/^[\s\-–—_·|]+/, '').trim();
    }
    const stem = sanitizeStem(avid && title ? (avid + ' ' + title) : (avid || title));
    // 与前端/rename-service 保持同一长度闸（Windows 路径总长保护）
    return stem.slice(0, 180).trim().replace(/[.\s]+$/, '');
}

/**
 * 把标题里「被 []【】()（） 包裹的番号」和「开头的裸番号」全部剥掉。
 * 只在能匹配到该片番号时才动手 —— 绝不误删正常标题内容。
 * 反复剥到稳定，处理 `[ABP-367](ABP-367)标题` 这种多层包裹。
 */
function stripAvidNoise(title, avid) {
    let s = String(title || '').trim();
    const na = String(avid || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s || na.length < 3) return s;
    // 番号宽松匹配：每个字符之间允许 - _ 空格（ABP-367 / ABP 367 / ABP367 都能命中）
    const loose = na.split('').map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[-_ ]?');
    const wrapped = new RegExp('[\\[【(（]\\s*' + loose + '\\s*[\\]】)）]', 'gi');
    const bareHead = new RegExp('^\\s*' + loose + '[\\s\\-_·|]*', 'i');
    for (let i = 0; i < 5; i++) {
        const before = s;
        s = s.replace(wrapped, ' ').replace(bareHead, ' ').replace(/\s+/g, ' ').trim();
        s = s.replace(/^[\s\-–—_·|]+/, '').trim();
        if (s === before) break;
    }
    return s;
}


function editMetadata(ids, field, update) {
    return editFiles(db, files => {
        const result = update();
        for (const id of ids) syncOneMovie(id, { renameFile: false, fields: [field] }, files);
        return result;
    });
}

function syncOneMovie(id, opts = {}, pending) {
    function apply(files) {
        const movie = getMovieById.get(id);
        if (!movie) throw new Error('作品不存在');
        const media = mediaFiles(movie.filePath);
        const stem = opts.newFileStem ?? (opts.renameFile === false ? media.name : planStem(movie.avid, movie.title) || media.name);
        if (media.other.has(process.platform === 'win32' ? media.name.toLowerCase() : media.name)) throw new Error('同名作品共用 NFO，请先分开存放');
        const dest = renameFiles(files, media, stem);
        const newFileName = path.basename(dest);
        const renamed = dest !== movie.filePath;
        if (renamed) {
            const { cleanMovieName } = require('./poster-fetcher');
            db.prepare('UPDATE movies SET filePath = ?, fileName = ?, cleanName = ? WHERE id = ?')
                .run(dest, newFileName, cleanMovieName(newFileName), id);
        }
        const actresses = getMovieActresses.all(id).map(a => a.name).filter(Boolean);
        const genres = db.prepare('SELECT t.name FROM movie_tag mt JOIN tags t ON t.id = mt.tagId WHERE mt.movieId = ?')
            .all(id).map(t => t.name);
        const poster = media.sides.find(s => !s.nfo);
        const side = media.sides.find(s => s.nfo);
        const nfoPath = side && !renamed ? side.source : path.join(media.dir, stem + '.nfo');
        const fields = opts.fields || ['title', 'originalTitle', 'releaseDate', 'overview', 'producer', 'director', 'serial', 'tags', 'actresses'];
        files.write(nfoPath, editNfo(nfoPath, { ...movie, actresses, genres,
            posterPath: poster ? stem + poster.suffix : '' }, poster ? [...fields, 'posterPath'] : fields));
        return { ok: true, renamed, oldFileName: movie.fileName, newFileName, filePath: dest, nfoPath, skipped: [] };
    }
    if (pending) return apply(pending);
    try { return editFiles(db, apply); }
    catch (e) { return { ok: false, error: e.message, skipped: [] }; }
}

/**
 * round133 · 存量文件名对齐专用：算出「最不丢信息」的目标主干。
 *
 * 与 planStem 的区别：planStem 完全以标题为准（编辑保存时用户刚改的就是标题），
 * 而存量数据里 610 条标题自带 `[番号]` 前缀、还有一批标题只剩「电车」这种残句，
 * 直接按标题重建会把原本完整的文件名（`【SONE-099】痴●に堕ちたスレンダーOL…`）砍成
 * `SONE-099 电车`。所以这里取「原文件名正文」与「标题正文」中**更完整**的一个：
 *   · 文件名正文 —— 剥离开头番号包裹后剩下的部分，通常是用户/下载源写的全名；
 *   · 标题正文 —— 剥掉 `[番号]`/`【番号】`/裸番号后的部分。
 * 长度明显更长的那个才算"更完整"（阈值 15% + 8 字，避免仅差几个字就换源）。
 */
function planMigrationTarget(movie) {
    const filePath = movie.filePath || '';
    const ext = path.extname(filePath);
    const stemNow = path.basename(filePath, ext);
    const avid = sanitizeStem(movie.avid);

    // 原名正文：先把各种包裹番号剥掉
    let bodyNow = stripAvidNoise(sanitizeStem(stemNow), avid);
    // 标题正文：
    let bodyTitle = stripAvidNoise(sanitizeStem(movie.title), avid);
    if (bodyTitle && bodyTitle.toUpperCase().replace(/[^A-Z0-9]/g, '') === avid.toUpperCase().replace(/[^A-Z0-9]/g, '')) {
        bodyTitle = '';   // 标题就是番号本身，没有额外信息
    }

    // 多分片标记：从原文件名里认 CD1/CD2/CD1A…（放宽到任意位置），避免同番号两片撞名。
    // ★ 幂等：先把正文里已有的 CD 标记摘掉，再统一追加一次；否则每跑一遍就多一个 CD1A。
    const cdMatch = String(stemNow).match(/(?:^|[^a-z])cd\s?(\d+)([a-z]?)(?![a-z0-9])/i);
    const cdPart = cdMatch ? ' CD' + cdMatch[1].toUpperCase() + (cdMatch[2] ? cdMatch[2].toUpperCase() : '') : '';
    if (cdMatch) {
        // ★ 必须在「选正文」之前摘 —— 先摘再比长度，否则 `OFJE-255CD1A` 的正文会被当成
        //   空串（只剩 CD1A），标题明明有内容却被丢掉，最后退化成 `OFJE-255 CD1A`。
        const stripCd = s => String(s).replace(/[\s\-_]*(?:cd\s?\d+[a-z]?)\s*$/i, '').trim();
        bodyNow = stripCd(bodyNow);
        bodyTitle = stripCd(bodyTitle);
    }

    let body = bodyNow;
    if (bodyTitle.length > bodyNow.length * 1.15 + 8) body = bodyTitle;
    if (!body) body = bodyTitle || bodyNow;

    const base = sanitizeStem(avid && body ? (avid + ' ' + body) : (avid || body));
    const stem = (base + cdPart).slice(0, 180).trim().replace(/[.\s]+$/, '');
    if (!stem) return null;
    return {
        ext,
        stemNow,
        targetStem: stem,
        targetFile: stem + ext,
        changed: stem !== stemNow,
        source: body === bodyTitle && bodyTitle ? 'title' : 'fileName'
    };
}

module.exports = {
    syncOneMovie,
    editMetadata,
    planStem,
    planMigrationTarget,
    stripAvidNoise,
    sanitizeStem,
    avidPrefixPos,
    VIDEO_TYPES
};
