'use strict';
// Run with ELECTRON_RUN_AS_NODE=1 and the packaged Electron ABI.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const express = require('express');
const dev = path.resolve(__dirname, '../..');
const root = process.env.ORIKA_TEST_PAYLOAD || dev;
const load = relative => require(path.join(root, relative));
const tmp = path.join(dev, '.runtime', 'orika-705');
fs.mkdirSync(tmp, { recursive: true });
const dir = fs.mkdtempSync(path.join(tmp, 'fixture-'));
const media = path.join(dir, '库.mp4');
fs.mkdirSync(media);
process.env.CONFIG_FILE = path.join(dir, 'config.json');
process.env.CINEMAVAULT_DB_PATH = path.join(dir, 'movie.db');
process.env.CV_CACHE_ROOT = path.join(dir, 'cache');
fs.mkdirSync(path.join(dir, 'cache/posters'), { recursive: true });
fs.writeFileSync(process.env.CONFIG_FILE, JSON.stringify({
  filmFolders: [media], posterCacheDir: path.join(dir, 'cache/posters'),
  scanFolders: [], animeFolders: [], novelFolders: [], comicFolders: [], cartoonFolders: [],
  allowedVideoExt: ['.mp4', '.mkv'], ingest: { autoEnsure: false }, sources: {}, auth: {}, export: {}, editSync: { syncToDisk: false }
}));
const { db, getMovieById } = load('utils/db');
const app = express();
app.use(express.json());
app.use('/api/movie', load('routes/movie'));
app.use('/api/config', load('routes/config'));
app.use('/api/scanner', load('routes/scanner'));
app.use('/api/auth', load('routes/auth'));
// 桌面服务会合并工作台脚本，保持与正式版相同的加载顺序。
const PUBLIC_DIR = path.join(root, 'public');
const serverCode = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const bundler = serverCode.slice(serverCode.indexOf('function applyAssetStamp('), serverCode.indexOf('function sendBundle('));
const { transformLibraryHtml, getBundles } = require('node:vm').runInNewContext(
  bundler + '\n({ transformLibraryHtml, getBundles })',
  { fs, path, PUBLIC_DIR, console, CV_NO_BUNDLE: false, assetStamp: () => 'test' });
app.get('/library.html', (_, res) => res.send(transformLibraryHtml(fs.readFileSync(path.join(PUBLIC_DIR, 'library.html'), 'utf8'), 'test')));
app.get('/js/__cv-bundle.js', (_, res) => res.type('js').send(getBundles().js));
app.get('/js/__cv-bundle-defer.js', (_, res) => res.type('js').send(getBundles().defer));
app.get('/css/__cv-bundle.css', (_, res) => res.type('css').send(getBundles().css));
app.use(express.static(PUBLIC_DIR));
let browser;
const server = app.listen(0, '127.0.0.1', async () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(endpoint, body = {}, method = 'POST') {
    const response = await fetch(base + '/api/movie/' + endpoint, { method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function ok(...args) {
    const result = await request(...args);
    assert.equal(result.code, 0, result.msg);
    return result.data;
  }
  const file = name => path.join(media, name);
  function add(name, type = 'film', src = file(name)) {
    fs.writeFileSync(src, 'sample', { flag: 'wx' });
    return db.prepare('INSERT INTO movies(fileName,filePath,type,title) VALUES(?,?,?,?)')
      .run(name, src, type, path.parse(name).name).lastInsertRowid;
  }
  try {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/yoAAAAASUVORK5CYII=';
    const poster = { imageData: 'data:image/png;base64,' + png };
    const id = add('星空.mp4'), other = add('邻居.mkv');
    fs.writeFileSync(file('folder.jpg'), 'shared');
    fs.writeFileSync(file('邻居.jpg'), 'sibling');
    await ok(id + '/upload-poster', poster);
    assert.equal(fs.readFileSync(file('星空.png')).toString('base64'), png);
    const failedWrite = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (from === file('星空.mp4')) throw new Error('EACCES');
      return failedWrite(from, to);
    };
    try {
      assert.match((await request(id, {}, 'DELETE')).msg, /EACCES/);
      assert(getMovieById.get(id) && fs.existsSync(file('星空.mp4')) && fs.existsSync(file('星空.png')));
    } finally { fs.renameSync = failedWrite; }
    const saved = await ok('update/' + id, { title: '月光', overview: '原目录 <同步>' });
    assert.equal(saved.disk.filePath, file('月光.mp4'));
    const xml = name => require('cheerio').load(fs.readFileSync(file(name + '.nfo'), 'utf8'), { xml: true });
    assert.equal(xml('月光')('plot').text(), '原目录 <同步>');
    const nfo = file('月光.nfo');
    fs.writeFileSync(nfo, fs.readFileSync(nfo, 'utf8').replace('</movie>', '<custom>keep</custom></movie>'));
    await ok('favorite/' + id);
    await load('utils/agent/tools').TOOL_MAP.get('toggle_favorite').handler({ movie_id: id, favorite: false });
    assert.equal(xml('月光')('favorite').text(), '0');
    await ok('favorite/' + id);
    await ok('rating/' + id, { rating: 4 });
    await ok('note/' + id, { note: '我的 <随笔> & 测试' });
    await ok('watched/' + id);
    const doc = xml('月光');
    assert.equal(doc('custom').text(), 'keep');
    assert.equal(doc('favorite').text(), '1');
    assert.equal(doc('watched').text(), '1');
    assert.equal(doc('userrating').text(), '4');
    assert.equal(doc('note').text(), '我的 <随笔> & 测试');
    fs.writeFileSync(file('占用.nfo'), 'do not overwrite');
    assert.notEqual((await request(id + '/rename', { newName: '占用' })).code, 0);
    assert.notEqual((await request('update/' + id, { title: '占用' })).code, 0);
    assert.equal(getMovieById.get(id).title, '月光');
    assert.equal(fs.readFileSync(file('占用.nfo'), 'utf8'), 'do not overwrite');
    assert.notEqual((await request('update/' + id, { title: '取消改名', newFileStem: '占用' })).code, 0);
    assert.equal(getMovieById.get(id).title, '月光');
    assert(fs.existsSync(file('月光.mp4')));
    const renamed = await ok(id + '/rename', { newName: '月光 2' });
    assert.equal(renamed.filePath, file('月光 2.mp4'));
    assert.equal(xml('月光 2')('thumb').first().text(), '月光 2.png');
    for (const ext of ['mp4', 'png', 'nfo']) assert(fs.existsSync(file('月光 2.' + ext)));
    assert.notEqual((await request(id, { expectedPath: file('月光.mp4') }, 'DELETE')).code, 0);
    await ok(id, { expectedPath: renamed.filePath }, 'DELETE');
    assert(!getMovieById.get(id));
    for (const ext of ['mp4', 'png', 'nfo']) assert(!fs.existsSync(file('月光 2.' + ext)));
    assert.equal(fs.readFileSync(file('folder.jpg'), 'utf8'), 'shared');
    assert.equal(fs.readFileSync(file('邻居.jpg'), 'utf8'), 'sibling');
    const outside = add('outside.mp4', 'jav', path.join(dir, 'outside.mp4'));
    assert.notEqual((await request(outside, {}, 'DELETE')).code, 0);
    assert.notEqual((await request(outside + '/upload-poster', poster)).code, 0);
    assert(fs.existsSync(path.join(dir, 'outside.mp4')));
    const lost = add('暂存.mp4');
    const conflict = await ok('batch-rename', { preview: true, items: [{ id: lost, newName: '邻居' }] });
    assert.equal(conflict.results[0].code, -1);
    const sub = file('子目录');
    fs.mkdirSync(sub);
    const copy = add('暂存.mp4', 'film', path.join(sub, '暂存.mp4'));
    const duplicates = await (await fetch(base + '/api/movie/maintenance/report')).json();
    assert.equal(duplicates.data.filter(m => m.duplicate).length, 2);
    await ok(copy, { expectedPath: path.join(sub, '暂存.mp4') }, 'DELETE');
    fs.rmdirSync(sub);
    db.prepare('UPDATE movies SET favorite=1 WHERE id=?').run(lost);
    fs.renameSync(file('暂存.mp4'), file('新址.mp4'));
    const report = await (await fetch(base + '/api/movie/maintenance/report')).json();
    assert(report.data.some(m => m.id === lost && m.missing));
    assert(!report.data.some(m => m.id === outside));
    const relocation = { expectedPath: file('暂存.mp4'), filePath: file('新址.mp4') };
    assert.equal((await request(lost + '/relocate', { ...relocation, filePath: path.join(dir, 'outside.mp4') })).code, -1);
    await ok(lost + '/relocate', relocation);
    assert.equal(getMovieById.get(lost).filePath, relocation.filePath);
    assert.equal(getMovieById.get(lost).favorite, 1);
    await ok(lost, { expectedPath: relocation.filePath }, 'DELETE');
    console.log('PASS conflict preview and public-only relocation');
    const book = add('读物.epub', 'novel');
    await ok(book + '/upload-poster', poster);
    await ok(book + '/delete-poster');
    assert(!fs.existsSync(file('读物.png')));
    const ids = [other, book];
    const preview = await ok('batch', { action: 'remove-preview', ids });
    assert.deepEqual(preview.files.map(f => path.basename(f.path)), ['邻居.mkv', '邻居.jpg', '读物.epub']);
    const batch = { action: 'remove', ids, deleteFiles: true, revision: preview.revision };
    fs.writeFileSync(file('邻居.nfo'), 'added after preview');
    assert.match((await request('batch', batch)).msg, /预览后/);
    assert(fs.existsSync(file('邻居.mkv')) && getMovieById.get(other));
    fs.unlinkSync(file('邻居.nfo'));
    assert.notEqual((await request('batch', { action: 'remove-preview', ids: [book, book] })).code, 0);
    assert.notEqual((await request('batch', { ...batch, deleteFiles: false })).code, 0);
    assert.notEqual((await request(book + '/rename', { newName: '占用' })).code, 0);
    fs.renameSync(file('读物.epub'), file('离线.epub'));
    assert.notEqual((await request('batch', batch)).code, 0);
    assert.notEqual((await request(book, {}, 'DELETE')).code, 0);
    assert(getMovieById.get(book) && getMovieById.get(other) && fs.existsSync(file('邻居.mkv')));
    fs.renameSync(file('离线.epub'), file('读物.epub'));
    db.exec("CREATE TRIGGER test_fail BEFORE DELETE ON movies BEGIN SELECT RAISE(ABORT, 'fail'); END");
    assert.notEqual((await request('batch', batch)).code, 0);
    assert(fs.existsSync(file('邻居.mkv')) && fs.existsSync(file('邻居.jpg')));
    db.exec('DROP TRIGGER test_fail');
    await ok('batch', batch);
    assert.deepEqual(fs.readdirSync(media).sort(), ['folder.jpg', '占用.nfo'].sort());
    const vm = require('node:vm');
    const classic = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
    const fn = classic.slice(classic.indexOf('async function deleteMovie('), classic.indexOf('// ========== 标签管理', classic.indexOf('async function deleteMovie(')));
    const detail = add('推荐页.mp4');
    assert.equal((await (await fetch(base + '/api/scanner/export-nfo', { method: 'POST' })).json()).code, 0);
    assert.equal(xml('推荐页')('title').text(), '推荐页');
    const messages = [];
    const shared = fs.readFileSync(path.join(root, 'public/js/file-preview.js'), 'utf8');
    const remove = vm.runInNewContext(shared + '\n(' + fn + ')', {
      currentDetailMovie: getMovieById.get(detail), currentMovies: [],
      confirm: msg => msg.includes('推荐页.mp4') && msg.includes('推荐页.nfo'), fetch: (uri, init) => fetch(base + uri, init),
      showNotification: msg => messages.push(msg), refreshCurrentList() {}, closeModal() {}, updateStats() {}
    });
    await remove(detail);
    assert.deepEqual(messages, ['删除成功']);
    assert(!getMovieById.get(detail) && !fs.existsSync(file('推荐页.mp4')) && !fs.existsSync(file('推荐页.nfo')));
    console.log('PASS classic detail outside current list');
    const config = load('utils/config');
    config.update = { repo: 'INORIergai/local-acgn-app' };
    const updater = load('utils/updater');
    assert.equal(updater.updaterConfig().repo, 'INORIergai/orika');
    config.update.repo = 'test/custom';
    assert.equal(updater.updaterConfig().repo, 'test/custom');
    config.sources.zlibrary = { enabled: true };
    const ZLibrary = load('utils/crawler/zlibrary');
    const original = ZLibrary.prototype.search;
    ZLibrary.prototype.search = async () => ['a', 'b', 'b', 'c', 'd', 'x'].map(cover => ({
      title: cover === 'x' ? '数学练习册' : '星海奇谈', cover
    }));
    const candidates = await load('utils/poster-fetcher').searchAllPosters('', '星海奇谈', '01.epub', 'novel', file('01.epub'));
    ZLibrary.prototype.search = original;
    assert.deepEqual(candidates.map(v => v.url), ['a', 'b', 'c']);
    console.log('PASS update repo migration and offline novel candidate search');
    const main = fs.readFileSync(path.join(dev, 'packaging/main.js'), 'utf8');
    const gpu = main.slice(main.indexOf('const GPU_FLAG ='), main.indexOf('if (!forcedSoftware &&')) +
      main.slice(main.indexOf('let gpuCrashes ='), main.indexOf("app.on('render-process-gone'"));
    const flag = path.join(dir, '.software-render');
    function boot(forced = '0') {
      const state = { soft: false, restarts: 0 };
      const app = {
        on(event, fn) { state.crash = type => fn(null, { type, reason: 'crashed' }); },
        disableHardwareAcceleration() { state.soft = true; }, releaseSingleInstanceLock() {},
        relaunch() { state.restarts++; }, exit() {}
      };
      vm.runInNewContext(gpu, { app, fs, path, DATA_ROOT: dir, SANDBOX_OFF: false, blog() {}, killServer() {},
        process: { env: { CV_SOFTWARE_RENDER: forced }, argv: [] } });
      return state;
    }
    assert(!boot().soft && boot('1').soft);
    fs.writeFileSync(flag, new Date(Date.now() - 8 * 86400000).toISOString());
    const trial = boot();
    assert(!trial.soft);
    trial.crash('GPU');
    trial.crash('GPU');
    assert.equal(trial.restarts, 1);
    assert(boot().soft);
    console.log('PASS simulated GPU flag expiry and fallback');
    if (process.argv.includes('--ui')) {
      const { chromium } = require('playwright');
      const { execFileSync } = require('node:child_process');
      db.prepare('DELETE FROM movies WHERE id=?').run(outside);
      for (let i = 0; i < 61; i++) add('电影' + i + '.mp4');
      add('不可见1.mp4', 'jav');
      add('不可见2.mp4', 'anime');
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1536, height: 900 } });
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.context().route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== base) return route.abort();
        if (/\/api\/movie\/progress\/\d+$/.test(url.pathname) && route.request().method() === 'GET')
          await new Promise(resolve => setTimeout(resolve, 550));
        return route.continue();
      });
      await page.addInitScript(() => {
        if (!localStorage.getItem('adultNavHidden')) localStorage.setItem('orika_stage_privacy_locked', '0');
      });
      await page.goto(base + '/stage.html');
      await page.waitForSelector('#heroInfoBtn');
      assert.equal(await page.evaluate(() => ORIKA_STAGE.isPrivacyLocked()), true);
      assert.equal(await page.locator('[data-type="jav"]').first().isVisible(), false);
      assert.equal(await page.evaluate(() => ORIKA_STAGE.getItems().length), 60);
      await page.evaluate(() => document.querySelector('#launchRitualLayer')?.remove());
      page.once('dialog', d => d.accept());
      await page.click('#sectionLockBtn');
      await page.waitForFunction(() => !ORIKA_STAGE.isPrivacyLocked() && localStorage.getItem('adultNavHidden') === '0');
      assert(await page.locator('[data-type="jav"]').first().isVisible());
      await Promise.all([page.waitForEvent('load'), page.click('#sectionLockBtn')]);
      await page.waitForSelector('#heroInfoBtn');
      assert(await page.evaluate(() => ORIKA_STAGE.isPrivacyLocked() && localStorage.getItem('adultNavHidden') === '1'));
      await page.evaluate(() => ORIKA_STAGE.switchMode('wall'));
      await page.click('#wallMoreBtn');
      await page.waitForFunction(() => ORIKA_STAGE.getItems().length === 61);
      assert(await page.evaluate(() => ORIKA_STAGE.getItems().every(m => m.type === 'film')));
      await page.evaluate(() => ORIKA_STAGE.switchMode('theater'));
      const pool = page.waitForResponse(r => r.url().includes('/api/movie?') && r.url().includes('pageSize=160'));
      await page.evaluate(() => ORIKA_PLAY.open());
      assert((await pool).url().includes('privacy=exclude'));
      await page.evaluate(() => ORIKA_PLAY.close());
      console.log('PASS 61 public + 2 private, pagination and random pick');
      const movie = await page.evaluate(() => ORIKA_STAGE.getCurrentMovie());
      const sample = path.join(dir, '120.webm');
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=2:duration=120', '-c:v', 'libvpx', sample], { windowsHide: true });
      fs.copyFileSync(sample, movie.filePath);
      const generated = await load('utils/cover-fallback').autoCover(db, movie.id, { searchFirst: false });
      assert.equal(generated.ok, true, generated.error);
      const image = file(path.parse(movie.fileName).name + '.jpg');
      const cache = path.join(process.env.CV_CACHE_ROOT, 'posters', generated.posterPath);
      assert(fs.statSync(image).size > 256);
      fs.unlinkSync(cache);
      assert.equal(await load('utils/poster-recover').recoverPosterFromSource(generated.posterPath), cache);
      assert(fs.readFileSync(cache).equals(fs.readFileSync(image)));
      console.log('PASS generated cover in media directory, recovered deleted cache');
      await page.evaluate(() => document.querySelector('#launchRitualLayer')?.remove());
      await page.click('#heroPlayBtn');
      await page.waitForFunction(() => document.querySelector('#stageVideo')._movieId);
      async function stopAt(seconds) {
        const saved = page.waitForResponse(r => r.url().endsWith('/progress/' + movie.id) && r.request().method() === 'POST');
        await page.evaluate(s => {
          const video = document.querySelector('#stageVideo');
          video.pause();
          video.currentTime = s;
        }, seconds);
        await page.click('#closePlayerBtn');
        assert.equal((await (await saved).json()).code, 0);
      }
      await stopAt(42);
      const classicPlayer = await page.context().newPage();
      classicPlayer.setDefaultTimeout(7000);
      await classicPlayer.goto(base + '/library.html', { waitUntil: 'domcontentloaded' });
      await classicPlayer.evaluate(id => playMovieInline(id), movie.id);
      await classicPlayer.waitForFunction(() => document.querySelector('#videoPlayer').currentTime >= 41);
      assert(await classicPlayer.$eval('#videoPlayer', v => Math.abs(v.currentTime - 42) < 2));
      const savedLocal = classicPlayer.waitForResponse(r => r.url().endsWith('/progress/' + movie.id) &&
        r.request().method() === 'POST' && Math.abs(r.request().postDataJSON().position - 18) < 1);
      await classicPlayer.evaluate(() => {
        const video = document.querySelector('#videoPlayer');
        video.pause();
        video.currentTime = 18;
        closePlayer();
      });
      assert.equal((await (await savedLocal).json()).code, 0);
      await classicPlayer.evaluate(id => playMovieInline(id), movie.id);
      await classicPlayer.waitForFunction(() => document.querySelector('#videoPlayer').currentTime >= 17);
      await classicPlayer.close();
      await page.bringToFront();
      await page.click('#heroPlayBtn');
      await page.waitForFunction(() => document.querySelector('#stageVideo').currentTime >= 17);
      assert(await page.$eval('#stageVideo', v => Math.abs(v.currentTime - 18) < 1));
      console.log('PASS stage 42s -> workbench -> 18s -> both players');
      await stopAt(115);
      assert(!(await page.textContent('#heroPlayBtn')).includes('继续播放'));
      console.log('PASS 120s media, delayed progress, paused 42s resume and 95% completion');
      await page.click('#heroInfoBtn');
      const repair = await context.newPage();
      repair.setDefaultTimeout(9000);
      const target = await page.getAttribute('#infoHealth','href');
      assert(target.endsWith('health='+movie.id));
      fs.renameSync(movie.filePath,file('新位置.mp4'));
      await repair.goto(base+'/'+target);
      await repair.fill('#libraryHealth input',file('新位置.mp4'));
      repair.once('dialog',d=>d.accept());
      await repair.click('#libraryHealth article button');
      await repair.waitForFunction(()=>document.querySelector('#libraryHealth small')?.textContent.endsWith('新位置.mp4'));
      await repair.click('#libraryHealth article a');
      await repair.waitForFunction(()=>window.ORIKA_STAGE?.getCurrentMovie()?.fileName==='新位置.mp4');
      await repair.close();
      fs.renameSync(file('新位置.mp4'),movie.filePath);
      await ok(movie.id+'/relocate',{expectedPath:file('新位置.mp4'),filePath:movie.filePath});
      console.log('PASS real stage -> workbench repair -> focus same movie in stage');

      await page.click('#infoRenameBtn');
      await page.fill('#infoRenameInput', '改名');
      await page.click('#infoRenameBtn');
      await page.waitForFunction(() => ORIKA_STAGE.getCurrentMovie().fileName === '改名.mp4');
      assert(fs.existsSync(file('改名.mp4')));
      const cancel = page.waitForEvent('dialog').then(async d => {
        const message = d.message();
        await d.dismiss();
        assert(message.includes('改名.mp4') && message.includes('改名.jpg') && !message.includes('folder.jpg'));
      });
      await Promise.all([cancel, page.click('#infoDeleteBtn')]);
      assert(fs.existsSync(file('改名.mp4')));
      page.once('dialog', d => d.accept());
      await page.click('#infoDeleteBtn');
      await page.waitForFunction(() => !document.querySelector('#infoModalOverlay').classList.contains('open'));
      assert(!fs.existsSync(file('改名.mp4')) && !fs.existsSync(file('改名.jpg')) && !getMovieById.get(movie.id));
      assert.deepEqual(errors, []);
      console.log('PASS UI rename, cancel, confirm and actual file removal');
      const workbench = await page.getAttribute('a[href="library.html"]', 'href');
      await page.goto(base + '/' + workbench, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof confirmMovieRemoval === 'function' && typeof deleteMovie === 'function' && window.batchOps);
      assert.equal(await page.getAttribute('a[href="stage.html"]', 'href'), 'stage.html');
      const next = getMovieById.get(db.prepare("SELECT id FROM movies WHERE type='film' LIMIT 1").get().id);
      const confirm = page.waitForEvent('dialog').then(async d => {
        const message = d.message();
        await d.accept();
        assert(message.includes(next.fileName));
      });
      await Promise.all([confirm, page.evaluate(async m => { currentDetailMovie = m; await deleteMovie(m.id); }, next)]);
      assert(!fs.existsSync(next.filePath) && !getMovieById.get(next.id));
      console.log('PASS both UI entrypoints and shared file preview');
      await page.evaluate(() => document.querySelector('#healthOpen').click());
      await page.waitForSelector('#libraryHealth[open] nav button');
      await page.evaluate(() => document.querySelector('#libraryHealth').close());
      console.log('PASS workbench maintenance report');
      const chosen = [add('影片 & 甲.mp4'), add('影片乙.mp4')];
      await page.evaluate(ids => {
        window.selectedMovies.clear();
        ids.forEach(id => window.selectedMovies.add(id));
        return window.batchOps.remove();
      }, chosen);
      const listing = await page.locator('.cbd-body pre').textContent();
      assert(listing.includes('影片 & 甲.mp4') && listing.includes('影片乙.mp4') && !listing.includes('folder.jpg'));
      page.once('dialog', d => d.accept());
      const finished = page.waitForResponse(r => r.url().endsWith('/api/movie/batch') && r.request().postDataJSON().action === 'remove');
      await page.locator('.cbd-foot .btn-danger').evaluate(b => b.click());
      assert.equal((await (await finished).json()).code, 0);
      assert(chosen.every(id => !getMovieById.get(id)) && !fs.existsSync(file('影片 & 甲.mp4')) && !fs.existsSync(file('影片乙.mp4')));
      console.log('PASS workbench batch preview and confirmed deletion');
      const books = path.join(dir, '新书');
      fs.mkdirSync(books);
      fs.writeFileSync(path.join(books, '海岛来信.txt'), '第一章\n海边的清晨。');
      fs.writeFileSync(path.join(books, '忽略.png'), 'not a book');
      const importRequest = async payload => (await fetch(base + '/api/config/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      })).json();
      assert.notEqual((await importRequest({type:'novel', folderPath: media})).code, 0);
      assert.notEqual((await importRequest({type:'jav', folderPath: books})).code, 0);
      assert.notEqual((await importRequest({type:'novel', folderPath: path.join(books, '海岛来信.txt')})).code, 0);
      const earlier = await importRequest({type:'novel', folderPath: books});
      const late = path.join(books, '新文件.txt');
      fs.writeFileSync(late, '晚到的文件');
      assert.notEqual((await importRequest({type:'novel', folderPath: books, revision: earlier.data.revision})).code, 0);
      fs.unlinkSync(late);
      assert.deepEqual(config.novelFolders, []);
      db.prepare("DELETE FROM movies WHERE type='film'").run();
      await page.goto(base + '/stage.html');
      await page.waitForSelector('#firstImport');
      await page.evaluate(() => document.querySelector('#launchRitualLayer')?.remove());
      await page.click('#firstImport');
      await page.waitForSelector('#mediaImport[open]');
      await page.selectOption('#importType','novel');
      await page.fill('#importPath',books);
      await page.click('#importSubmit');
      await page.waitForFunction(() => document.querySelector('#importSubmit').textContent === '确认导入');
      assert.deepEqual(config.novelFolders, []);
      await page.click('#importSubmit');
      await page.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入 1 部'));
      assert.deepEqual(config.novelFolders, [books]);
      assert.deepEqual(JSON.parse(fs.readFileSync(process.env.CONFIG_FILE)).novelFolders, [books]);
      const again = await importRequest({type:'novel', folderPath: books + path.sep});
      assert.equal(again.data.pending, 0);
      await importRequest({type:'novel', folderPath: books, revision: again.data.revision});
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM movies WHERE type='novel'").get().n, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM movies WHERE type IN ('jav','anime')").get().n, 2);
      await page.click('#importReturn');
      await page.waitForFunction(() => window.ORIKA_STAGE?.getCurrentMovie()?.fileName === '海岛来信.txt');
      assert(await page.evaluate(() => ORIKA_STAGE.isPrivacyLocked()));
      console.log('PASS empty stage -> workbench preview -> isolated import -> stage, private rows preserved');
      for (const kind of ['film', 'cartoon', 'comic']) {
        const folderPath = path.join(dir, kind);
        const nested = path.join(folderPath, 'season');
        fs.mkdirSync(nested, { recursive: true });
        const ext = kind === 'comic' ? '.cbz' : '.mp4';
        const src = path.join(nested, '夜空' + ext);
        fs.copyFileSync(sample, src);
        fs.writeFileSync(path.join(nested, '夜空.png'), Buffer.from(png, 'base64'));
        fs.writeFileSync(path.join(nested, '夜空.nfo'), '<movie><title>小城的夜空</title></movie>');
        const payload = {type: kind, folderPath};
        const check = await importRequest(payload);
        assert.equal(check.data.pending, 1);
        const started = await importRequest({ ...payload, revision: check.data.revision });
        assert.equal(started.code, 0, started.msg);
        let job = started.data;
        for (let n = 0; job.running && n < 100; n++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          job = (await (await fetch(base + '/api/config/import/' + job.id)).json()).data;
        }
        assert.equal(job.added, 1, JSON.stringify(job));
        assert.equal(db.prepare('SELECT type FROM movies WHERE filePath=?').get(src).type, kind);
      }
      console.log('PASS nested film, cartoon and comic indexing with local art and NFO');
    }
    console.log('PASS isolated movie file, cover, NFO, conflict, rollback, batch and path guard checks');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { if (browser) await browser.close(); server.close(); server.closeAllConnections(); }
});
