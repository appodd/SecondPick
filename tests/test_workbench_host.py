"""Real local host processes, temporary data, no platform/model requests."""
from io import StringIO
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from types import SimpleNamespace
from urllib.request import urlopen

import pytest

from shopping_agent import workbench_host as host
from shopping_agent.workbench_lifecycle import ConsoleJournal, Journal, Lifecycle, LineStream, emit


def options(tmp_path):
    config = tmp_path / 'config.toml'
    config.write_text('\n'.join(f'{key}="{(tmp_path / name).as_posix()}"' for key, name in (
        ('database_path', 'test.sqlite'), ('browser_profile_dir', 'profile'), ('media_dir', 'media'),
        ('reports_dir', 'reports'), ('screenshots_dir', 'screenshots'))) + '\n[monitor_engine]\nenabled=false\n')
    settings = tmp_path / 'settings.json'
    settings.write_text('{"platforms":[],"setup_completed":true}')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    return SimpleNamespace(config=config, settings=settings, host='127.0.0.1', port=port)


def cli(opts, action):
    return subprocess.run([sys.executable, '-m', 'shopping_agent.web.cli', action,
        '--config', str(opts.config), '--settings', str(opts.settings), '--port', str(opts.port)],
        capture_output=True, text=True, encoding='utf-8', timeout=35,
        env=dict(os.environ, PYTHONUTF8='1'))


def wait_for(predicate, timeout=15):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(.1)
    raise AssertionError('Isolated workbench condition did not complete')


def logs(directory, name):
    path = directory / name
    return [json.loads(x) for x in path.read_text('utf-8').splitlines()] if path.exists() else []


def kill_test_process(pid):
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(1, False, pid)
        assert handle
        try:
            assert kernel.TerminateProcess(handle, 77)
        finally:
            kernel.CloseHandle(handle)
    else:
        import signal
        os.kill(pid, signal.SIGKILL)


def test_detached_host_survives_launcher_exit_duplicate_start_and_graceful_stop(tmp_path):
    opts = options(tmp_path)
    directory = tmp_path / 'test.workbench'
    try:
        started = cli(opts, 'start')
        assert started.returncode == 0, started.stderr
        first = json.loads(started.stdout)
        assert first['running'] and host.process_alive(first['server_pid'])
        # start's process has already exited; HTTP service remains alive.
        for query in ('', '?trace=synthetic-private-query', '?token=synthetic-private-token'):
            with urlopen(f'http://127.0.0.1:{opts.port}/api/health{query}', timeout=3) as response:
                assert json.load(response) == {'status': 'ok'}
            time.sleep(.2)
        second = json.loads(cli(opts, 'start').stdout)
        assert second['run_id'] == first['run_id'] and second['server_pid'] == first['server_pid']
        other = tmp_path / 'other'; other.mkdir()
        different = options(other); different.port = opts.port
        rejected = cli(different, 'start')
        assert rejected.returncode != 0 and not (other / 'test.sqlite').exists()
        stopped = cli(opts, 'stop')
        assert stopped.returncode == 0, stopped.stderr
        assert not json.loads(stopped.stdout)['supervisor_running']
        assert not host.process_alive(first['server_pid'])
        events = logs(directory, 'service.jsonl')
        assert any(e['event'] == 'service_ready' for e in events)
        assert any(e['event'] == 'service_exited' and e['exit_code'] == 0 and e['reason'] == 'user_stop' for e in events)
        assert logs(directory, 'supervisor.jsonl')[-1]['exit_code'] == 0
        console = '\n'.join(row['text'] for row in logs(directory, 'console.jsonl'))
        assert '--- Logging error ---' not in console
        assert 'GET /api/health HTTP/1.1" 200' in console
        assert 'GET /api/health?[REDACTED] HTTP/1.1" 200' in console
        assert 'synthetic-private-query' not in console and 'synthetic-private-token' not in console
    finally:
        host.stop(opts, timeout=15)


def test_os_killed_server_has_exit_code_and_is_not_automatically_restarted(tmp_path):
    opts = options(tmp_path)
    try:
        value = host.start(opts)
        kill_test_process(value['server_pid'])
        stopped = wait_for(lambda: (s if not (s := host.status(opts))['supervisor_running'] else None))
        assert stopped['phase'] == 'exited' and stopped['exit_code'] != 0
        assert not stopped['running']
        events = logs(Path(stopped['runtime_directory']), 'supervisor.jsonl')
        assert sum(x['event'] == 'server_spawned' for x in events) == 1
        assert events[-1]['event'] == 'server_exited' and events[-1]['reason'] == 'no_automatic_restart'
    finally:
        host.stop(opts, timeout=15)


def test_runtime_log_rotation_and_secrets_are_not_exported(tmp_path):
    journal = ConsoleJournal(tmp_path / 'console.jsonl', max_bytes=500, backups=2)
    for _ in range(20):
        journal.write('Cookie: must-never-be-saved')
        journal.write('GET /api/health?token=never-save-this')
    journal.close()
    paths = list(tmp_path.glob('console.jsonl*'))
    assert 1 <= len(paths) <= 3
    text = ''.join(p.read_text('utf-8') for p in paths)
    assert 'must-never-be-saved' not in text and 'never-save-this' not in text
    events = Journal(tmp_path / 'events.jsonl')
    events.write('test', pid=123, cookie='not-allowed', token='also-not-allowed')
    events.close()
    assert json.loads((tmp_path / 'events.jsonl').read_text())['pid'] == 123
    assert 'not-allowed' not in (tmp_path / 'events.jsonl').read_text()


def test_foreground_console_uses_the_same_redaction_as_the_journal(tmp_path):
    journal = ConsoleJournal(tmp_path / 'console.jsonl')
    terminal = StringIO()
    try:
        stream = LineStream(journal, terminal)
        stream.write('GET /api/health?trace=synthetic-private-query HTTP/1.1\n')
        stream.write('GET /api/health?token=synthetic-private-token HTTP/1.1\n')
    finally:
        journal.close()
    lines = terminal.getvalue().splitlines()
    assert lines == [row['text'] for row in logs(tmp_path, 'console.jsonl')]
    assert lines[0] == 'GET /api/health?[REDACTED] HTTP/1.1'
    assert 'synthetic-private-token' not in lines[1]


def test_log_write_failure_does_not_recurse_into_redirected_stderr(tmp_path, monkeypatch):
    with Lifecycle(tmp_path) as lifecycle:
        def disk_full(*args, **kwargs):
            raise OSError('synthetic disk full')
        monkeypatch.setattr(lifecycle.console.journal.handler, 'shouldRollover', disk_full)
        print('safe test output')
        assert lifecycle.console.journal.handler.failed
        emit('still_running', main_alive=True)
    assert any(x['event'] == 'still_running' for x in logs(tmp_path, 'service.jsonl'))


def test_uncaught_thread_exception_records_type_and_location_without_message(tmp_path):
    import threading
    with Lifecycle(tmp_path):
        def fail():
            raise ValueError('unlabelled-private-credential')
        worker = threading.Thread(target=fail)
        worker.start(); worker.join()
    rows = logs(tmp_path, 'service.jsonl')
    assert rows[0]['event'] == 'thread_uncaught_exception' and rows[0]['error_type'] == 'ValueError'
    assert rows[0]['frames'] and 'unlabelled-private-credential' not in json.dumps(rows)


def test_main_exception_is_persisted_without_exporting_exception_message(tmp_path, monkeypatch):
    import shopping_agent.web.cli as module
    opts = options(tmp_path)
    def fail(*args):
        raise ValueError('private-model-key-in-exception')
    monkeypatch.setattr(module, 'create_app', fail)
    assert host.serve(opts) == 1
    rows = logs(tmp_path / 'test.workbench', 'service.jsonl')
    assert any(x['event'] == 'service_exception' and x['error_type'] == 'ValueError' and x['frames'] for x in rows)
    assert rows[-1]['event'] == 'service_exited' and rows[-1]['exit_code'] == 1
    assert 'private-model-key-in-exception' not in json.dumps(rows)


def test_detach_failure_never_falls_back_to_temporary_foreground_process(tmp_path, monkeypatch):
    opts = options(tmp_path)
    calls = []
    def fail(*args, **kwargs):
        calls.append(kwargs)
        raise OSError('synthetic restriction')
    monkeypatch.setattr(host.subprocess, 'Popen', fail)
    with pytest.raises(RuntimeError, match='No foreground fallback'):
        host.start(opts)
    assert len(calls) == 1


def test_invalid_runtime_state_is_preserved(tmp_path):
    opts = options(tmp_path)
    directory = tmp_path / 'test.workbench'; directory.mkdir()
    (directory / 'state.json').write_text('{"unknown":"user content"}')
    with pytest.raises(RuntimeError, match='preserve'):
        host.start(opts)
    assert (directory / 'state.json').read_text() == '{"unknown":"user content"}'


@pytest.mark.skipif(os.name != 'nt', reason='Windows terminal Job Object lifecycle')
def test_closing_launcher_job_does_not_kill_detached_workbench(tmp_path):
    import ctypes as c
    from ctypes import wintypes as w
    opts = options(tmp_path)
    # Use a distinct, known job. A venv redirector can put its Python child in
    # another job, so IsProcessInJob(handle, NULL) cannot test terminal isolation.
    class Basic(c.Structure):
        _fields_ = [('process_time', c.c_int64), ('job_time', c.c_int64), ('flags', w.DWORD),
            ('minimum', c.c_size_t), ('maximum', c.c_size_t), ('active', w.DWORD),
            ('affinity', c.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]
    class IO(c.Structure):
        _fields_ = [(name, c.c_uint64) for name in ('read', 'write', 'other', 'read_bytes', 'write_bytes', 'other_bytes')]
    class Limits(c.Structure):
        _fields_ = [('basic', Basic), ('io', IO), ('process_memory', c.c_size_t),
            ('job_memory', c.c_size_t), ('peak_process', c.c_size_t), ('peak_job', c.c_size_t)]
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]; kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]; kernel.OpenProcess.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits(); limits.basic.flags = 0x2000 | 0x800  # KILL_ON_CLOSE | BREAKAWAY_OK
    assert kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits))
    script = '''import sys,os,time
print(os.getpid(),flush=True)
sys.stdin.readline()
from shopping_agent.web.cli import main
main(sys.argv[1:])
time.sleep(60)
'''
    launcher = subprocess.Popen([sys.executable, '-u', '-c', script, 'start', '--config', str(opts.config),
        '--settings', str(opts.settings), '--port', str(opts.port)], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8',
        env=dict(os.environ, PYTHONUTF8='1'))
    try:
        actual_pid = int(launcher.stdout.readline())
        process = kernel.OpenProcess(0x101, False, actual_pid)  # SET_QUOTA | TERMINATE
        assert process
        try:
            assert kernel.AssignProcessToJobObject(job, process)
        finally:
            kernel.CloseHandle(process)
        launcher.stdin.write('start\n'); launcher.stdin.flush()
        result = json.loads(launcher.stdout.readline())
        assert result['running']
        kernel.CloseHandle(job); job = None  # Simulate closing the launcher terminal.
        launcher.wait(timeout=10)
        assert host.process_alive(result['server_pid'])
        with urlopen(f'http://127.0.0.1:{opts.port}/api/health', timeout=3) as response:
            assert json.load(response)['status'] == 'ok'
    finally:
        if job:
            kernel.CloseHandle(job)
        if launcher.poll() is None:
            kill_test_process(actual_pid)
            launcher.wait(timeout=10)
        host.stop(opts, timeout=15)


def test_real_managed_start_preserves_manual_resume_and_login_guards(tmp_path):
    from shopping_agent.config import load_config
    from shopping_agent.monitoring import MonitorStore
    from shopping_agent.browser_jobs import BrowserJobStore
    from shopping_agent.db import connect, create_research_task
    opts = options(tmp_path)
    cfg = load_config(opts.config)
    store = MonitorStore(cfg)
    with connect(cfg.database_path) as conn:
        first = create_research_task(conn, 'first', 'synthetic', '')
        second = create_research_task(conn, 'second', 'synthetic', '')
    store.create(first, keyword='synthetic', confirmed=True)
    store.claim_due()
    store.create(second, keyword='waiting synthetic', confirmed=True)
    BrowserJobStore(cfg).set_auth('verified')
    try:
        host.start(opts)
        for tid in (first, second):
            value = store.list(tid)[0]
            assert value['state'] == 'paused' and value['error_code'] == 'service_restarted'
            assert value['next_run_at'] is None and value['rounds'] == 0
        assert BrowserJobStore(cfg).status()['auth_status'] == 'unknown'
        assert store.claim_due() is None
        with connect(cfg.database_path) as conn:
            assert conn.execute('SELECT COUNT(*) FROM monitors').fetchone()[0] == 2
    finally:
        host.stop(opts, timeout=15)
