"""本地 HTTP 服务：设置、任务队列、落盘。

接口一览

    GET  /api/health             版本、数据目录、脚本构建信息
    GET  /api/settings           当前保存路径
    POST /api/settings           修改保存路径
    GET  /api/plan               采集前预览（条数 / 已存在条数）
    GET  /api/stats              面板统计：每类扫描数 / 已存档数
    GET  /api/item/exists        单条是否已存档
    GET  /api/task/next          取当前任务
    POST /api/session/start      开始扫描或存档会话
    POST /api/scan               提交一个分类的列表扫描结果
    POST /api/item               保存一条内容（可脱离会话，用于“保存当前页”）
    POST /api/snapshot           保存划线 / 主页快照
    POST /api/task/skip          跳过当前任务并记录原因
    POST /api/stop               停止会话
    GET  /api/userscript         下载构建好的用户脚本
"""

from __future__ import annotations

import json
import re
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import VERSION, config, index_store, items, log, moc, queue
from .text import clean_text
from .types import (
    category_of_type,
    is_category,
    is_item_type,
    kind_of,
    label_of,
    normalize_categories,
)

STATE: dict = {"session": None}
LOCK = threading.RLock()

_SAFE_SLUG = re.compile(r"[^\w\-.\u4e00-\u9fff]+")


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# ------------------------------------------------------------
# 会话辅助
# ------------------------------------------------------------

def get_session() -> queue.Session | None:
    return STATE.get("session")


def require_session(data: dict | None = None) -> queue.Session:
    session = get_session()

    if session is None:
        raise ApiError(409, "no_session", "没有正在进行的任务，请重新开始")

    if isinstance(data, dict):
        session_id = str(data.get("session_id") or "")
        if session_id and session_id != session.id:
            raise ApiError(409, "session_mismatch", "任务会话已切换，请重新开始")

    return session


def normalize_author(value) -> str:
    """接受主页链接、带 /people/ 的网址，或裸 ID。"""
    text = clean_text(value)
    text = text.strip().strip("/")

    if not text:
        raise ApiError(400, "missing_author", "缺少用户标识")

    match = re.search(r"/people/([^/?#]+)", text)
    if match:
        text = unquote(match.group(1))
    elif "/" in text:
        text = text.rsplit("/", 1)[-1]

    text = _SAFE_SLUG.sub("_", text).strip(" .")

    if not text:
        raise ApiError(400, "missing_author", "用户标识无效")

    return text


def _userscript_info() -> dict:
    path = config.USERSCRIPT_PATH

    if not path.is_file():
        return {"built": False, "version": None}

    try:
        head = path.read_text(encoding="utf-8", errors="ignore")[:800]
    except OSError:
        return {"built": False, "version": None}

    match = re.search(r"@version\s+(\S+)", head)
    return {
        "built": True,
        "version": match.group(1) if match else None,
        "path": str(path),
    }


def _finish_if_done(session: queue.Session) -> None:
    """队列走完后补写目录笔记。"""
    if session.stopped or session.current() is not None:
        return

    moc.write_moc(session.author)


# ------------------------------------------------------------
# Handler
# ------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = f"ZhihuArchive/{VERSION}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path) -> None:
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "invalid_length", "请求长度无效")

        if length > config.MAX_BODY_BYTES:
            raise ApiError(413, "payload_too_large", "提交内容过大")

        if length <= 0:
            return {}

        raw = self.rfile.read(length)

        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "invalid_json", "请求不是合法的 JSON")

        if not isinstance(data, dict):
            raise ApiError(400, "invalid_json", "请求体必须是对象")

        return data

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---------------- GET ----------------

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        try:
            if path == "/api/health":
                self._send(200, {
                    "ok": True,
                    "app_version": VERSION,
                    "schema": {"meta": config.META_SCHEMA, "index": config.INDEX_SCHEMA},
                    "port": self.server.server_address[1],
                    "data_dir": str(config.DATA_DIR),
                    "default_data_dir": str(config.DEFAULT_DATA_DIR),
                    "userscript": _userscript_info(),
                })
                return

            if path == "/api/settings":
                self._send(200, {
                    "ok": True,
                    "data_dir": str(config.DATA_DIR),
                    "default_data_dir": str(config.DEFAULT_DATA_DIR),
                    "settings_path": str(config.SETTINGS_PATH),
                })
                return

            if path == "/api/task/next":
                session = get_session()

                if session is None:
                    self._send(200, {
                        "ok": True, "task": None, "reason": "no_session", "progress": None,
                    })
                    return

                task = session.next_task()

                if task is None:
                    _finish_if_done(session)

                self._send(200, {
                    "ok": True,
                    "task": task,
                    "reason": None if task else ("stopped" if session.stopped else "finished"),
                    "progress": session.progress(),
                })
                return

            if path == "/api/plan":
                author = normalize_author(_query_value(query, "author"))
                categories = normalize_categories(_query_value(query, "categories"))
                if not categories:
                    raise ApiError(400, "invalid_categories", "请至少选择一个分类")
                self._send(200, {"ok": True, **items.plan(author, categories)})
                return

            if path == "/api/stats":
                author = normalize_author(_query_value(query, "author"))
                self._send(200, {"ok": True, **items.stats(author)})
                return

            if path == "/api/item/exists":
                author = normalize_author(_query_value(query, "author"))
                item_type = _query_value(query, "type")
                item_id = _query_value(query, "id")

                if not is_item_type(item_type) or not item_id:
                    raise ApiError(400, "invalid_item", "缺少内容类型或 id")

                directory = items.find_item(author, item_type, item_id)
                self._send(200, {
                    "ok": True,
                    "exists": items.is_saved(author, item_type, item_id),
                    "path": str(directory) if directory else None,
                })
                return

            if path == "/api/userscript":
                target = config.USERSCRIPT_PATH
                if not target.is_file():
                    raise ApiError(404, "userscript_missing", "尚未构建用户脚本，请先 npm run build")
                self._send_file(target)
                return

            raise ApiError(404, "not_found", "接口不存在")

        except ApiError as error:
            self._send(error.status, {"ok": False, "error": error.code, "message": error.message})
        except ValueError as error:
            self._send(400, {"ok": False, "error": "invalid_request", "message": str(error)})
        except Exception as error:  # noqa: BLE001
            log.error("SERVER", f"GET {path} 失败：{error}")
            self._send(500, {"ok": False, "error": "internal_error", "message": str(error)})

    # ---------------- POST ----------------

    def do_POST(self):
        path = urlparse(self.path).path

        try:
            data = self._body()

            if path == "/api/settings":
                self._post_settings(data)
            elif path == "/api/session/start":
                self._post_session_start(data)
            elif path == "/api/scan":
                self._post_scan(data)
            elif path == "/api/item":
                self._post_item(data)
            elif path == "/api/snapshot":
                self._post_snapshot(data)
            elif path == "/api/task/skip":
                self._post_skip(data)
            elif path == "/api/stop":
                self._post_stop(data)
            else:
                raise ApiError(404, "not_found", "接口不存在")

        except ApiError as error:
            self._send(error.status, {"ok": False, "error": error.code, "message": error.message})
        except ValueError as error:
            self._send(400, {"ok": False, "error": "invalid_request", "message": str(error)})
        except Exception as error:  # noqa: BLE001
            log.error("SERVER", f"POST {path} 失败：{error}")
            traceback.print_exc()
            self._send(500, {"ok": False, "error": "internal_error", "message": str(error)})

    # ---------------- 设置 ----------------

    def _post_settings(self, data: dict):
        with LOCK:
            session = get_session()

            if session is not None and not session.stopped and session.current() is not None:
                raise ApiError(409, "busy", "有任务进行中，请先停止再改保存路径")

            try:
                target = config.update_data_dir(data.get("data_dir"))
            except ValueError as error:
                raise ApiError(400, "invalid_data_dir", str(error))

        log.info("SETTINGS", f"保存路径改为：{target}")
        self._send(200, {
            "ok": True,
            "data_dir": str(target),
            "default_data_dir": str(config.DEFAULT_DATA_DIR),
        })

    # ---------------- 会话 ----------------

    def _post_session_start(self, data: dict):
        author = normalize_author(data.get("author"))
        action = clean_text(data.get("action")) or "save"
        categories = normalize_categories(data.get("categories"))

        if action == "save":
            index = index_store.load_index(author) or {}
            missing = [
                category for category in categories
                if kind_of(category) == "item"
                and not ((index.get(category) or {}).get("scanned_at"))
            ]

            if missing:
                raise ApiError(
                    409,
                    "not_scanned",
                    "请先扫描列表：" + "、".join(label_of(category) for category in missing),
                )

        session = queue.create_session(
            author=author,
            action=action,
            categories=categories,
            overwrite=bool(data.get("overwrite", True)),
        )

        with LOCK:
            STATE["session"] = session

        task = session.next_task()

        log.info(
            "SESSION",
            f"{'扫描' if action == 'scan' else '存档'} {author}："
            f"{'、'.join(label_of(key) for key in session.categories)}",
        )

        self._send(200, {
            "ok": True,
            "session_id": session.id,
            "author": session.author,
            "action": session.action,
            "task": task,
            "progress": session.progress(),
        })

    def _post_scan(self, data: dict):
        session = require_session(data)
        category = clean_text(data.get("category"))

        if not is_category(category) or kind_of(category) != "item":
            raise ApiError(400, "invalid_category", "不是可扫描的分类")

        items_payload = data.get("items")
        if not isinstance(items_payload, list):
            raise ApiError(400, "invalid_items", "缺少扫描结果")

        index = index_store.record_scan(
            session.author,
            category,
            items_payload,
            profile_url=clean_text(data.get("profile_url")),
        )
        moc.write_moc(session.author)

        key = queue.task_key({"kind": "scan", "category": category})

        if not session.complete(key):
            raise ApiError(409, "cursor_mismatch", "任务队列已变化，请重新开始")

        self._send(200, {
            "ok": True,
            "counts": index_store.index_counts(index),
            "progress": session.progress(),
        })

    def _post_stop(self, data: dict):
        session = get_session()

        if session is None:
            self._send(200, {"ok": True, "stopped": True, "session": None})
            return

        session_id = str(data.get("session_id") or "")
        if session_id and session_id != session.id:
            raise ApiError(409, "session_mismatch", "任务会话已切换，请重新开始")

        session.stop()
        log.info("SESSION", f"停止：{session.author}")

        self._send(200, {"ok": True, "stopped": True, "session": session.progress()})

    # ---------------- 落盘 ----------------

    def _post_item(self, data: dict):
        session = get_session()
        session_id = str(data.get("session_id") or "")

        if session_id and session is None:
            raise ApiError(409, "no_session", "任务会话已结束，请重新开始")

        if session_id and session is not None and session_id != session.id:
            raise ApiError(409, "session_mismatch", "任务会话已切换，请重新开始")

        if session is not None and session.stopped:
            raise ApiError(409, "session_stopped", "任务已停止")

        author = session.author if session else normalize_author(data.get("slug"))

        item_type = str(data.get("type") or "")
        if not is_item_type(item_type):
            raise ApiError(400, "invalid_task", "缺少内容类型")

        overwrite = bool(data.get("overwrite", session.overwrite if session else False))

        try:
            result = items.save_item(author, data, overwrite=overwrite)
        except items.ItemExists as error:
            raise ApiError(409, "exists", f"已存在同名存档：{error.path}")

        if session is not None:
            key = queue.task_key({
                "kind": "item",
                "category": data.get("category") or _category_of(item_type),
                "id": str(data.get("id") or ""),
            })
            if not session.complete(key):
                raise ApiError(409, "cursor_mismatch", "任务队列已变化，请重新开始")

        self._send(200, {
            "ok": True,
            "progress": session.progress() if session else None,
            **result,
        })

    def _post_snapshot(self, data: dict):
        session = get_session()
        session_id = str(data.get("session_id") or "")

        if session_id and session is None:
            raise ApiError(409, "no_session", "任务会话已结束，请重新开始")

        category = clean_text(data.get("category"))
        if not is_category(category) or kind_of(category) != "snapshot":
            raise ApiError(400, "invalid_category", "不是快照分类")

        author = session.author if session else normalize_author(data.get("slug"))
        result = items.save_snapshot(author, category, clean_text(data.get("url")), data.get("html"))

        if session is not None:
            key = queue.task_key({"kind": "snapshot", "category": category})
            if not session.complete(key):
                raise ApiError(409, "cursor_mismatch", "任务队列已变化，请重新开始")

        moc.write_moc(author)

        self._send(200, {
            "ok": True,
            "progress": session.progress() if session else None,
            **result,
        })

    def _post_skip(self, data: dict):
        session = require_session(data)
        kind = clean_text(data.get("kind")) or "item"
        category = clean_text(data.get("category"))
        item_type = clean_text(data.get("type"))
        item_id = clean_text(data.get("id"))
        reason = clean_text(data.get("reason")) or "parse_failed"
        detail = clean_text(data.get("detail"))

        if kind == "item":
            if not is_item_type(item_type) or not item_id:
                raise ApiError(400, "invalid_task", "缺少内容类型或 id")
            snapshot = None
            if isinstance(data.get("html"), str):
                snapshot = items.save_failure_snapshot(
                    session.author, item_type, item_id, data["html"]
                )
            items.record_failure(session.author, {
                "type": item_type,
                "id": item_id,
                "reason": reason,
                "detail": detail,
                "snapshot": snapshot,
            })
            category = _category_of(item_type)
        elif kind not in {"scan", "snapshot"}:
            raise ApiError(400, "invalid_task", "未知任务类型")

        key = queue.task_key({"kind": kind, "category": category, "id": item_id})

        if not session.fail(key, reason, detail):
            raise ApiError(409, "cursor_mismatch", "任务队列已变化，请重新开始")

        self._send(200, {
            "ok": True,
            "reason": reason,
            "progress": session.progress(),
        })

    # ---------------- 其它 ----------------

# ------------------------------------------------------------
# 辅助
# ------------------------------------------------------------

def _query_value(query: dict, name: str) -> str:
    return clean_text((query.get(name) or [""])[0])


def _category_of(item_type: str) -> str:
    return category_of_type(item_type) or ""


def serve(host: str, port: int) -> None:
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True

    print("=" * 64)
    print(f"知乎存档 本地服务 v{VERSION}")
    print(f"监听：http://{host}:{port}")
    print(f"保存路径：{config.DATA_DIR}")
    print(f"设置文件：{config.SETTINGS_PATH}")
    print("=" * 64)

    if not config.USERSCRIPT_PATH.is_file():
        log.warn("BUILD", "尚未构建用户脚本，请运行：npm install && npm run build")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止服务")
    finally:
        server.server_close()
