"""图片资源：下载、落盘，并把正文里的图片地址换成相对路径。

正文 HTML 由用户脚本归一化过（每个 figure 只留一个 img，src 是原图地址），
这里的职责只有两件：

1. 按 `resources` 列表下载图片，失败不抛异常；
2. 把 img 的 src 换成本地 `assets/images/...`，并去掉懒加载残留属性。
"""

from __future__ import annotations

import hashlib
import html as html_module
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote, urlparse
from urllib.request import Request, urlopen

from . import log
from .storage import write_bytes_atomic
from .text import now, safe_name

RESOURCE_WORKERS = 4
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36"
)

_IMG_RE = re.compile(r"""<img\b(?:[^>"']|"[^"]*"|'[^']*')*>""", re.IGNORECASE)
_NOSCRIPT_RE = re.compile(r"<noscript\b[^>]*>.*?</noscript>", re.IGNORECASE | re.DOTALL)
_ATTR_RE = re.compile(
    r"""([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))""",
    re.IGNORECASE,
)
_LAZY_ATTRS = (
    "data-original",
    "data-original-token",
    "data-actualsrc",
    "data-src",
    "data-srcset",
    "srcset",
    "data-lazy-status",
    "data-rawwidth",
    "data-rawheight",
    "class",
    "width",
    "height",
)
# 整页快照要保留排版相关的 class/尺寸，只去掉懒加载属性。
_LAYOUT_ATTRS = ("class", "width", "height")
_RAW_STRIP_ATTRS = tuple(attr for attr in _LAZY_ATTRS if attr not in _LAYOUT_ATTRS)


# ------------------------------------------------------------
# 下载
# ------------------------------------------------------------

def resource_filename(url: str, resource_type: str = "image") -> str:
    parsed = urlparse(url)
    name = safe_name(unquote(Path(parsed.path).name))

    if not name or name == "unknown":
        name = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]

    if "." not in name:
        suffix = {"gif": ".gif", "webp": ".webp", "apng": ".apng"}.get(
            resource_type, ".img"
        )
        name += suffix

    stem = safe_name(Path(name).stem)
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    return f"{stem}_{digest}{Path(name).suffix}"


def download_resource(url: str, resource_type: str, target_dir: Path) -> dict:
    target_dir = Path(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    filename = resource_filename(url, resource_type)
    target = target_dir / filename
    record = {
        "url": url,
        "type": resource_type,
        "file": f"assets/images/{filename}",
        "status": "failed",
        "error": None,
        "bytes": 0,
        "sha256": None,
        "downloaded_at": now(),
    }

    try:
        if target.is_file():
            data = target.read_bytes()
        else:
            request = Request(
                url,
                headers={"User-Agent": USER_AGENT, "Referer": "https://www.zhihu.com/"},
            )
            with urlopen(request, timeout=30) as response:
                data = response.read()
                record["http_status"] = getattr(response, "status", None)

            if not data:
                raise IOError("响应为空")

            write_bytes_atomic(target, data)
            record["downloaded_at"] = now()

        record["status"] = "ok"
        record["bytes"] = len(data)
        record["sha256"] = hashlib.sha256(data).hexdigest()
        return record
    except Exception as error:  # noqa: BLE001 - 单张图失败不影响整篇
        record["error"] = str(error)
        log.warn("RESOURCE", f"下载失败 {url}：{error}")
        return record


# ------------------------------------------------------------
# HTML 里的图片重写
# ------------------------------------------------------------

def _get_attr(tag: str, name: str) -> str | None:
    for match in _ATTR_RE.finditer(tag):
        if match.group(1).lower() == name.lower():
            value = match.group(3) or match.group(4) or match.group(5) or ""
            return html_module.unescape(value)
    return None


def _set_attr(tag: str, name: str, value: str) -> str:
    pattern = re.compile(
        r"""(\s%s\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'>]+))""" % re.escape(name),
        re.IGNORECASE,
    )

    if pattern.search(tag):
        return pattern.sub(
            lambda match: f'{match.group(1)}"{value}"',
            tag,
            count=1,
        )

    end = tag.rfind(">")
    if end < 0:
        return tag

    head = tag[:end].rstrip()
    if head.endswith("/"):
        head = head[:-1].rstrip()
        return f'{head} {name}="{value}" />'
    return f'{head} {name}="{value}">'


def _strip_attrs(tag: str, names) -> str:
    for name in names:
        tag = re.sub(
            r"""\s%s\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)""" % re.escape(name),
            "",
            tag,
            flags=re.IGNORECASE,
        )
    return tag


def _strip_lazy_class(tag: str) -> str:
    """知乎图片常带 class="... lazy"；快照里脚本不跑，留着可能一直不显示。"""
    value = _get_attr(tag, "class")

    if not value:
        return tag

    tokens = [token for token in value.split() if token.lower() != "lazy"]

    if len(tokens) == len(value.split()):
        return tag

    if not tokens:
        return _strip_attrs(tag, ("class",))

    return _set_attr(tag, "class", " ".join(tokens))


def rewrite_images(html: str, records: list[dict], *, keep_layout: bool = False) -> str:
    """把能对上资源的图片换成本地路径；对不上的 data: 占位图删掉。

    keep_layout=True 时保留 class / width / height，整页快照的排版不至于散掉。
    """
    local: dict[str, str] = {}

    for record in records:
        if record.get("status") == "ok":
            local[record["url"]] = record["file"]

    strip = _RAW_STRIP_ATTRS if keep_layout else _LAZY_ATTRS

    def clean(tag: str) -> str:
        tag = _strip_attrs(tag, strip)
        return _strip_lazy_class(tag) if keep_layout else tag

    html = _NOSCRIPT_RE.sub("", html)

    def replace(match: re.Match) -> str:
        tag = match.group(0)
        src = _get_attr(tag, "src") or ""

        for value in (
            src,
            _get_attr(tag, "data-original") or "",
            _get_attr(tag, "data-actualsrc") or "",
            _get_attr(tag, "data-src") or "",
        ):
            if value and value in local:
                tag = _set_attr(tag, "src", local[value])
                return clean(tag)

        # 没下载成功：保留远程地址；纯占位图直接丢掉。
        if src.startswith(("data:", "blob:")):
            return ""

        return clean(tag)

    return _IMG_RE.sub(replace, html)


def localize_resources(
    html: str,
    resources: list[dict],
    asset_dir: Path,
    *,
    download=download_resource,
) -> tuple[str, list[dict]]:
    """下载图片并重写 HTML，返回 (html, 资源记录)。"""
    items: list[dict] = []
    seen: set[str] = set()

    for resource in resources or []:
        url = str((resource or {}).get("url") or "").strip()
        if not url or url in seen:
            continue
        seen.add(url)
        items.append({
            "url": url,
            "type": str((resource or {}).get("type") or "image"),
        })

    if not items:
        return rewrite_images(html, []), []

    with ThreadPoolExecutor(max_workers=RESOURCE_WORKERS) as pool:
        futures = [
            pool.submit(download, item["url"], item["type"], asset_dir)
            for item in items
        ]
        records = [future.result() for future in futures]

    return rewrite_images(html, records), records
