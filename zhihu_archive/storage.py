"""原子读写。"""

from __future__ import annotations

import json
import uuid
from pathlib import Path


def read_json(path: Path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def read_text(path: Path, default=None) -> str | None:
    try:
        return Path(path).read_text(encoding="utf-8")
    except Exception:
        return default


def _temp_path(path: Path) -> Path:
    return path.with_name(f"{path.name}.{uuid.uuid4().hex[:8]}.tmp")


def write_json(path: Path, data) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    temp = _temp_path(path)
    temp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temp.replace(path)


def write_text_atomic(path: Path, text: str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    temp = _temp_path(path)
    temp.write_text(text, encoding="utf-8")
    temp.replace(path)


def write_bytes_atomic(path: Path, data: bytes) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    temp = _temp_path(path)
    temp.write_bytes(data)
    temp.replace(path)
