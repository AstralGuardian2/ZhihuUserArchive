"""index.json：每个作者一份“列表索引”，按分类保存扫描结果。

结构（schema 9）：

    {
      "version": 9,
      "user": {"slug": "...", "profile_url": "..."},
      "updated_at": "...",
      "answers":  {"scanned_at": "...", "items": [{"id": "...", "url": "..."}]},
      "articles": {...},
      "pins":     {...}
    }

只记录 id 与链接；标题、统计在逐条采集时从页面读取。
重新扫描某个分类时按 id 合并（取并集），避免列表分页抖动导致旧条目丢失。
"""

from __future__ import annotations

from . import config, log, paths, storage
from .text import now
from .types import ITEM_CATEGORIES, category_of_type, is_category, kind_of

DEFAULT_GROUPS = ITEM_CATEGORIES


def load_index(author: str) -> dict | None:
    index = storage.read_json(paths.index_path(author))
    return index if isinstance(index, dict) else None


def has_index(author: str) -> bool:
    return bool(load_index(author))


def normalize_items(items) -> list[dict]:
    result = []
    seen: set[str] = set()

    for item in items or []:
        if not isinstance(item, dict):
            continue

        item_id = str(item.get("id") or "").strip()
        url = str(item.get("url") or "").strip()

        if not item_id or not url or item_id in seen:
            continue

        seen.add(item_id)
        result.append({"id": item_id, "url": url})

    return result


def record_scan(author: str, category: str, items, profile_url: str = "") -> dict:
    """写入某一分类的扫描结果（与其他分类互不影响）。"""
    if not is_category(category) or kind_of(category) != "item":
        raise ValueError(f"不是可扫描的分类：{category}")

    index = load_index(author) or {
        "version": config.INDEX_SCHEMA,
        "user": {
            "slug": author,
            "profile_url": profile_url or f"https://www.zhihu.com/people/{author}",
        },
        "answers": {"scanned_at": None, "items": []},
        "articles": {"scanned_at": None, "items": []},
        "pins": {"scanned_at": None, "items": []},
    }

    index["version"] = config.INDEX_SCHEMA
    index["user"] = {
        "slug": author,
        "profile_url": (
            profile_url
            or (index.get("user") or {}).get("profile_url")
            or f"https://www.zhihu.com/people/{author}"
        ),
    }

    fresh = normalize_items(items)
    old = list(((index.get(category) or {}).get("items")) or [])
    merged: dict[str, dict] = {}

    for item in old + fresh:
        item_id = str((item or {}).get("id") or "").strip()
        if item_id:
            merged[item_id] = item

    index[category] = {
        "scanned_at": now(),
        "items": list(merged.values()),
    }
    index["updated_at"] = now()

    storage.write_json(paths.index_path(author), index)
    log.info(
        "INDEX",
        f"{author} / {category}：本次 {len(fresh)} 条，索引共 {len(merged)} 条",
    )

    return index


def index_counts(index: dict | None) -> dict:
    index = index or {}
    return {
        group: len(((index.get(group) or {}).get("items")) or [])
        for group in DEFAULT_GROUPS
    }


def group_items(index: dict | None, item_type: str) -> list[dict]:
    category = category_of_type(item_type)
    if not category:
        return []
    return list((((index or {}).get(category) or {}).get("items")) or [])
