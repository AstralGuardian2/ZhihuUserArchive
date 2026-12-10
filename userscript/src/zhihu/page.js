import { CONFIG } from '../core/config.js';
import { isNetworkIdle, waitFor } from '../core/dom.js';
import { getType } from './types/index.js';

const ANSWER_ID = /\/answer\/(\d+)/;
const ANSWER_ITEM_SELECTOR =
    '[data-za-detail-view-element_name="Answer"], .AnswerItem, .ContentItem';

function currentAnswerId() {
    const match = location.pathname.match(ANSWER_ID);
    return match ? match[1] : null;
}

function answerItems(scope) {
    return [...scope.querySelectorAll(ANSWER_ITEM_SELECTOR)].filter(node => {
        if (node.querySelector('a[href*="/answer/"]')) {
            return true;
        }

        const zop = String(node.getAttribute('data-zop') || '');
        return /"type"\s*:\s*"Answer"/.test(zop) || zop.includes('"itemId"');
    });
}

function isCurrentAnswerItem(node, answerId) {
    if (node.querySelector(`a[href*="/answer/${answerId}"]`)) {
        return true;
    }

    const zop = `${node.getAttribute('data-zop') || ''} ${node.getAttribute('data-za-extra-module') || ''}`;
    return zop.includes(answerId);
}

/** 问题页里可能同时挂多个回答，按链接/zop 找当前这一条（取最内层匹配）。 */
function findAnswerContainer(answerId) {
    let found = null;

    for (const node of answerItems(document)) {
        if (isCurrentAnswerItem(node, answerId)) {
            found = node;
        }
    }

    return found;
}

// ------------------------------------------------------------
// 克隆树定位：整页快照只留当前这一条回答
// ------------------------------------------------------------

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

/** 正文根节点。想法在没有文字时以图片为准。 */
export function getContentRoot(type) {
    if (type === 'answer') {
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

        if (element && type === 'pin' && element.querySelector('img')) {
            return element;
        }
    }

    return null;
}

export function getContentTitle() {
    return (
        document
            .querySelector('h1')
            ?.innerText?.replace(/\s+/g, ' ')
            .trim() || null
    );
}

export function getPublishedAt() {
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

export function getContentAuthor() {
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

/** 当前正文所属的操作区，避免混入页面上其它回答的统计。 */
export function getActionScope(type) {
    const root = getContentRoot(type);
    if (!root) return document;

    return (
        root.closest(
            '.ContentItem, [data-za-detail-view-element_name="Answer"], article, .PinItem'
        ) ||
        root.closest('.RichContent') ||
        document
    );
}

// ------------------------------------------------------------
// 图片：一律取“原图地址”，不依赖懒加载是否已触发
// ------------------------------------------------------------

const LAZY_ATTRS = [
    'data-original',
    'data-actualsrc',
    'data-original-token',
    'data-src',
    'data-srcset',
    'srcset',
    'data-lazy-status',
    'class',
    'width',
    'height'
];

export function pickImageSource(image) {
    const candidates = [
        image.getAttribute('data-original'),
        image.getAttribute('data-actualsrc'),
        image.getAttribute('data-src'),
        image.getAttribute('src')
    ];

    for (const value of candidates) {
        const url = String(value || '').trim();

        if (url && !url.startsWith('data:') && !url.startsWith('blob:')) {
            return url;
        }
    }

    return null;
}

/** 一个 figure 只留一张图，src 指向原图；拿不到原图的占位图直接删掉。 */
function normalizeImages(root) {
    for (const figure of [...root.querySelectorAll('figure')]) {
        figure.querySelectorAll('noscript').forEach(node => node.remove());

        const images = [...figure.querySelectorAll('img')];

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

        chosen.setAttribute('src', source);

        for (const attr of LAZY_ATTRS) {
            chosen.removeAttribute(attr);
        }
    }

    for (const image of [...root.querySelectorAll('img')]) {
        if (image.closest('figure')) {
            continue;
        }

        const source = pickImageSource(image);

        if (!source) {
            image.remove();
            continue;
        }

        image.setAttribute('src', source);

        for (const attr of LAZY_ATTRS) {
            image.removeAttribute(attr);
        }
    }
}

/** 正文 HTML：图片已归一化，可以直接交给服务端转 Markdown。 */
export function getContentHtml(type) {
    const root = getContentRoot(type);
    if (!root) return '';

    const clone = root.cloneNode(true);

    clone
        .querySelectorAll(
            '[data-zhihu-collector], #zhihu-archive-root, script, style, noscript, ' +
            '.ContentItem-actions, .ContentItem-time'
        )
        .forEach(node => node.remove());

    normalizeImages(clone);
    return clone.outerHTML;
}

export function getSnapshotHtml(type) {
    const root = document.documentElement.cloneNode(true);

    // 先在“完整结构”的克隆里定位并精简，避免面板节点影响路径。
    if (type === 'answer') {
        isolateAnswer(root);
    }

    root
        .querySelectorAll('[data-zhihu-collector], #zhihu-archive-root')
        .forEach(node => node.remove());

    return '<!DOCTYPE html>\n' + root.outerHTML;
}

const EDIT_REASON_TITLE = '为什么修改问题';

/**
 * 知乎的“修改问题”理由弹窗有时只把 React 状态置为关闭，DOM 却留在页面上，
 * 点关闭也去不掉。这里在回答页上把这种残留弹窗直接移除。
 */
export function cleanupEditModal() {
    if (!/^\/question\/\d+\/answer\/\d+/.test(location.pathname)) {
        return false;
    }

    let removed = false;

    for (const modal of [...document.querySelectorAll('.Modal-wrapper')]) {
        if (!(modal.innerText || '').includes(EDIT_REASON_TITLE)) {
            continue;
        }

        modal.remove();
        removed = true;
    }

    return removed;
}

// ------------------------------------------------------------
// 就绪判断
// ------------------------------------------------------------

export function contentReady(type) {
    const root = getContentRoot(type);

    if (!root) {
        return false;
    }

    if ((root.innerText || '').trim().length < 2) {
        return false;
    }

    return type === 'pin' || Boolean(getContentTitle());
}

function isShown(element) {
    if (!element) {
        return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

/** 按钮文字：去掉零宽字符，避免“​显示全部”“​13 条评论”匹配不上。 */
function buttonText(element) {
    return (element.innerText || '')
        .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** 回答页：把问题描述点开一次（只点“显示全部”）。 */
function expandQuestionDetail() {
    const button = document.querySelector('.QuestionRichText-more');

    if (button && isShown(button)) {
        button.click();
        return true;
    }

    for (const element of document.querySelectorAll('.QuestionHeader button')) {
        if (buttonText(element).startsWith('显示全部') && isShown(element)) {
            element.click();
            return true;
        }
    }

    return false;
}

/** 回答页：点开“N 条评论”，让评论一起进快照。 */
function expandAnswerComments() {
    const answerId = currentAnswerId();
    const card = answerId ? findAnswerContainer(answerId) : null;

    if (!card) {
        return false;
    }

    for (const element of card.querySelectorAll('button')) {
        const match = buttonText(element).match(/^(\d[\d,]*)\s*条评论$/);

        if (!match || !isShown(element)) {
            continue;
        }

        if (Number(match[1].replace(/,/g, '')) <= 0) {
            continue;
        }

        element.click();
        return true;
    }

    return false;
}

/**
 * 等正文出现。
 *
 * 打开 URL 时正文已经是完整的，不再点“展开/阅读全文”；
 * 回答页额外点一次问题的“显示全部”和“N 条评论”。
 */
export async function waitForContent(type, stopped) {
    cleanupEditModal();

    let showAll = false;
    let comments = false;

    const ready = await waitFor(
        () => {
            if (type === 'answer') {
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
            () => document.querySelectorAll('.CommentContent, .CommentItem').length > 0,
            { timeout: 3000, quiet: 250, stopped }
        );

        if (shown) {
            await waitFor(
                () => isNetworkIdle(600),
                { timeout: 3000, quiet: 200, stopped }
            );
        }
    }

    cleanupEditModal();
    return true;
}

// ------------------------------------------------------------
// 页面状态
// ------------------------------------------------------------

export function detectPageState() {
    const url = location.href;
    const text = document.body?.innerText || '';

    if (/\/signin|\/unhuman|\/captcha/i.test(url)) {
        return 'login_required';
    }

    if (document.querySelector('#captcha, .Captcha, .Unhuman')) {
        return 'login_required';
    }

    if (/安全验证|请完成验证|拖动滑块/.test(text)) {
        return 'login_required';
    }

    if (/请求过于频繁|操作过于频繁|访问过于频繁/.test(text)) {
        return 'rate_limited';
    }

    if (/没有知识存在的荒原|内容已被删除|该内容已删除|页面不存在/.test(text)) {
        return 'deleted';
    }

    return 'ok';
}
