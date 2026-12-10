/** 分类清单：与服务端 zhihu_archive/types.py 保持一致。 */
export const CATEGORIES = [
    { key: 'answers', label: '回答', kind: 'item', type: 'answer', section: 'answers' },
    { key: 'articles', label: '文章', kind: 'item', type: 'article', section: 'posts' },
    { key: 'pins', label: '想法', kind: 'item', type: 'pin', section: 'pins' },
    { key: 'lineComments', label: '划线', kind: 'snapshot', section: 'lineComments' },
    { key: 'profile', label: '主页', kind: 'snapshot', section: null }
];

export const CATEGORY_KEYS = CATEGORIES.map(category => category.key);

export const ITEM_CATEGORIES = CATEGORIES
    .filter(category => category.kind === 'item')
    .map(category => category.key);

export function categoryOf(key) {
    return CATEGORIES.find(category => category.key === key) || null;
}

export function categoryOfType(type) {
    return CATEGORIES.find(category => category.type === type) || null;
}

export function labelOf(key) {
    return categoryOf(key)?.label || key;
}
