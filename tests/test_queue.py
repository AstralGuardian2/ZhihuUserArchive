from __future__ import annotations

import unittest

from tests.base import DataDirTestCase
from zhihu_archive import items, paths, queue


class QueueTest(DataDirTestCase):
    def test_scan_session_builds_list_tasks(self):
        session = queue.create_session("tester", "scan", ["answers", "pins"])
        first = session.next_task()

        self.assertEqual(first["kind"], "scan")
        self.assertEqual(first["category"], "answers")
        self.assertEqual(
            first["url"], "https://www.zhihu.com/people/tester/answers"
        )

        session.complete(queue.task_key(first))
        second = session.next_task()
        self.assertEqual(second["category"], "pins")

        session.complete(queue.task_key(second))
        self.assertIsNone(session.next_task())

    def test_scan_session_rejects_snapshot_only(self):
        with self.assertRaises(ValueError):
            queue.create_session("tester", "scan", ["profile"])

    def test_save_session_builds_from_scan_results(self):
        self.write_index(answers=[self.answer_item("1001")])
        session = queue.create_session(
            "tester", "save", ["answers", "profile"], overwrite=True
        )

        item = session.next_task()
        self.assertEqual(item["kind"], "item")
        self.assertEqual(item["type"], "answer")
        self.assertEqual(item["id"], "1001")

        session.complete(queue.task_key(item))
        snapshot = session.next_task()
        self.assertEqual(snapshot["kind"], "snapshot")
        self.assertEqual(snapshot["category"], "profile")

        session.complete(queue.task_key(snapshot))
        self.assertIsNone(session.next_task())
        self.assertEqual(session.completed, 2)

    def test_save_session_skips_saved_items_when_not_overwriting(self):
        self.write_index(answers=[self.answer_item("1001")])

        from tests.base import fake_download, item_payload

        items.save_item("tester", item_payload(), download=fake_download)

        session = queue.create_session(
            "tester", "save", ["answers"], overwrite=False
        )

        # 唯一一条已存档，队列直接走空
        self.assertIsNone(session.next_task())
        self.assertEqual(session.completed, 1)

    def test_save_without_content_categories_goes_straight_to_snapshots(self):
        session = queue.create_session("tester", "save", ["lineComments", "profile"])
        task = session.next_task()

        self.assertEqual(task["kind"], "snapshot")
        self.assertEqual(task["category"], "lineComments")

    def test_progress_and_stop(self):
        session = queue.create_session("tester", "scan", ["answers"])
        progress = session.progress()

        self.assertEqual(progress["action"], "scan")
        self.assertEqual(progress["total"], 1)
        self.assertEqual(progress["remaining"], 1)

        session.stop()
        self.assertIsNone(session.next_task())

    def test_unknown_action(self):
        with self.assertRaises(ValueError):
            queue.create_session("tester", "delete", ["answers"])


class TaskKeyTest(DataDirTestCase):
    def test_keys_are_stable(self):
        task = {"kind": "item", "category": "answers", "id": "1"}
        self.assertEqual(queue.task_key(task), "item:answers:1")
        self.assertEqual(
            queue.task_key({"kind": "scan", "category": "pins"}), "scan:pins:"
        )


if __name__ == "__main__":
    unittest.main()
