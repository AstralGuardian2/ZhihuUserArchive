"""HTML → Markdown（纯函数，方便用真实快照做回归测试）。

正文里的图片已在入库时归一化成“一个 figure 一个 img、src 已是本地路径”，
所以这里只做三件事：跳过 data: 占位图、保证图片独占一行、去掉紧挨着的完全重复图片。
"""

from __future__ import annotations

import re
import unicodedata
from html.parser import HTMLParser

_IMAGE_MD = re.compile(r"!\[[^\]]*\]\([^)]*\)")


class MarkdownRenderer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.list_depth = 0
        self.ordered_stack: list[int] = []
        self.in_pre = False
        self.link_href: str | None = None
        self.link_text: list[str] = []

    def emit(self, text: str) -> None:
        self.parts.append(text)

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        attrs = dict(attrs)

        if tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            level = int(tag[1])
            self.emit("\n\n" + "#" * level + " ")
        elif tag == "p":
            self.emit("\n\n")
        elif tag == "br":
            self.emit("\n")
        elif tag in {"strong", "b"}:
            self.emit("**")
        elif tag in {"em", "i"}:
            self.emit("*")
        elif tag == "blockquote":
            self.emit("\n\n> ")
        elif tag in {"figure", "figcaption"}:
            self.emit("\n\n")
        elif tag == "hr":
            self.emit("\n\n---\n\n")
        elif tag == "ul":
            self.list_depth += 1
        elif tag == "ol":
            self.list_depth += 1
            self.ordered_stack.append(0)
        elif tag == "li":
            prefix = "- "
            if self.ordered_stack:
                self.ordered_stack[-1] += 1
                prefix = f"{self.ordered_stack[-1]}. "
            self.emit("\n" + "  " * max(self.list_depth - 1, 0) + prefix)
        elif tag == "a":
            self.link_href = attrs.get("href")
            self.link_text = []
        elif tag == "img":
            # 知乎把原图包在 <a> 里时，把图片 Markdown 放进链接文本，
            # 避免出现“先图片、后外层链接”的重复或嵌套错误。
            src = (attrs.get("src") or attrs.get("data-src") or "").strip()
            alt = attrs.get("alt") or ""

            if src and not src.startswith(("data:", "blob:")):
                image_md = f"![{alt}]({src})"
                if self.link_href is not None:
                    self.link_text.append(image_md)
                else:
                    self.emit(image_md)
        elif tag == "pre":
            self.in_pre = True
            self.emit("\n\n```\n")
        elif tag == "code" and not self.in_pre:
            self.emit("`")

    def handle_endtag(self, tag):
        tag = tag.lower()

        if tag in {"h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote"}:
            self.emit("\n")
        elif tag in {"figure", "figcaption"}:
            self.emit("\n\n")
        elif tag == "pre":
            self.emit("```\n")
            self.in_pre = False
        elif tag in {"strong", "b"}:
            self.emit("**")
        elif tag in {"em", "i"}:
            self.emit("*")
        elif tag == "ul":
            self.list_depth = max(0, self.list_depth - 1)
        elif tag == "ol":
            self.list_depth = max(0, self.list_depth - 1)
            if self.ordered_stack:
                self.ordered_stack.pop()
        elif tag == "a" and self.link_href is not None:
            text = "".join(self.link_text).strip() or self.link_href
            self.emit(f"[{text}]({self.link_href})")
            self.link_href = None
            self.link_text = []

    def handle_data(self, data):
        if self.link_href is not None:
            self.link_text.append(data)
        else:
            self.emit(data)

    def render(self) -> str:
        text = unicodedata.normalize("NFC", "".join(self.parts))

        # 相邻的重复图片只留一张；不同图片（比如一篇文章连排几张截图）全部保留。
        def dedupe(match):
            images = _IMAGE_MD.findall(match.group(0))
            unique: list[str] = []
            for image in images:
                if not unique or unique[-1] != image:
                    unique.append(image)
            return "\n\n".join(unique)

        text = re.sub(r"(?:!\[[^\]]*\]\([^)]*\)\s*){2,}", dedupe, text)
        text = re.sub(r"[ \t]+\n", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        text = re.sub(r"^(\s*---\s*\n)+", "", text)
        return text.strip() + "\n"


def html_to_markdown(html: str) -> str:
    renderer = MarkdownRenderer()
    renderer.feed(html)
    renderer.close()
    return renderer.render()
