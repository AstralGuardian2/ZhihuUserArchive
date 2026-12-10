from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

from tests.base import DataDirTestCase
from zhihu_archive import config, paths, server


def payload(**overrides):
    data = {
        "type": "answer",
        "id": "1001",
        "url": "https://www.zhihu.com/question/1/answer/1001",
        "title": "测试回答",
        "author": "王月",
        "published_at": "2016-08-22T15:42:56.000Z",
        "stats": {"upvotes": "1181"},
        "resources": [],
        "body_html": "<p>正文</p>",
        "html": "<!doctype html><html><body><main><p>快照</p></main></body></html>",
    }
    data.update(overrides)
    return data


class ServerTest(DataDirTestCase):
    def setUp(self):
        super().setUp()
        server.STATE["session"] = None

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.httpd.daemon_threads = True
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.STATE["session"] = None
        super().tearDown()

    def call(self, method: str, path: str, data=None, expect: int = 200):
        request = urllib.request.Request(self.base + path, method=method)

        if data is not None:
            request.data = json.dumps(data).encode("utf-8")
            request.add_header("Content-Type", "application/json")

        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                status = response.status
                body = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            status = error.code
            body = json.loads(error.read().decode("utf-8"))
            error.close()

        self.assertEqual(status, expect, body)
        return body

    # ---------------- 基础 ----------------

    def test_health(self):
        body = self.call("GET", "/api/health")
        self.assertTrue(body["ok"])
        self.assertEqual(body["app_version"], "2.0.1")
        self.assertEqual(body["data_dir"], str(self.tmp))

    def test_settings(self):
        with mock.patch.object(config, "SETTINGS_PATH", self.tmp / "settings.json"):
            target = self.tmp / "另一个目录"
            saved = self.call("POST", "/api/settings", {"data_dir": str(target)})
            self.assertEqual(saved["data_dir"], str(target.resolve()))
            self.assertTrue(target.is_dir())

            current = self.call("GET", "/api/settings")
            self.assertEqual(current["data_dir"], str(target.resolve()))

    def test_settings_rejects_relative_path(self):
        body = self.call("POST", "/api/settings", {"data_dir": "相对路径"}, expect=400)
        self.assertEqual(body["error"], "invalid_data_dir")

    def test_settings_refused_while_running(self):
        self.call("POST", "/api/session/start", {
            "author": "tester", "action": "scan", "categories": ["answers"],
        })

        body = self.call(
            "POST", "/api/settings", {"data_dir": str(self.tmp / "x")}, expect=409
        )
        self.assertEqual(body["error"], "busy")

    # ---------------- 扫描 ----------------

    def test_scan_then_finish_writes_index_and_moc(self):
        started = self.call("POST", "/api/session/start", {
            "author": "https://www.zhihu.com/people/tester",
            "action": "scan",
            "categories": ["answers"],
        })
        self.assertEqual(started["author"], "tester")
        task = started["task"]
        self.assertEqual(task["kind"], "scan")

        result = self.call("POST", "/api/scan", {
            "session_id": started["session_id"],
            "category": "answers",
            "items": [{"id": "1001", "url": "https://a/1001"}],
        })
        self.assertEqual(result["counts"]["answers"], 1)

        next_task = self.call("GET", "/api/task/next")
        self.assertIsNone(next_task["task"])
        self.assertEqual(next_task["reason"], "finished")

        self.assertTrue(paths.index_path("tester").is_file())
        self.assertTrue(paths.moc_path("tester").is_file())

    # ---------------- 存档 ----------------

    def test_save_flow_uses_scan_results(self):
        self.write_index(answers=[self.answer_item("1001")])

        started = self.call("POST", "/api/session/start", {
            "author": "tester",
            "action": "save",
            "categories": ["answers", "profile"],
            "overwrite": True,
        })
        session_id = started["session_id"]

        task = self.call("GET", "/api/task/next")["task"]
        self.assertEqual(task["kind"], "item")
        self.assertEqual(task["id"], "1001")

        saved = self.call("POST", "/api/item", {
            **payload(), "session_id": session_id,
        })
        self.assertTrue(saved["ok"])
        self.assertEqual(saved["progress"]["completed"], 1)
        self.assertTrue(
            (paths.category_dir("tester", "answers") / "测试回答" / "测试回答.md").is_file()
        )
        self.assertTrue(
            (paths.category_dir("tester", "answers") / "测试回答" / "raw.html").is_file()
        )

        snapshot_task = self.call("GET", "/api/task/next")["task"]
        self.assertEqual(snapshot_task["kind"], "snapshot")
        self.assertEqual(snapshot_task["category"], "profile")

        self.call("POST", "/api/snapshot", {
            "session_id": session_id,
            "category": "profile",
            "url": "https://www.zhihu.com/people/tester",
            "html": "<html>主页</html>",
        })

        final = self.call("GET", "/api/task/next")
        self.assertIsNone(final["task"])
        self.assertTrue(paths.snapshot_path("tester", "profile").is_file())

    def test_save_requires_scan_first(self):
        body = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "save", "categories": ["answers", "profile"],
        }, expect=409)

        self.assertEqual(body["error"], "not_scanned")
        self.assertIn("回答", body["message"])

    def test_stats(self):
        self.write_index(answers=[self.answer_item("1001")])
        stats = self.call("GET", "/api/stats?author=tester")

        answers = stats["categories"]["answers"]
        self.assertTrue(answers["scanned"])
        self.assertEqual(answers["total"], 1)
        self.assertEqual(answers["saved"], 0)

        self.assertFalse(stats["categories"]["articles"]["scanned"])
        self.assertEqual(stats["categories"]["profile"]["saved"], 0)

    def test_scan_empty_category_is_recorded(self):
        """没有内容的分类（比如一篇文章都没有）也要记下“已扫描”。"""
        started = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "scan", "categories": ["articles"],
        })

        self.call("POST", "/api/scan", {
            "session_id": started["session_id"],
            "category": "articles",
            "items": [],
        })

        stats = self.call("GET", "/api/stats?author=tester")
        self.assertTrue(stats["categories"]["articles"]["scanned"])
        self.assertEqual(stats["categories"]["articles"]["total"], 0)

        # 扫描过之后可以正常发起存档（没有条目，直接结束）
        saved = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "save", "categories": ["articles"],
        })
        self.assertIsNone(saved["task"])

    def test_skip_records_failure(self):
        self.write_index(answers=[self.answer_item("1001")])

        started = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "save", "categories": ["answers"],
        })
        self.call("GET", "/api/task/next")

        body = self.call("POST", "/api/task/skip", {
            "session_id": started["session_id"],
            "kind": "item",
            "type": "answer",
            "id": "1001",
            "reason": "deleted",
        })
        self.assertEqual(body["progress"]["failed"], 1)

        failures = json.loads(paths.failures_path("tester").read_text(encoding="utf-8"))
        self.assertEqual(failures["entries"][0]["reason"], "deleted")

    # ---------------- 单条（保存当前页） ----------------

    def test_standalone_save_and_overwrite(self):
        first = self.call("POST", "/api/item", {**payload(), "slug": "tester"})
        self.assertTrue(first["ok"])
        self.assertIsNone(first["progress"])

        exists = self.call(
            "GET", f"/api/item/exists?author=tester&type=answer&id=1001"
        )
        self.assertTrue(exists["exists"])

        conflict = self.call(
            "POST", "/api/item", {**payload(), "slug": "tester"}, expect=409
        )
        self.assertEqual(conflict["error"], "exists")

        overwritten = self.call("POST", "/api/item", {
            **payload(title="新标题"), "slug": "tester", "overwrite": True,
        })
        self.assertTrue(overwritten["ok"])

    def test_plan(self):
        self.write_index(answers=[self.answer_item("1001")])
        plan = self.call("GET", "/api/plan?author=tester&categories=answers,profile")

        self.assertEqual(plan["items"]["answers"]["total"], 1)
        self.assertEqual(plan["existing"], 0)
        self.assertTrue(plan["indexed"])

    def test_stop(self):
        started = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "scan", "categories": ["answers"],
        })
        body = self.call("POST", "/api/stop", {"session_id": started["session_id"]})
        self.assertTrue(body["stopped"])
        self.assertIsNone(self.call("GET", "/api/task/next")["task"])

    # ---------------- 错误 ----------------

    def test_errors(self):
        self.call("GET", "/api/nope", expect=404)
        self.call("POST", "/api/session/start", {"author": "", "categories": ["answers"]}, expect=400)
        self.call("POST", "/api/session/start", {
            "author": "tester", "action": "scan", "categories": ["profile"],
        }, expect=400)
        self.call("POST", "/api/item", payload(), expect=400)
        self.call("POST", "/api/scan", {
            "category": "answers", "items": [],
        }, expect=409)

    def test_session_mismatch(self):
        started = self.call("POST", "/api/session/start", {
            "author": "tester", "action": "scan", "categories": ["answers"],
        })
        body = self.call("POST", "/api/scan", {
            "session_id": "wrong",
            "category": "answers",
            "items": [],
        }, expect=409)
        self.assertEqual(body["error"], "session_mismatch")
        self.assertTrue(started["session_id"])


if __name__ == "__main__":
    unittest.main()
