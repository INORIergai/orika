(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'libraryHealth';
  dialog.setAttribute('aria-labelledby', 'healthTitle');
  dialog.innerHTML = `<header><h2 id="healthTitle">片库维护</h2>
    <button type="button">重新检查</button><button type="button">关闭</button></header>
    <p role="status"></p><nav></nav><section></section>`;
  document.body.append(dialog);
  const [refresh, close] = dialog.querySelectorAll('button');
  const status = dialog.querySelector('p'), filters = dialog.querySelector('nav'), list = dialog.querySelector('section');
  const focus = Number(new URLSearchParams(location.search).get('health'));
  const tabs = { all: '全部', missing: '路径失效', noCover: '缺少本地封面', duplicate: '疑似重复' };
  let filter = 'all', rows = [];
  function add(parent, tag, label, action) {
    const node = document.createElement(tag);
    node.textContent = label;
    if (action) node.onclick = action;
    parent.append(node);
    return node;
  }
  async function api(path, body) {
    const response = await fetch('/api/movie/' + path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const result = await response.json();
    if (result.code !== 0 || result.data?.strategy === 'locked')
      throw new Error(result.data?.reason || result.data?.msg || result.msg || '操作失败');
    return result;
  }
  function render() {
    filters.replaceChildren();
    list.replaceChildren();
    for (const [key, name] of Object.entries(tabs)) {
      const count = key === 'all' ? rows.length : rows.filter(m => m[key]).length;
      const button = add(filters, 'button', name + ' ' + count, () => { filter = key; render(); });
      button.setAttribute('aria-pressed', key === filter);
    }
    for (const m of rows.filter(m => filter === 'all' || m[filter])) {
      const row = add(list, 'article', '');
      add(row, 'strong', m.title || m.fileName);
      add(row, 'small', m.filePath);
      if (m.duplicate) add(row, 'small', '文件名和大小相同，请核对内容。不会自动删除。');
      const input = m.missing && add(row, 'input', '');
      if (input) {
        input.value = m.filePath;
        input.setAttribute('aria-label', '已配置同类目录中的新文件完整路径');
      }
      if (input || m.noCover) add(row, 'button', input ? '重新定位' : '生成本地封面', async e => {
        const path = input && input.value.trim();
        if (input && !confirm('将收藏和进度关联到以下文件？请确认是同一作品。\n' + path)) return;
        const button = e.currentTarget;
        button.disabled = true;
        try {
          const result = await api(m.id + (input ? '/relocate' : '/auto-cover'),
            input ? { filePath: path, expectedPath: m.filePath } : { force: true, searchFirst: false });
          await scan(result.msg);
        } catch (err) { status.textContent = err.message; }
        finally { button.disabled = false; }
      });
      add(row, 'a', '回到剧场', null).href = `stage.html?imported=${m.type}&focus=${m.id}`;
    }
    if (!list.children.length) add(list, 'p', '当前没有需要处理的项目。');
  }
  async function scan(message) {
    if (refresh.disabled) return;
    refresh.disabled = true;
    list.replaceChildren();
    filters.replaceChildren();
    status.textContent = '正在检查本地文件…';
    try {
      const report = await api('maintenance/report' + (focus ? '?id=' + focus : ''));
      rows = report.data;
      status.textContent = [message, focus ? '当前作品' : '已检查 ' + report.total + ' 部公开作品'].filter(Boolean).join(' · ');
      render();
    } catch (err) { status.textContent = err.message; }
    finally { refresh.disabled = false; }
  }
  close.onclick = () => dialog.close();
  refresh.onclick = () => scan();
  const open = document.getElementById('healthOpen');
  open.onclick = () => { dialog.showModal(); scan(); };
  if (focus) {
    dialog.onclose = () => location.replace('library.html');
    open.click();
  }
})();
