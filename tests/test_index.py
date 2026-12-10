from __future__ import annotations

import unittest

from tests.base import DataDirTestCase
from zhihu_archive import config, index_store, paths


class IndexTest(DataDirTestCase):
    def test_record_scan_creates_index(self):
        index = index_store.record_scan(
            "tester", "answers", [{"id": "1", "url": "https://a/1"}]
        )

        self.assertEqual(index["version"], config.INDEX_SCHEMA)
        self.assertEqual(index["user"]["slug"], "tester")
        self.assertEqual(len(index["answers"]["items"]), 1)
        self.assertIsNotNone(index["answers"]["scanned_at"])
        self.assertTrue(paths.index_path("tester").is_file())

    def test_rescan_merges_union_and_keeps_other_categories(self):
        index_store.record_scan("tester", "answers", [{"id": "1", "url": "https://a/1"}])
        index_store.record_scan("tester", "pins", [{"id": "p1", "url": "https://a/p1"}])

        index = index_store.record_scan(
            "tester",
            "answers",
            [{"id": "2", "url": "https://a/2"}, {"id": "1", "url": "https://a/1"}],
        )

        ids = [item["id"] for item in index["answers"]["items"]]
        self.assertEqual(sorted(ids), ["1", "2"])
        self.assertEqual(len(index["pins"]["items"]), 1)
        self.assertEqual(
            index_store.index_counts(index), {"answers": 2, "articles": 0, "pins": 1}
        )

    def test_items_are_deduped_and_validated(self):
        index = index_store.record_scan("tester", "articles", [
            {"id": "1", "url": "https://a/1"},
            {"id": "1", "url": "https://a/1"},
            {"id": "", "url": "https://a/2"},
            {"id": "3"},
            "不是对象",
        ])
        self.assertEqual([item["id"] for item in index["articles"]["items"]], ["1"])

    def test_group_items_by_type(self):
        index_store.record_scan("tester", "answers", [{"id": "1", "url": "https://a/1"}])
        index = index_store.load_index("tester")

        self.assertEqual(len(index_store.group_items(index, "answer")), 1)
        self.assertEqual(index_store.group_items(index, "article"), [])

    def test_invalid_category_rejected(self):
        with self.assertRaises(ValueError):
            index_store.record_scan("tester", "profile", [])
        with self.assertRaises(ValueError):
            index_store.record_scan("tester", "nope", [])


if __name__ == "__main__":
    unittest.main()
