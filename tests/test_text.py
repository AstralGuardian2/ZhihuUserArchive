from __future__ import annotations

import unittest
from datetime import timedelta

from zhihu_archive.text import (
    clean_text,
    local_date,
    local_iso,
    normalize_stats,
    parse_time,
    safe_name,
    stat_value,
)


class TextTest(unittest.TestCase):
    def test_clean_text_removes_zero_width_and_spaces(self):
        self.assertEqual(clean_text("　王月\u200b\u200c "), "王月")
        self.assertEqual(clean_text("A\u00a0B"), "A B")

    def test_clean_text_nfkc_is_opt_in(self):
        self.assertEqual(clean_text("ＡＢＣ１２３", nfkc=True), "ABC123")
        self.assertEqual(clean_text("电影好看吗？"), "电影好看吗？")

    def test_safe_name(self):
        self.assertEqual(safe_name('a/b:c*?'), "a_b_c__")
        self.assertEqual(safe_name("CON"), "_CON")
        self.assertEqual(safe_name("  title.  "), "title")
        self.assertEqual(safe_name(""), "unknown")
        self.assertEqual(len(safe_name("长" * 200, max_len=80)), 80)

    def test_parse_time(self):
        parsed = parse_time("2026-09-11T00:35:00.000Z")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed.utcoffset(), timedelta(hours=8))

        self.assertEqual(local_date("2016-08-22T15:42:56.000Z"), "2016-08-22")
        self.assertIsNotNone(local_iso("2016-08-22T15:42:56.000Z"))
        self.assertIsNone(parse_time("不是时间"))

    def test_parse_time_chinese_prefix(self):
        parsed = parse_time("发布于 2024-01-02 03:04")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed.year, 2024)

    def test_stat_value(self):
        self.assertEqual(stat_value("1181"), 1181)
        self.assertEqual(stat_value("1.2万"), "1.2万")
        self.assertEqual(stat_value(""), 0)
        self.assertEqual(stat_value(None), 0)

    def test_normalize_stats(self):
        self.assertEqual(
            normalize_stats({"upvotes": " 3 "}),
            {
                "upvotes": "3",
                "downvotes": "0",
                "comments": "0",
                "favorites": "0",
                "likes": "0",
            },
        )


if __name__ == "__main__":
    unittest.main()
