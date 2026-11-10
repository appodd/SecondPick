from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

import json

from shopping_agent.web.app import create_app


LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run the local research workbench.")
    parser.add_argument('action', nargs='?', choices=('run', 'start', 'status', 'stop'), default='run',
                        help='run in foreground, or manage a detached current-user workbench')
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--config", type=Path, default=None,
                        help="Explicit configuration; otherwise use config/monitor.local.toml when present, then config/default.toml")
    parser.add_argument("--settings", type=Path, default=Path("data/settings.json"))
    return parser


def main(argv: Sequence[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.host not in LOOPBACK_HOSTS:
        parser.error("--host must be a loopback host: 127.0.0.1, localhost, or ::1")
    config_path = args.config
    if config_path is None:
        local = Path('config/monitor.local.toml')
        config_path = local if local.is_file() else Path('config/default.toml')
    elif not config_path.is_file():
        parser.error("--config file does not exist")
    if not 1 <= args.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    args.config = config_path.resolve()
    args.settings = args.settings.resolve()
    from shopping_agent import workbench_host
    if args.action == 'run':
        raise SystemExit(workbench_host.serve(args))
    try:
        result = getattr(workbench_host, args.action)(args)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f'{type(exc).__name__}: {exc}\n')
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
