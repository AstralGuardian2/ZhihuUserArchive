"""路径规则：所有落盘位置的唯一来源。

    <data_dir>/<作者 slug>/
        _index.md                    目录笔记（自动生成）
        .archive/                    index.json / failures.json（Obsidian 忽略）
        _failed/                     解析失败时的整页快照
        answers/<问题标题>/<问题标题>.md
        answers/<问题标题>/assets/images/*.jpg
        articles/<标题>/<标题>.md
        pins/<id>/<id>.md
        lineComments/lineComments.html
        profile/profile.html

内容目录优先用标题/问题命名，标题缺失时（例如想法）才退回 id；
重名时追加 “ (2)”、“ (3)”。
"""

from __future__ import annotations

from pathlib import Path

from . import config, storage
from .text import clean_text, safe_name
from .types import dir_of, kind_of, type_of

NAME_LIMIT = 80
_ID_CACHE: dict[tuple[str, str], dict[str, Path]] = {}


# ------------------------------------------------------------
# 基础目录
# ------------------------------------------------------------

def data_dir() -> Path:
    return config.DATA_DIR


def author_dir(author: str) -> Path:
    return data_dir() / safe_name(author)


def state_dir(author: str) -> Path:
    return author_dir(author) / ".archive"


def index_path(author: str) -> Path:
    return state_dir(author) / "index.json"


def failures_path(author: str) -> Path:
    return state_dir(author) / "failures.json"


def moc_path(author: str) -> Path:
    return author_dir(author) / "_index.md"


def failed_dir(author: str) -> Path:
    return author_dir(author) / "_failed"


def category_dir(author: str, category: str) -> Path:
    return author_dir(author) / dir_of(category)


def assets_dir(directory: Path) -> Path:
    return Path(directory) / "assets" / "images"


def snapshot_path(author: str, category: str) -> Path:
    directory = dir_of(category)
    return category_dir(author, category) / f"{directory}.html"


# ------------------------------------------------------------
# 条目命名
# ------------------------------------------------------------

def item_stem(category: str, title: str | None, item_id: str) -> str:
    """条目目录名：标题优先，缺标题（如想法）用 id。"""
    if kind_of(category) == "item" and str(type_of(category)) != "pin":
        text = clean_text(title)
        if text:
            stem = safe_name(text, max_len=NAME_LIMIT)
            if stem not in {"", "unknown"}:
                return stem

    return safe_name(str(item_id), max_len=NAME_LIMIT) or "unknown"


def note_name(stem: str) -> str:
    return f"{safe_name(stem, max_len=NAME_LIMIT)}.md"


def note_path(directory: Path, stem: str | None = None) -> Path:
    directory = Path(directory)
    return directory / note_name(stem or directory.name)


def unique_child(parent: Path, base: str, exclude: Path | None = None) -> Path:
    """parent/base 被占用时追加序号。"""
    first = Path(parent) / base

    if exclude is not None and first == exclude:
        return first
    if not first.exists():
        return first

    for index in range(2, 1000):
        candidate = Path(parent) / f"{base} ({index})"
        if exclude is not None and candidate == exclude:
            return candidate
        if not candidate.exists():
            return candidate

    raise ValueError("同名目录过多，请先整理数据目录")


# ------------------------------------------------------------
# 条目目录发现
# ------------------------------------------------------------

def item_map(author: str, category: str) -> dict[str, Path]:
    """id → 目录。按需扫描一次并缓存，写盘后调用 forget()。

    缓存键带上当前保存路径：面板里改路径后不会读到旧目录的缓存。
    """
    key = (str(data_dir()), author, category)
    cached = _ID_CACHE.get(key)

    if cached is not None:
        return cached

    result: dict[str, Path] = {}
    root = category_dir(author, category)

    if root.is_dir():
        for entry in root.iterdir():
            if not entry.is_dir() or entry.name.startswith((".", "_")):
                continue
            meta = storage.read_json(entry / "meta.json")
            item_id = str((meta or {}).get("id") or "").strip()
            if item_id:
                result[item_id] = entry

    _ID_CACHE[key] = result
    return result


def forget(author: str, category: str | None = None) -> None:
    for key in list(_ID_CACHE):
        if key[1] == author and (category is None or key[2] == category):
            _ID_CACHE.pop(key, None)


def find_item_dir(author: str, category: str, item_id: str) -> Path | None:
    return item_map(author, category).get(str(item_id))


def plan_item_dir(
    author: str,
    category: str,
    item_id: str,
    title: str | None = None,
) -> tuple[Path, Path | None]:
    """返回 (目标目录, 已存在的同 id 目录)。

    标题变化时目标目录会换成新名字，调用方负责把旧目录整体搬过去。
    """
    existing = find_item_dir(author, category, item_id)
    base = item_stem(category, title, item_id)
    parent = category_dir(author, category)

    if existing is not None:
        if existing.name == base or existing.name.startswith(f"{base} ("):
            return existing, existing

    return unique_child(parent, base, exclude=existing), existing


def iter_item_dirs(author: str, category: str):
    root = category_dir(author, category)

    if not root.is_dir():
        return

    for path in sorted(root.iterdir(), key=lambda item: item.name):
        if path.is_dir() and not path.name.startswith((".", "_")):
            yield path


def has_snapshot(author: str, category: str) -> bool:
    return snapshot_path(author, category).is_file()


def looks_like_author_dir(path: Path) -> bool:
    path = Path(path)
    return path.is_dir() and any(
        (path / dir_of(category)).is_dir() for category in
        ("answers", "articles", "pins", "lineComments", "profile")
    )


def discover_authors() -> list[str]:
    """数据目录下所有像“作者目录”的文件夹名。"""
    root = data_dir()

    if not root.is_dir():
        return []

    project_root = config.PROJECT_ROOT.resolve()
    result: list[str] = []

    for path in sorted(root.iterdir(), key=lambda item: item.name):
        if not path.is_dir() or path.name.startswith("."):
            continue
        if path.resolve() == project_root:
            continue
        if looks_like_author_dir(path):
            result.append(path.name)

    return result
