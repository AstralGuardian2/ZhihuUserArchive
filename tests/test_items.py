from __future__ import annotations

import json
import unittest
from pathlib import Path

from tests.base import DataDirTestCase, fake_download, item_payload
from zhihu_archive import items, paths


def body_with_image(url: str, extra: str = "") -> str:
    return (
        '<p>正文</p>'
        f'<figure><noscript><img src="{url}"></noscript>'
        f'<div><img src="data:image/svg+xml;utf8,<svg></svg>" data-original="{url}"></div>'
        "</figure>"
        f"{extra}"
    )


class SaveItemTest(DataDirTestCase):
    def test_writes_note_meta_and_images(self):
        payload = item_payload(
            body_html=body_with_image("https://img.example/a.jpg"),
            resources=[{"url": "https://img.example/a.jpg", "type": "image"}],
        )

        result = items.save_item("tester", payload, download=fake_download)
        directory = paths.category_dir("tester", "answers") / "电影青春派中黄晶晶的评价？"

        self.assertTrue((directory / result["note"]).is_file())
        self.assertTrue((directory / "meta.json").is_file())
        self.assertTrue((directory / "raw.html").is_file())
        self.assertFalse((directory / "body.html").exists())
        self.assertFalse((directory / "content.html").exists())

        meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["schema"], 3)
        self.assertEqual(meta["id"], "1001")
        self.assertEqual(meta["category"], "answers")
        self.assertEqual(meta["raw"], "raw.html")
        self.assertEqual(meta["images"][0]["status"], "ok")

        note = (directory / result["note"]).read_text(encoding="utf-8")
        self.assertIn("![", note)
        self.assertIn("assets/images/img-", note)
        self.assertNotIn("data:image/svg", note)
        self.assertNotIn("<noscript", note)

        image = directory / meta["images"][0]["file"]
        self.assertTrue(image.is_file())
        self.assertEqual(result["images"], {"total": 1, "ok": 1})

    def test_five_screenshot_figures_all_saved(self):
        """一篇回答连排 5 张截图：5 张都必须留下（旧版会误删到只剩 2 张空占位）。"""
        urls = [f"https://img.example/{index}.jpg" for index in range(1, 6)]

        figures = "".join(
            f'<figure><noscript><img src="{url}"></noscript>'
            f'<div><img src="data:image/svg+xml;utf8,<svg width=\'10\' height=\'10\'></svg>" '
            f'data-original="{url}"></div></figure>'
            for url in urls
        )

        result = items.save_item(
            "tester",
            item_payload(
                body_html=f"<h2>开头</h2>{figures}<p>结尾</p>",
                resources=[{"url": url, "type": "image"} for url in urls],
            ),
            download=fake_download,
        )

        note = (Path(result["path"]) / result["note"]).read_text(encoding="utf-8")
        images = list((Path(result["path"]) / "assets" / "images").glob("*"))

        self.assertEqual(note.count("!["), 5)
        self.assertEqual(len(images), 5)
        self.assertEqual(result["images"], {"total": 5, "ok": 5})

    def test_raw_html_images_are_localized(self):
        url = "https://img.example/a.jpg"

        result = items.save_item(
            "tester",
            item_payload(
                body_html=body_with_image(url),
                resources=[{"url": url, "type": "image"}],
                html=(
                    '<html><head><title>快照</title></head><body><p>快照</p>'
                    f'<img class="origin_image lazy" width="1179" '
                    f'src="data:image/svg+xml;utf8,<svg></svg>" data-original="{url}">'
                    "</body></html>"
                ),
            ),
            download=fake_download,
        )

        raw = (Path(result["path"]) / "raw.html").read_text(encoding="utf-8")

        # 图片换成本地文件，保留排版属性，并补上自适应样式
        self.assertIn("assets/images/img-", raw)
        self.assertNotIn(url, raw)
        self.assertIn('class="origin_image"', raw)
        self.assertNotIn("lazy", raw)
        self.assertIn('width="1179"', raw)
        self.assertIn("zhihu-archive-raw-style", raw)
        # 头像、表情、徽章、送礼物用户头像也要有尺寸约束
        self.assertIn("img.Avatar", raw)
        self.assertIn("AppHeader-profileAvatar", raw)
        self.assertIn("img.sticker", raw)
        self.assertIn("88ceefae", raw)
        self.assertIn(".Reward-User-avatar img", raw)
        self.assertIn("img.em", raw)

    def test_frontmatter_and_body(self):
        result = items.save_item("tester", item_payload(), download=fake_download)
        note = (Path(result["path"]) / result["note"]).read_text(encoding="utf-8")

        self.assertTrue(note.startswith("---\n"))
        self.assertIn('title: "电影青春派中黄晶晶的评价？"', note)
        self.assertIn("published: 2016-08-22", note)
        self.assertIn("upvotes: 1181", note)
        self.assertIn('tags: ["知乎", "回答"]', note)
        self.assertIn("[链接](https://example.com)", note)

    def test_overwrite_refused(self):
        items.save_item("tester", item_payload(), download=fake_download)
        self.assertTrue(items.is_saved("tester", "answer", "1001"))

        with self.assertRaises(items.ItemExists):
            items.save_item(
                "tester", item_payload(), overwrite=False, download=fake_download
            )

        # 允许覆盖时正常写入
        items.save_item("tester", item_payload(), overwrite=True, download=fake_download)

    def test_title_change_moves_directory(self):
        items.save_item(
            "tester", item_payload(title="旧标题"), download=fake_download
        )
        old = paths.find_item_dir("tester", "answers", "1001")
        self.assertEqual(old.name, "旧标题")

        result = items.save_item(
            "tester", item_payload(title="新标题"), download=fake_download
        )

        new = paths.find_item_dir("tester", "answers", "1001")
        self.assertEqual(new.name, "新标题")
        self.assertFalse((paths.category_dir("tester", "answers") / "旧标题").exists())
        self.assertTrue((new / result["note"]).is_file())
        self.assertEqual([p.name for p in new.glob("*.md")], [result["note"]])

    def test_pin_uses_id_directory(self):
        payload = item_payload(
            type="pin",
            id="2077824694850535766",
            url="https://www.zhihu.com/pin/2077824694850535766",
            title="想法的第一句话",
            body_html="<p>想法正文</p>",
        )
        result = items.save_item("tester", payload, download=fake_download)
        self.assertEqual(Path(result["path"]).parts[-2:], ("pins", "2077824694850535766"))

    def test_missing_body_rejected(self):
        with self.assertRaises(ValueError):
            items.save_item("tester", item_payload(body_html=""), download=fake_download)

    def test_missing_snapshot_rejected(self):
        with self.assertRaises(ValueError):
            items.save_item("tester", item_payload(html=""), download=fake_download)

    def test_plan_counts_saved(self):
        self.write_index(answers=[self.answer_item("1001"), self.answer_item("1002")])
        items.save_item("tester", item_payload(), download=fake_download)

        plan = items.plan("tester", ["answers", "profile"])

        self.assertEqual(plan["items"]["answers"], {"total": 2, "saved": 1})
        self.assertEqual(plan["items"]["profile"], {"total": 1, "saved": 0})
        self.assertEqual(plan["total"], 3)
        self.assertEqual(plan["existing"], 1)


class SnapshotTest(DataDirTestCase):
    def test_profile_snapshot(self):
        result = items.save_snapshot(
            "tester", "profile", "https://www.zhihu.com/people/tester", "<html>主页</html>"
        )
        target = paths.snapshot_path("tester", "profile")

        self.assertTrue(target.is_file())
        self.assertIn("主页", target.read_text(encoding="utf-8"))
        self.assertEqual(result["note"], "profile.html")
        self.assertTrue((target.parent / "meta.json").is_file())

    def test_invalid_category(self):
        with self.assertRaises(ValueError):
            items.save_snapshot("tester", "answers", "https://x", "<html></html>")


if __name__ == "__main__":
    unittest.main()
