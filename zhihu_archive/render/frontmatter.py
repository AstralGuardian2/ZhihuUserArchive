"""极简 YAML frontmatter 发射器（标准库实现）。

约定：
- 字符串一律用 JSON 双引号转义（JSON 字符串是合法 YAML）；
- 数字不加引号；
- 日期用不带引号的 YYYY-MM-DD，Obsidian 才会识别成 Date 属性；
- 值为 None 的字段直接省略。
"""

from __future__ import annotations

import json
from datetime import date


def _string(value: str) -> str:
    return json.dumps(str(value), ensure_ascii=False)


def _list(values: list) -> str:
    return "[" + ", ".join(_string(item) for item in values) + "]"


def dump(fields: dict) -> str:
    lines = ["---"]

    for key, value in fields.items():
        if value is None:
            continue

        if isinstance(value, bool):
            lines.append(f"{key}: {'true' if value else 'false'}")
        elif isinstance(value, int):
            lines.append(f"{key}: {value}")
        elif isinstance(value, date):
            lines.append(f"{key}: {value.isoformat()}")
        elif isinstance(value, (list, tuple)):
            lines.append(f"{key}: {_list(list(value))}")
        else:
            lines.append(f"{key}: {_string(value)}")

    lines.append("---")
    return "\n".join(lines) + "\n"
