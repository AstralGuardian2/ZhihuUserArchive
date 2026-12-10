"""生成 Obsidian 笔记：YAML frontmatter + 正文 Markdown。"""

from __future__ import annotations

from datetime import date

from ..text import clean_text, parse_time, short_date, stat_value
from ..types import label_of
from . import frontmatter
from .markdown import html_to_markdown

STAT_LABELS = (
    ("upvotes", "赞同"),
    ("downvotes", "反对"),
    ("comments", "评论"),
    ("favorites", "收藏"),
    ("likes", "喜欢"),
)


def note_date(value) -> date | None:
    """把 ISO 时间字符串转成 date（frontmatter 用）。"""
    if not value:
        return None

    parsed = parse_time(value)

    if parsed is None:
        parsed = parse_time(short_date(value))

    return parsed.date() if parsed else None


def note_fields(meta: dict) -> dict:
    item_type = str(meta.get("type") or "")
    label = label_of(str(meta.get("category") or ""))
    stats = meta.get("stats") or {}

    fields: dict = {
        "title": clean_text(meta.get("title")) or None,
        "author": clean_text(meta.get("author")) or None,
        "source": meta.get("url"),
        "type": item_type or None,
        "published": note_date(meta.get("published_at")),
        "collected": note_date(meta.get("collected_at")),
    }

    for key, _label in STAT_LABELS:
        fields[key] = stat_value(stats.get(key, "0"))

    fields["tags"] = ["知乎", label or item_type]
    return fields


def build_note(meta: dict, body_html: str) -> str:
    """frontmatter + 正文 Markdown，不重复标题和统计。"""
    body_md = html_to_markdown(body_html or "")

    if not body_md.strip():
        body_md = "（正文为空）\n"

    return frontmatter.dump(note_fields(meta)) + "\n" + body_md
