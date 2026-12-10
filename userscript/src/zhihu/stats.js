import { getActionScope } from './page.js';

/** 从文本中读取统计数字，支持“万/亿”。 */
export function parseCount(text) {
    const match = String(text || '').match(/(\d+(?:\.\d+)?)(万|亿)?/);
    if (!match) return '0';
    return `${match[1]}${match[2] || ''}`;
}

/** 优先 aria-label 里的数字，其次按钮文字。 */
export function getButtonCount(button) {
    if (!button) return '0';

    const aria = button.getAttribute('aria-label') || '';
    const ariaMatch = aria.match(/\d+(?:\.\d+)?(?:万|亿)?/);
    if (ariaMatch) return parseCount(ariaMatch[0]);

    return parseCount(button.innerText || '');
}

/** 从当前内容的操作栏读取五项统计；“反对”通常无数字，记 0。 */
export function extractStats(type) {
    const scope = getActionScope(type);
    const action = scope.querySelector('.ContentItem-actions');

    if (!action) {
        return {
            upvotes: '0',
            downvotes: '0',
            comments: '0',
            favorites: '0',
            likes: '0'
        };
    }

    const buttons = [...action.querySelectorAll('button')];
    const findButton = predicate => buttons.find(predicate);

    const upvote = findButton(button => {
        const aria = button.getAttribute('aria-label') || '';
        return (
            /赞同/.test(aria) ||
            (/\bVoteButton\b/.test(String(button.className)) &&
                !/VoteButton--down/.test(String(button.className)))
        );
    });

    const downvote = findButton(button => {
        const aria = button.getAttribute('aria-label') || '';
        return (
            /反对/.test(aria) ||
            /VoteButton--down/.test(String(button.className))
        );
    });

    const comment = findButton(
        button =>
            /评论/.test(button.getAttribute('aria-label') || '') ||
            /评论/.test(button.innerText || '')
    );

    const favorite = findButton(button =>
        /收藏/.test(button.getAttribute('aria-label') || '')
    );

    const like = findButton(button =>
        /喜欢/.test(button.getAttribute('aria-label') || '')
    );

    return {
        upvotes: getButtonCount(upvote),
        downvotes: getButtonCount(downvote),
        comments: getButtonCount(comment),
        favorites: getButtonCount(favorite),
        likes: getButtonCount(like)
    };
}
