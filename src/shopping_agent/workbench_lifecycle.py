"""Bounded, credential-free diagnostics for the workbench process lifecycle."""
from __future__ import annotations

import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import sqlite3
import sys
import threading
import traceback
from datetime import datetime, timezone

from shopping_agent.monitor_logs import scrub, ConsoleLog

_active = None
FIELDS = {'pid', 'parent_pid', 'run_id', 'server_pid', 'exit_code', 'error_type', 'frames',
          'host', 'port', 'cwd', 'repository', 'revision', 'config', 'settings', 'database',
          'python', 'python_version', 'engine_root', 'engine_python', 'scheduler_alive',
          'next_run_at', 'monitor_id', 'task_id', 'rounds', 'state', 'reason', 'signal',
          'returncode', 'main_alive', 'stop_requested', 'managed', 'child_pid',
          'source_sha256', 'prefix', 'platform', 'round_id', 'error_code',
          'request_seq', 'phase', 'request_type', 'resource_type', 'method',
          'origin', 'path', 'allowed', 'http_status', 'hostname', 'extension',
          'resource_fingerprint', 'has_url_credentials', 'has_query', 'has_fragment',
          'dom_content_loaded', 'direct_script_count', 'direct_stylesheet_count',
          'html_positive_marker', 'html_expired_marker', 'html_challenge_marker',
          'direct_html_reference', 'dependency_source', 'positive_marker',
          'expired_marker', 'challenge_marker', 'static_request_count',
          'static_blocked_count', 'static_response_count', 'app_initialization',
          'hostname_fingerprint', 'path_template'}


def now():
    return datetime.now(timezone.utc).isoformat()


def exception_fields(exc):
    # Exception text and source lines may contain credentials. Keep locations.
    return {'error_type': type(exc).__name__, 'frames': [
        {'file': Path(f.filename).name, 'line': f.lineno, 'function': f.name}
        for f in traceback.extract_tb(exc.__traceback__)[-20:]]}


class QuietRotatingHandler(RotatingFileHandler):
    def handleError(self, record):
        # Never send a failed file write back through redirected stderr.
        self.failed = True


class Journal:
    def __init__(self, path, *, max_bytes=2 * 1024 * 1024, backups=3):
        if path.is_symlink() or any(path.with_name(path.name + '.' + str(i)).is_symlink() for i in range(1, backups + 1)):
            raise RuntimeError('Refusing symlinked diagnostic logs')
        path.parent.mkdir(parents=True, exist_ok=True)
        self.handler = QuietRotatingHandler(path, maxBytes=max_bytes, backupCount=backups, encoding='utf-8')
        self.handler.setFormatter(logging.Formatter('%(message)s'))

    def write(self, event, **values):
        payload = dict(at=now(), event=event, **{k: v for k, v in values.items() if k in FIELDS})
        text = json.dumps(payload, ensure_ascii=True, default=str)
        self.handler.handle(logging.LogRecord('workbench', logging.INFO, '', 0, text, (), None))

    def close(self):
        self.handler.close()


class ConsoleJournal(ConsoleLog):
    """Reuse the bounded incremental pipe decoder; rotate instead of truncating."""
    def __init__(self, path, *, max_bytes=2 * 1024 * 1024, backups=3):
        self.journal = Journal(path, max_bytes=max_bytes, backups=backups)

    def write(self, line):
        line = scrub(line) if len(line) <= 8192 else '[oversized output omitted]'
        if re.search(r'(?i)\b(cookies?|tokens?|authorization|password|api[_-]?key|bearer)\b', line):
            line = '[credential-related output omitted]'
        line = re.sub(r'\?[^\s\"<>]+', '?[REDACTED]', line)
        # Console text is explicitly separate from structured lifecycle fields.
        payload = json.dumps(dict(at=now(), text=line), ensure_ascii=True)
        self.journal.handler.handle(logging.LogRecord('console', logging.INFO, '', 0, payload, (), None))
        return line

    def close(self):
        self.journal.close()


class LineStream:
    def __init__(self, journal, original=None):
        self.journal, self.original, self.pending = journal, original, ''
        self.lock = threading.RLock()
        self.encoding = 'utf-8'

    def write(self, text):
        with self.lock:
            for part in str(text).replace('\r', '\n').splitlines(keepends=True):
                self.pending += part
                if '\n' in part or len(self.pending) > 8192:
                    self._flush_line()
        return len(text)

    def _flush_line(self):
        if self.pending:
            line = self.journal.write(self.pending.rstrip('\n'))
            if self.original:
                self.original.write(line + ('\n' if self.pending.endswith('\n') else ''))
                self.original.flush()
            self.pending = ''

    def flush(self):
        with self.lock:
            self._flush_line()

    def isatty(self):
        return False


def emit(event, **values):
    if _active:
        try:
            _active.write(event, pid=os.getpid(), **values)
        except Exception:
            pass  # Diagnostics must not change collection or settlement outcomes.


class Lifecycle:
    def __init__(self, directory, *, foreground=False):
        self.directory = directory
        self.events = Journal(directory / 'service.jsonl')
        self.console = ConsoleJournal(directory / 'console.jsonl')
        self.closed = threading.Event()
        self.thread = None
        self.foreground = foreground

    def __enter__(self):
        global _active
        _active = self.events
        self.original_streams = sys.stdout, sys.stderr
        sys.stdout = LineStream(self.console, sys.stdout if self.foreground else None)
        sys.stderr = LineStream(self.console, sys.stderr if self.foreground else None)
        self.old_thread_hook = threading.excepthook
        threading.excepthook = lambda args: emit('thread_uncaught_exception', **exception_fields(args.exc_value))
        self.old_factory = logging.getLogRecordFactory()
        def factory(*args, **kwargs):
            record = self.old_factory(*args, **kwargs)
            record.msg, record.args = scrub(record.getMessage()), ()
            if record.exc_info:
                exc = record.exc_info[1]
                emit('logged_exception', **exception_fields(exc))
                record.msg += ' [' + type(exc).__name__ + '; details redacted]'
                record.exc_info, record.exc_text = None, None
            return record
        logging.setLogRecordFactory(factory)
        return self

    def heartbeat(self, app, *, interval=15):
        def loop():
            while not self.closed.wait(interval):
                coordinator = app.state.monitor_coordinator
                next_run = None
                try:
                    db = coordinator.store.config.database_path.resolve()
                    conn = sqlite3.connect(db.as_uri() + '?mode=ro', uri=True, timeout=.25)
                    try:
                        next_run = conn.execute("SELECT MIN(next_run_at) FROM monitors WHERE state='waiting'").fetchone()[0]
                    finally:
                        conn.close()
                except sqlite3.Error:
                    pass
                emit('service_heartbeat', main_alive=True,
                     scheduler_alive=bool(coordinator.thread and coordinator.thread.is_alive()), next_run_at=next_run)
        self.thread = threading.Thread(target=loop, name='workbench-heartbeat', daemon=True)
        self.thread.start()

    def __exit__(self, *args):
        global _active
        self.closed.set()
        if self.thread:
            self.thread.join(timeout=2)
        sys.stdout.flush(); sys.stderr.flush()
        sys.stdout, sys.stderr = self.original_streams
        threading.excepthook = self.old_thread_hook
        logging.setLogRecordFactory(self.old_factory)
        _active = None
        self.console.close(); self.events.close()
