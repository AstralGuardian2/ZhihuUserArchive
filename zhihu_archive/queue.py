"""采集会话：扫描列表 → 逐条采集 → 整页快照。

一个会话就是一条任务队列，用户脚本每次向服务端要“下一个任务”，
执行完再回来取下一个。这样跨页面跳转只依赖服务端游标，不依赖脚本内存。

任务形状：

    {"kind": "scan", "category": "answers", "label": "回答", "url": "..."}
    {"kind": "item", "type": "answer", "category": "answers", "id": "...", "url": "..."}
    {"kind": "snapshot", "category": "profile", "label": "主页", "url": "..."}
"""

from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass, field

from . import items
from .text import now
from .types import CATEGORIES, kind_of, label_of, normalize_categories, type_of

ZHIHU = "https://www.zhihu.com"
SNAPSHOT_SECTIONS = {"lineComments": "lineComments", "profile": None}


def task_key(task: dict) -> str:
    return f"{task.get('kind')}:{task.get('category', '')}:{task.get('id', '')}"


def profile_url(author: str) -> str:
    return f"{ZHIHU}/people/{author}"


def list_url(author: str, category: str) -> str:
    section = CATEGORIES[category]["section"]
    return f"{ZHIHU}/people/{author}/{section}"


def snapshot_url(author: str, category: str) -> str:
    section = SNAPSHOT_SECTIONS.get(category)
    return f"{ZHIHU}/people/{author}/{section}" if section else profile_url(author)


@dataclass
class Session:
    author: str
    action: str
    categories: list[str]
    overwrite: bool = True
    tasks: list[dict] = field(default_factory=list)
    cursor: int = 0
    completed: int = 0
    stopped: bool = False
    stage: str = "scan"
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    started_at: str = ""
    failures: list[dict] = field(default_factory=list)
    scanned: list[str] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def __post_init__(self) -> None:
        if self.action == "save":
            # 存档只用已有扫描结果，不再重新扫列表。
            self._build_collect()
        else:
            self.tasks = self._scan_tasks()

    # --------------------------------------------------------
    # 队列构建
    # --------------------------------------------------------

    def _scan_tasks(self) -> list[dict]:
        tasks = []

        for category in self.categories:
            if kind_of(category) != "item":
                continue
            tasks.append({
                "kind": "scan",
                "category": category,
                "label": label_of(category),
                "url": list_url(self.author, category),
            })

        return tasks

    def _build_collect(self) -> None:
        from . import index_store

        index = index_store.load_index(self.author) or {}
        tasks: list[dict] = []

        for category in self.categories:
            if kind_of(category) != "item":
                continue
            for item in ((index.get(category) or {}).get("items")) or []:
                item_id = str((item or {}).get("id") or "").strip()
                url = str((item or {}).get("url") or "").strip()
                if not item_id or not url:
                    continue
                tasks.append({
                    "kind": "item",
                    "type": type_of(category),
                    "category": category,
                    "id": item_id,
                    "url": url,
                })

        for category in self.categories:
            if kind_of(category) != "snapshot":
                continue
            tasks.append({
                "kind": "snapshot",
                "category": category,
                "label": label_of(category),
                "url": snapshot_url(self.author, category),
            })

        self.tasks = tasks
        self.cursor = 0
        self.stage = "collect"

    # --------------------------------------------------------
    # 查询
    # --------------------------------------------------------

    @property
    def total(self) -> int:
        return len(self.tasks)

    def current(self) -> dict | None:
        if 0 <= self.cursor < len(self.tasks):
            return self.tasks[self.cursor]
        return None

    def progress(self) -> dict:
        current = self.current()

        return {
            "session_id": self.id,
            "author": self.author,
            "action": self.action,
            "overwrite": self.overwrite,
            "stage": self.stage,
            "categories": list(self.categories),
            "total": self.total,
            "completed": self.completed,
            "failed": len(self.failures),
            "remaining": max(0, self.total - self.cursor),
            "scanned": list(self.scanned),
            "current": (
                {
                    "kind": current.get("kind"),
                    "label": current.get("label"),
                    "type": current.get("type"),
                    "id": current.get("id"),
                }
                if current
                else None
            ),
            "started_at": self.started_at,
        }

    # --------------------------------------------------------
    # 推进
    # --------------------------------------------------------

    def next_task(self) -> dict | None:
        with self.lock:
            if self.stopped:
                return None

            if self.action == "scan":
                if self.cursor < len(self.tasks):
                    return self.tasks[self.cursor]
                return None

            while self.cursor < len(self.tasks):
                task = self.tasks[self.cursor]

                # 不覆盖时直接跳过已存档条目，但仍然计入完成数。
                if (
                    task["kind"] == "item"
                    and not self.overwrite
                    and items.is_saved(self.author, task.get("type", ""), task["id"])
                ):
                    self.cursor += 1
                    self.completed += 1
                    continue

                return task

            return None

    def complete(self, key: str) -> bool:
        with self.lock:
            task = self.current()

            if not task or task_key(task) != key:
                return False

            self.cursor += 1
            self.completed += 1

            if task["kind"] == "scan" and task["category"] not in self.scanned:
                self.scanned.append(task["category"])

            return True

    def fail(self, key: str, reason: str, detail: str = "") -> bool:
        with self.lock:
            task = self.current()

            if not task or task_key(task) != key:
                return False

            self.failures.append({
                "kind": task.get("kind"),
                "category": task.get("category"),
                "type": task.get("type"),
                "id": task.get("id"),
                "reason": reason,
                "detail": detail,
            })
            self.cursor += 1
            return True

    def stop(self) -> None:
        with self.lock:
            self.stopped = True


def create_session(
    author: str,
    action: str,
    categories,
    overwrite: bool = True,
) -> Session:
    if action not in {"scan", "save"}:
        raise ValueError(f"未知操作：{action}")

    selected = normalize_categories(categories)

    if not selected:
        raise ValueError("请至少选择一个分类")

    if action == "scan" and not any(kind_of(key) == "item" for key in selected):
        raise ValueError("扫描只适用于回答 / 文章 / 想法")

    session = Session(
        author=author,
        action=action,
        categories=selected,
        overwrite=bool(overwrite),
    )
    session.started_at = now()
    return session
