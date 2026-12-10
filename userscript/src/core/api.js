import { CONFIG } from './config.js';

export const API_BASE = 'http://127.0.0.1:8765';

export class ApiError extends Error {
    constructor(message, code = 'unknown', status = 0) {
        super(message);
        this.name = 'ApiError';
        this.code = code;
        this.status = status;
    }
}

export function request(method, path, data = null, options = {}) {
    const timeout = options.timeout ?? CONFIG.requestTimeout;

    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method,
            url: API_BASE + path,
            headers: { 'Content-Type': 'application/json' },
            data: data === null ? undefined : JSON.stringify(data),
            timeout,

            onload(response) {
                let body = null;

                try {
                    body = JSON.parse(response.responseText);
                } catch {
                    body = null;
                }

                if (response.status >= 200 && response.status < 300) {
                    resolve(body ?? {});
                    return;
                }

                const code = body?.error || `http_${response.status}`;
                const message =
                    body?.message ||
                    body?.error ||
                    `HTTP ${response.status}`;

                reject(new ApiError(message, code, response.status));
            },

            onerror() {
                reject(new ApiError('无法连接本地 Python 服务', 'network', 0));
            },

            ontimeout() {
                reject(new ApiError('连接本地 Python 服务超时', 'network', 0));
            }
        });
    });
}

export function get(path, options) {
    return request('GET', path, null, options);
}

export function post(path, data, options) {
    return request('POST', path, data, options);
}

export function isRetryable(error) {
    return (
        error instanceof ApiError &&
        (error.code === 'network' || error.status >= 500)
    );
}

export async function withRetry(fn, { retries = 2, delays = CONFIG.retryDelays } = {}) {
    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
            return await fn();
        } catch (error) {
            lastError = error;

            if (attempt >= retries || !isRetryable(error)) {
                throw error;
            }

            await new Promise(resolve =>
                setTimeout(resolve, delays[Math.min(attempt, delays.length - 1)])
            );
        }
    }

    throw lastError;
}

export function query(params) {
    const search = new URLSearchParams();

    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== '') {
            search.set(key, String(value));
        }
    }

    return search.toString();
}
