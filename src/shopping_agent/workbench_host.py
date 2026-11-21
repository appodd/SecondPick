"""Current-user detached host. Never restart a failed server or resume monitors."""
from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
from copy import deepcopy
import ctypes
import hashlib
import json
import os
import platform
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from shopping_agent.config import load_effective_config
from shopping_agent.service_lease import ServiceLease
from shopping_agent.workbench_lifecycle import Journal, ConsoleJournal, Lifecycle, emit, exception_fields, now


def runtime_dir(config):
    return config.database_path.resolve().with_suffix('.workbench')


def read_state(path):
    if path.is_symlink():
        raise RuntimeError('Refusing a symlinked runtime state')
    if not path.exists():
        return {}
    if path.stat().st_size > 65536:
        raise RuntimeError('Invalid runtime state; preserve directory for inspection')
    value = json.loads(path.read_text('utf-8'))
    if not isinstance(value, dict) or value.get('version') != 1:
        raise RuntimeError('Invalid runtime state; preserve directory for inspection')
    return value


def write_state(path, value):
    if path.is_symlink():
        raise RuntimeError('Refusing a symlinked runtime state')
    pending = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    pending.write_text(json.dumps(dict(version=1, **value)), encoding='utf-8')
    pending.replace(path)


def process_alive(pid):
    if type(pid) is not int or pid <= 0:
        return False
    if os.name != 'nt':
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    # os.kill(pid, 0) is NOT a safe existence probe on Windows.
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.OpenProcess(0x1000 | 0x00100000, False, pid)
    if not handle:
        return False
    try:
        code = wintypes.DWORD()
        return bool(kernel.WaitForSingleObject(handle, 0) == 258 and
                    kernel.GetExitCodeProcess(handle, ctypes.byref(code)) and code.value == 259)
    finally:
        kernel.CloseHandle(handle)


def owner_active(directory):
    if not (directory / 'owner.service.lock').exists():
        return False
    try:
        with ServiceLease(directory / 'owner'):
            return False
    except RuntimeError:
        return True


def status(options):
    directory = runtime_dir(load_effective_config(options.config, options.settings))
    active = owner_active(directory)
    # Read after probing the lease: an exiting supervisor publishes its final
    # state before releasing ownership. Do not return a stale 'ready' snapshot.
    value = read_state(directory / 'state.json')
    return {**value, 'running': active and process_alive(value.get('server_pid')),
            'supervisor_running': active, 'runtime_directory': str(directory)}


def port_free(host, port):
    family = socket.AF_INET6 if host == '::1' else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as sock:
        if os.name == 'nt':
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((host, port))


def port_lease(port):
    user = hashlib.sha256(str(Path.home()).encode()).hexdigest()[:16]
    return ServiceLease(Path(tempfile.gettempdir()) / 'secondpick-ports' / user / str(port))


def command(options, action, run_id):
    return [sys.executable, '-m', 'shopping_agent.workbench_host', action,
            '--config', str(options.config), '--settings', str(options.settings),
            '--host', options.host, '--port', str(options.port), '--run-id', run_id]


def detached_flags():
    if os.name != 'nt':
        return {'start_new_session': True}
    # Break out of the calling terminal/Agent job, or fail explicitly. Never
    # silently fall back to a child that will be killed with that job.
    return {'creationflags': subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP |
            subprocess.CREATE_BREAKAWAY_FROM_JOB}


def start(options, *, timeout=25):
    current = status(options)
    if current['supervisor_running']:
        return current
    port_free(options.host, options.port)
    cfg = load_effective_config(options.config, options.settings)
    directory = runtime_dir(cfg)
    if directory.is_symlink():
        raise RuntimeError('Refusing a symlinked runtime directory')
    directory.mkdir(parents=True, exist_ok=True)
    run_id = uuid.uuid4().hex
    env = dict(os.environ, PYTHONUTF8='1', PYTHONUNBUFFERED='1')
    try:
        process = subprocess.Popen(command(options, 'supervise', run_id), cwd=Path.cwd(), env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **detached_flags())
    except OSError as exc:
        raise RuntimeError('Detached launch unavailable; run start from a normal user terminal. No foreground fallback.') from exc
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = status(options)
        if current.get('run_id') == run_id and current.get('phase') == 'ready' and current['running']:
            try:
                with socket.create_connection((options.host, options.port), timeout=.2):
                    return current
            except OSError:
                pass
        if process.poll() is not None:
            raise RuntimeError('Supervisor exited during startup; inspect ' + str(directory))
        time.sleep(.1)
    raise RuntimeError('Startup pending; inspect status and logs before retrying: ' + str(directory))


def stop(options, *, timeout=90):
    current = status(options)
    if not current['supervisor_running']:
        return current
    run_id = current.get('run_id', '')
    if len(run_id) != 32 or any(c not in '0123456789abcdef' for c in run_id):
        raise RuntimeError('Invalid owner identity; no stop request sent')
    directory = Path(current['runtime_directory'])
    write_state(directory / ('stop-' + run_id + '.json'), {'run_id': run_id, 'reason': 'user_stop'})
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = status(options)
        if not current['supervisor_running']:
            return current
        time.sleep(.1)
    raise RuntimeError('Graceful shutdown still pending; no process was forcibly killed')


def supervise(options):
    from shopping_agent.monitor_engine import windows_job, terminate_tree
    directory = runtime_dir(load_effective_config(options.config, options.settings))
    if directory.is_symlink():
        raise RuntimeError('Refusing a symlinked runtime directory')
    directory.mkdir(parents=True, exist_ok=True)
    with ServiceLease(directory / 'owner'):
        journal = Journal(directory / 'supervisor.jsonl')
        console = ConsoleJournal(directory / 'bootstrap.jsonl')
        state = dict(run_id=options.run_id, supervisor_pid=os.getpid(), server_pid=None,
                     host=options.host, port=options.port, phase='starting', started_at=now())
        child, close_job, reader = None, None, None
        code = 1
        try:
            port_free(options.host, options.port)
            write_state(directory / 'state.json', state)
            journal.write('supervisor_started', pid=os.getpid(), run_id=options.run_id)
            child = subprocess.Popen(command(options, 'serve', options.run_id), stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0,
                **({'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}))
            if os.name == 'nt':
                close_job = windows_job(child)
            reader = threading.Thread(target=console.drain, args=(child.stdout,), daemon=True)
            reader.start()
            journal.write('server_spawned', child_pid=child.pid)
            def request_stop(sig, frame):
                journal.write('supervisor_signal', signal=int(sig))
                write_state(directory / ('stop-' + options.run_id + '.json'),
                            {'run_id': options.run_id, 'reason': 'supervisor_signal'})
            signal.signal(signal.SIGTERM, request_stop)
            signal.signal(signal.SIGINT, request_stop)
            while child.poll() is None:
                ready = read_state(directory / 'ready.json')
                if ready.get('run_id') == options.run_id and state['phase'] != 'ready':
                    state.update(phase='ready', server_pid=ready['server_pid'])
                    write_state(directory / 'state.json', state)
                time.sleep(.2)
            code = child.returncode
        except BaseException as exc:
            journal.write('supervisor_error', **exception_fields(exc))
        finally:
            if child and child.poll() is None:
                # Only failed startup reaches this branch; the regular stop
                # path waits for server lifespan cleanup without a force kill.
                terminate_tree(child)
            if close_job:
                close_job()
            if reader:
                reader.join(timeout=3)
            state.update(phase='exited', exit_code=code, exited_at=now())
            write_state(directory / 'state.json', state)
            journal.write('server_exited', exit_code=code, server_pid=state.get('server_pid'), reason='no_automatic_restart')
            console.close(); journal.close()
        return code


def serve(options, *, managed=False):
    import uvicorn
    from shopping_agent.web.cli import create_app
    cfg = load_effective_config(options.config, options.settings)
    directory = runtime_dir(cfg)
    if directory.is_symlink():
        raise RuntimeError('Refusing a symlinked runtime directory')
    with port_lease(options.port):
        port_free(options.host, options.port)
        with Lifecycle(directory, foreground=not managed) as lifecycle:
            stopped = threading.Event()
            reason = 'normal_return'
            code = 0
            try:
                root = Path(__file__).resolve().parents[2]
                try:
                    revision = subprocess.run(['git', '-C', str(root), 'rev-parse', 'HEAD'],
                        capture_output=True, text=True, timeout=3, **({'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}))
                    revision_id = revision.stdout.strip() if revision.returncode == 0 else None
                except (OSError, subprocess.SubprocessError):
                    revision_id = None
                source_files = [Path(__file__), Path(__file__).with_name('workbench_lifecycle.py'),
                    Path(__file__).with_name('monitor_engine.py'), Path(__file__).with_name('monitoring.py'),
                    Path(__file__).with_name('goofish_worker.py'), Path(__file__).with_name('goofish_safety.py')]
                emit('service_starting', run_id=getattr(options, 'run_id', None), parent_pid=os.getppid(),
                     cwd=str(Path.cwd()), repository=str(root), revision=revision_id,
                     config=str(options.config), settings=str(options.settings), database=str(cfg.database_path.resolve()),
                     python=sys.executable, python_version=sys.version.split()[0], host=options.host, port=options.port,
                     prefix=sys.prefix, platform=platform.platform(),
                     source_sha256={p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in source_files},
                     engine_root=str(cfg.monitor_engine.root) if cfg.monitor_engine.root else None,
                     engine_python=str(cfg.monitor_engine.python) if cfg.monitor_engine.python else None, managed=managed)
                app = create_app(options.config, options.settings)
                original = app.router.lifespan_context
                @asynccontextmanager
                async def lifespan(current):
                    async with original(current):
                        emit('service_ready', main_alive=True)
                        if managed:
                            write_state(directory / 'ready.json', {'run_id': options.run_id, 'server_pid': os.getpid()})
                        lifecycle.heartbeat(current)
                        yield
                app.router.lifespan_context = lifespan
                class Server(uvicorn.Server):
                    def handle_exit(self, sig, frame):
                        nonlocal reason
                        reason = 'signal'
                        emit('shutdown_requested', reason=reason, signal=int(sig))
                        super().handle_exit(sig, frame)
                # Lifecycle sanitizes the rendered message and clears record.args.
                # Use the message formatter instead of unpacking the original arguments.
                log_config = deepcopy(uvicorn.config.LOGGING_CONFIG)
                log_config['handlers']['access']['formatter'] = 'default'
                server = Server(uvicorn.Config(app, host=options.host, port=options.port, log_config=log_config))
                def control():
                    nonlocal reason
                    request = directory / ('stop-' + options.run_id + '.json')
                    while not stopped.wait(.2):
                        if request.exists() and read_state(request).get('run_id') == options.run_id:
                            reason = 'user_stop'
                            emit('shutdown_requested', reason=reason)
                            server.should_exit = True
                            return
                controller = None
                if managed:
                    controller = threading.Thread(target=control, name='workbench-control', daemon=True)
                    controller.start()
                server.run()
                if not server.started:
                    code, reason = 1, 'startup_failed'
            except KeyboardInterrupt:
                reason = 'keyboard_interrupt'
            except BaseException as exc:
                code, reason = 1, 'uncaught_exception'
                emit('service_exception', **exception_fields(exc))
            finally:
                stopped.set()
                if 'controller' in locals() and controller:
                    controller.join(timeout=2)
                emit('service_exited', exit_code=code, reason=reason)
            return code


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('supervise', 'serve'))
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--settings', type=Path, required=True)
    parser.add_argument('--host', choices=('127.0.0.1', 'localhost', '::1'), required=True)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--run-id', required=True)
    options = parser.parse_args()
    if len(options.run_id) != 32 or any(c not in '0123456789abcdef' for c in options.run_id):
        parser.error('Invalid run identity')
    raise SystemExit(supervise(options) if options.action == 'supervise' else serve(options, managed=True))


if __name__ == '__main__':
    main()
