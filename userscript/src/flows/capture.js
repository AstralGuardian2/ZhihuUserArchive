import {
    cleanupEditModal,
    getContentAuthor,
    getContentHtml,
    getContentTitle,
    getPublishedAt,
    getSnapshotHtml
} from '../zhihu/page.js';
import { extractResources } from '../zhihu/resources.js';
import { extractStats } from '../zhihu/stats.js';

/** 采集当前页面并组装成 /api/item 的请求体。 */
export function buildItemPayload(type, id, url, slug) {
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
