"""内容分类注册表。

“分类”是存档的最小单位，也是面板上勾选项的来源：

    回答 / 文章 / 想法   —— 逐条内容，需要先有列表（扫描）
    划线 / 主页          —— 每个用户一份的整页快照

Python 用它决定目录与展示名，userscript 的 `zhihu/types/` 只负责 DOM 取数。
"""

from __future__ import annotations

CATEGORIES: dict[str, dict] = {
    "answers": {
        "label": "回答",
        "dir": "answers",
        "kind": "item",
        "type": "answer",
        "section": "answers",
    },
    "articles": {
        "label": "文章",
        "dir": "articles",
        "kind": "item",
        "type": "article",
        "section": "posts",
    },
    "pins": {
        "label": "想法",
        "dir": "pins",
        "kind": "item",
        "type": "pin",
        "section": "pins",
    },
    "lineComments": {
        "label": "划线",
        "dir": "lineComments",
        "kind": "snapshot",
        "type": "lineComments",
        "section": "lineComments",
    },
    "profile": {
        "label": "主页",
        "dir": "profile",
        "kind": "snapshot",
        "type": "profile",
        "section": None,
    },
}

CATEGORY_ORDER = ("answers", "articles", "pins", "lineComments", "profile")

ITEM_CATEGORIES = tuple(
    key for key in CATEGORY_ORDER if CATEGORIES[key]["kind"] == "item"
)

SNAPSHOT_CATEGORIES = tuple(
    key for key in CATEGORY_ORDER if CATEGORIES[key]["kind"] == "snapshot"
)

TYPE_TO_CATEGORY = {
    spec["type"]: key for key, spec in CATEGORIES.items() if spec["kind"] == "item"
}


def is_category(value) -> bool:
    return bool(value) and value in CATEGORIES


def is_item_type(value) -> bool:
    return bool(value) and value in TYPE_TO_CATEGORY


def category_of_type(item_type: str | None) -> str | None:
    return TYPE_TO_CATEGORY.get(str(item_type or ""))


def label_of(category: str) -> str:
    return CATEGORIES.get(category, {}).get("label", str(category))


def dir_of(category: str) -> str:
    return CATEGORIES[category]["dir"]


def kind_of(category: str) -> str:
    return CATEGORIES[category]["kind"]


def type_of(category: str) -> str:
    return CATEGORIES[category]["type"]


def normalize_categories(values) -> list[str]:
    """去重、校验、按固定顺序返回。"""
    if isinstance(values, str):
        values = [part.strip() for part in values.split(",")]

    selected = {str(value).strip() for value in (values or []) if str(value).strip()}
    unknown = selected - set(CATEGORIES)

    if unknown:
        raise ValueError(f"未知分类：{', '.join(sorted(unknown))}")

    return [key for key in CATEGORY_ORDER if key in selected]
