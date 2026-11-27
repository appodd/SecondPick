"""Bounded, cancellable external-engine process; no browser opens at import/startup."""
from __future__ import annotations

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import uuid
import threading
import sqlite3

from shopping_agent.goofish_import import import_goofish_jsonl
from shopping_agent.goofish_prices import import_price_observations
from shopping_agent.db import connect, is_database_busy, utc_now_iso
from shopping_agent.goofish_status import PHASES, read_worker_status
from shopping_agent.goofish_progress import read_collection_coverage
from shopping_agent.goofish_safety import OBSERVATION_REASONS
from shopping_agent.monitor_diagnostics import MonitorDiagnostics, retention_status
from shopping_agent.browser.monitor_auth import load_monitor_login
from shopping_agent.goofish_browser import CredentialError, collection_environment
from shopping_agent.monitor_logs import ConsoleLog, ROUND, monitor_directory
from shopping_agent.monitor_source import SUPPORTED_REVISION, SOURCE_MANIFEST, validate_bundled_source
from shopping_agent.workbench_lifecycle import emit as lifecycle_event, exception_fields

# Accept older outcomes that embedded the bounded trace, while keeping file IO bounded.
MAX_WORKER_OUTCOME_BYTES = 32 * 1024
MAX_SYNC_ATTEMPTS = 3
SYNC_RETRY_STEP_SECONDS = .25
ERRORS = {"login_required", "verification_required", "verification_inconclusive", "engine_failed", "engine_dependencies_missing", "engine_save_failed",
          "engine_paused", "engine_timezone_missing", "engine_pipeline_failed", "engine_sync_failed", "engine_version_unsupported",
          "engine_search_failed"}
VERIFICATION_TERMINALS = {"verification_required": "CONFIRMED", "verification_inconclusive": "INCONCLUSIVE"}


def read_outcome(path):
    with path.open("rb") as stream:
        payload = stream.read(MAX_WORKER_OUTCOME_BYTES + 1)
    if len(payload) > MAX_WORKER_OUTCOME_BYTES:
        raise ValueError("Invalid worker outcome")
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise ValueError("Invalid worker outcome")
    return data


def _optional_worker_record(path):
    try:
        return read_outcome(path)
    except (OSError, ValueError, TypeError, RecursionError):
        return {}


def _round_verification(directory, round_id, statuses, outcome=None):
    """Read bounded, round-correlated evidence in confirmation order."""
    if not ROUND.fullmatch(round_id):
        return None, None, None
    if outcome is None:
        outcome = _optional_worker_record(directory / "outcome.json")
    summary = outcome.get("safety_stop")

    for code, terminal in VERIFICATION_TERMINALS.items():
        # Status readers have already verified the round id. A recorded or
        # observed pending challenge is an inconclusive stop after worker exit.
        states = (terminal, "SUSPECTED") if terminal == "INCONCLUSIVE" else (terminal,)
        records = [status for status in statuses if status and (
            status.get("error_code") == code or status.get("verification_state") in states)]
        if (isinstance(summary, dict) and summary.get("round_id") == round_id
                and summary.get("error_code") == outcome.get("error_code") == code
                and summary.get("verification_state") in (None, terminal)):
            records.append(summary)
        event = _optional_worker_record(directory / "logs" / f"safety-stop-{round_id}-{code}.json")
        if (event.get("round_id") == round_id and event.get("error_code") == code
                and event.get("event") == "collection_safety_stop"
                and event.get("verification_state") in (None, terminal)):
            records.append(event)
        if not records:
            continue

        if terminal == "INCONCLUSIVE":
            reason = next((item["observation_reason"] for item in records
                           if isinstance(item.get("observation_reason"), str)
                           and item["observation_reason"] in OBSERVATION_REASONS), None)
            if reason is None and any(item.get("verification_state") == "SUSPECTED" for item in records):
                reason = "worker_interrupted"
            return code, "inconclusive", reason
        if any(item.get("verification_state") == terminal or item.get("business_code") == "FAIL_SYS_USER_VALIDATE"
               or item.get("verification_frame_confirmed") is True
               or (item.get("signal") == "verification_widget"
                   and (item.get("verification_control_visible") is True or item.get("verification_prompt_visible") is True))
               for item in records):
            return code, "confirmed", None
        return code, "suspected" if any(item.get("signal") == "verification_widget" for item in records) else None, None
    return None, None, None


def interrupted_verification(config, monitor_id, round_id):
    """Recover only evidence correlated with the durable scheduler claim."""
    directory = monitor_directory(config, monitor_id)
    code, _, _ = _round_verification(directory, round_id, (read_worker_status(directory, round_id),))
    return code


class EngineError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class SyncFailure(EngineError):
    def __init__(self, retryable):
        super().__init__("engine_sync_failed")
        self.retryable = retryable


def windows_job(process):
    """Kill all engine descendants if the owning web process exits or crashes."""
    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                    ("flags", wintypes.DWORD), ("min_working_set", ctypes.c_size_t),
                    ("max_working_set", ctypes.c_size_t), ("active_limit", wintypes.DWORD),
                    ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                    ("scheduling", wintypes.DWORD)]

    class IOCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in ("read_ops", "write_ops", "other_ops", "read_bytes", "write_bytes", "other_bytes")]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [("basic", BasicLimits), ("io", IOCounters),
                    ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                    ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        raise OSError("Engine process ownership could not be established")
    limits = ExtendedLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not kernel.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.AssignProcessToJobObject(handle, int(process._handle)):
        kernel.CloseHandle(handle)
        raise OSError("Engine process ownership could not be established")
    return lambda: kernel.CloseHandle(handle)


def terminate_tree(process):
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=subprocess.CREATE_NO_WINDOW, timeout=15)
    else:
        os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=15)


def run_process(command, *, cwd, env, stop, timeout, on_tick=None, input_data=None, output_log=None, lifecycle_context=None):
    if stop.is_set():
        raise EngineError("cancelled")
    kwargs = ({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt"
              else {"start_new_session": True})
    with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.PIPE if input_data is not None else subprocess.DEVNULL,
                          stdout=subprocess.PIPE if output_log else subprocess.DEVNULL,
                          stderr=subprocess.STDOUT if output_log else subprocess.DEVNULL, bufsize=0, **kwargs) as process:
        lifecycle_event('worker_spawned', child_pid=process.pid, main_alive=True, **(lifecycle_context or {}))
        started = time.monotonic()
        next_tick = started
        close_job = None
        writer = None
        reader = None
        try:
            if os.name == "nt":
                close_job = windows_job(process)
            if output_log:
                reader = threading.Thread(target=output_log.drain, args=(process.stdout,), daemon=True, name="monitor-console")
                reader.start()
            if input_data is not None:
                def write_input():
                    try:
                        process.stdin.write(input_data)
                        process.stdin.close()
                    except (OSError, ValueError):
                        pass  # The outcome/status channel reports fixed errors.
                writer = threading.Thread(target=write_input, daemon=True, name="monitor-credentials")
                writer.start()
            while process.poll() is None:
                if stop.wait(.1):
                    raise EngineError("cancelled")
                if time.monotonic() - started >= timeout:
                    raise EngineError("engine_timeout")
                if on_tick is not None and time.monotonic() >= next_tick:
                    on_tick()
                    next_tick = time.monotonic() + 1
            if process.returncode:
                raise EngineError("engine_failed")
        finally:
            try:
                terminate_tree(process)
            finally:
                if close_job:
                    close_job()
                if writer:
                    writer.join(timeout=2)
                if reader:
                    reader.join(timeout=2)
                lifecycle_event('worker_exited', child_pid=process.pid, returncode=process.returncode,
                                stop_requested=stop.is_set(), main_alive=True, **(lifecycle_context or {}))


class GoofishEngine:
    def __init__(self, config):
        self.config = config

    def preflight(self):
        cfg = self.config.monitor_engine
        if not cfg.enabled or cfg.root is None:
            raise EngineError("engine_not_configured")
        if cfg.state_file is not None and not cfg.state_file.is_file():
            raise EngineError("login_required")
        root = cfg.root.resolve()
        if (root / SOURCE_MANIFEST).exists() or (root / SOURCE_MANIFEST).is_symlink():
            try:
                validate_bundled_source(root)
            except (OSError, ValueError):
                raise EngineError("engine_version_unsupported") from None
            return root
        if not (root / ".git").exists():
            raise EngineError("engine_version_unsupported")
        try:
            kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
            revision = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"],
                                      capture_output=True, text=True, timeout=10, **kwargs)
            clean = subprocess.run(["git", "-C", str(root), "diff", "--quiet", "HEAD", "--", "src"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, **kwargs)
        except (OSError, subprocess.SubprocessError):
            raise EngineError("engine_version_unsupported") from None
        if revision.returncode or revision.stdout.strip() != SUPPORTED_REVISION or clean.returncode:
            raise EngineError("engine_version_unsupported")
        return root

    def run(self, monitor, stop):
        round_id = monitor.get("round_id") or uuid.uuid4().hex
        diagnostics = MonitorDiagnostics(self.config, monitor, round_id) if "task_id" in monitor else None
        try:
            root = self.preflight()
            credential_payload, credential_mtime, shared_login = load_monitor_login(self.config)
        except CredentialError:
            if diagnostics is not None:
                diagnostics.emit("preflight", "login_required")
            raise EngineError("login_required") from None
        except EngineError as exc:
            if diagnostics is not None:
                diagnostics.emit("preflight", exc.code)
            raise
        cfg = self.config.monitor_engine
        directory = monitor_directory(self.config, monitor["id"])
        directory.mkdir(parents=True, exist_ok=True)
        marker = directory / "session.marker"
        if marker.is_symlink() or marker.exists() and marker.stat().st_size != 2:
            raise EngineError("engine_failed")
        if marker.exists() and marker.read_bytes() != b"{}":
            raise EngineError("engine_failed")
        if not marker.exists():
            with marker.open("xb") as stream:
                stream.write(b"{}")
        os.utime(marker, (credential_mtime, credential_mtime))
        source_task = f"shopping-monitor-{monitor['id']}"
        (directory / "job.json").write_text(json.dumps(dict(
            source_task=source_task, round_id=round_id, keyword=monitor["keyword"], max_pages=monitor["max_pages"],
            max_items=monitor["max_items"], state_file=str(marker), credential_transport="stdin",
            collect_seller_profiles=monitor.get("collect_seller_profiles") is True,
            browser_channel=cfg.browser_channel),
            ensure_ascii=False), encoding="utf-8")
        outcome = directory / "outcome.json"
        outcome.unlink(missing_ok=True)
        (directory / "status.json").unlink(missing_ok=True)
        diagnostics.emit("process", "round_started")
        env = collection_environment()
        error = None
        guard_state = None
        collection_stats = None
        coverage = None
        auth_invalidation_failed = False
        verification_evidence = None
        verification_observation = None
        totals = {name: dict(imported=0, duplicates=0, invalid=0, out_of_scope=0,
                            run_id=None, bytes_read=0, has_more=False, pending_tail=False)
                  for name in ("products", "cards", "prices")}
        failed_streams = set()
        progress_failed = False
        pool_count = 0
        worker_status = None
        reported_worker_status = None
        data = None
        retention = retention_status(directory)
        last_progress = None
        retention_warned = False
        lifecycle_context = dict(task_id=monitor["task_id"], monitor_id=monitor["id"], round_id=round_id)

        def counts():
            return dict(imported=totals["products"]["imported"], search_cards=totals["cards"]["imported"],
                        price_observations=totals["prices"]["imported"], candidate_pool_count=pool_count,
                        invalid=sum(t["invalid"] for t in totals.values()))

        def result():
            return {**totals["products"], "search_cards": dict(totals["cards"]),
                    "price_observations": dict(totals["prices"]), "candidate_pool_count": pool_count,
                    "sync_pending": progress_failed or bool(failed_streams) or any(t["has_more"] or t["pending_tail"] for t in totals.values()),
                    "error_code": error or ("engine_sync_failed" if progress_failed or failed_streams else None),
                    "scheduler_owner": "shopping_agent", "diagnostics_available": diagnostics.available,
                    "retention": dict(retention),
                    **({"worker_status": dict(worker_status)} if worker_status else {}),
                    **({"sync_failed_streams": sorted(failed_streams)} if failed_streams else {}),
                    **({"failure_guard": guard_state} if guard_state is not None else {}),
                    **({"collection": collection_stats} if collection_stats is not None else {}),
                    **({"coverage": coverage} if coverage is not None else {}),
                    **({"verification_evidence": verification_evidence}
                       if error in {"verification_required", "verification_inconclusive"} and verification_evidence else {}),
                    **({"verification_observation": verification_observation}
                       if error == "verification_inconclusive" and verification_observation else {}),
                    **({"auth_invalidation_failed": True} if auth_invalidation_failed else {})}

        def sync_once():
            nonlocal pool_count, worker_status, retention, last_progress, retention_warned, progress_failed
            failures = []

            def record_failure(stage, exc):
                busy = is_database_busy(exc)
                failures.append(busy)
                lifecycle_event("monitor_sync_error", phase="sync", reason=stage,
                                error_code="database_busy" if busy else "engine_sync_failed",
                                **exception_fields(exc), **lifecycle_context)

            observed = read_worker_status(directory, round_id)
            if observed and observed != worker_status:
                worker_status = observed
                diagnostics.emit("process", "worker_" + observed["phase"])
            for name in totals:
                path = directory / f"{name}.jsonl"
                importer = import_price_observations if name == "prices" else import_goofish_jsonl
                try:
                    if name not in failed_streams and not path.exists():
                        continue
                    batch = importer(self.config, path=path, task_id=monitor["task_id"],
                        keyword=monitor["keyword"], source_task=source_task, incremental=True)
                    for key in ("imported", "duplicates", "invalid", "out_of_scope", "bytes_read"):
                        totals[name][key] += batch[key]
                    if batch["run_id"] is not None:
                        totals[name]["run_id"] = batch["run_id"]
                    for key in ("has_more", "pending_tail"):
                        totals[name][key] = batch[key]
                    failed_streams.discard(name)
                except Exception as exc:
                    # Each import/checkpoint transaction rolls back independently.
                    # Still import other streams and never publish raw exceptions.
                    failed_streams.add(name)
                    record_failure(name, exc)
            try:
                retention = retention_status(directory)
                if retention["warning"] and not retention_warned:
                    diagnostics.emit("retention", "evidence_retained", evidence_bytes=retention["evidence_bytes"])
                    retention_warned = True
                progress_failed = False
                with connect(self.config.database_path, timeout=.25) as conn:
                    pool_count = conn.execute("""SELECT COUNT(DISTINCT ls.listing_id) FROM listing_snapshots ls
                        JOIN task_runs tr ON tr.run_id=ls.run_id WHERE tr.task_id=?""", (monitor["task_id"],)).fetchone()[0]
                    conn.execute("""UPDATE monitors SET result_json=?,updated_at=?
                        WHERE id=? AND task_id=? AND state='running'""",
                        (json.dumps(result()), utc_now_iso(), monitor["id"], monitor["task_id"]))
            except Exception as exc:
                progress_failed = True
                record_failure("progress", exc)
            if failures:
                raise SyncFailure(retryable=all(failures))
            progress = counts()
            if progress != last_progress:
                diagnostics.emit("sync", "sync_progress", **progress)
                last_progress = progress
            return any(t["has_more"] for t in totals.values())

        def sync(*, drain_deadline=None):
            # Each batch and its checkpoint commit together. A retry reads
            # only unresolved bytes and never starts a new platform round.
            for attempt in range(1, MAX_SYNC_ATTEMPTS + 1):
                try:
                    more = sync_once()
                except SyncFailure as exc:
                    delay = attempt * SYNC_RETRY_STEP_SECONDS
                    if (not exc.retryable or attempt == MAX_SYNC_ATTEMPTS
                            or (drain_deadline is not None and time.monotonic() + delay >= drain_deadline)):
                        diagnostics.emit("sync", exc.code, **counts())
                        raise
                    if drain_deadline is not None:
                        time.sleep(delay)
                    elif stop.wait(delay):
                        raise EngineError("cancelled") from None
                else:
                    if attempt > 1:
                        lifecycle_event("monitor_sync_recovered", phase="sync", **lifecycle_context)
                    return more

        console = None
        if cfg.capture_logs:
            values = [c.get("value", "") for c in json.loads(credential_payload).get("cookies", [])]
            secrets = [part for value in values for part in [value, *value.splitlines()] if len(part) >= 6]
            console = ConsoleLog(directory / "logs", round_id, secrets=secrets)
            console.write("[monitor] round started; AI analysis and notifications disabled")
        try:
            run_process([str(cfg.python.resolve()) if cfg.python else sys.executable,
                         str(Path(__file__).with_name("goofish_worker.py").resolve()), str(root), str(directory)],
                        cwd=directory, env=env, stop=stop, timeout=cfg.timeout_seconds, on_tick=sync,
                        input_data=credential_payload, output_log=console,
                        lifecycle_context=lifecycle_context)
            data = read_outcome(outcome)
            if "error_code" not in data:
                raise ValueError("Invalid worker outcome")
            code = data["error_code"]
            if code is not None and (not isinstance(code, str) or code not in ERRORS):
                raise ValueError("Invalid worker outcome error code")
            phase = data.get("worker_phase")
            if "worker_phase" in data and (
                not isinstance(phase, str) or phase not in PHASES or code is None and phase != "completed"
            ):
                raise ValueError("Invalid worker outcome phase")
            error = code
            if phase:
                reported_worker_status = {"phase": phase, "error_code": error}
            state = data.get("failure_guard")
            if isinstance(state, dict) and type(state.get("consecutive_failures")) is int and 0 <= state["consecutive_failures"] <= 2**31:
                from datetime import datetime
                paused = state.get("paused_until")
                if paused is not None:
                    try:
                        datetime.fromisoformat(paused)
                    except (ValueError, TypeError):
                        paused = None  # Invalid auxiliary data cannot discard the safety result.
                guard_state = {"consecutive_failures": state["consecutive_failures"], "paused_until": paused}
            stats = data.get("collection")
            keys = ("raw_saved", "seller_records_saved", "seller_profile_failures")
            if isinstance(stats, dict) and all(type(stats.get(k)) is int and 0 <= stats[k] <= 2**31 for k in keys):
                collection_stats = {k: stats[k] for k in keys}
            coverage = read_collection_coverage(data.get("coverage"))
        except EngineError as exc:
            error = exc.code
        except (OSError, ValueError, TypeError, RecursionError):
            error = "engine_failed"
        finally:
            if console:
                console.write(f"[monitor] process exited; result={error or 'completed'}")
                console.close()
        # The process tree has exited before this bounded final drain. Leave
        # large backlogs/fragments on disk with durable checkpoints for resume.
        deadline = time.monotonic() + 5
        for _ in range(8):
            try:
                more = sync(drain_deadline=deadline)
            except EngineError:
                error = error or "engine_sync_failed"
                break
            if not more or time.monotonic() >= deadline:
                break
        # A worker may have latched verification before a timeout, teardown or
        # outcome-file failure. Auxiliary failures must not replace that reason.
        final_status = read_worker_status(directory, round_id)
        code, evidence, observation = _round_verification(directory, round_id, (final_status, worker_status), data)
        worker_status = final_status or worker_status or reported_worker_status
        if (worker_status or {}).get("error_code") == "login_required" and error not in VERIFICATION_TERMINALS:
            error = "login_required"
        if code == "verification_required" or (code and error not in {"login_required", "verification_required"}):
            error = code
        if code and code == error:
            verification_evidence, verification_observation = evidence, observation
            if worker_status is reported_worker_status and reported_worker_status:
                worker_status["verification_state"] = VERIFICATION_TERMINALS[code]
        if error == "verification_inconclusive":
            verification_evidence = "inconclusive"
        if coverage:
            saved = totals["products"]["imported"] or totals["cards"]["imported"] or totals["prices"]["imported"]
            if coverage["state"] == "failed" and saved:
                coverage["state"] = "partial"
            elif coverage["state"] in {"complete", "empty"} and (error or result()["sync_pending"]):
                coverage["state"] = "partial" if saved else "failed"
        if error:
            diagnostics.emit("finished", error, **counts())
        if result()["sync_pending"]:
            diagnostics.emit("sync", "sync_pending", **counts())
        diagnostics.emit("finished", "round_finished", **counts())
        if error in {'verification_required', 'verification_inconclusive'} or shared_login and error == 'login_required':
            try:
                with connect(self.config.database_path, timeout=.25) as conn:
                    if error in {'verification_required', 'verification_inconclusive'}:
                        from shopping_agent.browser.auth_guard import require_manual
                        require_manual(conn, reason=error, source='monitor_engine')
                    else:
                        conn.execute("UPDATE browser_auth SET state='invalid' WHERE id=1")
            except sqlite3.Error:
                auth_invalidation_failed = True
                diagnostics.emit("finished", "engine_sync_failed", **counts())
        return result()
