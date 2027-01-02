(() => {
    const byId = id => document.getElementById(id);
    const modal = byId('mediaImport');
    const form = byId('importForm');
    const type = byId('importType');
    const folder = byId('importPath');
    const browse = byId('importBrowse');
    const submit = byId('importSubmit');
    const status = byId('importStatus');
    const progress = byId('importProgress');
    const back = byId('importReturn');
    const hint = status.textContent;
    const types = Array.from(type.options, option => option.value);
    let preview, busy = false;
    const jobKey = 'orika.importJob';
    function lock(value) {
        busy = value;
        type.disabled = folder.disabled = browse.disabled = submit.disabled = value;
    }
    function reset() {
        preview = null;
        progress.hidden = true;
        status.removeAttribute('data-error');
        status.textContent = hint;
        submit.textContent = '预览文件';
        submit.formNoValidate = false;
        back.href = 'stage.html';
        back.textContent = '返回沉浸剧场';
    }
    function fail(error) {
        reset();
        status.setAttribute('data-error', '');
        status.textContent = error.message || '导入失败，请重试';
    }
    async function request(body) {
        const response = typeof body === 'string'
            ? await fetch('/api/config/import/' + encodeURIComponent(body), { cache: 'no-store' })
            : await fetch('/api/config/import', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
            });
        if (response.status === 401) throw new Error('请先登录经典工作台，再添加目录。');
        const data = await response.json();
        if (data.code !== 0) throw new Error(data.msg || '导入失败');
        return data.data;
    }
    async function follow(job) {
        type.value = job.type;
        sessionStorage.setItem(jobKey, job.id);
        progress.hidden = false;
        progress.max = job.total || 1;
        submit.textContent = '正在导入…';
        while (job.running) {
            progress.value = job.current;
            status.textContent = `已处理 ${job.current} / ${job.total}　${job.currentFile}\n关闭窗口后仍会继续导入。`;
            await new Promise(resolve => setTimeout(resolve, 650));
            job = await request(job.id);
        }
        sessionStorage.removeItem(jobKey);
        progress.value = progress.max;
        status.textContent = `已导入 ${job.added} 部，跳过 ${job.skipped} 部，失败 ${job.failed} 部。` +
            (job.failed ? '\n' + job.errors.join('\n') + '\n修复后重新预览，只会重试尚未入库的作品。' : '');
        back.href = 'stage.html?imported=' + job.type;
        back.textContent = '在沉浸剧场查看 →';
        submit.textContent = job.failed ? '重新预览' : '添加其他目录';
        if (!job.failed) { folder.value = ''; submit.formNoValidate = true; }
        preview = null;
    }
    type.onchange = folder.oninput = reset;
    browse.hidden = typeof window.chooseMediaDirectory !== 'function';
    browse.onclick = async () => {
        try {
            const dir = await window.chooseMediaDirectory();
            if (dir) { folder.value = dir; reset(); }
        } catch (e) { fail(e); }
    };
    byId('importClose').onclick = () => modal.close();
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy) return;
        if (!folder.value) { reset(); folder.focus(); return; }
        lock(true);
        try {
            const input = { type: type.value, folderPath: folder.value.trim().replace(/^"(.*)"$/, '$1') };
            if (preview) {
                submit.textContent = '正在导入…';
                await follow(await request({ ...input, revision: preview.revision }));
            } else {
                reset();
                status.textContent = '正在检查目录…';
                const result = await request(input);
                folder.value = result.folder;
                if (!result.total) throw new Error('没有匹配的文件，请检查文件夹、媒体类型和读取权限。');
                preview = result;
                status.textContent = `找到 ${result.total} 部${type.selectedOptions[0].text}，新增 ${result.pending} 部，已入库 ${result.total - result.pending} 部。\n确认后会保存这个目录，按当前设置获取资料并写入封面和 NFO。`;
                submit.textContent = result.pending ? '确认导入' : '确认目录';
            }
        } catch (e) { fail(e); }
        finally { lock(false); }
    };
    window.openMediaImport = initial => {
        if (!busy) {
            type.value = types.includes(initial) ? initial : 'film';
            reset();
        }
        if (!modal.open) modal.showModal();
        if (!busy) folder.focus();
    };
    const initial = new URLSearchParams(location.search).get('import');
    if (types.includes(initial)) window.openMediaImport(initial);
    const active = sessionStorage.getItem(jobKey);
    if (active) {
        lock(true);
        request(active).then(job => {
            if (!modal.open) modal.showModal();
            folder.value = job.folder;
            return follow(job);
        }).catch(e => {
            sessionStorage.removeItem(jobKey);
            fail(e);
        }).finally(() => lock(false));
    }
})();
