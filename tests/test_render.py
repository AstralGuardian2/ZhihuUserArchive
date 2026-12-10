from __future__ import annotations

import unittest
from datetime import date

from zhihu_archive.render import build_note, note_fields
from zhihu_archive.render.frontmatter import dump
from zhihu_archive.render.markdown import html_to_markdown


class FrontmatterTest(unittest.TestCase):
    def test_strings_are_json_quoted(self):
        text = dump({"title": '他说:"好"', "count": 3, "tags": ["知乎", "回答"]})
        self.assertIn('title: "他说:\\"好\\""', text)
        self.assertIn("count: 3", text)
        self.assertIn('tags: ["知乎", "回答"]', text)

    def test_date_is_unquoted(self):
        self.assertIn("published: 2026-09-11", dump({"published": date(2026, 9, 11)}))

    def test_none_fields_are_skipped(self):
        text = dump({"title": None, "count": 1})
        self.assertNotIn("title:", text)
        self.assertIn("count: 1", text)


class MarkdownTest(unittest.TestCase):
    def test_image_inside_link_is_kept(self):
        html = '<p><a href="https://a"><img src="https://img" alt="图"></a></p>'
        self.assertEqual(html_to_markdown(html), "[![图](https://img)](https://a)\n")

    def test_placeholder_images_are_dropped(self):
        html = '<figure><img src="data:image/svg+xml;utf8,<svg></svg>"></figure><p>正文</p>'
        markdown = html_to_markdown(html)
        self.assertNotIn("data:", markdown)
        self.assertIn("正文", markdown)

    def test_distinct_adjacent_images_are_kept(self):
        # 一篇文章连排三张截图，必须三张都在（旧版会误删到只剩一张）
        html = (
            "<figure><img src=\"assets/images/a.jpg\"></figure>"
            "<figure><img src=\"assets/images/b.jpg\"></figure>"
            "<figure><img src=\"assets/images/c.jpg\"></figure>"
            "<p>正文</p>"
        )
        markdown = html_to_markdown(html)

        for name in ("a.jpg", "b.jpg", "c.jpg"):
            self.assertIn(f"assets/images/{name}", markdown)

    def test_identical_adjacent_images_are_deduped(self):
        html = '<p><img src="a.jpg"><img src="a.jpg"></p>'
        self.assertEqual(html_to_markdown(html), "![](a.jpg)\n")

    def test_nested_list_and_code(self):
        html = (
            "<p>正文</p>"
            "<ul><li>一<ul><li>二</li></ul></li></ul>"
            "<pre><code>print(1)</code></pre>"
        )
        markdown = html_to_markdown(html)

        self.assertIn("正文", markdown)
        self.assertIn("- 一", markdown)
        self.assertIn("  - 二", markdown)
        self.assertIn("print(1)", markdown)


class NoteTest(unittest.TestCase):
    def meta(self, **overrides):
        base = {
            "type": "answer",
            "category": "answers",
            "id": "1001",
            "url": "https://www.zhihu.com/question/1/answer/1001",
            "title": "电影青春派中黄晶晶的评价？",
            "author": "王月",
            "published_at": "2016-08-22T23:42:56+08:00",
            "collected_at": "2026-12-10T00:03:55+08:00",
            "stats": {"upvotes": "1181", "comments": "72"},
        }
        base.update(overrides)
        return base

    def test_note_starts_with_frontmatter(self):
        note = build_note(self.meta(), "<p>正文内容</p>")

        self.assertTrue(note.startswith("---\n"))
        self.assertIn('title: "电影青春派中黄晶晶的评价？"', note)
        self.assertIn("published: 2016-08-22", note)
        self.assertIn("upvotes: 1181", note)
        self.assertIn("正文内容", note)
        self.assertNotIn("# 电影青春派", note)

    def test_large_number_stats_stay_strings(self):
        note = build_note(self.meta(stats={"upvotes": "1.2万"}), "<p>x</p>")
        self.assertIn('upvotes: "1.2万"', note)

    def test_fields_use_category_label(self):
        fields = note_fields(self.meta(category="articles", type="article"))
        self.assertEqual(fields["tags"], ["知乎", "文章"])


if __name__ == "__main__":
    unittest.main()
