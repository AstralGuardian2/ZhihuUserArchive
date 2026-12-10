from __future__ import annotations

import unittest

from tests.base import DataDirTestCase, fake_download, item_payload
from zhihu_archive import items, moc, paths


class MocTest(DataDirTestCase):
    def test_moc_lists_every_category(self):
        self.write_index(answers=[self.answer_item("1001")])
        items.save_item("tester", item_payload(), download=fake_download)
        items.save_snapshot(
            "tester", "profile", "https://www.zhihu.com/people/tester", "<html>主页</html>"
        )

        target = moc.write_moc("tester")
        self.assertIsNotNone(target)

        text = paths.moc_path("tester").read_text(encoding="utf-8")

        self.assertIn("# tester 的知乎存档", text)
        self.assertIn("## 回答（1）", text)
        self.assertIn("电影青春派中黄晶晶的评价？", text)
        self.assertIn("](<answers/", text)
        self.assertIn("## 划线", text)
        self.assertIn("## 主页", text)
        self.assertIn("profile/profile.html", text)

    def test_moc_counts_missing(self):
        self.write_index(articles=[self.answer_item("2001")])
        moc.write_moc("tester")

        text = paths.moc_path("tester").read_text(encoding="utf-8")
        self.assertIn("待采集 1", text)


if __name__ == "__main__":
    unittest.main()
