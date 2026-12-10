import { CONFIG } from './config.js';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 等一个条件成立，并且连续成立 quiet 毫秒（“静默期”）才算数。
 *
 * 这不是“跑 N 轮 / 等 N 秒”的写法：条件是页面内容本身，
 * 时间只用来兜底；DOM 一有变化就立刻重新判断，不额外等一轮。
 */
export function waitFor(check, {
    timeout = CONFIG.waitTimeout,
    quiet = CONFIG.quiet,
    interval = CONFIG.pollInterval,
    stopped,
    label = ''
} = {}) {
    return new Promise(resolve => {
        const start = Date.now();
        let satisfiedSince = 0;
        let done = false;

        const finish = value => {
            if (done) return;
            done = true;
            window.clearInterval(timer);
            window.clearTimeout(deadline);
            observer?.disconnect();
            resolve(value);
        };

        const evaluate = () => {
            if (done) return;

            if (stopped?.()) {
                finish(false);
                return;
            }

            let ok = false;

            try {
                ok = Boolean(check());
            } catch {
                ok = false;
            }

            if (ok) {
                if (!satisfiedSince) satisfiedSince = Date.now();
                if (Date.now() - satisfiedSince >= quiet) {
                    finish(true);
                    return;
                }
            } else {
                satisfiedSince = 0;
            }

            if (Date.now() - start >= timeout) {
                finish(false);
            }
        };

        const timer = window.setInterval(evaluate, interval);
        const deadline = window.setTimeout(() => {
            finish(false);
        }, timeout + interval);

        let observer = null;

        try {
            observer = new MutationObserver(evaluate);
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true
            });
        } catch {
            observer = null;
        }

        evaluate();
    });
}

// ------------------------------------------------------------
// 网络空闲：用 PerformanceObserver 观察已完成的资源请求
// ------------------------------------------------------------

let lastResourceAt = Date.now();

export function trackNetwork() {
    if (typeof PerformanceObserver !== 'function') return;

    try {
        const observer = new PerformanceObserver(list => {
            if (list.getEntries().length) lastResourceAt = Date.now();
        });

        observer.observe({ type: 'resource', buffered: true });
    } catch {
        /* 浏览器不支持就退化为只看 DOM */
    }
}

export function isNetworkIdle(ms = CONFIG.networkIdle) {
    return Date.now() - lastResourceAt >= ms;
}

// ------------------------------------------------------------
// 页面状态判断
// ------------------------------------------------------------

const END_MARKERS = /没有更多了|已经到底了|没有更多内容|到底了|已经没有了/;
const LOADING_TEXT = /正在加载|加载中|请稍候/;

export function hasEndMarker() {
    const text = document.body?.innerText || '';
    return END_MARKERS.test(text);
}

function isVisible(node) {
    if (!node) return false;

    const rect = node.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) return false;

    const style = window.getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden';
}

export function isLoadingIndicator() {
    // 知乎的加载条元素常常一直留在 DOM 里，只认可见的，否则会永远“正在加载”。
    for (const node of document.querySelectorAll('.LoadingBar, .LoadingState')) {
        if (isVisible(node)) {
            return true;
        }
    }

    return LOADING_TEXT.test(document.body?.innerText || '');
}

export function pageHeight() {
    return document.documentElement.scrollHeight;
}

export function scrollToBottom() {
    window.scrollTo(0, document.documentElement.scrollHeight);
}

// ------------------------------------------------------------
// 正文展开
// ------------------------------------------------------------

const EXPAND_PATTERNS = [/阅读全文/, /展开全文/, /展开回答/, /^展开$/];

export function expandContent() {
    for (const element of document.querySelectorAll('button, a')) {
        const text = element.innerText?.replace(/\s+/g, ' ').trim();

        if (!text || !EXPAND_PATTERNS.some(pattern => pattern.test(text))) {
            continue;
        }

        try {
            element.click();
        } catch {
            /* 忽略点击失败 */
        }
    }
}

export function hasExpandButton() {
    for (const element of document.querySelectorAll('button, a')) {
        const text = element.innerText?.replace(/\s+/g, ' ').trim();

        if (text && EXPAND_PATTERNS.some(pattern => pattern.test(text))) {
            return true;
        }
    }

    return false;
}
