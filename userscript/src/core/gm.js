export const KEYS = {
    workflow: 'zhihu_archive_workflow',
    stop: 'zhihu_archive_stop',
    collapsed: 'zhihu_archive_collapsed',
    statsOpen: 'zhihu_archive_stats_open',
    panelPos: 'zhihu_archive_panel_pos',
    author: 'zhihu_archive_author',
    categories: 'zhihu_archive_categories',
    notice: 'zhihu_archive_notice'
};

function store() {
    return typeof GM_getValue === 'function';
}

export function read(key, fallback = null) {
    if (!store()) return fallback;

    try {
        const value = GM_getValue(key, undefined);
        return value === undefined ? fallback : value;
    } catch {
        return fallback;
    }
}

export function write(key, value) {
    if (!store()) return;

    try {
        GM_setValue(key, value);
    } catch {
        /* 忽略存储失败 */
    }
}

export function remove(key) {
    if (typeof GM_deleteValue !== 'function') return;

    try {
        GM_deleteValue(key);
    } catch {
        /* 忽略存储失败 */
    }
}

export function isStopped() {
    return read(KEYS.stop, false) === true;
}

export function setStopped(value) {
    write(KEYS.stop, value === true);
}

// ---------------- 工作流 ----------------

export function readWorkflow() {
    const workflow = read(KEYS.workflow, null);
    return workflow && typeof workflow === 'object' ? workflow : null;
}

export function writeWorkflow(workflow) {
    write(KEYS.workflow, { ...workflow, updatedAt: Date.now() });
}

export function clearWorkflow() {
    remove(KEYS.workflow);
}

// ---------------- 面板提示 ----------------

export function setNotice(text) {
    if (text) write(KEYS.notice, String(text));
}

export function takeNotice() {
    const text = read(KEYS.notice, '');
    remove(KEYS.notice);
    return text || '';
}

// ---------------- 面板输入 ----------------

export function readAuthor() {
    return read(KEYS.author, '') || '';
}

export function writeAuthor(value) {
    write(KEYS.author, String(value || ''));
}

export function readCategories(fallback) {
    const value = read(KEYS.categories, null);
    return Array.isArray(value) ? value : fallback;
}

export function writeCategories(values) {
    write(KEYS.categories, Array.isArray(values) ? values : []);
}

export function clearAllState() {
    clearWorkflow();
    remove(KEYS.stop);
}
