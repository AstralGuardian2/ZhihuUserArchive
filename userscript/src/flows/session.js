import { get, isRetryable, post, query, withRetry } from '../core/api.js';
import { CONFIG } from '../core/config.js';
import { explain, finish, halt } from '../core/flow.js';
import { clearWorkflow, isStopped, readWorkflow, setStopped, writeWorkflow } from '../core/gm.js';
import { setBusy, setProgress, setStatus } from '../core/log.js';
import { getAuthorInput, getCategories } from '../core/uiState.js';
import { categoryOf, ITEM_CATEGORIES, labelOf } from '../core/categories.js';
import {
    detectAuthorSlug,
    parseAuthorInput,
    parseLink,
    profileUrl
} from '../zhihu/links.js';
import { detectPageState, getSnapshotHtml, waitForContent } from '../zhihu/page.js';
import {
    hasEmptyMarker,
    hasEndMarker,
    isLoadingIndicator,
    isNetworkIdle,
    pageHeight,
    scrollToBottom,
    waitFor
} from '../core/dom.js';
import { buildItemPayload } from './capture.js';

const ZHIHU = 'https://www.zhihu.com';

/** 面板里填的优先；没填就从当前页面推断。 */
export function currentAuthor() {
    return parseAuthorInput(getAuthorInput()) || detectAuthorSlug();
}

function samePage(url) {
    if (!url) return false;

    try {
        const target = new URL(url, location.href);
        const current = location.pathname.replace(/\/+$/, '');
        return (
            target.origin === location.origin &&
            target.pathname.replace(/\/+$/, '') === current
        );
    } catch {
        return false;
    }
}

// ------------------------------------------------------------
// 入口
// ------------------------------------------------------------

export async function startSession(action) {
    setStopped(false);

    const author = currentAuthor();

    if (!author) {
        setStatus('请先在面板填写用户主页链接或 ID');
        return;
    }

    const categories = getCategories();

    if (!categories.length) {
        setStatus('请至少勾选一个分类');
        return;
    }

    if (action === 'scan' && !categories.some(key => ITEM_CATEGORIES.includes(key))) {
        setStatus('扫描只适用于回答 / 文章 / 想法');
        return;
    }

    setBusy(true);
    setProgress(null);

    try {
        let overwrite = true;

        if (action === 'save') {
            // 存档只吃上次扫描的结果；没扫描过的分类先提示去扫描。
            const stats = await get(`/api/stats?${query({ author })}`);
            const missing = categories.filter(key => {
                const info = stats.categories?.[key];
                return info?.kind === 'item' && !info.scanned;
            });

            if (missing.length) {
                setBusy(false);
                setStatus(
                    `请先点「扫描」：${missing.map(labelOf).join('、')}`
                );
                return;
            }

            const plan = await get(
                `/api/plan?${query({ author, categories: categories.join(',') })}`
            );

            if (plan.existing > 0) {
                const cover = window.confirm(
                    `已存在 ${plan.existing} 篇存档。\n\n` +
                    '确定：覆盖重存\n取消：跳过已存在，只补新的'
                );
                overwrite = cover === true;
            }
        }

        const started = await post('/api/session/start', {
            author,
            action,
            categories,
            overwrite
        });

        writeWorkflow({
            kind: 'session',
            author: started.author,
            action: started.action,
            sessionId: started.session_id
        });

        setProgress(started.progress);

        if (!started.task) {
            await finishSession(started.progress, started.author, 'finished');
            return;
        }

        await runTask(started.task);
    } catch (error) {
        halt(explain(error));
    }
}

export async function resumeSession() {
    const workflow = readWorkflow();

    if (!workflow || workflow.kind !== 'session') {
        return false;
    }

    try {
        const result = await get('/api/task/next');
        setProgress(result.progress || null);

        if (result.reason === 'no_session') {
            clearWorkflow();
            setBusy(false);
            setStatus('任务会话已结束，请重新开始');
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

export async function stopSession() {
    const workflow = readWorkflow() || {};

    try {
        await post('/api/stop', { session_id: workflow.sessionId });
    } catch {
        /* 服务没起来也允许停止 */
    }

    clearWorkflow();
    setBusy(false);
    setProgress(null);
    setStatus('已停止');
}

// ------------------------------------------------------------
// 任务分发
// ------------------------------------------------------------

async function runTask(task) {
    if (isStopped()) {
        await stopSession();
        return;
    }

    const workflow = readWorkflow();

    if (!workflow) {
        halt('任务状态已丢失，请重新开始');
        return;
    }

    if (task.url && !samePage(task.url)) {
        const previous = workflow.nav;

        // 同一个任务连续跳两次还没到位：不再死循环，跳过它继续下一个。
        if (previous && previous.url === task.url && Date.now() - previous.at < 60000) {
            setStatus(`打不开，跳过：${task.url}`);
            await skipTask(task, 'page_not_ready', '页面打不开');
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

    if (task.kind === 'scan') {
        await scanCategory(task);
        return;
    }

    if (task.kind === 'item') {
        await captureItem(task);
        return;
    }

    if (task.kind === 'snapshot') {
        await captureSnapshot(task);
        return;
    }

    await skipTask(task, 'parse_failed', `未知任务类型：${task.kind}`);
}

async function nextTask() {
    const workflow = readWorkflow() || {};
    const result = await get('/api/task/next');

    setProgress(result.progress || null);

    if (!result.task) {
        await finishSession(result.progress, workflow.author, result.reason);
        return;
    }

    await runTask(result.task);
}

async function finishSession(progress, author, reason) {
    if (reason === 'no_session') {
        clearWorkflow();
        setBusy(false);
        setStatus('任务会话已结束，请重新开始');
        return;
    }

    if (reason === 'stopped') {
        clearWorkflow();
        setBusy(false);
        setProgress(null);
        setStatus('已停止');
        return;
    }

    const message = progress
        ? (progress.total
            ? `完成：共 ${progress.total} 条，失败 ${progress.failed} 条`
            : '没有需要保存的内容')
        : '任务完成';

    finish(message);

    const target = author ? profileUrl(author, ZHIHU) : null;

    if (target && !samePage(target)) {
        location.href = target;
    }
}

// ------------------------------------------------------------
// 扫描列表
// ------------------------------------------------------------

async function scanCategory(task) {
    const category = categoryOf(task.category);
    const type = category?.type;

    setStatus(`扫描${task.label}列表……`);

    const seen = new Map();

    const collect = () => {
        for (const link of document.querySelectorAll('a[href]')) {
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

        // 第一信号：新条目出现 / 到底标记 / 空列表提示。这一层不等网络空闲，快。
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

        // 第二信号：没有新内容时，确认页面确实加载完了（而不是请求还没回来）。
        const idle = await waitFor(
            () => {
                collect();
                return seen.size > before || (isNetworkIdle() && !isLoadingIndicator());
            },
            { timeout: 2500, quiet: 300, stopped: isStopped }
        );

        collect();

        if (seen.size > before) {
            setStatus(`${task.label}：已发现 ${seen.size} 条`);
            continue;
        }

        if (!idle) continue;

        // 再确认一次，避免把“慢请求”当成到底。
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
        await skipTask(task, 'page_not_ready', '列表没有加载出来');
        return;
    }

    if (complete) {
        setStatus(
            items.length
                ? `${task.label}：${items.length} 条`
                : `${task.label}：还没有内容`
        );
    } else {
        setStatus(`注意：${task.label}列表可能没有加载完（${items.length} 条）`);
    }

    try {
        await post('/api/scan', {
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

// ------------------------------------------------------------
// 单条内容
// ------------------------------------------------------------

function isSessionBroken(error) {
    return ['no_session', 'session_mismatch', 'cursor_mismatch'].includes(error?.code);
}

async function abortSession(message) {
    clearWorkflow();
    setBusy(false);
    setProgress(null);
    setStatus(message);
}

async function captureItem(task) {
    const state = detectPageState();

    if (state !== 'ok') {
        await skipTask(task, state, '页面状态异常');
        return;
    }

    const ready = await waitForContent(task.type, isStopped);

    if (!ready) {
        await skipTask(task, 'page_not_ready', '正文没有出现');
        return;
    }

    const workflow = readWorkflow() || {};
    const payload = buildItemPayload(task.type, task.id, task.url, workflow.author);

    let result;

    try {
        result = await withRetry(
            () => post('/api/item', {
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
            await skipTask(task, 'network', error.message);
            return;
        }

        await skipTask(task, error.code === 'exists' ? 'exists' : 'server_error', error.message);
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
        await post('/api/task/skip', {
            session_id: workflow.sessionId,
            kind: task.kind,
            category: task.category,
            type: task.type,
            id: task.id,
            reason,
            detail,
            html: task.kind === 'item' && reason === 'parse_failed'
                ? getSnapshotHtml(task.type)
                : undefined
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

// ------------------------------------------------------------
// 整页快照（划线 / 主页）
// ------------------------------------------------------------

async function captureSnapshot(task) {
    const state = detectPageState();

    if (state !== 'ok') {
        await skipTask(task, state, '页面状态异常');
        return;
    }

    const settled = await waitFor(
        () => (document.body?.innerText || '').trim().length > 100 && isNetworkIdle(800),
        { timeout: 15000, quiet: 400, stopped: isStopped }
    );

    if (!settled) {
        await skipTask(task, 'page_not_ready', '页面没有加载完成');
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
        result = await post('/api/snapshot', {
            session_id: workflow.sessionId,
            category: task.category,
            url: location.href.split('#')[0],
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
            () => pageHeight() !== before || (isNetworkIdle() && !isLoadingIndicator()),
            { timeout: 12000, quiet: 300, stopped: isStopped }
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
