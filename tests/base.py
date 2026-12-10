from __future__ import annotations

import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path

from zhihu_archive import config, index_store


class DataDirTestCase(unittest.TestCase):
    """每个测试使用独立的保存目录。"""

    def setUp(self) -> None:
        self._old_data_dir = config.DATA_DIR
        self.tmp = Path(tempfile.mkdtemp(prefix="zhihu-archive-test-"))
        config.set_data_dir(self.tmp)

    def tearDown(self) -> None:
        config.set_data_dir(self._old_data_dir)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # 构造索引
    def write_index(self, author: str = "tester", answers=None, articles=None, pins=None) -> None:
        groups = {
            "answers": answers,
            "articles": articles,
            "pins": pins,
        }
        for category, items in groups.items():
            if items is None:
                continue
            index_store.record_scan(author, category, items)

    def answer_item(self, item_id: str = "1001") -> dict:
        return {
            "id": item_id,
            "url": f"https://www.zhihu.com/question/1/answer/{item_id}",
        }


def fake_download(url: str, resource_type: str, target_dir: Path) -> dict:
    """测试用下载器：写一个假文件，不联网。"""
    target_dir = Path(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    name = f"img-{digest}.jpg"
    (target_dir / name).write_bytes(b"fake-image-bytes")

    return {
        "url": url,
        "type": resource_type,
        "file": f"assets/images/{name}",
        "status": "ok",
        "error": None,
        "bytes": 16,
        "sha256": "0" * 64,
        "downloaded_at": "2026-01-01T00:00:00+08:00",
    }


def item_payload(**overrides) -> dict:
    data = {
        "type": "answer",
        "id": "1001",
        "url": "https://www.zhihu.com/question/1/answer/1001",
        "title": "电影青春派中黄晶晶的评价？",
        "author": "王月",
        "published_at": "2016-08-22T15:42:56.000Z",
        "stats": {"upvotes": "1181", "downvotes": "0", "comments": "72"},
        "resources": [],
        "body_html": "<p>正文 <a href=\"https://example.com\">链接</a></p>",
        "html": "<!doctype html><html><body><main><p>整页快照</p></main></body></html>",
    }
    data.update(overrides)
    return data
