"""落盘：内容笔记、整页快照、失败记录。

目录规则全部来自 paths.py；这里只负责“写什么”。

内容条目（回答/文章/想法）落盘为：

    <作者>/<分类>/<标题>/
        <标题>.md           frontmatter + 正文
        raw.html            整页快照（排查、留档）
        assets/images/...   正文图片
        meta.json           id、链接、统计、采集时间

不再生成 body.html / content.html：Markdown 在采集时一次成型，
正文 HTML 只是提交过程中的中间数据，不落地。
"""

from __future__ import annotations

import shutil
from pathlib import Path

from . import VERSION, config, log, paths, storage
from .render import document
from .resources import download_resource, localize_resources, rewrite_images
from .sanitize import make_raw_html
from .text import clean_text, local_iso, normalize_stats, now, safe_name
from .types import (
    CATEGORY_ORDER,
    category_of_type,
    kind_of,
    label_of,
    normalize_categories,
)


class ItemExists(Exception):
    """目标条目已存在，且调用方没有允许覆盖。"""

    def __init__(self, path: Path):
        super().__init__(f"已存在：{path}")
        self.path = path


# ------------------------------------------------------------
# 读取
# ------------------------------------------------------------

def read_meta(directory: Path) -> dict | None:
    meta = storage.read_json(Path(directory) / "meta.json")
    return meta if isinstance(meta, dict) else None


def find_item(author: str, item_type: str, item_id: str) -> Path | None:
    category = category_of_type(item_type)
    if not category:
        return None
    return paths.find_item_dir(author, category, item_id)


def is_saved(author: str, item_type: str, item_id: str) -> bool:
    directory = find_item(author, item_type, item_id)

    if directory is None:
        return False

    meta = read_meta(directory)
    note = meta.get("note") if meta else None
    return bool(note and (directory / note).is_file())


def saved_ids(author: str, category: str) -> set[str]:
    return set(paths.item_map(author, category))


def saved_summary(author: str) -> dict:
    result = {}

    for category in ("answers", "articles", "pins", "lineComments", "profile"):
        if kind_of(category) == "item":
            result[category] = len(paths.item_map(author, category))
        else:
            result[category] = int(paths.has_snapshot(author, category))

    return result


def stats(author: str) -> dict:
    """面板统计：每个分类扫描到多少条、已经存档多少条。"""
    from . import index_store

    index = index_store.load_index(author) or {}
    categories: dict[str, dict] = {}

    for category in CATEGORY_ORDER:
        if kind_of(category) == "item":
            group = index.get(category) or {}
            categories[category] = {
                "label": label_of(category),
                "kind": "item",
                "scanned": bool(group.get("scanned_at")),
                "total": len(group.get("items") or []),
                "saved": len(paths.item_map(author, category)),
            }
        else:
            categories[category] = {
                "label": label_of(category),
                "kind": "snapshot",
                "scanned": True,
                "total": 1,
                "saved": int(paths.has_snapshot(author, category)),
            }

    return {
        "author": author,
        "indexed": bool(index),
        "categories": categories,
    }


def plan(author: str, categories) -> dict:
    """采集前预览：每类有多少条、磁盘上已经存了多少条。

    “已存”按目录实际情况统计，不只信索引：索引被删掉时也能提示覆盖。
    """
    from . import index_store

    index = index_store.load_index(author) or {}
    selected = normalize_categories(categories)

    items: dict[str, dict] = {}
    saved: dict[str, int] = {}
    total = 0
    existing = 0

    for category in selected:
        if kind_of(category) == "item":
            entries = list(((index.get(category) or {}).get("items")) or [])
            on_disk = len(paths.item_map(author, category))
            count = len(entries)
            items[category] = {"total": count, "saved": on_disk}
            saved[category] = on_disk
            total += count
            existing += on_disk
        else:
            on_disk = int(paths.has_snapshot(author, category))
            items[category] = {"total": 1, "saved": on_disk}
            saved[category] = on_disk
            total += 1
            existing += on_disk

    return {
        "author": author,
        "categories": selected,
        "items": items,
        "total": total,
        "existing": existing,
        "indexed": bool(index_store.load_index(author)),
    }


# ------------------------------------------------------------
# 内容条目
# ------------------------------------------------------------

def _normalize_item(data: dict) -> dict:
    item_type = str(data.get("type") or "")
    category = category_of_type(item_type)

    if not category:
        raise ValueError(f"未知内容类型：{item_type or '(空)'}")

    item_id = clean_text(data.get("id"))
    url = clean_text(data.get("url"))
    body_html = data.get("body_html")
    page_html = data.get("html")

    if not item_id:
        raise ValueError("缺少内容 id")
    if not url:
        raise ValueError("缺少内容链接")
    if not isinstance(body_html, str) or not body_html.strip():
        raise ValueError("缺少正文")
    if not isinstance(page_html, str) or not page_html.strip():
        raise ValueError("缺少整页快照")

    return {
        "type": item_type,
        "category": category,
        "id": safe_name(item_id, max_len=64),
        "raw_id": item_id,
        "url": url,
        "title": clean_text(data.get("title")) or None,
        "author": clean_text(data.get("author")) or None,
        "published_at": local_iso(data.get("published_at")),
        "stats": normalize_stats(data.get("stats")),
        "resources": data.get("resources") or [],
        "body_html": body_html,
        "page_html": page_html,
    }


def _move_item_dir(existing: Path, target: Path) -> None:
    if existing == target:
        return

    if target.exists():
        raise ValueError(f"目标目录已存在：{target}")

    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(existing), str(target))
    log.info("MOVE", f"标题变化：{existing.name} → {target.name}")


def save_item(
    author: str,
    data: dict,
    *,
    overwrite: bool = True,
    download=None,
) -> dict:
    """保存一条内容，返回落盘信息。"""
    payload = _normalize_item(data)
    category = payload["category"]
    item_id = payload["raw_id"]

    target, existing = paths.plan_item_dir(
        author, category, item_id, payload["title"]
    )

    if existing is not None and not overwrite and (existing / "meta.json").is_file():
        raise ItemExists(existing)

    if existing is not None and existing != target:
        _move_item_dir(existing, target)

    target.mkdir(parents=True, exist_ok=True)
    paths.forget(author, category)

    stem = target.name
    note_name = paths.note_name(stem)
    image_dir = paths.assets_dir(target)

    body_html, records = localize_resources(
        payload["body_html"],
        payload["resources"],
        image_dir,
        download=download or download_resource,
    )

    # 整页快照里的正文图片同样换成本地文件，避免懒加载导致 raw.html 出现空白图。
    raw_html = rewrite_images(payload["page_html"], records, keep_layout=True)

    meta = {
        "schema": config.META_SCHEMA,
        "app_version": VERSION,
        "kind": "item",
        "category": category,
        "type": payload["type"],
        "id": item_id,
        "url": payload["url"],
        "title": payload["title"],
        "author": payload["author"] or safe_name(author),
        "published_at": payload["published_at"],
        "collected_at": now(),
        "stats": payload["stats"],
        "note": note_name,
        "raw": "raw.html",
        "images": [
            {
                "url": record["url"],
                "file": record["file"],
                "status": record["status"],
                "bytes": record["bytes"],
                "error": record["error"],
            }
            for record in records
        ],
    }

    storage.write_text_atomic(target / note_name, document.build_note(meta, body_html))
    storage.write_text_atomic(target / "raw.html", make_raw_html(raw_html))
    storage.write_json(target / "meta.json", meta)

    # 改名后清掉旧笔记，保证一个目录只有一份 .md。
    for stale in target.glob("*.md"):
        if stale.name != note_name:
            try:
                stale.unlink()
            except OSError:
                pass

    ok_images = sum(1 for record in records if record["status"] == "ok")

    log.info(
        "ITEM",
        f"{label_of(category)} {item_id} → {target}（图片 {ok_images}/{len(records)}）",
    )

    return {
        "path": str(target),
        "note": note_name,
        "title": payload["title"],
        "images": {"total": len(records), "ok": ok_images},
    }


# ------------------------------------------------------------
# 整页快照（划线 / 主页）
# ------------------------------------------------------------

def save_snapshot(author: str, category: str, url: str, html: str) -> dict:
    if kind_of(category) != "snapshot":
        raise ValueError(f"不是快照分类：{category}")

    if not isinstance(html, str) or not html.strip():
        raise ValueError("缺少页面内容")

    target = paths.snapshot_path(author, category)
    directory = target.parent
    directory.mkdir(parents=True, exist_ok=True)

    storage.write_text_atomic(target, make_raw_html(html))
    storage.write_json(directory / "meta.json", {
        "schema": config.META_SCHEMA,
        "app_version": VERSION,
        "kind": "snapshot",
        "category": category,
        "type": category,
        "id": safe_name(author),
        "url": url,
        "title": label_of(category),
        "author": safe_name(author),
        "collected_at": now(),
        "note": target.name,
    })

    log.info("SNAPSHOT", f"保存{label_of(category)}：{target}")

    return {"path": str(target), "note": target.name, "title": label_of(category)}


# ------------------------------------------------------------
# 失败记录
# ------------------------------------------------------------

def record_failure(author: str, entry: dict) -> None:
    path = paths.failures_path(author)
    data = storage.read_json(path) or {"schema": 2, "entries": []}
    entries = data.get("entries") or []

    entries = [
        item
        for item in entries
        if not (
            str(item.get("type")) == str(entry.get("type"))
            and str(item.get("id")) == str(entry.get("id"))
        )
    ]

    entry = {**entry, "at": now()}
    entries.append(entry)
    data["entries"] = entries[-500:]
    storage.write_json(path, data)


def save_failure_snapshot(author: str, item_type: str, item_id: str, html: str) -> str | None:
    """解析失败时把整页快照留在 _failed/ 便于排查。"""
    if not html:
        return None

    target = paths.failed_dir(author) / (
        f"{safe_name(item_type)}-{safe_name(str(item_id))}-"
        f"{now().replace(':', '')}.html"
    )

    try:
        storage.write_text_atomic(target, make_raw_html(html))
        return target.name
    except OSError as error:
        log.warn("FAILED", f"快照写入失败：{error}")
        return None
