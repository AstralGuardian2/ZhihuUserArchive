import { categoryOf } from '../core/categories.js';

function isZhihuHost(hostname) {
    return hostname === 'zhihu.com' || hostname.endsWith('.zhihu.com');
}

/** 把任意链接解析成 {type, id, url}，用于列表扫描。 */
export function parseLink(href, base = location.href) {
    let url;

    try {
        url = new URL(href, base);
    } catch {
        return null;
    }

    let match = url.pathname.match(/^\/question\/\d+\/answer\/(\d+)/);

    if (match) {
        return { type: 'answer', id: match[1], url: `${url.origin}${url.pathname}` };
    }

    // 专栏文章在 zhuanlan.zhihu.com/p/…，知乎也在往 www.zhihu.com/p/… 迁，两个都收。
    match = url.pathname.match(/^\/p\/(\d+)/);

    if (match && isZhihuHost(url.hostname)) {
        return { type: 'article', id: match[1], url: `${url.origin}${url.pathname}` };
    }

    match = url.pathname.match(/^\/pin\/(\d+)/);

    if (match && isZhihuHost(url.hostname)) {
        return { type: 'pin', id: match[1], url: `${url.origin}${url.pathname}` };
    }

    return null;
}

/** 当前页面是哪种内容（用于“保存当前页”）。 */
export function parseItemPath(pathname = location.pathname, hostname = location.hostname) {
    let match = pathname.match(/^\/question\/\d+\/answer\/(\d+)/);

    if (match) {
        return { type: 'answer', id: match[1] };
    }

    match = pathname.match(/^\/p\/(\d+)/);

    if (match && isZhihuHost(hostname)) {
        return { type: 'article', id: match[1] };
    }

    match = pathname.match(/^\/pin\/(\d+)/);

    if (match && isZhihuHost(hostname)) {
        return { type: 'pin', id: match[1] };
    }

    return null;
}

export function slugFromHref(href) {
    if (!href) return null;

    const match = String(href).match(/\/people\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
}

export function getUserSlug(pathname = location.pathname) {
    return slugFromHref(pathname);
}

export function isUserHome(pathname = location.pathname) {
    return /^\/people\/[^/]+\/?$/.test(pathname);
}

const AUTHOR_SELECTORS = [
    '.AuthorInfo-name a[href*="/people/"]',
    '.AuthorInfo a[href*="/people/"]',
    '[itemprop="author"] a[href*="/people/"]',
    '.ContentItem-meta a[href*="/people/"]',
    'a[data-za-detail-view-element_name="User"][href*="/people/"]'
];

/**
 * 从当前页面推断作者。
 *
 * 不再要求必须站在用户主页：主页看路径，回答/文章/想法看作者卡片。
 */
export function detectAuthorSlug() {
    const fromPath = getUserSlug();

    if (fromPath) {
        return fromPath;
    }

    for (const selector of AUTHOR_SELECTORS) {
        const node = document.querySelector(selector);
        const slug = slugFromHref(node?.getAttribute('href'));

        if (slug) {
            return slug;
        }
    }

    return null;
}

/** 面板里手填的值：支持主页链接、带 /people/ 的网址、裸 ID。 */
export function parseAuthorInput(value) {
    const text = String(value || '').trim();

    if (!text) {
        return null;
    }

    const match = text.match(/\/people\/([^/?#\s]+)/);

    if (match) {
        return decodeURIComponent(match[1]);
    }

    return text.replace(/^@/, '').split(/[?#\s]/)[0] || null;
}

export function profileUrl(slug, origin = location.origin) {
    return slug ? `${origin}/people/${encodeURIComponent(slug)}` : null;
}

export function listUrl(slug, categoryKey, origin = 'https://www.zhihu.com') {
    const section = categoryOf(categoryKey)?.section;

    if (!section) {
        return profileUrl(slug, origin);
    }

    return `${origin}/people/${encodeURIComponent(slug)}/${section}`;
}
