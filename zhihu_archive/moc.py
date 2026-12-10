"""每个作者的 `_index.md` 目录笔记。"""

from __future__ import annotations

from datetime import date

from . import index_store, items, paths, storage
from .render import frontmatter
from .text import clean_text, short_date
from .types import CATEGORY_ORDER, kind_of, label_of


def _link_text(title: str, fallback: str) -> str:
    text = clean_text(title) or fallback
    return text.replace("\\", "＼").replace("]", "］").replace("[", "［")


def _date(value) -> date | None:
    text = short_date(value)

    if not text:
        return None

    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def write_moc(author: str) -> str | None:
    index = index_store.load_index(author) or {}
    author_dir = paths.author_dir(author)

    if not (author_dir.is_dir()):
        return None

    profile = (index.get("user") or {}).get("profile_url") or (
        f"https://www.zhihu.com/people/{author}"
    )

    fields: dict = {
        "author": clean_text(author) or author,
        "profile": profile,
        "generated": _date(index.get("updated_at")),
    }

    for category in CATEGORY_ORDER:
        if kind_of(category) != "item":
            continue
        counts = index_store.index_counts(index)
        fields[label_of(category)] = counts.get(category, 0)

    lines = [frontmatter.dump(fields).rstrip("\n"), ""]
    lines.append(f"# {fields['author']} 的知乎存档")
    lines.append("")

    listed = 0

    for category in CATEGORY_ORDER:
        label = label_of(category)
        entries: list[str] = []

        if kind_of(category) == "item":
            planned = {
                str(item.get("id")): item
                for item in (((index.get(category) or {}).get("items")) or [])
            }
            saved = paths.item_map(author, category)
            missing = 0

            for item_id, directory in sorted(saved.items(), key=lambda pair: pair[1].name):
                meta = items.read_meta(directory)
                note = (meta or {}).get("note") or f"{directory.name}.md"
                target = directory / note

                if not target.is_file():
                    missing += 1
                    continue

                title = _link_text((meta or {}).get("title"), item_id)
                relative = target.relative_to(author_dir).as_posix()
                entries.append(f"- [{title}](<{relative}>)")

            missing += sum(
                1 for item_id in planned if item_id not in saved
            )

            suffix = f"，待采集 {missing}" if missing else ""
            lines.append(f"## {label}（{len(entries)}{suffix}）")
            lines.append("")
            lines.extend(entries or ["_暂无采集内容_"])
            lines.append("")
            listed += len(entries)
        else:
            target = paths.snapshot_path(author, category)

            if target.is_file():
                relative = target.relative_to(author_dir).as_posix()
                entries.append(f"- [最近一次快照](<{relative}>)")

            lines.append(f"## {label}")
            lines.append("")
            lines.extend(entries or ["_暂无采集内容_"])
            lines.append("")

    lines.append("---")
    lines.append("")
    lines.append(f"共 {listed} 篇。由 `zhihu_archive` 自动生成，请勿手动编辑。")
    lines.append("")

    target = paths.moc_path(author)
    storage.write_text_atomic(target, "\n".join(lines))
    return str(target)
