// ==UserScript==
// @name         知乎用户内容采集器
// @namespace    https://example.com/
// @version      1.0.0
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
        scan: 'zhihu_scan_state_v100',
        task: 'zhihu_task_v100',
        content: 'zhihu_content_v100',
        profile: 'zhihu_profile_v100',
        stop: 'zhihu_stop_v100'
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

    function getProfileUrl(slug = getUserSlug()) {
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

    /** 获取正文相关 DOM 根节点：答案取 RichContent-inner，想法取整个 RichContent 以包含图片区域。 */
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
                '.RichContent--hotCommentExpanded',
                '.RichContent',
                '.PinItem',
                '[data-za-detail-view-element_name="Pin"]'
            ]
        };

        for (const selector of selectors[type] || []) {
            const element = document.querySelector(selector);
            if (element && element.innerText?.trim()) {
                return element;
            }
            if (element && type === 'pin' && element.querySelector('img')) {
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

    function getContentAuthor() {
        const selectors = [
            'meta[name="author"]',
            'meta[itemprop="author"]',
            'meta[property="article:author"]',
            '.AuthorInfo-name',
            '.AuthorInfo-name .UserLink-link',
            '[data-za-detail-view-element_name="UserName"]'
        ];

        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (!element) continue;

            const value =
                element.getAttribute('content') ||
                element.getAttribute('title') ||
                element.innerText;

            if (value?.trim()) {
                return value.replace(/\s+/g, ' ').trim();
            }
        }

        return null;
    }

    /** 规范化资源 URL，并过滤浏览器内部的 data/blob 资源。 */
    function normalizeResourceUrl(value) {
        if (!value) return null;

        const raw = value.trim();
        if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) {
            return null;
        }

        try {
            return new URL(raw, location.href).href;
        } catch {
            return null;
        }
    }

    /** 根据 URL 后缀判断资源类型，普通图片统一记为 image。 */
    function getResourceType(url) {
        try {
            const pathname = new URL(url).pathname.toLowerCase();
            const match = pathname.match(/\.([a-z0-9]+)$/);
            const ext = match?.[1] || '';

            if (ext === 'gif') return 'gif';
            if (ext === 'webp') return 'webp';
            if (ext === 'apng') return 'apng';
        } catch {}

        return 'image';
    }

    /** 从一个 img 元素中选择知乎标记的原图 URL；仅在没有原图时才回退到实际加载地址。 */
    function pickOriginalImageUrl(element) {
        const preferredAttrs = [
            'data-original',
            'data-original-url',
            'data-rawsrc',
            'data-actualsrc',
            'src'
        ];

        for (const attr of preferredAttrs) {
            const url = normalizeResourceUrl(element.getAttribute(attr));
            if (url) return url;
        }

        const srcset = element.getAttribute('srcset') || element.getAttribute('data-srcset');
        if (srcset) {
            const candidates = srcset
                .split(',')
                .map(part => part.trim().split(/\s+/)[0])
                .map(normalizeResourceUrl)
                .filter(Boolean);
            return candidates[candidates.length - 1] || null;
        }

        return null;
    }

    /** 提取正文中的唯一图片资源；优先 data-original，避免同时下载缩略图、webp 和原图。 */
    function extractResources(type) {
        const root = getTaskContentRoot(type);
        if (!root) return [];

        const result = [];
        const seen = new Set();

        const add = (url) => {
            if (!url) return;
            const parsed = new URL(url, location.href);
            const key = `${parsed.origin}${parsed.pathname}`;
            if (seen.has(key)) return;
            seen.add(key);
            result.push({
                url: parsed.href,
                type: getResourceType(parsed.href)
            });
        };

        root.querySelectorAll('img').forEach(image => {
            add(pickOriginalImageUrl(image));
        });

        // 某些知乎懒加载图片只留在 noscript 中，再补扫一遍其中的原图。
        for (const node of root.querySelectorAll('noscript')) {
            const html = node.textContent || '';
            const holder = document.createElement('div');
            holder.innerHTML = html;
            holder.querySelectorAll('img').forEach(image => {
                add(pickOriginalImageUrl(image));
            });
        }

        return result;
    }

    /** 定位当前正文所属的操作区，避免把页面其它回答的统计混入当前回答。 */
    function getActionScope(type) {
        const root = getTaskContentRoot(type);
        if (!root) return document;

        return root.closest(
            '.ContentItem, [data-za-detail-view-element_name="Answer"], article, .PinItem'
        ) || root.closest('.RichContent') || document;
    }

    /** 从文本中读取统计数字，支持普通数字以及“万/亿”。 */
    function parseCount(text) {
        const match = String(text || '').match(/(\d+(?:\.\d+)?)(万|亿)?/);
        if (!match) return '0';
        return `${match[1]}${match[2] || ''}`;
    }

    /** 优先使用 aria-label 中的数字；若 aria-label 只有“收藏/喜欢”等标签，则回退到按钮文字。 */
    function getButtonCount(button) {
        if (!button) return '0';

        const aria = button.getAttribute('aria-label') || '';
        const ariaMatch = aria.match(/\d+(?:\.\d+)?(?:万|亿)?/);
        if (ariaMatch) return parseCount(ariaMatch[0]);

        return parseCount(button.innerText || '');
    }

    /** 根据当前内容所属 ContentItem 的操作栏读取五项统计。知乎“反对”按钮通常不提供数量，因此无数字时记为 0。 */
    function extractStats(type) {
        const scope = getActionScope(type);
        const action = scope.querySelector('.ContentItem-actions');
        if (!action) {
            return { upvotes: '0', downvotes: '0', comments: '0', favorites: '0', likes: '0' };
        }

        const buttons = [...action.querySelectorAll('button')];
        const findButton = (predicate) => buttons.find(predicate);

        const upvote = findButton(button => {
            const aria = button.getAttribute('aria-label') || '';
            return /赞同/.test(aria) || /\bVoteButton\b/.test(String(button.className)) && !/VoteButton--down/.test(String(button.className));
        });
        const downvote = findButton(button => {
            const aria = button.getAttribute('aria-label') || '';
            return /反对/.test(aria) || /VoteButton--down/.test(String(button.className));
        });
        const comment = findButton(button =>
            /评论/.test(button.getAttribute('aria-label') || '') || /评论/.test(button.innerText || '')
        );
        const favorite = findButton(button => /收藏/.test(button.getAttribute('aria-label') || ''));
        const like = findButton(button => /喜欢/.test(button.getAttribute('aria-label') || ''));

        return {
            upvotes: getButtonCount(upvote),
            downvotes: getButtonCount(downvote),
            comments: getButtonCount(comment),
            favorites: getButtonCount(favorite),
            likes: getButtonCount(like)
        };
    }

    function parseCurrentAnswerId() {
        const match = location.pathname.match(/\/answer\/(\d+)/);
        return match ? match[1] : null;
    }

    function isolateCurrentAnswer(root) {
        const answerId = parseCurrentAnswerId();
        if (!answerId) return;

        const answerNodes = root.querySelectorAll(
            '[data-za-detail-view-element_name="Answer"]'
        );

        if (!answerNodes.length) return;

        let current = null;

        for (const node of answerNodes) {
            const links = node.querySelectorAll('a[href*="/answer/"]');
            if ([...links].some(link => link.href.includes(`/answer/${answerId}`))) {
                current = node;
                break;
            }

            const id =
                node.getAttribute('data-id') ||
                node.getAttribute('data-answer-id') ||
                node.getAttribute('data-zop-referer');
            if (id && String(id).includes(answerId)) {
                current = node;
                break;
            }
        }

        if (!current) return;

        for (const node of answerNodes) {
            if (node !== current) node.remove();
        }
    }

    function getSnapshotHtml() {
        const root = cloneForSnapshot();
        isolateCurrentAnswer(root);
        return '<!DOCTYPE html>\n' + root.outerHTML;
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

    /** 复制正文节点并移除采集器脚本；想法额外去掉时间和操作栏，但保留图片区域。 */
    function getContentHtml(type) {
        const root = getTaskContentRoot(type);
        if (!root) return '';

        const clone = root.cloneNode(true);
        clone.querySelectorAll('[data-zhihu-collector], script, .ContentItem-actions, .ContentItem-time').forEach(element => element.remove());

        return clone.outerHTML;
    }

    /** 提取干净的正文文本；想法只读取 RichContent-inner，避免把操作按钮文字算入正文。 */
    function getContentText(type) {
        if (type === 'pin') {
            const root = getTaskContentRoot(type);
            const textRoot = root?.querySelector('.RichContent-inner') || root;
            return textRoot?.innerText?.trim() || '';
        }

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
                await finishContentCollection(author);
                return;
            }

            GM_setValue(KEYS.task, result.task);

            setStatus(`准备采集：${result.task.type} ${result.task.id}`);
            location.href = result.task.url;
        } catch (error) {
            GM_deleteValue(KEYS.content);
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

        GM_setValue(KEYS.content, { author, phase: 'content' });
        await startContentSession(author);
    }

    async function finishContentCollection(author) {
        if (isStopped()) return;

        try {
            const check = await request(
                'GET',
                `/api/category/check?author=${encodeURIComponent(author)}&category=lineComments`
            );

            if (check.done) {
                GM_deleteValue(KEYS.content);
                setStatus('✅ 正文和划线采集完成');
                return;
            }
        } catch (error) {
            console.warn('[UNDERLINE] 检查失败，跳过：', error.message);
            GM_deleteValue(KEYS.content);
            setStatus('✅ 正文采集完成（划线检查失败，已跳过）');
            return;
        }

        GM_setValue(KEYS.content, { author, phase: 'lineComments' });
        location.href = `${getProfileUrl(author)}/lineComments`;
    }

    async function resumeContentWorkflow() {
        const state = GM_getValue(KEYS.content, null);

        if (!state || isStopped()) {
            return false;
        }

        if (state.phase !== 'lineComments') {
            return false;
        }

        if (
            /\/lineComments\/?$/.test(location.pathname) &&
            getUserSlug() === state.author
        ) {
            const underlineSaved = await captureLineComments(state.author);

            if (!underlineSaved) {
                console.warn('[UNDERLINE] 保存失败，结束采集');
            }

            if (!isStopped()) GM_deleteValue(KEYS.content);

            return true;
        }

        console.warn('[UNDERLINE] 页面不存在或已重定向，跳过：', location.href);
        GM_deleteValue(KEYS.content);
        setStatus('✅ 正文采集完成（划线页lineComments不存在或已重定向，跳过）');
        return true;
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
                await finishContentCollection(GM_getValue(KEYS.content, {}).author);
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
        const title = getContentTitle();
        const author = getContentAuthor();
        const publishedAt = getPublishedAt();
        const resources = extractResources(task.type);
        const stats = extractStats(task.type);

        console.log('[CONTENT] 正文长度：' + contentText.length);
        console.log('[STATS]', stats);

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

                title,
                author,
                published_at: publishedAt,
                stats,
                resources,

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
                await finishContentCollection(GM_getValue(KEYS.content, {}).author);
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
                await finishContentCollection(GM_getValue(KEYS.content, {}).author);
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
            width: '270px',
            padding: '10px',
            background: '#fff',
            color: '#333',
            border: '1px solid #ccc',
            borderRadius: '10px',
            boxShadow: '0 4px 18px rgba(0,0,0,.2)',
            fontSize: '12px',
            display: 'block'
        });

        panel.innerHTML = `
            <div style="
                display:flex;
                justify-content:space-between;
                align-items:center;
                margin-bottom:10px;
            ">
                <strong style="font-size:14px">
                    知乎采集器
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
                扫描用户
            </button>

            <button id="zhihu-content" class="zhihu-action">
                根据 index 获取正文
            </button>

            <button id="zhihu-profile" class="zhihu-action">
                保存用户主页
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
                    padding:6px;
                    margin-bottom:4px;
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
