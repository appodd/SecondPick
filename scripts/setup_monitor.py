"""Prepare the collection runtime from a SecondPick source tree."""

from pathlib import Path

from shopping_agent.monitor_install import main


if __name__ == '__main__':
    raise SystemExit(main(repository=Path(__file__).resolve().parents[1]))
