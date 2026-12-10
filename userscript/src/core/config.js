export const CONFIG = {
    // 等待：判定依据是“页面出现了该出现的东西”，时间只做兜底。
    waitTimeout: 20000,
    quiet: 250,
    pollInterval: 200,

    // 浏览器已经这么久没有新的资源请求，才算“这一波加载完了”。
    networkIdle: 900,

    // 列表扫描：滚动后先等这么久看有没有新条目，没有再确认是否已加载完。
    growWait: 1500,

    // 单个列表页最多滚多久（兜底，正常会提前判定到底）。
    scanTimeout: 240000,

    requestTimeout: 15000,
    uploadTimeout: 180000,
    retryDelays: [1500, 3000],
    maxLogLines: 40
};

export const SCRIPT_VERSION =
    (typeof GM_info !== 'undefined' && GM_info?.script?.version) || '2.0.1';
