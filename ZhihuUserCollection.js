// ==UserScript==
// @name         知乎用户内容采集器
// @namespace    https://example.com/
// @version      0.8.0
// @description  采集知乎用户回答、文章、想法、划线和主页快照
// @match        https://www.zhihu.com/people/*
// @match        https://www.zhihu.com/question/*/answer/*
// @match        https://zhuanlan.zhihu.com/p/*
// @match        https://www.zhihu.com/pin/*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @connect      127.0.0.1
// ==/UserScript==

(function () {
    'use strict';

    const API = 'http://127.0.0.1:8765';

    const CONFIG = {
        maxWait: 2000,
        checkInterval: 400,
        stableRounds: 2
    };

    const KEYS = {
        scan: 'zhihu_scan_state_v080',
        task: 'zhihu_task_v080',
        content: 'zhihu_content_v080',
        profile: 'zhihu_profile_v080',
        stop: 'zhihu_stop_v080'
    };

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // ============================================================
    // HTTP
    // ============================================================

    function request(method, path, data = null) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method,
                url: API + path,
                headers: { 'Content-Type': 'application/json' },
                data: data === null ? undefined : JSON.stringify(data),
                timeout: 15000,

                onload(response) {
                    try {
                        const result = JSON.parse(response.responseText);

                        if (response.status >= 200 && response.status < 300) {
                            resolve(result);
                        } else {
                            reject(new Error(result.error || `HTTP ${response.status}`));
                        }
                    } catch {
                        reject(new Error('Python 返回数据无法解析'));
                    }
                },

                onerror: () => reject(new Error('无法连接 Python')),
                ontimeout: () => reject(new Error('连接 Python 超时'))
            });
        });
    }

    // ============================================================
    // 状态
    // ============================================================

    function isStopped() {
        return GM_getValue(KEYS.stop, false);
    }

    function clearStop() {
        GM_setValue(KEYS.stop, false);
    }

    async function stopAll() {
        GM_setValue(KEYS.stop, true);

        Object.values(KEYS)
            .filter(key => key !== KEYS.stop)
            .forEach(key => GM_deleteValue(key));

        try {
            await request('POST', '/api/stop');
        } catch {}

        setStatus('⏹ 已停止');
    }

    // ============================================================
    // 基础 URL
    // ============================================================

    function getUserSlug() {
        const match = location.pathname.match(/^\/people\/([^/]+)/);
        return match ? decodeURIComponent(match[1]) : null;
    }

    function getProfileUrl() {
        const slug = getUserSlug();
        return slug
            ? `${location.origin}/people/${encodeURIComponent(slug)}`
            : null;
    }

    function isUserHome() {
        return /^\/people\/[^/]+\/?$/.test(location.pathname);
    }

    // ============================================================
    // Python 状态
    // ============================================================

    async function checkPython() {
        try {
            const result = await request('GET', '/api/health');
            setPythonStatus(`🟢 Python 已连接 :${result.port}`);
            return true;
        } catch {
            setPythonStatus('🔴 Python 未连接');
            return false;
        }
    }

    function setPythonStatus(text) {
        const el = document.getElementById('zhihu-python-status');
        if (el) el.textContent = text;
    }

    // ============================================================
    // Index 扫描
    // ============================================================

    function parseLink(href) {
        let url;

        try {
            url = new URL(href, location.href);
        } catch {
            return null;
        }

        let match;

        match = url.pathname.match(/^\/question\/\d+\/answer\/(\d+)/);
        if (match) {
            return {
                type: 'answer',
                id: match[1],
                url: `${url.origin}${url.pathname}`
            };
        }

        match = url.pathname.match(/^\/p\/(\d+)/);
        if (match && url.hostname === 'zhuanlan.zhihu.com') {
            return {
                type: 'article',
                id: match[1],
                url: `${url.origin}${url.pathname}`
            };
        }

        match = url.pathname.match(/^\/pin\/(\d+)/);
        if (match && url.hostname === 'www.zhihu.com') {
            return {
                type: 'pin',
                id: match[1],
                url: `${url.origin}${url.pathname}`
            };
        }

        return null;
    }

    function scanCurrentPage(items, type) {
        const target = {
            answers: 'answer',
            articles: 'article',
            pins: 'pin'
        }[type];

        const known = new Set(items.map(item => String(item.id)));

        for (const link of document.querySelectorAll('a[href]')) {
            const item = parseLink(link.href);

            if (!item || item.type !== target || known.has(String(item.id))) {
                continue;
            }

            known.add(String(item.id));
            items.push({
                id: String(item.id),
                url: item.url
            });
        }
    }

    function pageSignature() {
        return [
            document.documentElement.scrollHeight,
            document.querySelectorAll('a[href]').length,
            document.body?.innerText?.length || 0
        ].join('|');
    }

    async function waitForPageChange(previous) {
        const start = Date.now();

        while (Date.now() - start < CONFIG.maxWait) {
            if (isStopped()) return false;

            await sleep(CONFIG.checkInterval);

            if (pageSignature() !== previous) {
                return true;
            }
        }

        return false;
    }

    async function scanPage(state, type) {
        const label = {
            answers: '回答',
            articles: '文章',
            pins: '想法'
        }[type];

        scanCurrentPage(state[type].items, type);

        let stable = 0;

        while (stable < CONFIG.stableRounds) {
            if (isStopped()) return false;

            const before = pageSignature();
            const beforeCount = state[type].items.length;

            window.scrollTo(0, document.documentElement.scrollHeight);

            const changed = await waitForPageChange(before);

            scanCurrentPage(state[type].items, type);

            const added = state[type].items.length - beforeCount;

            setStatus(`${label}：${state[type].items.length}，本轮新增 ${added}`);

            stable = !changed && added === 0 ? stable + 1 : 0;
        }

        return true;
    }

    function createIndexState(user) {
        const base = `${location.origin}/people/${encodeURIComponent(user)}`;

        return {
            version: 8,
            user: {
                slug: user,
                profile_url: base
            },
            answers: {
                source: `${base}/answers`,
                items: []
            },
            articles: {
                source: `${base}/posts`,
                items: []
            },
            pins: {
                source: `${base}/pins`,
                items: []
            },
            scan: {
                started_at: new Date().toISOString()
            }
        };
    }

    function startIndexScan() {
        const user = getUserSlug();

        if (!user || !isUserHome()) {
            alert('请在知乎用户主页使用此功能。');
            return;
        }

        clearStop();

        GM_deleteValue(KEYS.task);
        GM_deleteValue(KEYS.content);
        GM_deleteValue(KEYS.profile);

        const state = createIndexState(user);
        GM_setValue(KEYS.scan, state);

        location.href = state.answers.source;
    }

    async function finishIndexScan(state) {
        state.scan.finished_at = new Date().toISOString();

        try {
            const result = await request('POST', '/api/index', {
                index: state
            });

            setStatus(
                `✅ index 已保存：` +
                `回答 ${result.index.answers.items.length}，` +
                `文章 ${result.index.articles.items.length}，` +
                `想法 ${result.index.pins.items.length}`
            );

            GM_deleteValue(KEYS.scan);
        } catch (error) {
            setStatus(`❌ index 保存失败：${error.message}`);
        }
    }

    async function resumeIndexScan() {
        const state = GM_getValue(KEYS.scan, null);

        if (!state || isStopped()) {
            return false;
        }

        const steps = [
            ['answers', state.answers.source, '正在扫描回答……'],
            ['articles', state.articles.source, '正在扫描文章……'],
            ['pins', state.pins.source, '正在扫描想法……']
        ];

        for (let i = 0; i < steps.length; i++) {
            const [type, source, label] = steps[i];

            if (!location.pathname.endsWith(`/${type === 'articles' ? 'posts' : type}`)) {
                continue;
            }

            setStatus(label);

            if (!(await scanPage(state, type))) {
                return true;
            }

            if (steps[i + 1]) {
                GM_setValue(KEYS.scan, state);
                location.href = steps[i + 1][1];
            } else {
                await finishIndexScan(state);
            }

            return true;
        }

        return false;
    }

    // ============================================================
    // 正文页面
    // ============================================================

    function getTaskContentRoot(type) {
        const selectors = {
            answer: [
                '.RichContent-inner',
                '.RichContent .RichText',
                '.RichText.CopyrightRichText-richText',
                '[itemprop="text"]'
            ],
            article: [
                '.Post-RichTextContainer',
                '.RichText',
                '[itemprop="articleBody"]'
            ],
            pin: [
                '.RichText',
                '.ztext',
                '.PostContent',
                '[itemprop="text"]'
            ]
        };

        for (const selector of selectors[type] || []) {
            const element = document.querySelector(selector);

            if (element && element.innerText?.trim()) {
                return element;
            }
        }

        return null;
    }

    function getContentTitle() {
        return document.querySelector('h1')
            ?.innerText
            ?.replace(/\s+/g, ' ')
            .trim() || null;
    }

    function getPublishedAt() {
        const selectors = [
            'meta[itemprop="dateCreated"]',
            'meta[itemprop="datePublished"]',
            'meta[property="article:published_time"]',
            'time[datetime]',
            '[data-tooltip^="发布于"]'
        ];

        for (const selector of selectors) {
            const element = document.querySelector(selector);

            if (!element) continue;

            const value =
                element.getAttribute('content') ||
                element.getAttribute('datetime') ||
                element.getAttribute('data-tooltip');

            if (value?.trim()) {
                return value.trim();
            }
        }

        return null;
    }

    function expandContent() {
        const patterns = [
            /阅读全文/,
            /展开全文/,
            /展开回答/,
            /^展开$/
        ];

        for (const element of document.querySelectorAll('button, a')) {
            const text = element.innerText?.replace(/\s+/g, ' ').trim();

            if (!text || !patterns.some(pattern => pattern.test(text))) {
                continue;
            }

            try {
                element.click();
            } catch {}
        }
    }

    function contentSignature(type) {
        const root = getTaskContentRoot(type);

        return [
            getContentTitle() || '',
            root?.innerText?.length || 0,
            root?.outerHTML?.length || 0,
            document.documentElement.outerHTML.length
        ].join('|');
    }

    async function waitForContent(type) {
        const start = Date.now();
        let previous = '';
        let stable = 0;

        while (Date.now() - start < CONFIG.maxWait) {
            if (isStopped()) return false;

            expandContent();
            await sleep(CONFIG.checkInterval);

            const root = getTaskContentRoot(type);
            const signature = contentSignature(type);

            stable = signature === previous ? stable + 1 : 0;
            previous = signature;

            if (
                stable >= CONFIG.stableRounds &&
                (
                    type === 'pin' ||
                    type === 'article' ||
                    (getContentTitle() && root)
                )
            ) {
                return true;
            }
        }

        return true;
    }

    function cloneForSnapshot() {
        const root = document.documentElement.cloneNode(true);

        root.querySelectorAll(
            '[data-zhihu-collector], #zhihu-v080, #zhihu-mini-button'
        ).forEach(element => element.remove());

        return root;
    }

    function getSnapshotHtml() {
        const root = cloneForSnapshot();

        return '<!DOCTYPE html>\n' + root.outerHTML;
    }

    function getContentHtml(type) {
        const root = getTaskContentRoot(type);

        if (!root) {
            return '';
        }

        const clone = root.cloneNode(true);

        clone.querySelectorAll(
            '[data-zhihu-collector], script'
        ).forEach(element => element.remove());

        return clone.outerHTML;
    }

    function getContentText(type) {
        const root = getTaskContentRoot(type);
        return root?.innerText?.trim() || '';
    }

    // ============================================================
    // 内容任务
    // ============================================================

    async function showSkipped(items) {
        for (const item of items || []) {
            setStatus(`${item.type} ${item.id} 跳过`);
            await sleep(50);
        }
    }

    async function getNextTask() {
        const result = await request('GET', '/api/task/next');
        await showSkipped(result.skipped);
        return result.task;
    }

    async function startContentSession(author) {
        try {
            const result = await request('POST', '/api/session/start', {
                author
            });

            await showSkipped(result.skipped);

            if (!result.task) {
                setStatus('✅ 所有正文已经采集完成');
                GM_deleteValue(KEYS.content);
                return;
            }

            GM_setValue(KEYS.task, result.task);

            setStatus(`准备采集：${result.task.type} ${result.task.id}`);
            location.href = result.task.url;
        } catch (error) {
            alert(`启动失败：${error.message}`);
        }
    }

    async function captureLineComments(author) {
        try {
            const check = await request(
                'GET',
                `/api/category/check?author=${encodeURIComponent(author)}&category=lineComments`
            );

            if (check.done) {
                setStatus('✅ underline 已存在，跳过');
                return;
            }
        } catch {
            // 检查失败时仍继续尝试保存。
        }

        setStatus('正在采集 underline……');

        if (!(await scrollToBottom()) || isStopped()) {
            return false;
        }

        try {
            const result = await request('POST', '/api/category', {
                author,
                category: 'lineComments',
                url: location.href.split('#')[0],
                html: getSnapshotHtml()
            });

            setStatus(`✅ underline 已保存：${result.path}`);
            return true;
        } catch (error) {
            setStatus(`❌ underline 保存失败：${error.message}`);
            return false;
        }
    }

    async function startContentCollection() {
        const author = getUserSlug();

        if (!author) {
            alert('请在知乎用户主页使用此功能。');
            return;
        }

        clearStop();
        GM_deleteValue(KEYS.task);
        GM_deleteValue(KEYS.profile);

        if (!(await checkPython())) {
            alert('Python 服务未启动。');
            return;
        }

        try {
            const check = await request(
                'GET',
                `/api/category/check?author=${encodeURIComponent(author)}&category=lineComments`
            );

            if (!check.done) {
                GM_setValue(KEYS.content, {
                    author,
                    phase: 'lineComments'
                });

                location.href = `${getProfileUrl()}/lineComments`;
                return;
            }
        } catch {
            // 检查失败时直接进入正文流程。
        }

        await startContentSession(author);
    }

    async function resumeContentWorkflow() {
        const state = GM_getValue(KEYS.content, null);

        if (!state || isStopped()) {
            return false;
        }

        if (
            state.phase === 'lineComments' &&
            /\/lineComments\/?$/.test(location.pathname)
        ) {
            await captureLineComments(state.author);

            if (!isStopped()) {
                GM_deleteValue(KEYS.content);
                await startContentSession(state.author);
            }

            return true;
        }

        return false;
    }

    async function processCurrentTask() {
        const task = GM_getValue(KEYS.task, null);

        if (!task || isStopped()) {
            return;
        }

        const current = location.href.split('#')[0];
        const expected = task.url.split('#')[0];

        if (current !== expected) {
            return;
        }

        try {
            const next = await request('GET', '/api/task/next');

            await showSkipped(next.skipped);

            if (!next.task) {
                GM_deleteValue(KEYS.task);
                setStatus('✅ 正文采集完成');
                return;
            }

            if (
                next.task.type !== task.type ||
                String(next.task.id) !== String(task.id)
            ) {
                GM_setValue(KEYS.task, next.task);
                location.href = next.task.url;
                return;
            }
        } catch (error) {
            setStatus(`状态检查失败：${error.message}，继续当前任务`);
        }

        setStatus(`等待正文：${task.id}`);

        if (!(await waitForContent(task.type)) || isStopped()) {
            return;
        }

        const html = getSnapshotHtml();
        const contentHtml = getContentHtml(task.type);
        const contentText = getContentText(task.type);

        if (!html || !contentHtml || !contentText) {
            await skipTask(task, '❌ 未取得正文');
            return;
        }

        try {
            const result = await request('POST', '/api/content', {
                session_id: task.session_id,
                type: task.type,
                id: task.id,
                url: task.url,

                title: getContentTitle(),
                published_at: getPublishedAt(),

                html,
                content_html: contentHtml,
                content_text: contentText
            });

            setStatus(`✅ 已保存：${task.id} → ${result.path}`);

            GM_deleteValue(KEYS.task);

            if (isStopped()) {
                return;
            }

            const next = await getNextTask();

            if (!next) {
                setStatus('✅ 正文采集完成');
                return;
            }

            GM_setValue(KEYS.task, next);
            location.href = next.url;
        } catch (error) {
            await skipTask(task, `❌ 保存失败：${error.message}`);
        }
    }

    async function skipTask(task, prefix) {
        setStatus(`${prefix}，跳过：${task.id}`);

        try {
            await request('POST', '/api/task/skip', {
                session_id: task.session_id,
                type: task.type,
                id: task.id
            });
        } catch (error) {
            setStatus(`${prefix}；标记跳过失败：${error.message}`);
            GM_deleteValue(KEYS.task);
            return;
        }

        GM_deleteValue(KEYS.task);

        if (isStopped()) {
            return;
        }

        try {
            const next = await getNextTask();

            if (!next) {
                setStatus('✅ 正文采集完成');
                return;
            }

            GM_setValue(KEYS.task, next);
            location.href = next.url;
        } catch (error) {
            setStatus(`❌ 获取下一项失败：${error.message}`);
        }
    }

    // ============================================================
    // 页面滚动
    // ============================================================

    async function scrollToBottom() {
        let stable = 0;
        let previous = '';

        while (stable < 3) {
            if (isStopped()) return false;

            window.scrollTo(0, document.documentElement.scrollHeight);
            await sleep(700);

            const signature = pageSignature();

            stable = signature === previous ? stable + 1 : 0;
            previous = signature;
        }

        return true;
    }

    // ============================================================
    // 用户主页快照
    // ============================================================

    async function startProfileSnapshot() {
        const author = getUserSlug();

        if (!author) {
            alert('请在知乎用户页面使用此功能。');
            return;
        }

        clearStop();
        GM_deleteValue(KEYS.task);
        GM_deleteValue(KEYS.scan);
        GM_deleteValue(KEYS.content);

        try {
            const check = await request(
                'GET',
                `/api/profile/check?author=${encodeURIComponent(author)}`
            );

            if (check.exists) {
                setStatus(`✅ 主页快照已存在，不覆盖：${check.path}`);
                return;
            }
        } catch (error) {
            setStatus(`❌ 检查主页快照失败：${error.message}`);
            return;
        }

        if (!isUserHome()) {
            GM_setValue(KEYS.profile, {
                author,
                profileUrl: getProfileUrl()
            });

            location.href = getProfileUrl();
            return;
        }

        await processProfileSnapshot(author);
    }

    async function processProfileSnapshot(author) {
        const pending = GM_getValue(KEYS.profile, null);
        author = pending?.author || author;

        if (!author || !isUserHome() || isStopped()) {
            return;
        }

        setStatus('正在滚动用户主页……');

        if (!(await scrollToBottom()) || isStopped()) {
            return;
        }

        try {
            const result = await request('POST', '/api/profile', {
                author,
                url: location.href.split('#')[0],
                html: getSnapshotHtml()
            });

            setStatus(
                result.saved
                    ? `✅ 用户主页已保存：${result.path}`
                    : `✅ 主页快照已存在：${result.path}`
            );

            GM_deleteValue(KEYS.profile);
        } catch (error) {
            setStatus(`❌ 用户主页保存失败：${error.message}`);
        }
    }

    // ============================================================
    // UI
    // ============================================================

    function createUI() {
        if (document.getElementById('zhihu-v080')) {
            return;
        }

        const mini = document.createElement('button');

        mini.id = 'zhihu-mini-button';
        mini.dataset.zhihuCollector = '1';
        mini.textContent = '知乎采集';

        Object.assign(mini.style, {
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            zIndex: '999999',
            padding: '7px 10px',
            border: '1px solid #ccc',
            borderRadius: '7px',
            background: '#fff',
            color: '#333',
            cursor: 'pointer',
            boxShadow: '0 2px 10px rgba(0,0,0,.15)',
            display: 'none'
        });

        const panel = document.createElement('div');

        panel.id = 'zhihu-v080';
        panel.dataset.zhihuCollector = '1';

        Object.assign(panel.style, {
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            zIndex: '999999',
            width: '310px',
            padding: '14px',
            background: '#fff',
            color: '#333',
            border: '1px solid #ccc',
            borderRadius: '10px',
            boxShadow: '0 4px 18px rgba(0,0,0,.2)',
            fontSize: '14px',
            display: 'block'
        });

        panel.innerHTML = `
            <div style="
                display:flex;
                justify-content:space-between;
                align-items:center;
                margin-bottom:10px;
            ">
                <strong style="font-size:16px">
                    知乎采集器 V0.8.0
                </strong>

                <button
                    id="zhihu-collapse"
                    style="
                        border:0;
                        background:transparent;
                        cursor:pointer;
                        font-size:18px;
                    "
                >×</button>
            </div>

            <div
                id="zhihu-python-status"
                style="
                    margin-bottom:10px;
                    font-size:12px;
                "
            >
                Python：检查中……
            </div>

            <button id="zhihu-scan" class="zhihu-action">
                扫描用户，更新 index
            </button>

            <button id="zhihu-content" class="zhihu-action">
                根据 index 获取正文
            </button>

            <button id="zhihu-profile" class="zhihu-action">
                采集用户主页快照
            </button>

            <button id="zhihu-stop" class="zhihu-action">
                停止所有进程
            </button>

            <div
                id="zhihu-status"
                style="
                    margin-top:10px;
                    font-size:12px;
                    line-height:1.6;
                    word-break:break-all;
                "
            >
                等待操作
            </div>

            <style>
                .zhihu-action {
                    width:100%;
                    padding:8px;
                    margin-bottom:6px;
                }
            </style>
        `;

        document.body.append(mini, panel);

        mini.onclick = () => {
            mini.style.display = 'none';
            panel.style.display = 'block';
        };

        panel.querySelector('#zhihu-collapse').onclick = () => {
            panel.style.display = 'none';
            mini.style.display = 'block';
        };

        panel.querySelector('#zhihu-scan').onclick = startIndexScan;
        panel.querySelector('#zhihu-content').onclick = startContentCollection;
        panel.querySelector('#zhihu-profile').onclick = startProfileSnapshot;
        panel.querySelector('#zhihu-stop').onclick = stopAll;

        checkPython();
    }

    function setStatus(text) {
        const element = document.getElementById('zhihu-status');

        if (element) {
            element.textContent = text;
        }

        console.log('[知乎采集器]', text);
    }

    // ============================================================
    // Main
    // ============================================================

    async function main() {
        createUI();

        const task = GM_getValue(KEYS.task, null);

        if (task) {
            await processCurrentTask();
            return;
        }

        if (await resumeContentWorkflow()) {
            return;
        }

        const profile = GM_getValue(KEYS.profile, null);

        if (profile && isUserHome()) {
            await processProfileSnapshot(profile.author || getUserSlug());
            return;
        }

        await resumeIndexScan();
    }

    main();
})();