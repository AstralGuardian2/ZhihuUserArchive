from __future__ import annotations

import json
import hashlib
import re
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse, unquote
from urllib.request import Request, urlopen
from html import escape
from html.parser import HTMLParser


HOST = "127.0.0.1"
PORT = 8765
VERSION = "1.0.0"

BASE_DIR = Path(__file__).resolve().parent.parent


session = {
    "id": None,
    "author": None,
    "index": None,
    "queue": [],
    "cursor": 0,
    "stopped": False,
}

lock = threading.Lock()


# ============================================================
# 基础工具
# ============================================================

def now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat()


def safe_name(name: str) -> str:
    name = str(name).strip()
    name = re.sub(r'[<>:"/\\|?*]', "_", name)
    name = re.sub(r'[\x00-\x1f\x7f]', "_", name).rstrip(" .")

    if name in {".", ".."}:
        return "_"

    if name.upper() in {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4",
        "LPT1", "LPT2", "LPT3", "LPT4",
    }:
        name = "_" + name

    return name or "unknown"


def parse_time(value: str | None):
    if not value:
        return datetime.max.replace(tzinfo=timezone.utc)

    value = value.strip()

    if value.startswith("发布于"):
        value = value.replace("发布于", "", 1).strip()

    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        pass

    for fmt in (
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(value, fmt).replace(
                tzinfo=timezone.utc
            )
        except ValueError:
            pass

    return datetime.max.replace(tzinfo=timezone.utc)


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)

    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    temp.replace(path)


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)

    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(text, encoding="utf-8")
    temp.replace(path)


def make_safe_html(html: str) -> str:
    # 防止本地快照执行原网页 JS。
    html = re.sub(
        r"<script\b([^>]*)>",
        r'<script type="text/plain"\1>',
        html,
        flags=re.IGNORECASE,
    )

    # 防止 meta refresh。
    html = re.sub(
        r'<meta\b[^>]*http-equiv\s*=\s*["\']?refresh["\']?[^>]*>',
        "",
        html,
        flags=re.IGNORECASE,
    )

    return html


def resource_filename(url: str, resource_type: str) -> str:
    """根据原图 URL 生成稳定、安全的本地文件名。"""
    parsed = urlparse(url)
    name = safe_name(unquote(Path(parsed.path).name))
    if not name:
        name = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]

    if "." not in name:
        suffix = {
            "gif": ".gif",
            "webp": ".webp",
            "apng": ".apng",
            "image": ".img",
        }.get(resource_type, ".img")
        name += suffix

    return f"{safe_name(Path(name).stem)}_{hashlib.sha1(url.encode('utf-8')).hexdigest()[:10]}{Path(name).suffix}"


def download_resource(url: str, resource_type: str, target_dir: Path) -> dict:
    """下载单个资源；成功时静默，失败时只输出失败日志并返回完整状态。"""
    target_dir.mkdir(parents=True, exist_ok=True)
    filename = resource_filename(url, resource_type)
    target = target_dir / filename
    record = {
        "url": url,
        "type": resource_type,
        "filename": filename,
        "local_path": f"assets/images/{filename}",
        "status": "failed",
        "error": None,
        "size": 0,
        "sha256": None,
        "downloaded_at": now(),
    }

    try:
        if target.is_file():
            data = target.read_bytes()
        else:
            request = Request(
                url,
                headers={
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 Chrome/128 Safari/537.36"
                    ),
                    "Referer": "https://www.zhihu.com/",
                },
            )
            with urlopen(request, timeout=30) as response:
                data = response.read()
                record["http_status"] = getattr(response, "status", None)
                record["content_type"] = response.headers.get_content_type()

            if not data:
                raise IOError("empty response")

            temp = target.with_suffix(target.suffix + ".tmp")
            temp.write_bytes(data)
            temp.replace(target)

        record["status"] = "ok"
        record["size"] = len(data)
        record["sha256"] = hashlib.sha256(data).hexdigest()
        return record
    except Exception as error:
        record["error"] = str(error)
        print(f"[RESOURCE FAIL] {url}：{error}", flush=True)
        return record


def localize_resources(html: str, resources: list[dict], asset_dir: Path) -> tuple[str, list[dict]]:
    """下载去重后的资源，并把正文 HTML 中的原 URL 替换为本地相对路径。"""
    localized = []
    seen = set()

    for resource in resources or []:
        url = str(resource.get("url") or "").strip()
        if not url or url in seen:
            continue
        seen.add(url)

        result = download_resource(
            url,
            str(resource.get("type") or "image"),
            asset_dir,
        )
        if result["status"] == "ok":
            relative = result["local_path"]
            html = html.replace(url, relative)
            html = html.replace(url.replace("&", "&amp;"), relative)

        localized.append(result)

    return html, localized


def build_resources_json(
    item_type: str,
    item_id: str,
    resources: list[dict],
) -> dict:
    """生成 resources.json，记录总量、成功/失败数量及每个资源的下载详情。"""
    success = sum(1 for item in resources if item.get("status") == "ok")
    failed = sum(1 for item in resources if item.get("status") == "failed")
    return {
        "version": VERSION,
        "type": item_type,
        "id": item_id,
        "generated_at": now(),
        "total": len(resources),
        "success": success,
        "failed": failed,
        "resources": resources,
    }


class MarkdownRenderer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.list_depth = 0
        self.ordered_stack = []
        self.in_pre = False
        self.link_href = None
        self.link_text = []

    def emit(self, text: str):
        self.parts.append(text)

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attrs = dict(attrs)

        if tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            level = int(tag[1])
            self.emit("\n\n" + "#" * level + " ")
        elif tag == "p":
            self.emit("\n\n")
        elif tag == "br":
            self.emit("\n")
        elif tag in {"strong", "b"}:
            self.emit("**")
        elif tag in {"em", "i"}:
            self.emit("*")
        elif tag == "blockquote":
            self.emit("\n\n> ")
        elif tag == "ul":
            self.list_depth += 1
        elif tag == "ol":
            self.list_depth += 1
            self.ordered_stack.append(0)
        elif tag == "li":
            prefix = "1. " if self.ordered_stack else "- "
            if self.ordered_stack:
                self.ordered_stack[-1] += 1
                prefix = f"{self.ordered_stack[-1]}. "
            self.emit("\n" + "  " * max(self.list_depth - 1, 0) + prefix)
        elif tag == "a":
            self.link_href = attrs.get("href")
            self.link_text = []
        elif tag == "img":
            # 图片可能被知乎放在 <a> 内部；此时必须把图片 Markdown 放入链接文本，
            # 避免先输出图片再输出外层链接，导致 answers 出现重复/嵌套错误 Markdown。
            src = attrs.get("src") or attrs.get("data-src")
            alt = attrs.get("alt") or ""
            if src:
                image_md = f"![{alt}]({src})"
                if self.link_href is not None:
                    self.link_text.append(image_md)
                else:
                    self.emit(image_md)
        elif tag == "pre":
            self.in_pre = True
            self.emit("\n\n```\n")
        elif tag == "code" and not self.in_pre:
            self.emit("`")

    def handle_endtag(self, tag):
        tag = tag.lower()

        if tag in {"h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre"}:
            self.emit("\n")
            if tag == "pre":
                self.emit("```\n")
                self.in_pre = False
        elif tag in {"strong", "b"}:
            self.emit("**")
        elif tag in {"em", "i"}:
            self.emit("*")
        elif tag == "ul":
            self.list_depth = max(0, self.list_depth - 1)
        elif tag == "ol":
            self.list_depth = max(0, self.list_depth - 1)
            if self.ordered_stack:
                self.ordered_stack.pop()
        elif tag == "a" and self.link_href is not None:
            text = "".join(self.link_text).strip() or self.link_href
            self.emit(f"[{text}]({self.link_href})")
            self.link_href = None
            self.link_text = []

    def handle_data(self, data):
        if self.link_href is not None:
            self.link_text.append(data)
        else:
            self.emit(data)

    def render(self) -> str:
        text = "".join(self.parts)

        # answers 的图片 HTML 偶尔同时存在原图链接与实际渲染图片链接。
        # 这里去除同一段连续重复的图片 Markdown，保留最终一次。
        image_pattern = re.compile(r"!\[[^]]*\]\([^)]*\)")

        def dedupe_images(match):
            chunk = match.group(0)
            images = image_pattern.findall(chunk)
            return images[-1] if images else chunk

        text = re.sub(
            r"(?:!\[[^]]*\]\([^)]*\)\s*){2,}",
            dedupe_images,
            text,
        )
        text = re.sub(r"[ \t]+\n", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip() + "\n"


def html_to_markdown(html: str) -> str:
    renderer = MarkdownRenderer()
    renderer.feed(html)
    renderer.close()
    return renderer.render()


def build_content_html(
    title: str | None,
    author: str | None,
    published_at: str | None,
    stats: dict,
    body_html: str,
) -> str:
    stat_rows = "".join(
        f"<li><strong>{escape(label)}</strong>：{escape(str(stats.get(key, '0')))}</li>"
        for key, label in (
            ("upvotes", "赞同"),
            ("downvotes", "反对"),
            ("comments", "评论"),
            ("favorites", "收藏"),
            ("likes", "喜欢"),
        )
    )

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>{escape(title or "")}</title>
<style>
body {{ font-family: system-ui, -apple-system, sans-serif; line-height: 1.7; max-width: 960px; margin: 32px auto; padding: 0 20px; }}
.meta {{ color: #666; margin-bottom: 24px; }}
.meta strong {{ color: #222; }}
.content img {{ max-width: 100%; height: auto; }}
</style>
</head>
<body>
<header>
<h1>{escape(title or "无标题")}</h1>
<div class="meta">
<div><strong>作者：</strong>{escape(author or "")}</div>
<div><strong>发布时间：</strong>{escape(published_at or "")}</div>
</div>
<div><strong>统计：</strong><ul>{stat_rows}</ul></div>
</header>
<main class="content">
{body_html}
</main>
</body>
</html>
"""


def build_content_markdown(
    title: str | None,
    author: str | None,
    published_at: str | None,
    stats: dict,
    body_html: str,
) -> str:
    body_md = html_to_markdown(body_html)
    lines = [
        f"# {title or '无标题'}",
        "",
        f"**作者：** {author or ''}",
        f"**发布时间：** {published_at or ''}",
        "",
        "## 统计",
        "",
        f"- 赞同：{stats.get('upvotes', '0')}",
        f"- 反对：{stats.get('downvotes', '0')}",
        f"- 评论：{stats.get('comments', '0')}",
        f"- 收藏：{stats.get('favorites', '0')}",
        f"- 喜欢：{stats.get('likes', '0')}",
        "",
        "## 正文",
        "",
        body_md,
    ]
    return "\n".join(lines).strip() + "\n"


# ============================================================
# 路径
# ============================================================

TYPE_DIR = {
    "answer": "answers",
    "article": "posts",
    "pin": "pins",
}


def author_dir(author: str) -> Path:
    return BASE_DIR / safe_name(author)


def index_path(author: str) -> Path:
    return author_dir(author) / "index.json"


def content_root(author: str, item_type: str) -> Path:
    return author_dir(author) / TYPE_DIR[item_type]


def profile_dir(author: str) -> Path:
    return author_dir(author) / "Activity"


def profile_path(author: str) -> Path:
    return profile_dir(author) / f"{safe_name(author)}.html"


def line_comments_dir(author: str) -> Path:
    return author_dir(author) / "lineComments"


# ============================================================
# 内容目录
# ============================================================

def iter_content_dirs(author: str, item_type: str):
    root = content_root(author, item_type)

    if not root.exists():
        return

    for path in root.iterdir():
        if path.is_dir():
            yield path


def find_item_dir(
    author: str,
    item_type: str,
    item_id: str,
) -> Path | None:
    item_id = str(item_id)

    for directory in iter_content_dirs(author, item_type) or ():
        meta = read_json(directory / "meta.json")

        if meta and str(meta.get("id", "")) == item_id:
            return directory

    return None


def is_done(
    author: str,
    item_type: str,
    item_id: str,
) -> bool:
    directory = find_item_dir(author, item_type, item_id)

    if not directory:
        return False

    meta = read_json(directory / "meta.json")

    return bool(
        meta
        and meta.get("status") == "done"
        and (directory / "raw.html").is_file()
        and (directory / "content.html").is_file()
    )


def title_dirs(
    author: str,
    item_type: str,
    title: str,
):
    title = title.strip()
    result = []

    for directory in iter_content_dirs(author, item_type) or ():
        meta = read_json(directory / "meta.json")

        if not meta:
            continue

        if meta.get("title") == title:
            result.append((directory, meta))

    return result


def rename_with_temp(path: Path, target: Path) -> Path:
    if path == target:
        return target

    temp = path.parent / f".__tmp_{uuid.uuid4().hex}"

    path.rename(temp)

    try:
        if target.exists():
            target.unlink()

        temp.rename(target)
        return target
    except Exception:
        if temp.exists() and not path.exists():
            temp.rename(path)
        raise


def normalize_title_dirs(
    author: str,
    item_type: str,
    title: str,
) -> dict[str, Path]:
    """
    同标题内容按照发布时间重新编号：

        标题
        标题2
        标题3
        ...

    返回 {id: directory}
    """
    entries = title_dirs(author, item_type, title)

    entries.sort(
        key=lambda pair: (
            parse_time(pair[1].get("published_at")),
            str(pair[1].get("id", "")),
        )
    )

    if not entries:
        return {}

    root = content_root(author, item_type)
    base = safe_name(title)

    # 先全部转成临时目录，避免：
    #
    # 标题 -> 标题2
    # 标题2 -> 标题3
    #
    # 这种 rename 冲突。
    temp_entries = []

    for directory, meta in entries:
        temp = root / f".__rename_{uuid.uuid4().hex}"
        directory.rename(temp)
        temp_entries.append((temp, meta))

    result = {}

    for index, (temp, meta) in enumerate(temp_entries, start=1):
        name = base if index == 1 else f"{base}{index}"
        target = root / name

        temp.rename(target)
        result[str(meta["id"])] = target

    return result


def choose_content_dir(
    author: str,
    item_type: str,
    item_id: str,
    title: str | None,
    published_at: str | None,
) -> Path:
    """
    命名规则：

    answer / article:
        h1
        h12
        h13
        ...

    pin:
        id

    没有标题:
        id
    """
    root = content_root(author, item_type)
    root.mkdir(parents=True, exist_ok=True)

    item_id = str(item_id)
    title = (title or "").strip() or None

    # 已存在的内容优先复用原目录。
    existing = find_item_dir(
        author,
        item_type,
        item_id,
    )

    if not title or item_type == "pin":
        if existing:
            return existing

        return root / safe_name(item_id)

    # 已有目录，但旧版本使用 ID 命名：
    # 先更新 meta，之后统一编号。
    if existing:
        meta = read_json(existing / "meta.json") or {}
        meta["title"] = title
        meta["published_at"] = published_at
        write_json(existing / "meta.json", meta)

    else:
        target = root / safe_name(title)

        # 暂时创建一个 ID 目录，加入统一编号流程。
        target = root / f".__new_{uuid.uuid4().hex}"
        target.mkdir(parents=True, exist_ok=True)

        write_json(
            target / "meta.json",
            {
                "id": item_id,
                "type": item_type,
                "title": title,
                "published_at": published_at,
            },
        )

    normalized = normalize_title_dirs(
        author,
        item_type,
        title,
    )

    directory = normalized.get(item_id)

    if directory:
        return directory

    # 理论上的保险。
    return root / safe_name(title)


# ============================================================
# Index
# ============================================================

def save_index(author: str, current: dict) -> dict:
    path = index_path(author)
    print(f"[INDEX] 保存 index：{path}", flush=True)
    old = read_json(path) or {}

    groups = ("answers", "articles", "pins")

    result = {
        "version": current.get("version", VERSION),
        "generated_at": now(),
        "user": current.get("user", {}),
    }

    scan = {
        "updated_at": now(),
    }

    for group in groups:
        old_items = (
            old.get(group, {})
            .get("items", [])
        )

        current_items = (
            current.get(group, {})
            .get("items", [])
        )

        merged = {}

        for item in old_items + current_items:
            item_id = item.get("id")

            if item_id is not None:
                merged[str(item_id)] = item

        result[group] = {
            "source": (
                current.get(group, {}).get("source")
                or old.get(group, {}).get("source", "")
            ),
            "items": list(merged.values()),
        }

        old_ids = {str(item.get("id")) for item in old_items}

        scan[f"previous_{group}"] = len(old_items)
        scan[f"current_{group}"] = len(current_items)
        scan[f"new_{group}"] = sum(
            1
            for item in current_items
            if str(item.get("id")) not in old_ids
        )

    # 注意：
    # lineComments / underline 不再进入 index。
    result["scan"] = scan

    write_json(path, result)

    print(f"[INDEX] {path}")
    return result


# ============================================================
# 任务队列
# ============================================================

def build_queue(index: dict) -> list[dict]:
    queue = []

    for group, item_type in (
        ("answers", "answer"),
        ("articles", "article"),
        ("pins", "pin"),
    ):
        for item in (
            index.get(group, {})
            .get("items", [])
        ):
            item_id = str(item.get("id", ""))
            url = item.get("url")

            if not item_id or not url:
                continue

            queue.append({
                "type": item_type,
                "id": item_id,
                "url": url,
            })

    return queue


def same_task(a: dict, b: dict) -> bool:
    return (
        a.get("type") == b.get("type")
        and str(a.get("id")) == str(b.get("id"))
    )


def next_task() -> dict:
    with lock:
        if session["stopped"]:
            return {"task": None, "skipped": []}

        author = session["author"]
        queue = session["queue"]
        cursor = session["cursor"]
        session_id = session["id"]

    if not author:
        return {"task": None, "skipped": []}

    skipped = []

    while cursor < len(queue):
        item = queue[cursor]

        if is_done(
            author,
            item["type"],
            item["id"],
        ):
            skipped.append({
                **item,
                "reason": "done",
            })

            cursor += 1

            with lock:
                session["cursor"] = cursor

            continue

        return {
            "task": {
                "session_id": session_id,
                **item,
            },
            "skipped": skipped,
        }

    with lock:
        session["cursor"] = cursor

    return {
        "task": None,
        "skipped": skipped,
    }


def advance_current_task(task: dict) -> None:
    with lock:
        cursor = session["cursor"]

        if (
            cursor < len(session["queue"])
            and same_task(session["queue"][cursor], task)
        ):
            session["cursor"] = cursor + 1


# ============================================================
# underline
# ============================================================

def category_done(
    author: str,
    category: str,
) -> bool:
    if category != "lineComments":
        return False

    directory = line_comments_dir(author)
    meta = read_json(directory / "meta.json")

    return bool(
        meta
        and meta.get("status") == "done"
        and (directory / "raw.html").is_file()
    )


# ============================================================
# HTTP
# ============================================================

class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):
        return

    def send_json(self, status: int, data: dict):
        body = json.dumps(
            data,
            ensure_ascii=False,
        ).encode("utf-8")

        self.send_response(status)
        self.send_header(
            "Content-Type",
            "application/json; charset=utf-8",
        )
        self.send_header(
            "Access-Control-Allow-Origin",
            "*",
        )
        self.send_header(
            "Access-Control-Allow-Headers",
            "Content-Type",
        )
        self.send_header(
            "Access-Control-Allow-Methods",
            "GET, POST, OPTIONS",
        )
        self.send_header(
            "Content-Length",
            str(len(body)),
        )
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(
            self.headers.get(
                "Content-Length",
                "0",
            )
        )

        return json.loads(
            self.rfile.read(length).decode("utf-8")
        )

    def do_OPTIONS(self):
        self.send_json(200, {"ok": True})

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == "/api/health":
            self.send_json(
                200,
                {
                    "ok": True,
                    "version": VERSION,
                    "port": PORT,
                    "base_dir": str(BASE_DIR),
                },
            )
            return

        if path == "/api/task/next":
            self.send_json(
                200,
                {
                    "ok": True,
                    **next_task(),
                },
            )
            return

        if path == "/api/profile/check":
            author = (
                query.get("author") or [""]
            )[0].strip()

            if not author:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing author",
                    },
                )
                return

            target = profile_path(author)

            self.send_json(
                200,
                {
                    "ok": True,
                    "exists": target.is_file(),
                    "path": str(target),
                },
            )
            return

        if path == "/api/category/check":
            author = (
                query.get("author") or [""]
            )[0].strip()

            category = (
                query.get("category") or [""]
            )[0].strip()

            if (
                not author
                or category != "lineComments"
            ):
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Invalid category",
                    },
                )
                return

            self.send_json(
                200,
                {
                    "ok": True,
                    "category": category,
                    "done": category_done(
                        author,
                        category,
                    ),
                    "path": str(
                        line_comments_dir(author)
                    ),
                },
            )
            return

        self.send_json(
            404,
            {"ok": False},
        )

    def do_POST(self):
        path = urlparse(self.path).path

        try:
            data = self.read_json()
        except Exception:
            self.send_json(
                400,
                {
                    "ok": False,
                    "error": "Invalid JSON",
                },
            )
            return

        # --------------------------------------------------------
        # index
        # --------------------------------------------------------

        if path == "/api/index":
            print("[API] 收到 index 保存请求", flush=True)
            index = data.get("index")

            if not isinstance(index, dict):
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing index",
                    },
                )
                return

            user = index.get("user", {})

            author = (
                user.get("name")
                or user.get("slug")
                or "unknown"
            )

            result = save_index(
                author,
                index,
            )

            self.send_json(
                200,
                {
                    "ok": True,
                    "author": safe_name(author),
                    "path": str(index_path(author)),
                    "index": result,
                },
            )
            return

        # --------------------------------------------------------
        # session
        # --------------------------------------------------------

        if path == "/api/session/start":
            author = data.get("author")
            print(f"[SESSION] 开始正文采集：{author}", flush=True)

            if not author:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing author",
                    },
                )
                return

            index = read_json(index_path(author))

            if not index:
                self.send_json(
                    404,
                    {
                        "ok": False,
                        "error": (
                            f"Index not found: "
                            f"{index_path(author)}"
                        ),
                    },
                )
                return

            with lock:
                session["id"] = uuid.uuid4().hex
                session["author"] = safe_name(author)
                session["index"] = index
                session["queue"] = build_queue(index)
                session["cursor"] = 0
                session["stopped"] = False

            result = next_task()

            self.send_json(
                200,
                {
                    "ok": True,
                    "session_id": session["id"],
                    "author": session["author"],
                    **result,
                },
            )
            return

        # --------------------------------------------------------
        # skip
        # --------------------------------------------------------

        if path == "/api/task/skip":
            with lock:
                stopped = session["stopped"]
                current_session = session["id"]
                cursor = session["cursor"]
                queue = session["queue"]

            if stopped:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Session stopped",
                    },
                )
                return

            if data.get("session_id") != current_session:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Invalid session",
                    },
                )
                return

            task = {
                "type": data.get("type"),
                "id": str(data.get("id", "")),
            }

            if (
                cursor >= len(queue)
                or not same_task(queue[cursor], task)
            ):
                self.send_json(
                    409,
                    {
                        "ok": False,
                        "error": "Task cursor mismatch",
                    },
                )
                return

            with lock:
                session["cursor"] = cursor + 1

            self.send_json(
                200,
                {
                    "ok": True,
                    "skipped": task,
                },
            )
            return

        # --------------------------------------------------------
        # content
        # --------------------------------------------------------

        if path == "/api/content":
            with lock:
                stopped = session["stopped"]
                current_session = session["id"]
                author = session["author"]

            if stopped:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Session stopped",
                    },
                )
                return

            if data.get("session_id") != current_session:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Invalid session",
                    },
                )
                return

            item_id = str(data.get("id", ""))
            item_type = data.get("type")
            url = data.get("url")

            title = (
                data.get("title") or ""
            ).strip() or None

            published_at = (
                data.get("published_at") or ""
            ).strip() or None

            content_author = (
                data.get("author") or author
            ).strip() or author

            stats = data.get("stats") or {}
            resources = data.get("resources") or []

            html = data.get("html")
            content_html = data.get("content_html")
            content_text = data.get("content_text")

            if (
                not item_id
                or not url
                or not html
                or not content_html
                or not content_text
                or item_type not in {
                    "answer",
                    "article",
                    "pin",
                }
            ):
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing content",
                    },
                )
                return

            try:
                directory = choose_content_dir(
                    author,
                    item_type,
                    item_id,
                    title,
                    published_at,
                )
                asset_dir = directory / "assets" / "images"

                print(
                    f"[CONTENT] 保存 {item_type} {item_id}："
                    f"{title or '(无标题)'}",
                    flush=True,
                )
                print(
                    f"[CONTENT] 正文长度：{len(str(content_text))}",
                    flush=True,
                )

                write_text_atomic(
                    directory / "raw.html",
                    make_safe_html(html),
                )

                localized_body, localized_resources = localize_resources(
                    content_html,
                    resources,
                    asset_dir,
                )

                final_content_html = build_content_html(
                    title,
                    content_author,
                    published_at,
                    stats,
                    make_safe_html(localized_body),
                )
                final_content_md = build_content_markdown(
                    title,
                    content_author,
                    published_at,
                    stats,
                    localized_body,
                )

                write_text_atomic(
                    directory / "content.html",
                    final_content_html,
                )

                write_text_atomic(
                    directory / "content.md",
                    final_content_md,
                )

                resources_info = build_resources_json(
                    item_type,
                    item_id,
                    localized_resources,
                )
                write_json(directory / "resources.json", resources_info)

                meta = {
                    "type": item_type,
                    "id": item_id,
                    "url": url,
                    "title": title,
                    "published_at": published_at,
                    "author": content_author,
                    "stats": stats,
                    "resource_file": "resources.json",
                    "status": "done",
                    "collected_at": now(),
                    "html_file": "raw.html",
                    "content_html_file": "content.html",
                    "content_md_file": "content.md",
                }

                write_json(directory / "meta.json", meta)

                advance_current_task({
                    "type": item_type,
                    "id": item_id,
                })

            except Exception as error:
                print(
                    f"[CONTENT FAIL] {item_type} {item_id}：{error}",
                    flush=True,
                )
                self.send_json(
                    500,
                    {
                        "ok": False,
                        "error": f"保存失败：{error}",
                    },
                )
                return

            print(f"[DONE] {item_type} {item_id} -> {directory}", flush=True)

            self.send_json(
                200,
                {
                    "ok": True,
                    "status": "done",
                    "path": str(directory),
                    "title": title,
                },
            )
            return

        # --------------------------------------------------------
        # underline
        # --------------------------------------------------------

        if path == "/api/category":
            author = data.get("author")
            print(f"[UNDERLINE] 保存请求：{author}", flush=True)
            category = data.get("category")
            html = data.get("html")
            url = data.get("url")

            if (
                not author
                or not html
                or category != "lineComments"
            ):
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing category content",
                    },
                )
                return

            directory = line_comments_dir(author)

            try:
                write_text_atomic(
                    directory / "raw.html",
                    make_safe_html(html),
                )

                write_json(
                    directory / "meta.json",
                    {
                        "type": "lineComments",
                        "id": safe_name(author),
                        "url": url,
                        "title": "lineComments",
                        "author": author,
                        "status": "done",
                        "collected_at": now(),
                        "html_file": "raw.html",
                        "scope": "page_snapshot",
                    },
                )

            except Exception as error:
                self.send_json(
                    500,
                    {
                        "ok": False,
                        "error": f"保存失败：{error}",
                    },
                )
                return

            self.send_json(
                200,
                {
                    "ok": True,
                    "status": "done",
                    "path": str(directory),
                },
            )
            return

        # --------------------------------------------------------
        # profile
        # --------------------------------------------------------

        if path == "/api/profile":
            author = data.get("author")
            print(f"[PROFILE] 保存用户主页：{author}", flush=True)
            html = data.get("html")
            url = data.get("url")

            if not author or not html:
                self.send_json(
                    400,
                    {
                        "ok": False,
                        "error": "Missing profile content",
                    },
                )
                return

            target = profile_path(author)
            meta_path = profile_dir(author) / "meta.json"

            existed = target.is_file()

            try:
                if not existed:
                    write_text_atomic(
                        target,
                        make_safe_html(html),
                    )

                write_json(
                    meta_path,
                    {
                        "type": "profile",
                        "id": safe_name(author),
                        "url": url,
                        "title": author,
                        "author": author,
                        "status": "done",
                        "collected_at": now(),
                        "html_file": target.name,
                    },
                )

            except Exception as error:
                self.send_json(
                    500,
                    {
                        "ok": False,
                        "error": f"保存失败：{error}",
                    },
                )
                return

            print(f"[PROFILE] {target}")

            self.send_json(
                200,
                {
                    "ok": True,
                    "exists": existed,
                    "saved": not existed,
                    "path": str(target),
                    "meta": str(meta_path),
                },
            )
            return

        # --------------------------------------------------------
        # stop
        # --------------------------------------------------------

        if path == "/api/stop":
            with lock:
                session["stopped"] = True

            self.send_json(
                200,
                {
                    "ok": True,
                    "stopped": True,
                },
            )
            return

        self.send_json(
            404,
            {"ok": False},
        )


# ============================================================
# Main
# ============================================================

if __name__ == "__main__":
    print("=" * 60)
    print(f"知乎本地采集服务 V{VERSION}")
    print(f"监听：http://{HOST}:{PORT}")
    print(f"保存目录：{BASE_DIR}")
    print("=" * 60)

    server = ThreadingHTTPServer(
        (HOST, PORT),
        Handler,
    )

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n停止服务器")
    finally:
        server.server_close()