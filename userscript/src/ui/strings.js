export const S = {
    brand: '知乎存档',
    collapse: '×',
    collapseTitle: '收起面板',
    expandTitle: '展开面板',

    checking: 'Python：检查中……',
    connected: port => `Python 已连接（端口 ${port}）`,
    disconnected: 'Python 未连接',
    disconnectHint: '请运行：python -m zhihu_archive',
    versionMismatch: (script, server) =>
        `脚本 v${script} 与服务 v${server} 不一致，请更新脚本`,

    author: '用户',
    authorPlaceholder: '主页链接或 ID',
    authorAuto: '留空则按当前页面识别',

    path: '保存到',
    pathPlaceholder: 'E:\\Obsidian Vault\\Articles\\知乎',
    pathHint: '回车或离开输入框后生效',

    categories: '分类',
    selectAll: '全选',
    selectNone: '全不选',

    stats: '统计',
    refresh: '刷新',
    notScanned: '未扫描',
    saved: '已存档',
    notSaved: '未存档',
    statItem: (total, saved) => `扫描 ${total} · 存档 ${saved}`,

    scan: '扫描列表',
    save: '存档选中',
    single: '保存当前页',
    stop: '停止',
    log: '日志',

    idle: '等待操作',
    progress: progress =>
        `已完成 ${progress.completed} / ${progress.total}` +
        (progress.failed ? ` · 失败 ${progress.failed}` : ''),
    stage: {
        scan: '扫描列表',
        collect: '采集正文'
    },
    found: count => `已发现 ${count} 条`
};
