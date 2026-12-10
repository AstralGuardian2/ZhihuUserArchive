import { get, post, query } from '../core/api.js';
import { explain, halt } from '../core/flow.js';
import { isStopped } from '../core/gm.js';
import { setBusy, setStatus } from '../core/log.js';
import { getAuthorInput } from '../core/uiState.js';
import { detectAuthorSlug, parseAuthorInput, parseItemPath } from '../zhihu/links.js';
import { detectPageState, waitForContent } from '../zhihu/page.js';
import { buildItemPayload } from './capture.js';

/** 保存当前打开的这一条（回答 / 文章 / 想法），不需要先扫描。 */
export async function saveCurrentPage() {
    const item = parseItemPath();

    if (!item) {
        setStatus('当前页面不是回答 / 文章 / 想法');
        return;
    }

    const author = parseAuthorInput(getAuthorInput()) || detectAuthorSlug();

    if (!author) {
        setStatus('无法识别作者，请先在面板填写用户主页链接或 ID');
        return;
    }

    setBusy(true);

    try {
        const state = detectPageState();

        if (state !== 'ok') {
            setStatus(state === 'login_required' ? '需要登录后才能保存' : '页面状态异常，无法保存');
            return;
        }

        const ready = await waitForContent(item.type, isStopped);

        if (!ready) {
            setStatus('正文没有出现，请稍后重试');
            return;
        }

        const url = location.href.split('#')[0];
        const payload = buildItemPayload(item.type, item.id, url, author);

        const check = await get(
            `/api/item/exists?${query({ author, type: item.type, id: item.id })}`
        );

        let overwrite = false;

        if (check.exists) {
            const cover = window.confirm('这条之前存过。\n\n确定：覆盖\n取消：不保存');

            if (!cover) {
                setStatus('已取消，没有覆盖');
                return;
            }

            overwrite = true;
        }

        const result = await post('/api/item', { ...payload, overwrite });

        setStatus(`已保存：${result.title || item.id}`);
    } catch (error) {
        halt(explain(error));
    } finally {
        setBusy(false);
    }
}
