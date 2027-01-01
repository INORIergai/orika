const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

/**
 * 解析 NFO 元数据文件
 * @param {string} nfoPath NFO文件路径
 * @returns {Object|null} 解析后的元数据对象
 */
function parseNfo(nfoPath) {
    try {
        if (!fs.existsSync(nfoPath)) return null;
        const xml = fs.readFileSync(nfoPath, 'utf8');
        const $ = cheerio.load(xml, { xml: true });

        // 提取核心字段，缺失则留空
        const getText = (selector) => {
            const el = $(selector);
            return el.length ? el.text().trim() : '';
        };

        // 演员列表
        const actors = [];
        $('actor name').each((_, el) => {
            const name = $(el).text().trim();
            if (name) actors.push(name);
        });

        // 标签/类型列表
        const genres = [];
        $('genre, tag').each((_, el) => {
            const name = $(el).text().trim();
            if (name && !genres.includes(name)) genres.push(name);
        });

        return {
            title: getText('title'),
            originalTitle: getText('originaltitle'),
            num: getText('num') || getText('id'),
            maker: getText('maker') || getText('studio'),
            releaseDate: getText('release') || getText('premiered') || getText('year'),
            overview: getText('plot') || getText('outline'),
            director: getText('director'),
            series: getText('set name') || getText('series'),
            label: getText('label'),
            actors,
            genres,
            runtime: parseInt(getText('runtime')) || 0,
            thumb: getText('thumb')
        };
    } catch (e) {
        console.log(`NFO解析失败: ${path.basename(nfoPath)}`, e.message);
        return null;
    }
}

/**
 * 在视频同目录查找封面图
 * @param {string} videoPath 视频文件路径
 * @returns {string|null} 封面图路径
 */
function findLocalCover(videoPath) {
    const dir = path.dirname(videoPath);
    const stem = path.basename(videoPath, path.extname(videoPath));

    // 同名/文件级候选：任何目录都安全
    const stemCandidates = [
        `${stem}.jpg`,
        `${stem}.jpeg`,
        `${stem}.png`,
        `${stem}.webp`,
        `${stem}.gif`,
        `${stem}-poster.jpg`,
        `${stem}-fanart.jpg`
    ];
    // 目录级候选（poster.jpg 等）：round37 #3 修复 —— 在扁平目录（一个目录 N 部影片）
    // 里，这份 poster.jpg 只属于其中一部影片，谁都能认领的话就会出现
    // 「几百部影片共用同一张封面」。只有在单影片目录里才让它生效。
    const dirCandidates = ['poster.jpg', 'folder.jpg', 'fanart.jpg', 'cover.jpg'];
    const candidates = isSingleVideoDir(dir, videoPath)
        ? stemCandidates.concat(dirCandidates)
        : stemCandidates;

    for (const name of candidates) {
        const fullPath = path.join(dir, name);
        if (fs.existsSync(fullPath)) {
            return fullPath;
        }
    }
    return null;
}

/**
 * round37 #3：判断目录是否「单影片目录」（目录里视频文件数 <= 1）。
 * 用来守卫目录级 sidecar（poster.jpg/folder.jpg）的读取与写入。
 * 目录读不了时按单影片处理（保守沿用旧行为，不能因守卫把封面功能弄挂）。
 */
function isSingleVideoDir(dir, selfPath) {
    try {
        const config = require('./config');
        const exts = new Set(((config.allowedVideoExt && config.allowedVideoExt.length)
            ? config.allowedVideoExt
            : ['.mp4', '.mkv', '.avi', '.rmvb', '.wmv', '.mov', '.flv', '.ts', '.m4v', '.webm', '.rm', '.mpg', '.mpeg']
        ).map(e => String(e).toLowerCase()));
        let count = 0;
        for (const it of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!it.isFile()) continue;
            if (exts.has(path.extname(it.name).toLowerCase())) {
                count++;
                if (count > 1) return false;
            }
        }
        return true;
    } catch (e) {
        return true;
    }
}

/**
 * 生成标准 NFO 元数据文件（兼容 OpenAver / Kodi / Jellyfin）
 * @param {Object} data 影片元数据
 * @param {string} nfoPath 输出 NFO 文件路径
 */
function buildNfo(data) {
    const escapeXml = (str) => {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    };

    const title = escapeXml(data.title || '');
    const originalTitle = escapeXml(data.originalTitle || data.title || '');
    const num = escapeXml(data.avid || data.num || '');
    const maker = escapeXml(data.producer || data.maker || '');
    const release = escapeXml(data.releaseDate || '');
    const plot = escapeXml(data.overview || '');
    const director = escapeXml(data.director || '');
    const series = escapeXml(data.serial || data.series || '');
    const runtime = data.duration ? Math.round(data.duration) : 0;
    const thumb = escapeXml(data.posterPath || '');

    // 演员
    const actors = data.actresses || data.actors || [];
    const actorsXml = actors.map(a => {
        const name = escapeXml(typeof a === 'string' ? a : (a.name || ''));
        if (!name) return '';
        return `  <actor>\n    <name>${name}</name>\n  </actor>`;
    }).filter(Boolean).join('\n');

    // 标签
    const genres = data.genres ? (Array.isArray(data.genres) ? data.genres : String(data.genres).split(',')) : [];
    const genresXml = genres.map(g => {
        const name = escapeXml(g.trim());
        return name ? `  <genre>${name}</genre>` : '';
    }).filter(Boolean).join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<movie>
  <title>${title}</title>
  <originaltitle>${originalTitle}</originaltitle>
  <num>${num}</num>
  <id>${num}</id>
  <maker>${maker}</maker>
  <studio>${maker}</studio>
  <release>${release}</release>
  <premiered>${release}</premiered>
  <year>${release ? release.substring(0, 4) : ''}</year>
  <director>${director}</director>
  <set>
    <name>${series}</name>
  </set>
  <series>${series}</series>
  <runtime>${runtime}</runtime>
  <plot>${plot}</plot>
  <outline>${plot}</outline>
  <thumb>${thumb}</thumb>
${actorsXml}
${genresXml}
</movie>`;

    return xml;
}

// 只替换本次编辑的字段，保留外部播放器写入的评分、附件及其他扩展信息。
function editNfo(nfoPath, data, fields) {
    const original = fs.existsSync(nfoPath) ? fs.readFileSync(nfoPath, 'utf8') : buildNfo(data);
    const $ = cheerio.load(original, { xml: true });
    const root = $.root().children('movie');
    if (root.length !== 1) throw new Error('无法识别已有 NFO，已保留原文件');
    const mapping = {
        title: ['title'], originalTitle: ['originaltitle'], releaseDate: ['release', 'premiered'],
        overview: ['plot', 'outline'], producer: ['maker', 'studio'], director: ['director'],
        serial: ['series'], posterPath: ['thumb'], rating: ['userrating'], note: ['note'],
        watched: ['watched'], favorite: ['favorite']
    };
    for (const field of fields) {
        for (const tag of mapping[field] || []) {
            const existing = root.children(tag).first();
            const node = existing.length ? existing : $('<' + tag + '/>').appendTo(root);
            node.text(String(data[field] ?? ''));
        }
        if (field === 'releaseDate') root.children('year').text((data.releaseDate || '').slice(0, 4));
        if (field === 'serial') root.children('set').children('name').text(data.serial || '');
        if (field === 'tags') {
            root.children('genre,tag').remove();
            for (const label of data.genres) $('<genre/>').text(label).appendTo(root);
        }
        if (field === 'actresses') {
            root.children('actor').remove();
            for (const name of data.actresses) $('<actor/>').append($('<name/>').text(name)).appendTo(root);
        }
    }
    return $.xml();
}

function generateNfo(data, nfoPath) {
    const xml = buildNfo(data);
    const dir = path.dirname(nfoPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(nfoPath, xml, 'utf8');
    return nfoPath;
}

module.exports = { parseNfo, findLocalCover,
    isSingleVideoDir, generateNfo, editNfo };