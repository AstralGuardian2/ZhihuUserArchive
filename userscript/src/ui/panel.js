import css from './panel.css';
import { S } from './strings.js';
import { CATEGORIES } from '../core/categories.js';
import { KEYS, read, write } from '../core/gm.js';
import { onStatus } from '../core/log.js';
import {
    getAuthorInput,
    getCategories,
    setAuthorInput,
    setCategories
} from '../core/uiState.js';

const ROOT_ID = 'zhihu-archive-root';
const STYLE_ID = 'zhihu-archive-style';

let instance = null;

function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    document.head.append(style);
}

function template() {
    const categories = CATEGORIES.map(category => `
        <label class="zc-cat">
            <input type="checkbox" value="${category.key}">
            <span>${category.label}</span>
        </label>`).join('');

    return `
<div class="zc-fab" data-action="expand" title="${S.expandTitle}">${S.brand}</div>
<section class="zc-panel" aria-label="${S.brand}">
    <header class="zc-head">
        <strong>${S.brand}</strong>
        <button class="zc-icon" type="button" data-action="collapse" title="${S.collapseTitle}">${S.collapse}</button>
    </header>

    <div class="zc-conn">
        <span class="zc-dot"></span>
        <span class="zc-conn-text">${S.checking}</span>
    </div>
    <div class="zc-conn-extra" hidden></div>

    <label class="zc-field">
        <span class="zc-label">${S.author}</span>
        <input class="zc-input zc-user" type="text" placeholder="${S.authorPlaceholder}" spellcheck="false">
    </label>

    <label class="zc-field">
        <span class="zc-label">${S.path}</span>
        <input class="zc-input zc-path" type="text" placeholder="${S.pathPlaceholder}" spellcheck="false">
    </label>

    <div class="zc-cats-head">
        <span class="zc-label">${S.categories}</span>
        <button class="zc-link" type="button" data-action="toggle-all">${S.selectAll}</button>
    </div>
    <div class="zc-cats">${categories}</div>

    <div class="zc-stats">
        <div class="zc-stats-head">
            <span class="zc-label">${S.stats}</span>
            <button class="zc-link" type="button" data-action="refresh-stats">${S.refresh}</button>
        </div>
        <div class="zc-stats-body"></div>
    </div>

    <div class="zc-actions">
        <button class="zc-btn" type="button" data-action="scan">${S.scan}</button>
        <button class="zc-btn" type="button" data-action="save">${S.save}</button>
        <button class="zc-btn" type="button" data-action="single">${S.single}</button>
        <button class="zc-btn zc-danger" type="button" data-action="stop">${S.stop}</button>
    </div>

    <div class="zc-progress" hidden>
        <div class="zc-bar"><i></i></div>
        <div class="zc-count"></div>
    </div>

    <div class="zc-status">${S.idle}</div>

    <details class="zc-logbox">
        <summary>${S.log}</summary>
        <div class="zc-log"></div>
    </details>
</section>`;
}

export function mountPanel(handlers) {
    if (instance) return instance;

    injectStyle();

    document.getElementById(ROOT_ID)?.remove();

    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.dataset.zhihuCollector = '1';
    root.innerHTML = template();

    const panel = root.querySelector('.zc-panel');
    const fab = root.querySelector('.zc-fab');
    const statusNode = root.querySelector('.zc-status');
    const progressNode = root.querySelector('.zc-progress');
    const barNode = root.querySelector('.zc-bar i');
    const countNode = root.querySelector('.zc-count');
    const logNode = root.querySelector('.zc-log');
    const connDot = root.querySelector('.zc-dot');
    const connText = root.querySelector('.zc-conn-text');
    const connExtra = root.querySelector('.zc-conn-extra');
    const authorInput = root.querySelector('.zc-user');
    const pathInput = root.querySelector('.zc-path');
    const statsBody = root.querySelector('.zc-stats-body');
    const toggleAll = root.querySelector('[data-action="toggle-all"]');
    const checkboxes = [...root.querySelectorAll('.zc-cats input')];

    const buttons = [...root.querySelectorAll('[data-action]')];

    const renderStats = stats => {
        const rows = CATEGORIES.map(category => {
            const info = stats?.categories?.[category.key];
            const row = document.createElement('div');
            row.className = 'zc-stat';

            const name = document.createElement('span');
            name.className = 'zc-stat-name';
            name.textContent = category.label;

            const value = document.createElement('span');
            value.className = 'zc-stat-value';

            if (!info) {
                value.textContent = '—';
            } else if (category.kind === 'snapshot') {
                value.textContent = info.saved ? S.saved : S.notSaved;
                value.classList.toggle('zc-ok', Boolean(info.saved));
            } else if (!info.scanned) {
                value.textContent = S.notScanned;
            } else {
                value.textContent = S.statItem(info.total, info.saved);
                value.classList.toggle('zc-ok', info.total > 0 && info.saved >= info.total);
            }

            row.append(name, value);
            return row;
        });

        statsBody.replaceChildren(...rows);
    };

    renderStats(null);

    authorInput.value = getAuthorInput();

    const chosen = new Set(getCategories());
    for (const box of checkboxes) {
        box.checked = chosen.has(box.value);
    }

    const syncToggleLabel = () => {
        toggleAll.textContent = checkboxes.every(box => box.checked)
            ? S.selectNone
            : S.selectAll;
    };

    syncToggleLabel();

    if (read(KEYS.collapsed, false) === true) {
        root.classList.add('zc-collapsed');
    }

    const setCollapsed = collapsed => {
        root.classList.toggle('zc-collapsed', collapsed);
        write(KEYS.collapsed, collapsed);
    };

    const applyCategories = () => {
        setCategories(checkboxes.filter(box => box.checked).map(box => box.value));
    };

    authorInput.addEventListener('change', () => {
        setAuthorInput(authorInput.value.trim());
        handlers?.author?.();
    });
    authorInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            authorInput.blur();
        }
    });

    pathInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            pathInput.blur();
        }
    });

    pathInput.addEventListener('change', () => {
        const value = pathInput.value.trim();

        if (!value || value === pathInput.dataset.saved) return;

        handlers?.path?.(value);
    });

    for (const box of checkboxes) {
        box.addEventListener('change', () => {
            applyCategories();
            syncToggleLabel();
        });
    }

    toggleAll.addEventListener('click', () => {
        const allChecked = checkboxes.every(box => box.checked);
        for (const box of checkboxes) {
            box.checked = !allChecked;
        }
        applyCategories();
        syncToggleLabel();
    });

    panel.addEventListener('click', event => {
        const target = event.target.closest('[data-action]');
        if (!target) return;

        const action = target.dataset.action;

        if (action === 'collapse') {
            setCollapsed(true);
            return;
        }

        if (action === 'expand') {
            setCollapsed(false);
            return;
        }

        if (action === 'toggle-all') return;

        if (action === 'refresh-stats') {
            handlers?.stats?.();
            return;
        }

        if (target.disabled) return;

        // 没离开输入框就点按钮时，change 事件还没触发，这里补一次同步。
        if (action === 'scan' || action === 'save' || action === 'single') {
            setAuthorInput(authorInput.value.trim());
        }

        handlers?.[action]?.();
    });

    fab.addEventListener('click', () => setCollapsed(false));

    fab.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setCollapsed(false);
        }
    });

    onStatus(state => {
        statusNode.textContent = state.text || S.idle;

        const progress = state.progress;

        if (!progress || !progress.total) {
            progressNode.hidden = true;
        } else {
            progressNode.hidden = false;
            const percent = Math.min(
                100,
                Math.round((progress.completed / progress.total) * 100)
            );
            barNode.style.width = `${percent}%`;
            const stage = S.stage[progress.stage];
            countNode.textContent = stage
                ? `${stage} · ${S.progress(progress)}`
                : S.progress(progress);
        }

        for (const button of buttons) {
            const action = button.dataset.action;

            if (action === 'collapse' || action === 'expand' ||
                action === 'stop' || action === 'toggle-all' ||
                action === 'refresh-stats') {
                continue;
            }

            button.disabled = Boolean(state.busy);
        }

        if (state.lines.length) {
            logNode.replaceChildren(
                ...state.lines.map(line => {
                    const row = document.createElement('div');
                    row.textContent = line;
                    return row;
                })
            );
        }
    });

    document.body.append(root);

    instance = {
        root,
        getAuthor() {
            return authorInput.value.trim();
        },
        setAuthor(value) {
            authorInput.value = String(value || '');
        },
        setStats(stats) {
            renderStats(stats);
        },
        setPath(value) {
            pathInput.value = String(value || '');
            pathInput.dataset.saved = pathInput.value;
        },
        setConnection(ok, port) {
            connDot.classList.toggle('ok', Boolean(ok));
            connDot.classList.toggle('bad', !ok);
            connText.textContent = ok ? S.connected(port ?? '') : S.disconnected;

            if (!ok) {
                connExtra.hidden = false;
                connExtra.textContent = S.disconnectHint;
            }
        },
        setVersionMismatch(scriptVersion, serverVersion) {
            connExtra.hidden = false;
            connExtra.textContent = S.versionMismatch(scriptVersion, serverVersion);
        }
    };

    return instance;
}
