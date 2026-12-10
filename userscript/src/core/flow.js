import { clearWorkflow, setNotice } from './gm.js';
import { setBusy, setProgress, setStatus } from './log.js';

/** 正常结束：清理工作流并留下一条跨页面的提示。 */
export function finish(message) {
    clearWorkflow();
    setProgress(null);
    setBusy(false);
    setStatus(message);
    setNotice(message);
}

/** 中止但保留工作流（网络错误后可以重试）。 */
export function halt(message) {
    setBusy(false);
    setStatus(message);
}

/** 把服务端错误翻译成用户能看懂的一句话。 */
export function explain(error) {
    if (!error) return '未知错误';

    if (error.code === 'network') {
        return '无法连接本地服务，请确认已运行：python -m zhihu_archive';
    }

    if (error.code === 'no_session') {
        return '任务会话已结束，请重新开始';
    }

    if (error.code === 'session_mismatch') {
        return '任务会话已切换，请重新开始';
    }

    if (error.code === 'exists') {
        return '该条目已存在（这次没有允许覆盖）';
    }

    if (error.code === 'invalid_data_dir') {
        return error.message;
    }

    if (error.code === 'payload_too_large') {
        return '页面内容过大，已拒绝保存';
    }

    return error.message || String(error);
}
