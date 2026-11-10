import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
import pytest

from shopping_agent.db import connect, create_research_task
from shopping_agent.monitor_engine import run_process
from shopping_agent.web.app import create_app
from shopping_agent.workbench_lifecycle import Lifecycle
from shopping_agent.workbench_host import process_alive
from test_workbench_host import options, wait_for, logs, kill_test_process


def application(tmp_path, engine):
    opts = options(tmp_path)
    text = opts.config.read_text().replace('enabled=false', 'enabled=true')
    opts.config.write_text(text)
    opts.settings.write_text('{"platforms":["xianyu"]}')
    app = create_app(opts.config, opts.settings)
    app.state.monitor_engine = engine
    return app


def task(app):
    with connect(app.state.monitor_store.config.database_path) as conn:
        return create_research_task(conn, 'synthetic', 'synthetic', '')


@pytest.mark.parametrize('seller_mode', ['complete', 'cancel'])
def test_worker_and_seller_completion_do_not_close_web_or_stop_next_round(tmp_path, seller_mode):
    class Engine:
        def __init__(self): self.calls = 0
        def run(self, monitor, stop):
            self.calls += 1
            script = '''import asyncio
async def main():
    task = asyncio.create_task(asyncio.sleep(0 if MODE == 'complete' else 60))
    if MODE == 'cancel': task.cancel()
    await asyncio.gather(task, return_exceptions=True)
asyncio.run(main())
'''.replace('MODE', repr(seller_mode))
            run_process([sys.executable, '-c', script], cwd=tmp_path, env=os.environ.copy(),
                        stop=stop, timeout=10)
            return dict(imported=0, error_code=None)
    engine = Engine()
    app = application(tmp_path, engine)
    with Lifecycle(tmp_path / 'logs'):
        with TestClient(app, base_url='http://127.0.0.1') as client:
            store = app.state.monitor_store
            clock = [datetime.now(timezone.utc)]
            store.clock = lambda: clock[0]
            tid = task(app)
            monitor = store.create(tid, keyword='synthetic', confirmed=True, max_rounds=2)
            wait_for(lambda: store.list(tid)[0]['rounds'] == 1)
            assert client.get('/api/health').json() == {'status': 'ok'}
            first = store.list(tid)[0]
            assert first['state'] == 'waiting' and first['next_run_at']
            clock[0] += timedelta(seconds=2000)
            wait_for(lambda: store.list(tid)[0]['rounds'] == 2)
            assert engine.calls == 2 and app.state.monitor_coordinator.thread.is_alive()
            assert client.get('/api/health').json() == {'status': 'ok'}
    events = logs(tmp_path / 'logs', 'service.jsonl')
    exited = [r for r in events if r['event'] == 'worker_exited']
    assert len(exited) == 2 and all(r['returncode'] == 0 and r['main_alive'] for r in exited)
    assert any(r['event'] == 'monitor_settled' and r['state'] == 'waiting' and r['next_run_at'] for r in events)
    assert any(r['event'] == 'scheduler_stopped' for r in events)


def test_normal_app_shutdown_stops_owned_worker_and_retains_paused_monitor(tmp_path):
    child_pid = tmp_path / 'child.pid'
    class Engine:
        def run(self, monitor, stop):
            script = f'from pathlib import Path; import os,time; Path({str(child_pid)!r}).write_text(str(os.getpid())); time.sleep(60)'
            run_process([sys.executable, '-c', script], cwd=tmp_path, env=os.environ.copy(), stop=stop, timeout=70)
            return dict(imported=0, error_code=None)
    app = application(tmp_path, Engine())
    with Lifecycle(tmp_path / 'logs'):
        with TestClient(app, base_url='http://127.0.0.1') as client:
            tid = task(app)
            monitor = app.state.monitor_store.create(tid, keyword='synthetic', confirmed=True)
            wait_for(child_pid.exists)
            pid = int(child_pid.read_text())
            assert process_alive(pid)
        assert not process_alive(pid)
    assert app.state.monitor_store.list(tid)[0]['state'] == 'paused'
    assert any(x['event'] == 'worker_exited' and x['stop_requested'] for x in logs(tmp_path / 'logs', 'service.jsonl'))


def test_heartbeat_reports_scheduler_and_next_deadline_readonly(tmp_path):
    from types import SimpleNamespace
    import sqlite3
    database = tmp_path / 'heartbeat.sqlite'
    with sqlite3.connect(database) as conn:
        conn.execute('CREATE TABLE monitors(state TEXT,next_run_at TEXT)')
        conn.execute("INSERT INTO monitors VALUES('waiting','2026-11-09T12:00:00+00:00')")
    coordinator = SimpleNamespace(thread=threading.current_thread(),
        store=SimpleNamespace(config=SimpleNamespace(database_path=database)))
    app = SimpleNamespace(state=SimpleNamespace(monitor_coordinator=coordinator))
    with Lifecycle(tmp_path / 'logs') as runtime:
        runtime.heartbeat(app, interval=.05)
        wait_for(lambda: any(x['event'] == 'service_heartbeat' for x in logs(tmp_path / 'logs', 'service.jsonl')))
    event = next(x for x in logs(tmp_path / 'logs', 'service.jsonl') if x['event'] == 'service_heartbeat')
    assert event['main_alive'] and event['scheduler_alive']
    assert event['next_run_at'] == '2026-11-09T12:00:00+00:00'


@pytest.mark.skipif(os.name != 'nt', reason='Windows Job Object ownership')
def test_abrupt_owner_exit_kills_its_worker_descendants(tmp_path):
    parent_pid, child_pid = tmp_path / 'parent.pid', tmp_path / 'child.pid'
    child = f'from pathlib import Path; import os,time; Path({str(child_pid)!r}).write_text(str(os.getpid())); time.sleep(60)'
    script = f'''from pathlib import Path
import os,sys,threading
from shopping_agent.monitor_engine import run_process
Path({str(parent_pid)!r}).write_text(str(os.getpid()))
run_process([sys.executable,'-c',{child!r}],cwd=Path({str(tmp_path)!r}),env=os.environ.copy(),stop=threading.Event(),timeout=70)
'''
    parent = subprocess.Popen([sys.executable, '-c', script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wait_for(child_pid.exists)
        pid = int(child_pid.read_text())
        kill_test_process(int(parent_pid.read_text()))
        parent.wait(timeout=10)
        wait_for(lambda: not process_alive(pid))
    finally:
        if parent.poll() is None:
            kill_test_process(int(parent_pid.read_text()))
            parent.wait(timeout=10)
