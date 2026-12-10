"""抓取的 HTML 落盘前的安全化与阅读适配。"""

from __future__ import annotations

import re

_HEAD_END = re.compile(r"</head\s*>", re.IGNORECASE)
# 整页快照里图片尺寸不一（知乎原图往往 1000px 以上），补上尺寸约束：
# 正文图自适应宽度，头像/表情按知乎原本的小尺寸显示。
_RAW_STYLE = (
    '<style id="zhihu-archive-raw-style">'
    "img,video{max-width:100%!important;height:auto!important}"
    "img.Avatar{width:24px!important;height:24px!important;border-radius:50%!important;object-fit:cover}"
    "img.AppHeader-profileAvatar{width:24px!important;height:24px!important}"
    "img.AuthorInfo-avatar{width:38px!important;height:38px!important}"
    "img.UserLink-avatar{width:24px!important;height:24px!important}"
    "img.sticker{width:20px!important;height:20px!important}"
    'img[src*="88ceefae"]{width:16px!important;height:16px!important}'
    "img.em,img[src*=emotion],img[src*=emoji]{width:1.4em!important;height:1.4em!important;vertical-align:middle}"
    ".Reward-User-avatar{width:26px!important;height:26px!important}"
    ".Reward-User-avatar img{width:24px!important;height:24px!important;border-radius:50%!important;object-fit:cover}"
    "</style>"
)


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


def make_raw_html(html: str) -> str:
    """整页快照：安全化 + 图片自适应（打开时不会撑破页面）。"""
    html = make_safe_html(html)

    # 页面自带的 <base> 会让相对路径的本地图片找不到文件。
    html = re.sub(r"<base\b[^>]*>", "", html, flags=re.IGNORECASE)

    match = _HEAD_END.search(html)

    if not match:
        return _RAW_STYLE + html

    return html[: match.start()] + _RAW_STYLE + html[match.start():]
