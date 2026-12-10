import { getContentRoot, pickImageSource } from './page.js';

/** 规范化资源 URL，过滤 data/blob。 */
export function normalizeResourceUrl(value) {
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

/** 按 URL 后缀判断类型，普通图片记 image。 */
export function getResourceType(url) {
    try {
        const pathname = new URL(url).pathname.toLowerCase();
        const ext = pathname.match(/\.([a-z0-9]+)$/)?.[1] || '';

        if (ext === 'gif') return 'gif';
        if (ext === 'webp') return 'webp';
        if (ext === 'apng') return 'apng';
    } catch {
        /* 忽略解析失败 */
    }

    return 'image';
}

/**
 * 正文里的图片资源（去重，优先原图）。
 *
 * 只认 `pickImageSource` 选出来的“原图地址”，与服务端收到的
 * body_html 里 img[src] 一一对应，这样本地化替换才不会错位。
 */
export function extractResources(type) {
    const root = getContentRoot(type);
    if (!root) return [];

    const result = [];
    const seen = new Set();

    const add = value => {
        const url = normalizeResourceUrl(value);

        if (!url) return;

        const parsed = new URL(url);
        const key = `${parsed.origin}${parsed.pathname}`;

        if (seen.has(key)) return;

        seen.add(key);
        result.push({ url: parsed.href, type: getResourceType(parsed.href) });
    };

    for (const figure of root.querySelectorAll('figure')) {
        for (const image of figure.querySelectorAll('img')) {
            const source = pickImageSource(image);

            if (source) {
                add(source);
                break;
            }
        }
    }

    for (const image of root.querySelectorAll('img')) {
        if (image.closest('figure')) continue;
        add(pickImageSource(image));
    }

    return result;
}
