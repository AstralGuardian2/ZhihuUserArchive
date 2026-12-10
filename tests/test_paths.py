from __future__ import annotations

import json
import unittest
from pathlib import Path

from tests.base import DataDirTestCase
from zhihu_archive import paths


class PathsTest(DataDirTestCase):
    def make_dir(self, category: str, name: str, item_id: str) -> Path:
        directory = paths.category_dir("tester", category) / name
        directory.mkdir(parents=True)
        (directory / "meta.json").write_text(
            json.dumps({"id": item_id, "schema": 3}), encoding="utf-8"
        )
        paths.forget("tester", category)
        return directory

    def test_answer_dir_uses_question_title(self):
        target, existing = paths.plan_item_dir("tester", "answers", "1001", "电影青春派中黄晶晶的评价？")
        self.assertIsNone(existing)
        self.assertEqual(target.parent.name, "answers")
        self.assertEqual(target.name, "电影青春派中黄晶晶的评价？")
        self.assertEqual(paths.note_name(target.name), "电影青春派中黄晶晶的评价？.md")

    def test_pin_dir_uses_id(self):
        target, _ = paths.plan_item_dir("tester", "pins", "123456", "一些没有标题的文字")
        self.assertEqual(target.parent.name, "pins")
        self.assertEqual(target.name, "123456")

    def test_empty_title_falls_back_to_id(self):
        target, _ = paths.plan_item_dir("tester", "articles", "9988", None)
        self.assertEqual(target.name, "9988")

    def test_duplicate_title_gets_suffix(self):
        first, _ = paths.plan_item_dir("tester", "articles", "1", "同名文章")
        self.make_dir("articles", first.name, "1")

        second, _ = paths.plan_item_dir("tester", "articles", "2", "同名文章")
        self.assertEqual(second.name, "同名文章 (2)")
        self.assertNotEqual(first, second)

    def test_same_id_keeps_existing_dir(self):
        directory = self.make_dir("answers", "旧标题", "1001")
        target, existing = paths.plan_item_dir("tester", "answers", "1001", "旧标题")
        self.assertEqual(target, directory)
        self.assertEqual(existing, directory)

    def test_title_change_returns_new_dir(self):
        old = self.make_dir("answers", "旧标题", "1001")
        target, existing = paths.plan_item_dir("tester", "answers", "1001", "新标题")
        self.assertEqual(existing, old)
        self.assertEqual(target.name, "新标题")
        self.assertNotEqual(target, old)

    def test_snapshot_path(self):
        self.assertEqual(
            paths.snapshot_path("tester", "profile")
            .relative_to(paths.author_dir("tester"))
            .as_posix(),
            "profile/profile.html",
        )
        self.assertEqual(
            paths.snapshot_path("tester", "lineComments").name,
            "lineComments.html",
        )

    def test_state_files_are_hidden(self):
        self.assertIn(".archive", paths.index_path("tester").as_posix())
        self.assertEqual(paths.moc_path("tester").name, "_index.md")

    def test_item_map_reads_meta(self):
        self.make_dir("answers", "标题", "1001")
        self.assertEqual(paths.find_item_dir("tester", "answers", "1001").name, "标题")
        self.assertIsNone(paths.find_item_dir("tester", "answers", "404"))


if __name__ == "__main__":
    unittest.main()
