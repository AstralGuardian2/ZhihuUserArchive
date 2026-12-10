"""统一日志格式：[HH:MM:SS] [模块] 文本。"""

from __future__ import annotations

from datetime import datetime


def _stamp() -> str:
    return datetime.now().strftime("%H:%M:%S")


def _emit(module: str, message: str) -> None:
    print(f"[{_stamp()}] [{module}] {message}", flush=True)


def info(module: str, message: str) -> None:
    _emit(module, message)


def warn(module: str, message: str) -> None:
    _emit(module, message)


def error(module: str, message: str) -> None:
    _emit(module, message)
