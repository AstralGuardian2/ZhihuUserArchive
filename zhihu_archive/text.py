"""文本清洗、文件名安全化、时间解析。"""

from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone

_ZERO_WIDTH = dict.fromkeys(
    map(ord, "\u200b\u200c\u200d\u2060\ufeff"),
    None,
)

_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}

_ILLEGAL_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')


def now() -> str:
    """当前本地时间（带时区偏移的 ISO 8601）。"""
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def clean_text(value, *, nfkc: bool = False) -> str:
    """统一清洗标题、作者等短文本：去零宽字符、折叠空白。

    默认不做 NFKC：NFKC 会把中文全角标点（？：（））改成半角，
    对标题来说属于内容损坏。只有需要归一化英文/数字时才显式开启。
    """
    if value is None:
        return ""

    text = str(value)

    if nfkc:
        text = unicodedata.normalize("NFKC", text)

    text = text.translate(_ZERO_WIDTH)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def safe_name(name, max_len: int = 120) -> str:
    """把任意文本变成 Windows / macOS / Linux 都可用的文件名。"""
    text = clean_text(name)
    text = _ILLEGAL_CHARS.sub("_", text)
    text = text.strip(" .")

    if len(text) > max_len:
        text = text[:max_len].rstrip(" .")

    if not text or text in {".", ".."}:
        return "unknown"

    if text.upper() in _RESERVED_NAMES:
        return "_" + text

    return text


def parse_time(value) -> datetime | None:
    """解析知乎返回的时间字符串，失败返回 None。结果带本地时区。"""
    if not value:
        return None

    text = clean_text(value)
    text = re.sub(r"^(发布于|编辑于|修改于)\s*", "", text)

    parsed: datetime | None = None

    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        parsed = None

    if parsed is None:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue

    if parsed is None:
        match = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
        if match:
            try:
                parsed = datetime(
                    int(match.group(1)),
                    int(match.group(2)),
                    int(match.group(3)),
                )
            except ValueError:
                return None

    if parsed is None:
        return None

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)

    return parsed.astimezone()


def local_iso(value) -> str | None:
    """原文时间 → 本地时区 ISO 字符串。"""
    parsed = parse_time(value)
    return parsed.isoformat(timespec="seconds") if parsed else None


def local_date(value) -> str | None:
    """原文时间 → 本地日期（YYYY-MM-DD）。"""
    parsed = parse_time(value)
    return parsed.strftime("%Y-%m-%d") if parsed else None


def short_date(value) -> str | None:
    """已经是 ISO 的本地时间 → 日期部分。"""
    if not value:
        return None
    return clean_text(value)[:10] or None


def stat_value(value):
    """统计值：纯数字转 int，其余（如 1.2万）保留字符串，空值记 0。"""
    text = clean_text(value)

    if not text:
        return 0

    if re.fullmatch(r"\d+", text):
        return int(text)

    return text


def normalize_stats(stats: dict | None) -> dict[str, str]:
    """统一五项统计的键，值保持工具原始字符串。"""
    stats = stats or {}
    return {
        key: clean_text(stats.get(key, "0")).strip() or "0"
        for key in ("upvotes", "downvotes", "comments", "favorites", "likes")
    }
