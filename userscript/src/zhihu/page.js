import { CONFIG } from '../core/config.js';
import { expandContent, hasExpandButton, isNetworkIdle, waitFor } from '../core/dom.js';
import { getType } from './types/index.js';

const ANSWER_ID = /\/answer\/(\d+)/;

function currentAnswerId() {
    const match = location.pathname.match(ANSWER_ID);
    return match ? match[1] : null;
}

/** 问题页里可能同时挂多个回答，按链接/zop 找当前这一条。 */
function findAnswerContainer(answerId) {
    const nodes = document.querySelectorAll(
        '[data-za-detail-view-element_name="Answer"], .AnswerItem, .ContentItem'
    );

    for (const node of nodes) {
        if (node.querySelector(`a[href*="/answer/${answerId}"]`)) {
            return node;
        }

        const zop = `${node.getAttribute('data-zop') || ''} ${node.getAttribute('data-za-extra-module') || ''}`;

        if (zop.includes(answerId)) {
            return node;
        }
    }

    return null;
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

export function getSnapshotHtml() {
    const root = document.documentElement.cloneNode(true);

    root
        .querySelectorAll('[data-zhihu-collector], #zhihu-archive-root')
        .forEach(node => node.remove());

    return '<!DOCTYPE html>\n' + root.outerHTML;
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

/**
 * 等正文出现并展开完成。
 *
 * 判定依据：正文节点有文字、标题在、没有“阅读全文”这类按钮；
 * 时间（CONFIG.waitTimeout）只是兜底，超时会显式返回 false，由调用方记失败。
 */
export async function waitForContent(type, stopped) {
    const truncated = hasExpandButton();

    const ready = await waitFor(
        () => {
            expandContent();
            return contentReady(type);
        },
        { timeout: CONFIG.waitTimeout, quiet: CONFIG.quiet, stopped }
    );

    if (!ready) {
        return false;
    }

    if (truncated) {
        await waitFor(
            () => !hasExpandButton() && isNetworkIdle(800),
            { timeout: 10000, quiet: CONFIG.quiet, stopped }
        );
    }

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
