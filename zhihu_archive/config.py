"""全局配置：数据目录、设置文件、常量。

数据目录可以在网页面板里改，会写进项目根目录的 `.settings.json`；
命令行 `--data-dir` 优先于设置文件，设置文件优先于默认值。
"""

from __future__ import annotations

import json
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8765

# index.json 的结构版本；与 App 版本号无关。
INDEX_SCHEMA = 9
# meta.json 的结构版本。
META_SCHEMA = 3

# 单次请求体上限（正文 HTML 可能几 MB）。
MAX_BODY_BYTES = 32 * 1024 * 1024

# 项目根目录（Scripts/）。
PROJECT_ROOT = Path(__file__).resolve().parents[1]
# 默认数据目录：Scripts 的上一级，即 Obsidian 里的“知乎”文件夹。
DEFAULT_DATA_DIR = PROJECT_ROOT.parent
# 面板里改的保存路径落在这里（不进 Git）。
SETTINGS_PATH = PROJECT_ROOT / ".settings.json"

DIST_DIR = PROJECT_ROOT / "dist"
USERSCRIPT_PATH = DIST_DIR / "ZhihuArchive.user.js"

DATA_DIR = DEFAULT_DATA_DIR


# ------------------------------------------------------------
# 设置文件
# ------------------------------------------------------------

def load_settings() -> dict:
    try:
        data = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save_settings(settings: dict) -> None:
    payload = json.dumps(settings, ensure_ascii=False, indent=2) + "\n"
    temp = SETTINGS_PATH.with_name(SETTINGS_PATH.name + ".tmp")
    temp.write_text(payload, encoding="utf-8")
    temp.replace(SETTINGS_PATH)


def resolve_data_dir(value) -> Path:
    """把用户输入变成绝对路径（不做创建）。"""
    text = str(value or "").strip().strip('"').strip("'")

    if not text:
        raise ValueError("保存路径不能为空")

    path = Path(text).expanduser()

    if not path.is_absolute():
        raise ValueError("保存路径必须是绝对路径，例如 E:\\Obsidian Vault\\Articles\\知乎")

    return path.resolve()


def set_data_dir(value) -> Path:
    """设置并校验数据目录：不存在时创建。"""
    global DATA_DIR

    target = value if isinstance(value, Path) else resolve_data_dir(value)

    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise ValueError(f"无法创建保存路径：{error}") from error

    if not target.is_dir():
        raise ValueError("保存路径不是文件夹")

    DATA_DIR = target
    return target


def update_data_dir(value) -> Path:
    """面板改路径：校验后落到设置文件。"""
    target = set_data_dir(value)
    settings = load_settings()
    settings["data_dir"] = str(target)
    save_settings(settings)
    return target


def apply_saved_settings() -> Path:
    """启动时读取设置文件（命令行已指定时不要调用）。"""
    stored = load_settings().get("data_dir")
    if not stored:
        return set_data_dir(DEFAULT_DATA_DIR)
    try:
        return set_data_dir(stored)
    except ValueError:
        return set_data_dir(DEFAULT_DATA_DIR)
