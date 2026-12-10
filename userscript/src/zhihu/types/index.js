import { answer } from './answer.js';
import { article } from './article.js';
import { pin } from './pin.js';

export const TYPES = { answer, article, pin };

export const TYPE_LIST = [answer, article, pin];

export function getType(key) {
    const spec = TYPES[key];

    if (!spec) {
        throw new Error(`未知内容类型：${key}`);
    }

    return spec;
}
