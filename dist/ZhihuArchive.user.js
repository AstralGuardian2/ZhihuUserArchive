// ==UserScript==
// @name         知乎存档
// @namespace    https://local.zhihu.archive/
// @version      2.0.1
// @description  把知乎内容保存为本地 Markdown（配合本地 Python 服务）
// @match        https://www.zhihu.com/people/*
// @match        https://www.zhihu.com/question/*
// @match        https://zhuanlan.zhihu.com/p/*
// @match        https://www.zhihu.com/p/*
// @match        https://www.zhihu.com/pin/*
// @run-at       document-end
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @connect      127.0.0.1
// ==/UserScript==
(() => {
  // userscript/src/core/config.js
  var CONFIG = {
    // 等待：判定依据是“页面出现了该出现的东西”，时间只做兜底。
    waitTimeout: 2e4,
    quiet: 250,
    pollInterval: 200,
    // 浏览器已经这么久没有新的资源请求，才算“这一波加载完了”。
    networkIdle: 900,
    // 列表扫描：滚动后先等这么久看有没有新条目，没有再确认是否已加载完。
    growWait: 1500,
    // 单个列表页最多滚多久（兜底，正常会提前判定到底）。
    scanTimeout: 24e4,
    requestTimeout: 15e3,
    uploadTimeout: 18e4,
    retryDelays: [1500, 3e3],
    maxLogLines: 40
  };
  var SCRIPT_VERSION = typeof GM_info !== "undefined" && GM_info?.script?.version || "2.0.1";

  // userscript/src/core/api.js
  var API_BASE = "http://127.0.0.1:8765";
  var ApiError = class extends Error {
    constructor(message, code = "unknown", status = 0) {
      super(message);
      this.name = "ApiError";
      this.code = code;
      this.status = status;
    }
  };
  function request(method, path, data = null, options = {}) {
    const timeout = options.timeout ?? CONFIG.requestTimeout;
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url: API_BASE + path,
        headers: { "Content-Type": "application/json" },
        data: data === null ? void 0 : JSON.stringify(data),
        timeout,
        onload(response) {
          let body = null;
          try {
            body = JSON.parse(response.responseText);
          } catch {
            body = null;
          }
          if (response.status >= 200 && response.status < 300) {
            resolve(body ?? {});
            return;
          }
          const code = body?.error || `http_${response.status}`;
          const message = body?.message || body?.error || `HTTP ${response.status}`;
          reject(new ApiError(message, code, response.status));
        },
        onerror() {
          reject(new ApiError("无法连接本地 Python 服务", "network", 0));
        },
        ontimeout() {
          reject(new ApiError("连接本地 Python 服务超时", "network", 0));
        }
      });
    });
  }
  function get(path, options) {
    return request("GET", path, null, options);
  }
  function post(path, data, options) {
    return request("POST", path, data, options);
  }
  function isRetryable(error) {
    return error instanceof ApiError && (error.code === "network" || error.status >= 500);
  }
  async function withRetry(fn, { retries = 2, delays = CONFIG.retryDelays } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt >= retries || !isRetryable(error)) {
          throw error;
        }
        await new Promise(
          (resolve) => setTimeout(resolve, delays[Math.min(attempt, delays.length - 1)])
        );
      }
    }
    throw lastError;
  }
  function query(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== void 0 && value !== null && value !== "") {
        search.set(key, String(value));
      }
    }
    return search.toString();
  }

  // userscript/src/core/dom.js
  function waitFor(check, {
    timeout = CONFIG.waitTimeout,
    quiet = CONFIG.quiet,
    interval = CONFIG.pollInterval,
    stopped,
    label = ""
  } = {}) {
    return new Promise((resolve) => {
      const start = Date.now();
      let satisfiedSince = 0;
      let done = false;
      const finish2 = (value) => {
        if (done) return;
        done = true;
        window.clearInterval(timer);
        window.clearTimeout(deadline);
        observer?.disconnect();
        resolve(value);
      };
      const evaluate = () => {
        if (done) return;
        if (stopped?.()) {
          finish2(false);
          return;
        }
        let ok = false;
        try {
          ok = Boolean(check());
        } catch {
          ok = false;
        }
        if (ok) {
          if (!satisfiedSince) satisfiedSince = Date.now();
          if (Date.now() - satisfiedSince >= quiet) {
            finish2(true);
            return;
          }
        } else {
          satisfiedSince = 0;
        }
        if (Date.now() - start >= timeout) {
          finish2(false);
        }
      };
      const timer = window.setInterval(evaluate, interval);
      const deadline = window.setTimeout(() => {
        finish2(false);
      }, timeout + interval);
      let observer = null;
      try {
        observer = new MutationObserver(evaluate);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true
        });
      } catch {
        observer = null;
      }
      evaluate();
    });
  }
  var lastResourceAt = Date.now();
  function trackNetwork() {
    if (typeof PerformanceObserver !== "function") return;
    try {
      const observer = new PerformanceObserver((list) => {
        if (list.getEntries().length) lastResourceAt = Date.now();
      });
      observer.observe({ type: "resource", buffered: true });
    } catch {
    }
  }
  function isNetworkIdle(ms = CONFIG.networkIdle) {
    return Date.now() - lastResourceAt >= ms;
  }
  var END_MARKERS = /没有更多了|已经到底了|没有更多内容|到底了|已经没有了/;
  var EMPTY_MARKERS = /还没有(?:发布)?(?:过)?(?:文章|回答|想法|内容)|暂无内容|空空如也/;
  var LOADING_TEXT = /正在加载|加载中|请稍候/;
  function hasEndMarker() {
    const text = document.body?.innerText || "";
    return END_MARKERS.test(text);
  }
  function hasEmptyMarker() {
    const text = document.body?.innerText || "";
    return EMPTY_MARKERS.test(text);
  }
  function isVisible(node) {
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden";
  }
  function isLoadingIndicator() {
    for (const node of document.querySelectorAll(".LoadingBar, .LoadingState")) {
      if (isVisible(node)) {
        return true;
      }
    }
    return LOADING_TEXT.test(document.body?.innerText || "");
  }
  function pageHeight() {
    return document.documentElement.scrollHeight;
  }
  function scrollToBottom() {
    window.scrollTo(0, document.documentElement.scrollHeight);
  }

  // userscript/src/core/gm.js
  var KEYS = {
    workflow: "zhihu_archive_workflow",
    stop: "zhihu_archive_stop",
    collapsed: "zhihu_archive_collapsed",
    statsOpen: "zhihu_archive_stats_open",
    panelPos: "zhihu_archive_panel_pos",
    author: "zhihu_archive_author",
    categories: "zhihu_archive_categories",
    notice: "zhihu_archive_notice"
  };
  function store() {
    return typeof GM_getValue === "function";
  }
  function read(key, fallback = null) {
    if (!store()) return fallback;
    try {
      const value = GM_getValue(key, void 0);
      return value === void 0 ? fallback : value;
    } catch {
      return fallback;
    }
  }
  function write(key, value) {
    if (!store()) return;
    try {
      GM_setValue(key, value);
    } catch {
    }
  }
  function remove(key) {
    if (typeof GM_deleteValue !== "function") return;
    try {
      GM_deleteValue(key);
    } catch {
    }
  }
  function isStopped() {
    return read(KEYS.stop, false) === true;
  }
  function setStopped(value) {
    write(KEYS.stop, value === true);
  }
  function readWorkflow() {
    const workflow = read(KEYS.workflow, null);
    return workflow && typeof workflow === "object" ? workflow : null;
  }
  function writeWorkflow(workflow) {
    write(KEYS.workflow, { ...workflow, updatedAt: Date.now() });
  }
  function clearWorkflow() {
    remove(KEYS.workflow);
  }
  function setNotice(text) {
    if (text) write(KEYS.notice, String(text));
  }
  function takeNotice() {
    const text = read(KEYS.notice, "");
    remove(KEYS.notice);
    return text || "";
  }
  function readAuthor() {
    return read(KEYS.author, "") || "";
  }
  function writeAuthor(value) {
    write(KEYS.author, String(value || ""));
  }
  function readCategories(fallback) {
    const value = read(KEYS.categories, null);
    return Array.isArray(value) ? value : fallback;
  }
  function writeCategories(values) {
    write(KEYS.categories, Array.isArray(values) ? values : []);
  }

  // userscript/src/core/log.js
  var statusText = "等待操作";
  var progress = null;
  var busy = false;
  var lines = [];
  var listeners = /* @__PURE__ */ new Set();
  function snapshot() {
    return {
      text: statusText,
      progress,
      busy,
      lines: lines.slice()
    };
  }
  function notify() {
    const state = snapshot();
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (error) {
        console.warn("[知乎存档] 面板渲染失败", error);
      }
    }
  }
  function onStatus(listener) {
    listeners.add(listener);
    listener(snapshot());
    return () => listeners.delete(listener);
  }
  function setStatus(text) {
    statusText = String(text ?? "");
    lines = lines.concat(statusText).slice(-CONFIG.maxLogLines);
    console.log("[知乎存档]", statusText);
    notify();
  }
  function setProgress(value) {
    progress = value || null;
    notify();
  }
  function setBusy(value) {
    busy = Boolean(value);
    notify();
  }

  // userscript/src/core/categories.js
  var CATEGORIES = [
    { key: "answers", label: "回答", kind: "item", type: "answer", section: "answers" },
    { key: "articles", label: "文章", kind: "item", type: "article", section: "posts" },
    { key: "pins", label: "想法", kind: "item", type: "pin", section: "pins" },
    { key: "lineComments", label: "划线", kind: "snapshot", section: "lineComments" },
    { key: "profile", label: "主页", kind: "snapshot", section: null }
  ];
  var CATEGORY_KEYS = CATEGORIES.map((category) => category.key);
  var ITEM_CATEGORIES = CATEGORIES.filter((category) => category.kind === "item").map((category) => category.key);
  function categoryOf(key) {
    return CATEGORIES.find((category) => category.key === key) || null;
  }
  function labelOf(key) {
    return categoryOf(key)?.label || key;
  }

  // userscript/src/core/uiState.js
  var categories = readCategories(CATEGORY_KEYS);
  var dataDir = "";
  function getAuthorInput() {
    return readAuthor();
  }
  function setAuthorInput(value) {
    writeAuthor(value);
  }
  function getCategories() {
    return CATEGORY_KEYS.filter((key) => categories.includes(key));
  }
  function setCategories(values) {
    categories = CATEGORY_KEYS.filter((key) => values.includes(key));
    writeCategories(categories);
  }
  function setDataDir(value) {
    dataDir = String(value || "");
  }

  // userscript/src/ui/panel.css
  var panel_default = '#zhihu-archive-root {\n    position: fixed;\n    right: 16px;\n    bottom: 16px;\n    z-index: 2147483000;\n    font-family: "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;\n    font-size: 12px;\n    line-height: 1.6;\n    color: #222;\n}\n\n#zhihu-archive-root.zc-dragging,\n#zhihu-archive-root.zc-dragging * {\n    cursor: grabbing !important;\n    user-select: none !important;\n}\n\n#zhihu-archive-root * {\n    box-sizing: border-box;\n}\n\n.zc-fab {\n    display: none;\n    position: fixed;\n    right: 16px;\n    bottom: 16px;\n    align-items: center;\n    gap: 6px;\n    padding: 8px 12px;\n    border-radius: 999px;\n    border: 1px solid #d7dde3;\n    background: #fff;\n    box-shadow: 0 4px 16px rgba(0, 0, 0, .16);\n    cursor: pointer;\n    user-select: none;\n    font-weight: 600;\n}\n\n#zhihu-archive-root.zc-collapsed .zc-fab {\n    display: flex;\n}\n\n#zhihu-archive-root.zc-collapsed .zc-panel {\n    display: none;\n}\n\n.zc-panel {\n    width: 280px;\n    padding: 12px;\n    border-radius: 12px;\n    border: 1px solid #dfe4ea;\n    background: #fff;\n    box-shadow: 0 8px 28px rgba(0, 0, 0, .18);\n    cursor: grab;\n}\n\n.zc-panel input,\n.zc-panel textarea,\n.zc-panel select,\n.zc-panel button,\n.zc-panel summary,\n.zc-panel a {\n    cursor: auto;\n}\n\n.zc-panel button,\n.zc-panel summary,\n.zc-panel a {\n    cursor: pointer;\n}\n\n.zc-head {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    margin-bottom: 8px;\n}\n\n.zc-head strong {\n    font-size: 14px;\n}\n\n.zc-icon {\n    border: 0;\n    background: transparent;\n    font-size: 18px;\n    line-height: 1;\n    cursor: pointer;\n    color: #666;\n    padding: 0 2px;\n}\n\n.zc-conn {\n    display: flex;\n    align-items: center;\n    gap: 6px;\n    margin-bottom: 10px;\n    color: #555;\n}\n\n.zc-dot {\n    width: 8px;\n    height: 8px;\n    border-radius: 50%;\n    background: #bbb;\n    flex: none;\n}\n\n.zc-dot.ok {\n    background: #2e9e44;\n}\n\n.zc-dot.bad {\n    background: #d64545;\n}\n\n.zc-conn-extra {\n    margin-bottom: 8px;\n    color: #b25d00;\n    background: #fff6e5;\n    border-radius: 6px;\n    padding: 4px 8px;\n}\n\n.zc-field {\n    display: block;\n    margin-bottom: 8px;\n}\n\n.zc-label {\n    display: block;\n    color: #666;\n    margin-bottom: 2px;\n}\n\n.zc-input {\n    width: 100%;\n    padding: 5px 7px;\n    border: 1px solid #cfd8e3;\n    border-radius: 7px;\n    background: #fbfcfe;\n    color: #222;\n    font-family: inherit;\n    font-size: 12px;\n}\n\n.zc-cats-head {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    margin: 2px 0 4px;\n}\n\n.zc-link {\n    border: 0;\n    background: transparent;\n    color: #2f6fda;\n    cursor: pointer;\n    font-size: 12px;\n    font-family: inherit;\n    padding: 0;\n}\n\n.zc-cats {\n    display: flex;\n    flex-wrap: wrap;\n    gap: 4px 10px;\n    margin-bottom: 8px;\n}\n\n.zc-cat {\n    display: flex;\n    align-items: center;\n    gap: 4px;\n    cursor: pointer;\n}\n\n.zc-stats {\n    margin-bottom: 8px;\n    padding: 5px 7px 4px;\n    border: 1px solid #e5eaf0;\n    border-radius: 7px;\n    background: #fbfcfd;\n}\n\n.zc-stats-box {\n    margin-bottom: 8px;\n}\n\n.zc-stats-box > summary {\n    cursor: pointer;\n    color: #666;\n    margin-bottom: 4px;\n    user-select: none;\n}\n\n.zc-stats-foot {\n    display: flex;\n    justify-content: flex-end;\n    margin-top: 2px;\n}\n\n.zc-stats-head {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    margin-bottom: 2px;\n}\n\n.zc-stat {\n    display: flex;\n    justify-content: space-between;\n    gap: 8px;\n    padding: 1px 0;\n    color: #444;\n}\n\n.zc-stat-value {\n    color: #6b7480;\n    font-variant-numeric: tabular-nums;\n}\n\n.zc-stat-value.zc-ok {\n    color: #2e7d32;\n}\n\n.zc-progress {\n    margin-bottom: 10px;\n}\n\n.zc-bar {\n    height: 6px;\n    border-radius: 999px;\n    background: #eef1f4;\n    overflow: hidden;\n}\n\n.zc-bar i {\n    display: block;\n    height: 100%;\n    width: 0;\n    background: #2f6fda;\n    transition: width .3s ease;\n}\n\n.zc-count {\n    margin-top: 4px;\n    color: #666;\n}\n\n.zc-actions {\n    display: grid;\n    grid-template-columns: 1fr 1fr;\n    gap: 6px;\n    margin-bottom: 8px;\n}\n\n.zc-btn {\n    width: 100%;\n    padding: 7px 8px;\n    border: 1px solid #cfd8e3;\n    border-radius: 7px;\n    background: #f7f9fc;\n    color: #222;\n    font-size: 12px;\n    cursor: pointer;\n    font-family: inherit;\n}\n\n.zc-btn:hover:not(:disabled) {\n    background: #eef3fb;\n}\n\n.zc-btn:disabled {\n    opacity: .5;\n    cursor: not-allowed;\n}\n\n.zc-btn.zc-danger {\n    color: #b3261e;\n    border-color: #e7c3c0;\n    background: #fdf5f5;\n}\n\n.zc-advanced,\n.zc-logbox {\n    margin-bottom: 6px;\n}\n\n.zc-advanced summary,\n.zc-logbox summary {\n    cursor: pointer;\n    color: #666;\n    margin-bottom: 4px;\n    user-select: none;\n}\n\n.zc-advanced[open] summary,\n.zc-logbox[open] summary {\n    margin-bottom: 6px;\n}\n\n.zc-advanced .zc-btn {\n    margin-bottom: 4px;\n}\n\n.zc-status {\n    padding: 6px 8px;\n    border-radius: 7px;\n    background: #f5f7fa;\n    color: #333;\n    word-break: break-word;\n    max-height: 72px;\n    overflow-y: auto;\n}\n\n.zc-log {\n    max-height: 132px;\n    overflow-y: auto;\n    background: #f7f8fa;\n    border-radius: 7px;\n    padding: 6px 8px;\n    font-family: "Cascadia Code", Consolas, monospace;\n    font-size: 11px;\n    color: #444;\n    white-space: pre-wrap;\n    word-break: break-all;\n}\n\n.zc-log div {\n    padding: 1px 0;\n    border-bottom: 1px dashed #e4e8ec;\n}\n\n.zc-log div:last-child {\n    border-bottom: 0;\n}\n\n@media (prefers-color-scheme: dark) {\n    #zhihu-archive-root {\n        color: #e6e6e6;\n    }\n\n    .zc-panel,\n    .zc-fab {\n        background: #23262a;\n        border-color: #3a3f45;\n        box-shadow: 0 8px 28px rgba(0, 0, 0, .5);\n    }\n\n    .zc-btn {\n        background: #2b2f34;\n        border-color: #454b52;\n        color: #eee;\n    }\n\n    .zc-btn:hover:not(:disabled) {\n        background: #343a41;\n    }\n\n    .zc-btn.zc-danger {\n        background: #3a2626;\n        border-color: #6b4441;\n        color: #ff9f97;\n    }\n\n    .zc-status,\n    .zc-log {\n        background: #2b2f34;\n        color: #ddd;\n    }\n\n    .zc-bar {\n        background: #3a3f45;\n    }\n\n    .zc-conn {\n        color: #bbb;\n    }\n\n    .zc-conn-extra {\n        background: #3a3323;\n        color: #e2b96a;\n    }\n\n    .zc-input {\n        background: #2b2f34;\n        border-color: #454b52;\n        color: #eee;\n    }\n\n    .zc-label {\n        color: #bbb;\n    }\n\n    .zc-link {\n        color: #7aa7ef;\n    }\n\n    .zc-stats {\n        background: #262a2f;\n        border-color: #3a3f45;\n    }\n\n    .zc-stats-box > summary {\n        color: #bbb;\n    }\n\n    .zc-stat {\n        color: #ddd;\n    }\n\n    .zc-stat-value {\n        color: #a8b0b9;\n    }\n\n    .zc-stat-value.zc-ok {\n        color: #7cc47f;\n    }\n}\n';

  // userscript/src/ui/strings.js
  var S = {
    brand: "知乎存档",
    collapse: "×",
    collapseTitle: "收起面板",
    expandTitle: "展开面板",
    checking: "Python：检查中……",
    connected: (port) => `Python 已连接（端口 ${port}）`,
    disconnected: "Python 未连接",
    disconnectHint: "请运行：python -m zhihu_archive",
    versionMismatch: (script, server) => `脚本 v${script} 与服务 v${server} 不一致，请更新脚本`,
    author: "用户",
    authorPlaceholder: "主页链接或 ID",
    authorAuto: "留空则按当前页面识别",
    path: "保存到",
    pathPlaceholder: "E:\\Obsidian Vault\\Articles\\知乎",
    pathHint: "回车或离开输入框后生效",
    categories: "分类",
    selectAll: "全选",
    selectNone: "全不选",
    stats: "统计",
    refresh: "刷新",
    notScanned: "未扫描",
    saved: "已存档",
    notSaved: "未存档",
    statItem: (total, saved) => `扫描 ${total} · 存档 ${saved}`,
    scan: "扫描",
    save: "存档",
    single: "保存当前页",
    stop: "停止",
    log: "日志",
    idle: "等待操作",
    progress: (progress2) => `已完成 ${progress2.completed} / ${progress2.total}` + (progress2.failed ? ` · 失败 ${progress2.failed}` : ""),
    stage: {
      scan: "扫描",
      collect: "采集正文"
    },
    found: (count) => `已发现 ${count} 条`
  };

  // userscript/src/ui/panel.js
  var ROOT_ID = "zhihu-archive-root";
  var STYLE_ID = "zhihu-archive-style";
  var instance = null;
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = panel_default;
    document.head.append(style);
  }
  function template() {
    const categories2 = CATEGORIES.map((category) => `
        <label class="zc-cat">
            <input type="checkbox" value="${category.key}">
            <span>${category.label}</span>
        </label>`).join("");
    return `
<div class="zc-fab" data-action="expand" title="${S.expandTitle}">${S.brand}</div>
<section class="zc-panel" aria-label="${S.brand}">
    <header class="zc-head">
        <strong>${S.brand}</strong>
        <button class="zc-icon" type="button" data-action="collapse" title="${S.collapseTitle}">${S.collapse}</button>
    </header>

    <div class="zc-conn">
        <span class="zc-dot"></span>
        <span class="zc-conn-text">${S.checking}</span>
    </div>
    <div class="zc-conn-extra" hidden></div>

    <label class="zc-field">
        <span class="zc-label">${S.author}</span>
        <input class="zc-input zc-user" type="text" placeholder="${S.authorPlaceholder}" spellcheck="false">
    </label>

    <label class="zc-field">
        <span class="zc-label">${S.path}</span>
        <input class="zc-input zc-path" type="text" placeholder="${S.pathPlaceholder}" spellcheck="false">
    </label>

    <div class="zc-cats-head">
        <span class="zc-label">${S.categories}</span>
        <button class="zc-link" type="button" data-action="toggle-all">${S.selectAll}</button>
    </div>
    <div class="zc-cats">${categories2}</div>

    <div class="zc-actions">
        <button class="zc-btn" type="button" data-action="scan">${S.scan}</button>
        <button class="zc-btn" type="button" data-action="save">${S.save}</button>
        <button class="zc-btn" type="button" data-action="single">${S.single}</button>
        <button class="zc-btn zc-danger" type="button" data-action="stop">${S.stop}</button>
    </div>

    <details class="zc-stats-box" open>
        <summary>${S.stats}</summary>
        <div class="zc-stats">
            <div class="zc-stats-body"></div>
            <div class="zc-stats-foot">
                <button class="zc-link" type="button" data-action="refresh-stats">${S.refresh}</button>
            </div>
        </div>
    </details>

    <div class="zc-progress" hidden>
        <div class="zc-bar"><i></i></div>
        <div class="zc-count"></div>
    </div>

    <div class="zc-status">${S.idle}</div>

    <details class="zc-logbox">
        <summary>${S.log}</summary>
        <div class="zc-log"></div>
    </details>
</section>`;
  }
  function mountPanel(handlers) {
    if (instance) return instance;
    injectStyle();
    document.getElementById(ROOT_ID)?.remove();
    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.dataset.zhihuCollector = "1";
    root.innerHTML = template();
    const panel = root.querySelector(".zc-panel");
    const fab = root.querySelector(".zc-fab");
    const statusNode = root.querySelector(".zc-status");
    const progressNode = root.querySelector(".zc-progress");
    const barNode = root.querySelector(".zc-bar i");
    const countNode = root.querySelector(".zc-count");
    const logNode = root.querySelector(".zc-log");
    const connDot = root.querySelector(".zc-dot");
    const connText = root.querySelector(".zc-conn-text");
    const connExtra = root.querySelector(".zc-conn-extra");
    const authorInput = root.querySelector(".zc-user");
    const pathInput = root.querySelector(".zc-path");
    const statsBody = root.querySelector(".zc-stats-body");
    const statsBox = root.querySelector(".zc-stats-box");
    const toggleAll = root.querySelector('[data-action="toggle-all"]');
    const checkboxes = [...root.querySelectorAll(".zc-cats input")];
    const buttons = [...root.querySelectorAll("[data-action]")];
    statsBox.open = read(KEYS.statsOpen, true) !== false;
    statsBox.addEventListener("toggle", () => write(KEYS.statsOpen, statsBox.open));
    const renderStats = (stats) => {
      const rows = CATEGORIES.map((category) => {
        const info = stats?.categories?.[category.key];
        const row = document.createElement("div");
        row.className = "zc-stat";
        const name = document.createElement("span");
        name.className = "zc-stat-name";
        name.textContent = category.label;
        const value = document.createElement("span");
        value.className = "zc-stat-value";
        if (!info) {
          value.textContent = "—";
        } else if (category.kind === "snapshot") {
          value.textContent = info.saved ? S.saved : S.notSaved;
          value.classList.toggle("zc-ok", Boolean(info.saved));
        } else if (!info.scanned) {
          value.textContent = S.notScanned;
        } else {
          value.textContent = S.statItem(info.total, info.saved);
          value.classList.toggle("zc-ok", info.total > 0 && info.saved >= info.total);
        }
        row.append(name, value);
        return row;
      });
      statsBody.replaceChildren(...rows);
    };
    renderStats(null);
    authorInput.value = getAuthorInput();
    const chosen = new Set(getCategories());
    for (const box of checkboxes) {
      box.checked = chosen.has(box.value);
    }
    const syncToggleLabel = () => {
      toggleAll.textContent = checkboxes.every((box) => box.checked) ? S.selectNone : S.selectAll;
    };
    syncToggleLabel();
    if (read(KEYS.collapsed, false) === true) {
      root.classList.add("zc-collapsed");
    }
    const setCollapsed = (collapsed) => {
      root.classList.toggle("zc-collapsed", collapsed);
      write(KEYS.collapsed, collapsed);
      if (!collapsed) {
        window.requestAnimationFrame(restorePosition);
      }
    };
    const applyCategories = () => {
      setCategories(checkboxes.filter((box) => box.checked).map((box) => box.value));
    };
    authorInput.addEventListener("change", () => {
      setAuthorInput(authorInput.value.trim());
      handlers?.author?.();
    });
    authorInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        authorInput.blur();
      }
    });
    pathInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        pathInput.blur();
      }
    });
    pathInput.addEventListener("change", () => {
      const value = pathInput.value.trim();
      if (!value || value === pathInput.dataset.saved) return;
      handlers?.path?.(value);
    });
    for (const box of checkboxes) {
      box.addEventListener("change", () => {
        applyCategories();
        syncToggleLabel();
      });
    }
    toggleAll.addEventListener("click", () => {
      const allChecked = checkboxes.every((box) => box.checked);
      for (const box of checkboxes) {
        box.checked = !allChecked;
      }
      applyCategories();
      syncToggleLabel();
    });
    panel.addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const action = target.dataset.action;
      if (action === "collapse") {
        setCollapsed(true);
        return;
      }
      if (action === "expand") {
        setCollapsed(false);
        return;
      }
      if (action === "toggle-all") return;
      if (action === "refresh-stats") {
        handlers?.stats?.();
        return;
      }
      if (target.disabled) return;
      if (action === "scan" || action === "save" || action === "single") {
        setAuthorInput(authorInput.value.trim());
      }
      handlers?.[action]?.();
    });
    fab.addEventListener("click", () => setCollapsed(false));
    fab.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setCollapsed(false);
      }
    });
    onStatus((state) => {
      statusNode.textContent = state.text || S.idle;
      const progress2 = state.progress;
      if (!progress2 || !progress2.total) {
        progressNode.hidden = true;
      } else {
        progressNode.hidden = false;
        const percent = Math.min(
          100,
          Math.round(progress2.completed / progress2.total * 100)
        );
        barNode.style.width = `${percent}%`;
        const stage = S.stage[progress2.stage];
        countNode.textContent = stage ? `${stage} · ${S.progress(progress2)}` : S.progress(progress2);
      }
      for (const button of buttons) {
        const action = button.dataset.action;
        if (action === "collapse" || action === "expand" || action === "stop" || action === "toggle-all" || action === "refresh-stats") {
          continue;
        }
        button.disabled = Boolean(state.busy);
      }
      if (state.lines.length) {
        logNode.replaceChildren(
          ...state.lines.map((line) => {
            const row = document.createElement("div");
            row.textContent = line;
            return row;
          })
        );
      }
    });
    document.body.append(root);
    const savedPos = read(KEYS.panelPos, null);
    let userPositioned = Boolean(
      savedPos && Number.isFinite(savedPos.left) && Number.isFinite(savedPos.top)
    );
    let position = null;
    let drag = null;
    const clamp = (left, top) => {
      const rect = root.getBoundingClientRect();
      const width = rect.width || 280;
      const height = Math.min(rect.height || 0, window.innerHeight);
      return {
        left: Math.min(Math.max(0, left), Math.max(0, window.innerWidth - width)),
        top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - height))
      };
    };
    const applyPosition = (left, top) => {
      const pos = clamp(left, top);
      root.style.left = `${pos.left}px`;
      root.style.top = `${pos.top}px`;
      root.style.right = "auto";
      root.style.bottom = "auto";
      return pos;
    };
    const dock = () => {
      const rect = root.getBoundingClientRect();
      position = applyPosition(
        window.innerWidth - rect.width - 16,
        window.innerHeight - rect.height - 16
      );
    };
    const restorePosition = () => {
      if (root.classList.contains("zc-collapsed")) {
        return;
      }
      if (userPositioned && (position || savedPos)) {
        const target = position || savedPos;
        position = applyPosition(target.left, target.top);
        return;
      }
      dock();
    };
    const INTERACTIVE = "input, textarea, select, button, summary, a, label";
    panel.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (event.target.closest(INTERACTIVE)) return;
      const rect = root.getBoundingClientRect();
      drag = {
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top
      };
      root.classList.add("zc-dragging");
      event.preventDefault();
    });
    window.addEventListener("pointermove", (event) => {
      if (!drag) return;
      position = applyPosition(
        event.clientX - drag.offsetX,
        event.clientY - drag.offsetY
      );
    });
    window.addEventListener("pointerup", () => {
      if (!drag) return;
      drag = null;
      root.classList.remove("zc-dragging");
      userPositioned = true;
      if (position) {
        write(KEYS.panelPos, position);
      }
    });
    window.addEventListener("resize", () => {
      if (root.classList.contains("zc-collapsed")) return;
      if (userPositioned && position) {
        position = applyPosition(position.left, position.top);
      } else {
        dock();
      }
    });
    window.requestAnimationFrame(restorePosition);
    instance = {
      root,
      getAuthor() {
        return authorInput.value.trim();
      },
      setAuthor(value) {
        authorInput.value = String(value || "");
      },
      setStats(stats) {
        renderStats(stats);
      },
      setPath(value) {
        pathInput.value = String(value || "");
        pathInput.dataset.saved = pathInput.value;
      },
      setConnection(ok, port) {
        connDot.classList.toggle("ok", Boolean(ok));
        connDot.classList.toggle("bad", !ok);
        connText.textContent = ok ? S.connected(port ?? "") : S.disconnected;
        if (!ok) {
          connExtra.hidden = false;
          connExtra.textContent = S.disconnectHint;
        }
      },
      setVersionMismatch(scriptVersion, serverVersion) {
        connExtra.hidden = false;
        connExtra.textContent = S.versionMismatch(scriptVersion, serverVersion);
      }
    };
    return instance;
  }

  // userscript/src/core/flow.js
  function finish(message) {
    clearWorkflow();
    setProgress(null);
    setBusy(false);
    setStatus(message);
    setNotice(message);
  }
  function halt(message) {
    setBusy(false);
    setStatus(message);
  }
  function explain(error) {
    if (!error) return "未知错误";
    if (error.code === "network") {
      return "无法连接本地服务，请确认已运行：python -m zhihu_archive";
    }
    if (error.code === "no_session") {
      return "任务会话已结束，请重新开始";
    }
    if (error.code === "session_mismatch") {
      return "任务会话已切换，请重新开始";
    }
    if (error.code === "exists") {
      return "该条目已存在（这次没有允许覆盖）";
    }
    if (error.code === "invalid_data_dir") {
      return error.message;
    }
    if (error.code === "payload_too_large") {
      return "页面内容过大，已拒绝保存";
    }
    return error.message || String(error);
  }

  // userscript/src/zhihu/links.js
  function isZhihuHost(hostname) {
    return hostname === "zhihu.com" || hostname.endsWith(".zhihu.com");
  }
  function parseLink(href, base = location.href) {
    let url;
    try {
      url = new URL(href, base);
    } catch {
      return null;
    }
    let match = url.pathname.match(/^\/question\/\d+\/answer\/(\d+)/);
    if (match) {
      return { type: "answer", id: match[1], url: `${url.origin}${url.pathname}` };
    }
    match = url.pathname.match(/^\/p\/(\d+)/);
    if (match && isZhihuHost(url.hostname)) {
      return { type: "article", id: match[1], url: `${url.origin}${url.pathname}` };
    }
    match = url.pathname.match(/^\/pin\/(\d+)/);
    if (match && isZhihuHost(url.hostname)) {
      return { type: "pin", id: match[1], url: `${url.origin}${url.pathname}` };
    }
    return null;
  }
  function parseItemPath(pathname = location.pathname, hostname = location.hostname) {
    let match = pathname.match(/^\/question\/\d+\/answer\/(\d+)/);
    if (match) {
      return { type: "answer", id: match[1] };
    }
    match = pathname.match(/^\/p\/(\d+)/);
    if (match && isZhihuHost(hostname)) {
      return { type: "article", id: match[1] };
    }
    match = pathname.match(/^\/pin\/(\d+)/);
    if (match && isZhihuHost(hostname)) {
      return { type: "pin", id: match[1] };
    }
    return null;
  }
  function slugFromHref(href) {
    if (!href) return null;
    const match = String(href).match(/\/people\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }
  function getUserSlug(pathname = location.pathname) {
    return slugFromHref(pathname);
  }
  var AUTHOR_SELECTORS = [
    '.AuthorInfo-name a[href*="/people/"]',
    '.AuthorInfo a[href*="/people/"]',
    '[itemprop="author"] a[href*="/people/"]',
    '.ContentItem-meta a[href*="/people/"]',
    'a[data-za-detail-view-element_name="User"][href*="/people/"]'
  ];
  function detectAuthorSlug() {
    const fromPath = getUserSlug();
    if (fromPath) {
      return fromPath;
    }
    for (const selector of AUTHOR_SELECTORS) {
      const node = document.querySelector(selector);
      const slug = slugFromHref(node?.getAttribute("href"));
      if (slug) {
        return slug;
      }
    }
    return null;
  }
  function parseAuthorInput(value) {
    const text = String(value || "").trim();
    if (!text) {
      return null;
    }
    const match = text.match(/\/people\/([^/?#\s]+)/);
    if (match) {
      return decodeURIComponent(match[1]);
    }
    return text.replace(/^@/, "").split(/[?#\s]/)[0] || null;
  }
  function profileUrl(slug, origin = location.origin) {
    return slug ? `${origin}/people/${encodeURIComponent(slug)}` : null;
  }

  // userscript/src/zhihu/types/answer.js
  var answer = {
    key: "answer",
    label: "回答",
    group: "answers",
    rootSelectors: [
      ".RichContent-inner",
      ".RichContent .RichText",
      ".RichText.CopyrightRichText-richText",
      '[itemprop="text"]'
    ],
    textRootSelector: null
  };

  // userscript/src/zhihu/types/article.js
  var article = {
    key: "article",
    label: "文章",
    group: "articles",
    rootSelectors: [
      ".Post-RichTextContainer",
      ".RichText",
      '[itemprop="articleBody"]'
    ],
    textRootSelector: null
  };

  // userscript/src/zhihu/types/pin.js
  var pin = {
    key: "pin",
    label: "想法",
    group: "pins",
    rootSelectors: [
      ".RichContent--hotCommentExpanded",
      ".RichContent",
      ".PinItem",
      '[data-za-detail-view-element_name="Pin"]'
    ],
    textRootSelector: ".RichContent-inner"
  };

  // userscript/src/zhihu/types/index.js
  var TYPES = { answer, article, pin };
  function getType(key) {
    const spec = TYPES[key];
    if (!spec) {
      throw new Error(`未知内容类型：${key}`);
    }
    return spec;
  }

  // userscript/src/zhihu/page.js
  var ANSWER_ID = /\/answer\/(\d+)/;
  var ANSWER_ITEM_SELECTOR = '[data-za-detail-view-element_name="Answer"], .AnswerItem, .ContentItem';
  function currentAnswerId() {
    const match = location.pathname.match(ANSWER_ID);
    return match ? match[1] : null;
  }
  function answerItems(scope) {
    return [...scope.querySelectorAll(ANSWER_ITEM_SELECTOR)].filter((node) => {
      if (node.querySelector('a[href*="/answer/"]')) {
        return true;
      }
      const zop = String(node.getAttribute("data-zop") || "");
      return /"type"\s*:\s*"Answer"/.test(zop) || zop.includes('"itemId"');
    });
  }
  function isCurrentAnswerItem(node, answerId) {
    if (node.querySelector(`a[href*="/answer/${answerId}"]`)) {
      return true;
    }
    const zop = `${node.getAttribute("data-zop") || ""} ${node.getAttribute("data-za-extra-module") || ""}`;
    return zop.includes(answerId);
  }
  function findAnswerContainer(answerId) {
    let found = null;
    for (const node of answerItems(document)) {
      if (isCurrentAnswerItem(node, answerId)) {
        found = node;
      }
    }
    return found;
  }
  function nodePath(node) {
    const path = [];
    let current = node;
    while (current?.parentElement) {
      path.unshift([...current.parentElement.children].indexOf(current));
      current = current.parentElement;
    }
    return path;
  }
  function resolvePath(root, path) {
    let node = root;
    for (const index of path) {
      node = node?.children?.[index];
      if (!node) {
        return null;
      }
    }
    return node;
  }
  function isolateAnswer(clone) {
    const answerId = currentAnswerId();
    if (!answerId) return;
    const target = findAnswerContainer(answerId);
    if (!target) return;
    const targetClone = resolvePath(clone, nodePath(target));
    if (!targetClone) return;
    for (const item of answerItems(clone)) {
      if (item === targetClone || item.contains(targetClone) || targetClone.contains(item)) {
        continue;
      }
      item.remove();
    }
  }
  function getContentRoot(type) {
    if (type === "answer") {
      const answerId = currentAnswerId();
      const container = answerId ? findAnswerContainer(answerId) : null;
      const scoped = container?.querySelector(
        '.RichContent-inner, .RichContent .RichText, [itemprop="text"]'
      );
      if (scoped && scoped.innerText?.trim()) {
        return scoped;
      }
    }
    const spec = getType(type);
    for (const selector of spec.rootSelectors) {
      const element = document.querySelector(selector);
      if (element && element.innerText?.trim()) {
        return element;
      }
      if (element && type === "pin" && element.querySelector("img")) {
        return element;
      }
    }
    return null;
  }
  function getContentTitle() {
    return document.querySelector("h1")?.innerText?.replace(/\s+/g, " ").trim() || null;
  }
  function getPublishedAt() {
    const selectors = [
      'meta[itemprop="dateCreated"]',
      'meta[itemprop="datePublished"]',
      'meta[property="article:published_time"]',
      "time[datetime]",
      '[data-tooltip^="发布于"]'
    ];
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (!element) continue;
      const value = element.getAttribute("content") || element.getAttribute("datetime") || element.getAttribute("data-tooltip");
      if (value?.trim()) {
        return value.trim();
      }
    }
    return null;
  }
  function getContentAuthor() {
    const selectors = [
      'meta[name="author"]',
      'meta[itemprop="author"]',
      'meta[property="article:author"]',
      ".AuthorInfo-name",
      ".AuthorInfo-name .UserLink-link",
      '[data-za-detail-view-element_name="UserName"]'
    ];
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (!element) continue;
      const value = element.getAttribute("content") || element.getAttribute("title") || element.innerText;
      if (value?.trim()) {
        return value.replace(/\s+/g, " ").trim();
      }
    }
    return null;
  }
  function getActionScope(type) {
    const root = getContentRoot(type);
    if (!root) return document;
    return root.closest(
      '.ContentItem, [data-za-detail-view-element_name="Answer"], article, .PinItem'
    ) || root.closest(".RichContent") || document;
  }
  var LAZY_ATTRS = [
    "data-original",
    "data-actualsrc",
    "data-original-token",
    "data-src",
    "data-srcset",
    "srcset",
    "data-lazy-status",
    "class",
    "width",
    "height"
  ];
  function pickImageSource(image) {
    const candidates = [
      image.getAttribute("data-original"),
      image.getAttribute("data-actualsrc"),
      image.getAttribute("data-src"),
      image.getAttribute("src")
    ];
    for (const value of candidates) {
      const url = String(value || "").trim();
      if (url && !url.startsWith("data:") && !url.startsWith("blob:")) {
        return url;
      }
    }
    return null;
  }
  function normalizeImages(root) {
    for (const figure of [...root.querySelectorAll("figure")]) {
      figure.querySelectorAll("noscript").forEach((node) => node.remove());
      const images = [...figure.querySelectorAll("img")];
      if (!images.length) {
        figure.remove();
        continue;
      }
      let chosen = null;
      let source = null;
      for (const image of images) {
        const picked = pickImageSource(image);
        if (picked) {
          chosen = image;
          source = picked;
          break;
        }
      }
      if (!chosen) {
        figure.remove();
        continue;
      }
      for (const image of images) {
        if (image !== chosen) {
          image.remove();
        }
      }
      chosen.setAttribute("src", source);
      for (const attr of LAZY_ATTRS) {
        chosen.removeAttribute(attr);
      }
    }
    for (const image of [...root.querySelectorAll("img")]) {
      if (image.closest("figure")) {
        continue;
      }
      const source = pickImageSource(image);
      if (!source) {
        image.remove();
        continue;
      }
      image.setAttribute("src", source);
      for (const attr of LAZY_ATTRS) {
        image.removeAttribute(attr);
      }
    }
  }
  function getContentHtml(type) {
    const root = getContentRoot(type);
    if (!root) return "";
    const clone = root.cloneNode(true);
    clone.querySelectorAll(
      "[data-zhihu-collector], #zhihu-archive-root, script, style, noscript, .ContentItem-actions, .ContentItem-time"
    ).forEach((node) => node.remove());
    normalizeImages(clone);
    return clone.outerHTML;
  }
  function getSnapshotHtml(type) {
    const root = document.documentElement.cloneNode(true);
    if (type === "answer") {
      isolateAnswer(root);
    }
    root.querySelectorAll("[data-zhihu-collector], #zhihu-archive-root").forEach((node) => node.remove());
    return "<!DOCTYPE html>\n" + root.outerHTML;
  }
  var EDIT_REASON_TITLE = "为什么修改问题";
  function cleanupEditModal() {
    if (!/^\/question\/\d+\/answer\/\d+/.test(location.pathname)) {
      return false;
    }
    let removed = false;
    for (const modal of [...document.querySelectorAll(".Modal-wrapper")]) {
      if (!(modal.innerText || "").includes(EDIT_REASON_TITLE)) {
        continue;
      }
      modal.remove();
      removed = true;
    }
    return removed;
  }
  function contentReady(type) {
    const root = getContentRoot(type);
    if (!root) {
      return false;
    }
    if ((root.innerText || "").trim().length < 2) {
      return false;
    }
    return type === "pin" || Boolean(getContentTitle());
  }
  function isShown(element) {
    if (!element) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function buttonText(element) {
    return (element.innerText || "").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
  }
  function expandQuestionDetail() {
    const button = document.querySelector(".QuestionRichText-more");
    if (button && isShown(button)) {
      button.click();
      return true;
    }
    for (const element of document.querySelectorAll(".QuestionHeader button")) {
      if (buttonText(element).startsWith("显示全部") && isShown(element)) {
        element.click();
        return true;
      }
    }
    return false;
  }
  function expandAnswerComments() {
    const answerId = currentAnswerId();
    const card = answerId ? findAnswerContainer(answerId) : null;
    if (!card) {
      return false;
    }
    for (const element of card.querySelectorAll("button")) {
      const match = buttonText(element).match(/^(\d[\d,]*)\s*条评论$/);
      if (!match || !isShown(element)) {
        continue;
      }
      if (Number(match[1].replace(/,/g, "")) <= 0) {
        continue;
      }
      element.click();
      return true;
    }
    return false;
  }
  async function waitForContent(type, stopped) {
    cleanupEditModal();
    let showAll = false;
    let comments = false;
    const ready = await waitFor(
      () => {
        if (type === "answer") {
          if (!showAll) {
            showAll = expandQuestionDetail();
          }
          if (!comments) {
            comments = expandAnswerComments();
          }
        }
        return contentReady(type);
      },
      { timeout: CONFIG.waitTimeout, quiet: CONFIG.quiet, stopped }
    );
    if (!ready) {
      return false;
    }
    if (comments) {
      const shown = await waitFor(
        () => document.querySelectorAll(".CommentContent, .CommentItem").length > 0,
        { timeout: 3e3, quiet: 250, stopped }
      );
      if (shown) {
        await waitFor(
          () => isNetworkIdle(600),
          { timeout: 3e3, quiet: 200, stopped }
        );
      }
    }
    cleanupEditModal();
    return true;
  }
  function detectPageState() {
    const url = location.href;
    const text = document.body?.innerText || "";
    if (/\/signin|\/unhuman|\/captcha/i.test(url)) {
      return "login_required";
    }
    if (document.querySelector("#captcha, .Captcha, .Unhuman")) {
      return "login_required";
    }
    if (/安全验证|请完成验证|拖动滑块/.test(text)) {
      return "login_required";
    }
    if (/请求过于频繁|操作过于频繁|访问过于频繁/.test(text)) {
      return "rate_limited";
    }
    if (/没有知识存在的荒原|内容已被删除|该内容已删除|页面不存在/.test(text)) {
      return "deleted";
    }
    return "ok";
  }

  // userscript/src/zhihu/resources.js
  function normalizeResourceUrl(value) {
    if (!value) return null;
    const raw = value.trim();
    if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) {
      return null;
    }
    try {
      return new URL(raw, location.href).href;
    } catch {
      return null;
    }
  }
  function getResourceType(url) {
    try {
      const pathname = new URL(url).pathname.toLowerCase();
      const ext = pathname.match(/\.([a-z0-9]+)$/)?.[1] || "";
      if (ext === "gif") return "gif";
      if (ext === "webp") return "webp";
      if (ext === "apng") return "apng";
    } catch {
    }
    return "image";
  }
  function extractResources(type) {
    const root = getContentRoot(type);
    if (!root) return [];
    const result = [];
    const seen = /* @__PURE__ */ new Set();
    const add = (value) => {
      const url = normalizeResourceUrl(value);
      if (!url) return;
      const parsed = new URL(url);
      const key = `${parsed.origin}${parsed.pathname}`;
      if (seen.has(key)) return;
      seen.add(key);
      result.push({ url: parsed.href, type: getResourceType(parsed.href) });
    };
    for (const figure of root.querySelectorAll("figure")) {
      for (const image of figure.querySelectorAll("img")) {
        const source = pickImageSource(image);
        if (source) {
          add(source);
          break;
        }
      }
    }
    for (const image of root.querySelectorAll("img")) {
      if (image.closest("figure")) continue;
      add(pickImageSource(image));
    }
    return result;
  }

  // userscript/src/zhihu/stats.js
  function parseCount(text) {
    const match = String(text || "").match(/(\d+(?:\.\d+)?)(万|亿)?/);
    if (!match) return "0";
    return `${match[1]}${match[2] || ""}`;
  }
  function getButtonCount(button) {
    if (!button) return "0";
    const aria = button.getAttribute("aria-label") || "";
    const ariaMatch = aria.match(/\d+(?:\.\d+)?(?:万|亿)?/);
    if (ariaMatch) return parseCount(ariaMatch[0]);
    return parseCount(button.innerText || "");
  }
  function extractStats(type) {
    const scope = getActionScope(type);
    const action = scope.querySelector(".ContentItem-actions");
    if (!action) {
      return {
        upvotes: "0",
        downvotes: "0",
        comments: "0",
        favorites: "0",
        likes: "0"
      };
    }
    const buttons = [...action.querySelectorAll("button")];
    const findButton = (predicate) => buttons.find(predicate);
    const upvote = findButton((button) => {
      const aria = button.getAttribute("aria-label") || "";
      return /赞同/.test(aria) || /\bVoteButton\b/.test(String(button.className)) && !/VoteButton--down/.test(String(button.className));
    });
    const downvote = findButton((button) => {
      const aria = button.getAttribute("aria-label") || "";
      return /反对/.test(aria) || /VoteButton--down/.test(String(button.className));
    });
    const comment = findButton(
      (button) => /评论/.test(button.getAttribute("aria-label") || "") || /评论/.test(button.innerText || "")
    );
    const favorite = findButton(
      (button) => /收藏/.test(button.getAttribute("aria-label") || "")
    );
    const like = findButton(
      (button) => /喜欢/.test(button.getAttribute("aria-label") || "")
    );
    return {
      upvotes: getButtonCount(upvote),
      downvotes: getButtonCount(downvote),
      comments: getButtonCount(comment),
      favorites: getButtonCount(favorite),
      likes: getButtonCount(like)
    };
  }

  // userscript/src/flows/capture.js
  function buildItemPayload(type, id, url, slug) {
    cleanupEditModal();
    return {
      type,
      id,
      url,
      slug,
      title: getContentTitle(),
      author: getContentAuthor(),
      published_at: getPublishedAt(),
      stats: extractStats(type),
      resources: extractResources(type),
      body_html: getContentHtml(type),
      html: getSnapshotHtml(type)
    };
  }

  // userscript/src/flows/session.js
  var ZHIHU = "https://www.zhihu.com";
  function currentAuthor() {
    return parseAuthorInput(getAuthorInput()) || detectAuthorSlug();
  }
  function samePage(url) {
    if (!url) return false;
    try {
      const target = new URL(url, location.href);
      const current = location.pathname.replace(/\/+$/, "");
      return target.origin === location.origin && target.pathname.replace(/\/+$/, "") === current;
    } catch {
      return false;
    }
  }
  async function startSession(action) {
    setStopped(false);
    const author = currentAuthor();
    if (!author) {
      setStatus("请先在面板填写用户主页链接或 ID");
      return;
    }
    const categories2 = getCategories();
    if (!categories2.length) {
      setStatus("请至少勾选一个分类");
      return;
    }
    if (action === "scan" && !categories2.some((key) => ITEM_CATEGORIES.includes(key))) {
      setStatus("扫描只适用于回答 / 文章 / 想法");
      return;
    }
    setBusy(true);
    setProgress(null);
    try {
      let overwrite = true;
      if (action === "save") {
        const stats = await get(`/api/stats?${query({ author })}`);
        const missing = categories2.filter((key) => {
          const info = stats.categories?.[key];
          return info?.kind === "item" && !info.scanned;
        });
        if (missing.length) {
          setBusy(false);
          setStatus(
            `请先点「扫描」：${missing.map(labelOf).join("、")}`
          );
          return;
        }
        const plan = await get(
          `/api/plan?${query({ author, categories: categories2.join(",") })}`
        );
        if (plan.existing > 0) {
          const cover = window.confirm(
            `已存在 ${plan.existing} 篇存档。

确定：覆盖重存
取消：跳过已存在，只补新的`
          );
          overwrite = cover === true;
        }
      }
      const started = await post("/api/session/start", {
        author,
        action,
        categories: categories2,
        overwrite
      });
      writeWorkflow({
        kind: "session",
        author: started.author,
        action: started.action,
        sessionId: started.session_id
      });
      setProgress(started.progress);
      if (!started.task) {
        await finishSession(started.progress, started.author, "finished");
        return;
      }
      await runTask(started.task);
    } catch (error) {
      halt(explain(error));
    }
  }
  async function resumeSession() {
    const workflow = readWorkflow();
    if (!workflow || workflow.kind !== "session") {
      return false;
    }
    try {
      const result = await get("/api/task/next");
      setProgress(result.progress || null);
      if (result.reason === "no_session") {
        clearWorkflow();
        setBusy(false);
        setStatus("任务会话已结束，请重新开始");
        return true;
      }
      if (!result.task) {
        await finishSession(result.progress, workflow.author, result.reason);
        return true;
      }
      setBusy(true);
      await runTask(result.task);
      return true;
    } catch (error) {
      halt(explain(error));
      return true;
    }
  }
  async function stopSession() {
    const workflow = readWorkflow() || {};
    try {
      await post("/api/stop", { session_id: workflow.sessionId });
    } catch {
    }
    clearWorkflow();
    setBusy(false);
    setProgress(null);
    setStatus("已停止");
  }
  async function runTask(task) {
    if (isStopped()) {
      await stopSession();
      return;
    }
    const workflow = readWorkflow();
    if (!workflow) {
      halt("任务状态已丢失，请重新开始");
      return;
    }
    if (task.url && !samePage(task.url)) {
      const previous = workflow.nav;
      if (previous && previous.url === task.url && Date.now() - previous.at < 6e4) {
        setStatus(`打不开，跳过：${task.url}`);
        await skipTask(task, "page_not_ready", "页面打不开");
        return;
      }
      writeWorkflow({ ...workflow, nav: { url: task.url, at: Date.now() } });
      location.href = task.url;
      return;
    }
    if (workflow.nav) {
      delete workflow.nav;
      writeWorkflow(workflow);
    }
    if (task.kind === "scan") {
      await scanCategory(task);
      return;
    }
    if (task.kind === "item") {
      await captureItem(task);
      return;
    }
    if (task.kind === "snapshot") {
      await captureSnapshot(task);
      return;
    }
    await skipTask(task, "parse_failed", `未知任务类型：${task.kind}`);
  }
  async function nextTask() {
    const workflow = readWorkflow() || {};
    const result = await get("/api/task/next");
    setProgress(result.progress || null);
    if (!result.task) {
      await finishSession(result.progress, workflow.author, result.reason);
      return;
    }
    await runTask(result.task);
  }
  async function finishSession(progress2, author, reason) {
    if (reason === "no_session") {
      clearWorkflow();
      setBusy(false);
      setStatus("任务会话已结束，请重新开始");
      return;
    }
    if (reason === "stopped") {
      clearWorkflow();
      setBusy(false);
      setProgress(null);
      setStatus("已停止");
      return;
    }
    const message = progress2 ? progress2.total ? `完成：共 ${progress2.total} 条，失败 ${progress2.failed} 条` : "没有需要保存的内容" : "任务完成";
    finish(message);
    const target = author ? profileUrl(author, ZHIHU) : null;
    if (target && !samePage(target)) {
      location.href = target;
    }
  }
  async function scanCategory(task) {
    const category = categoryOf(task.category);
    const type = category?.type;
    setStatus(`扫描${task.label}列表……`);
    const seen = /* @__PURE__ */ new Map();
    const collect = () => {
      for (const link of document.querySelectorAll("a[href]")) {
        const item = parseLink(link.href);
        if (!item || item.type !== type) continue;
        if (!seen.has(item.id)) {
          seen.set(item.id, item.url);
        }
      }
    };
    collect();
    const started = Date.now();
    let complete = false;
    while (!isStopped() && Date.now() - started < CONFIG.scanTimeout) {
      const before = seen.size;
      scrollToBottom();
      const grew = await waitFor(
        () => {
          collect();
          return seen.size > before || hasEndMarker() || hasEmptyMarker();
        },
        { timeout: CONFIG.growWait, quiet: 120, stopped: isStopped }
      );
      collect();
      if (hasEndMarker() || hasEmptyMarker()) {
        complete = true;
        break;
      }
      if (grew && seen.size > before) {
        setStatus(`${task.label}：已发现 ${seen.size} 条`);
        continue;
      }
      const idle = await waitFor(
        () => {
          collect();
          return seen.size > before || isNetworkIdle() && !isLoadingIndicator();
        },
        { timeout: 2500, quiet: 300, stopped: isStopped }
      );
      collect();
      if (seen.size > before) {
        setStatus(`${task.label}：已发现 ${seen.size} 条`);
        continue;
      }
      if (!idle) continue;
      const settled = await waitFor(
        () => {
          collect();
          return seen.size === before && isNetworkIdle(400) && !isLoadingIndicator();
        },
        { timeout: 1200, quiet: 250, stopped: isStopped }
      );
      if (settled) {
        complete = true;
        break;
      }
    }
    if (isStopped()) {
      await stopSession();
      return;
    }
    const items = [...seen.entries()].map(([id, url]) => ({ id, url }));
    if (!complete && !items.length) {
      await skipTask(task, "page_not_ready", "列表没有加载出来");
      return;
    }
    if (complete) {
      setStatus(
        items.length ? `${task.label}：${items.length} 条` : `${task.label}：还没有内容`
      );
    } else {
      setStatus(`注意：${task.label}列表可能没有加载完（${items.length} 条）`);
    }
    try {
      await post("/api/scan", {
        session_id: readWorkflow()?.sessionId,
        category: task.category,
        items,
        profile_url: profileUrl(readWorkflow()?.author, ZHIHU)
      });
    } catch (error) {
      halt(explain(error));
      return;
    }
    await nextTask();
  }
  function isSessionBroken(error) {
    return ["no_session", "session_mismatch", "cursor_mismatch"].includes(error?.code);
  }
  async function abortSession(message) {
    clearWorkflow();
    setBusy(false);
    setProgress(null);
    setStatus(message);
  }
  async function captureItem(task) {
    const state = detectPageState();
    if (state !== "ok") {
      await skipTask(task, state, "页面状态异常");
      return;
    }
    const ready = await waitForContent(task.type, isStopped);
    if (!ready) {
      await skipTask(task, "page_not_ready", "正文没有出现");
      return;
    }
    const workflow = readWorkflow() || {};
    const payload = buildItemPayload(task.type, task.id, task.url, workflow.author);
    let result;
    try {
      result = await withRetry(
        () => post("/api/item", {
          ...payload,
          session_id: workflow.sessionId
        }, { timeout: CONFIG.uploadTimeout })
      );
    } catch (error) {
      if (isSessionBroken(error)) {
        await abortSession(explain(error));
        return;
      }
      if (isRetryable(error)) {
        await skipTask(task, "network", error.message);
        return;
      }
      await skipTask(task, error.code === "exists" ? "exists" : "server_error", error.message);
      return;
    }
    setStatus(`已保存：${result.title || task.id}`);
    setProgress(result.progress);
    await nextTask();
  }
  async function skipTask(task, reason, detail) {
    const workflow = readWorkflow() || {};
    setStatus(`跳过（${reason}）：${task.id || task.category}`);
    try {
      await post("/api/task/skip", {
        session_id: workflow.sessionId,
        kind: task.kind,
        category: task.category,
        type: task.type,
        id: task.id,
        reason,
        detail,
        html: task.kind === "item" && reason === "parse_failed" ? getSnapshotHtml(task.type) : void 0
      });
    } catch (error) {
      if (isSessionBroken(error)) {
        await abortSession(explain(error));
        return;
      }
      setStatus(`跳过记录失败：${error.message}`);
    }
    await nextTask();
  }
  async function captureSnapshot(task) {
    const state = detectPageState();
    if (state !== "ok") {
      await skipTask(task, state, "页面状态异常");
      return;
    }
    const settled = await waitFor(
      () => (document.body?.innerText || "").trim().length > 100 && isNetworkIdle(800),
      { timeout: 15e3, quiet: 400, stopped: isStopped }
    );
    if (!settled) {
      await skipTask(task, "page_not_ready", "页面没有加载完成");
      return;
    }
    await scrollPageUntilIdle();
    if (isStopped()) {
      await stopSession();
      return;
    }
    const workflow = readWorkflow() || {};
    let result;
    try {
      result = await post("/api/snapshot", {
        session_id: workflow.sessionId,
        category: task.category,
        url: location.href.split("#")[0],
        html: getSnapshotHtml()
      }, { timeout: CONFIG.uploadTimeout });
    } catch (error) {
      if (isSessionBroken(error)) {
        await abortSession(explain(error));
        return;
      }
      halt(explain(error));
      return;
    }
    setStatus(`已保存${task.label}快照`);
    setProgress(result.progress);
    await nextTask();
  }
  async function scrollPageUntilIdle() {
    const started = Date.now();
    let idleChecks = 0;
    while (!isStopped() && Date.now() - started < CONFIG.scanTimeout) {
      const before = pageHeight();
      scrollToBottom();
      const outcome = await waitFor(
        () => pageHeight() !== before || isNetworkIdle() && !isLoadingIndicator(),
        { timeout: 12e3, quiet: 300, stopped: isStopped }
      );
      if (!outcome) break;
      if (pageHeight() !== before) {
        idleChecks = 0;
        continue;
      }
      idleChecks += 1;
      if (idleChecks >= 2) break;
    }
  }

  // userscript/src/flows/single.js
  async function saveCurrentPage() {
    const item = parseItemPath();
    if (!item) {
      setStatus("当前页面不是回答 / 文章 / 想法");
      return;
    }
    const author = parseAuthorInput(getAuthorInput()) || detectAuthorSlug();
    if (!author) {
      setStatus("无法识别作者，请先在面板填写用户主页链接或 ID");
      return;
    }
    setBusy(true);
    try {
      const state = detectPageState();
      if (state !== "ok") {
        setStatus(state === "login_required" ? "需要登录后才能保存" : "页面状态异常，无法保存");
        return;
      }
      const ready = await waitForContent(item.type, isStopped);
      if (!ready) {
        setStatus("正文没有出现，请稍后重试");
        return;
      }
      const url = location.href.split("#")[0];
      const payload = buildItemPayload(item.type, item.id, url, author);
      const check = await get(
        `/api/item/exists?${query({ author, type: item.type, id: item.id })}`
      );
      let overwrite = false;
      if (check.exists) {
        const cover = window.confirm("这条之前存过。\n\n确定：覆盖\n取消：不保存");
        if (!cover) {
          setStatus("已取消，没有覆盖");
          return;
        }
        overwrite = true;
      }
      const result = await post("/api/item", { ...payload, overwrite });
      setStatus(`已保存：${result.title || item.id}`);
    } catch (error) {
      halt(explain(error));
    } finally {
      setBusy(false);
    }
  }

  // userscript/src/main.js
  trackNetwork();
  var statsRequest = 0;
  async function refreshStats(panel) {
    const token = ++statsRequest;
    const author = currentAuthor();
    if (!author) {
      panel.setStats(null);
      return;
    }
    try {
      const stats = await get(`/api/stats?${query({ author })}`);
      if (token !== statsRequest || currentAuthor() !== author) {
        return;
      }
      panel.setStats(stats);
    } catch {
      if (token === statsRequest) {
        panel.setStats(null);
      }
    }
  }
  async function checkPython(panel) {
    try {
      const health = await get("/api/health", { timeout: 5e3 });
      panel.setConnection(true, health.port);
      if (health.data_dir) {
        setDataDir(health.data_dir);
        panel.setPath(health.data_dir);
      }
      const serverVersion = health.userscript?.version;
      if (serverVersion && serverVersion !== SCRIPT_VERSION) {
        panel.setVersionMismatch(SCRIPT_VERSION, serverVersion);
      }
      return health;
    } catch {
      panel.setConnection(false);
      return null;
    }
  }
  async function savePath(panel, value) {
    const text = String(value || "").trim();
    if (!text) return;
    try {
      const result = await post("/api/settings", { data_dir: text });
      setDataDir(result.data_dir);
      panel.setPath(result.data_dir);
      setStatus(`保存路径已改为：${result.data_dir}`);
    } catch (error) {
      setStatus(`保存路径无效：${error.message}`);
    }
  }
  async function stopAll() {
    setStopped(true);
    await stopSession();
  }
  async function main() {
    if (!document.body) {
      setTimeout(main, 100);
      return;
    }
    const panel = mountPanel({
      scan: () => startSession("scan"),
      save: () => startSession("save"),
      single: () => saveCurrentPage(),
      stop: stopAll,
      path: (value) => savePath(panel, value),
      stats: () => refreshStats(panel),
      author: () => refreshStats(panel)
    });
    const notice = takeNotice();
    if (notice) {
      setStatus(notice);
    }
    const detected = detectAuthorSlug();
    if (detected && /^\/people\//.test(location.pathname)) {
      panel.setAuthor(detected);
      setAuthorInput(detected);
    } else if (!panel.getAuthor() && detected) {
      panel.setAuthor(detected);
    }
    watchAuthor(panel);
    await checkPython(panel);
    await refreshStats(panel);
    window.setInterval(() => refreshStats(panel), 3e3);
    cleanupEditModal();
    window.setInterval(() => {
      if (cleanupEditModal()) {
        setStatus("已移除异常的“修改问题”弹窗");
      }
    }, 2e3);
    try {
      if (await resumeSession()) return;
    } catch (error) {
      setBusy(false);
      setStatus(`启动失败：${error.message}`);
    }
  }
  function watchAuthor(panel) {
    let lastPath = location.pathname;
    window.setInterval(() => {
      if (location.pathname === lastPath) return;
      lastPath = location.pathname;
      if (/^\/people\//.test(lastPath)) {
        const slug = detectAuthorSlug();
        if (slug) {
          panel.setAuthor(slug);
          setAuthorInput(slug);
        }
      }
      refreshStats(panel);
    }, 1e3);
  }
  main();
})();
