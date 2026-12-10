from __future__ import annotations

import re
import unittest
from pathlib import Path

from zhihu_archive import VERSION

HEADER = Path(__file__).resolve().parents[1] / "userscript" / "header.txt"


class VersionSyncTest(unittest.TestCase):
    def test_header_matches_package_version(self):
        self.assertTrue(HEADER.is_file(), "缺少 userscript/header.txt")
        match = re.search(r"@version\s+(\S+)", HEADER.read_text(encoding="utf-8"))
        self.assertIsNotNone(match)
        self.assertEqual(match.group(1), VERSION)


if __name__ == "__main__":
    unittest.main()
