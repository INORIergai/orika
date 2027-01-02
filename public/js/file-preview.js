// 剧场与工作台共用同一份磁盘清单。确认时由服务端重新核对。
async function previewRemoval(ids, expectedPath) {
    const response = await fetch('/api/movie/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove-preview', ids, expectedPath })
    });
    const result = await response.json();
    if (result.code !== 0 || !result.data?.revision || !result.data.files?.length)
        throw new Error(result.msg || '无法核对待删除文件');
    const { files, revision } = result.data;
    const bytes = files.reduce((sum, item) => sum + item.size, 0);
    const size = bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : bytes.toLocaleString() + ' 字节';
    const summary = `${ids.length} 部作品，${files.length} 个文件，共 ${size}`;
    return { revision, summary, paths: files.map(item => item.path).join('\n') };
}

async function confirmMovieRemoval(movie) {
    const expectedPath = movie.filePath;
    const { summary, paths, revision } = await previewRemoval([movie.id], expectedPath);
    if (!confirm(`永久删除以下文件？\n${summary}\n\n${paths}\n\n收藏和进度也会移除，操作不可恢复。`)) return false;
    const response = await fetch(`/api/movie/${movie.id}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedPath, revision })
    });
    const result = await response.json();
    if (result.code !== 0) throw new Error(result.msg || '删除失败');
    return true;
}
