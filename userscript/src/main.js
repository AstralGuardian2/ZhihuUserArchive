import { get, post, query } from './core/api.js';
import { SCRIPT_VERSION } from './core/config.js';
import { trackNetwork } from './core/dom.js';
import { setStopped, takeNotice } from './core/gm.js';
import { setBusy, setStatus } from './core/log.js';
import { setAuthorInput, setDataDir } from './core/uiState.js';
import { mountPanel } from './ui/panel.js';
import { currentAuthor, resumeSession, startSession, stopSession } from './flows/session.js';
import { saveCurrentPage } from './flows/single.js';
import { detectAuthorSlug } from './zhihu/links.js';

trackNetwork();

async function refreshStats(panel) {
    const author = currentAuthor();

    if (!author) {
        panel.setStats(null);
        return;
    }

    try {
        const stats = await get(`/api/stats?${query({ author })}`);
        panel.setStats(stats);
    } catch {
        panel.setStats(null);
    }
}

async function checkPython(panel) {
    try {
        const health = await get('/api/health', { timeout: 5000 });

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
    const text = String(value || '').trim();

    if (!text) return;

    try {
        const result = await post('/api/settings', { data_dir: text });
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
        scan: () => startSession('scan'),
        save: () => startSession('save'),
        single: () => saveCurrentPage(),
        stop: stopAll,
        path: value => savePath(panel, value),
        stats: () => refreshStats(panel),
        author: () => refreshStats(panel)
    });

    const notice = takeNotice();

    if (notice) {
        setStatus(notice);
    }

    const detected = detectAuthorSlug();

    // 站在 /people/* 页面上时，用户框跟随页面上的用户变化。
    if (detected && /^\/people\//.test(location.pathname)) {
        panel.setAuthor(detected);
        setAuthorInput(detected);
    } else if (!panel.getAuthor() && detected) {
        panel.setAuthor(detected);
    }

    watchAuthor(panel);

    await checkPython(panel);
    await refreshStats(panel);
    window.setInterval(() => refreshStats(panel), 3000);

    try {
        if (await resumeSession()) return;
    } catch (error) {
        setBusy(false);
        setStatus(`启动失败：${error.message}`);
    }
}

/** 知乎有时不刷新整页就换用户主页，这里跟着地址栏同步一次。 */
function watchAuthor(panel) {
    let lastPath = location.pathname;

    window.setInterval(() => {
        if (location.pathname === lastPath) return;

        lastPath = location.pathname;

        if (!/^\/people\//.test(lastPath)) return;

        const slug = detectAuthorSlug();

        if (!slug) return;

        panel.setAuthor(slug);
        setAuthorInput(slug);
    }, 1000);
}

main();
