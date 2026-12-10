"""命令行入口。

    python -m zhihu_archive                启动本地服务（保存路径来自设置文件）
    python -m zhihu_archive --data-dir D:\\zhihu
"""

from __future__ import annotations

import argparse

from . import VERSION, config, log, server


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="zhihu-archive",
        description="知乎存档：把知乎内容保存为本地 Markdown。",
    )

    parser.add_argument("--host", default=config.HOST, help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=config.PORT, help="监听端口（默认 8765）")
    parser.add_argument(
        "--data-dir",
        default=None,
        help="保存路径（默认读设置文件，读不到则用项目上一级）",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {VERSION}")

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.data_dir:
        try:
            config.set_data_dir(args.data_dir)
        except ValueError as error:
            log.error("CONFIG", str(error))
            return 1
    else:
        config.apply_saved_settings()

    try:
        server.serve(args.host, args.port)
    except OSError as error:
        log.error("SERVER", f"启动失败：{error}")
        print("端口可能已被占用，可用 --port 指定其它端口。")
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
