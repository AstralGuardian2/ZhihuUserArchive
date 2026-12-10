"""抓取的 HTML 落盘前的安全化处理。"""

from __future__ import annotations

import re


def make_safe_html(html: str) -> str:
    """防止本地快照执行原网页脚本或自动跳转。"""
    html = re.sub(
        r"<script\b([^>]*)>",
        r'<script type="text/plain"\1>',
        html,
        flags=re.IGNORECASE,
    )
    html = re.sub(
        r'<meta\b[^>]*http-equiv\s*=\s*["\']?refresh["\']?[^>]*>',
        "",
        html,
        flags=re.IGNORECASE,
    )
    return html
