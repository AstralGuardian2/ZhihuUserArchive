import { CONFIG } from './config.js';

let statusText = '等待操作';
let progress = null;
let busy = false;
let lines = [];

const listeners = new Set();

function snapshot() {
    return {
        text: statusText,
        progress,
        busy,
        lines: lines.slice()
    };
}

function notify() {
    const state = snapshot();
    for (const listener of listeners) {
        try {
            listener(state);
        } catch (error) {
            console.warn('[知乎存档] 面板渲染失败', error);
        }
    }
}

export function onStatus(listener) {
    listeners.add(listener);
    listener(snapshot());
    return () => listeners.delete(listener);
}

export function setStatus(text) {
    statusText = String(text ?? '');
    lines = lines.concat(statusText).slice(-CONFIG.maxLogLines);
    console.log('[知乎存档]', statusText);
    notify();
}

export function setProgress(value) {
    progress = value || null;
    notify();
}

export function setBusy(value) {
    busy = Boolean(value);
    notify();
}

export function getProgress() {
    return progress;
}

export function getStatusText() {
    return statusText;
}
