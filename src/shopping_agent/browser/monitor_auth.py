"""DPAPI snapshot for monitoring, separate from legacy session restoration."""
import json
import os
import sqlite3

from shopping_agent.browser.auth_state import _protect
from shopping_agent.db import connect
from shopping_agent.goofish_browser import monitor_cookies, CredentialError, MAX_CREDENTIAL_BYTES

MONITOR_STATE_NAME = "shopping-monitor.dpapi"


async def save_monitor_login(context, profile_dir):
    if os.name != "nt":
        return  # No plaintext fallback on platforms without the existing DPAPI provider.
    state = monitor_cookies(dict(cookies=await context.cookies()))
    payload = json.dumps(state, separators=(",", ":")).encode()
    if len(payload) > MAX_CREDENTIAL_BYTES:
        raise CredentialError("Invalid monitor credential")
    target = profile_dir / MONITOR_STATE_NAME
    pending = target.with_suffix(".tmp")
    pending.write_bytes(_protect(payload))
    pending.replace(target)
    return credential_fingerprint(payload)


def read_monitor_login(config):
    """Read the exact worker snapshot without granting permission to collect.

    Used only by the bounded session verifier; workers must use load_monitor_login.
    """
    external = config.monitor_engine.state_file
    source = external if external is not None else config.browser_profile_dir / MONITOR_STATE_NAME
    try:
        with source.open("rb") as stream:
            payload = stream.read(MAX_CREDENTIAL_BYTES + 65537)
        if len(payload) > MAX_CREDENTIAL_BYTES + 65536:
            raise CredentialError("Invalid monitor credential")
        if external is None:
            payload = _protect(payload, decrypt=True)
        if len(payload) > MAX_CREDENTIAL_BYTES:
            raise CredentialError("Invalid monitor credential")
        state = monitor_cookies(json.loads(payload))
        encoded = json.dumps(state, separators=(",", ":")).encode()
        if len(encoded) > MAX_CREDENTIAL_BYTES:
            raise CredentialError("Invalid monitor credential")
        return encoded, source.stat().st_mtime, external is None
    except CredentialError:
        raise
    except Exception:
        raise CredentialError("Monitor login required") from None


def credential_fingerprint(payload):
    import hashlib
    return hashlib.sha256(payload).hexdigest()


def load_monitor_login(config):
    # Preserve the existing external-state contract when no session check has
    # been run. Once checked, external and DPAPI snapshots share the same gate.
    external = config.monitor_engine.state_file
    def permission():
        if external is not None and not config.database_path.is_file():
            return None
        try:
            with connect(config.database_path, timeout=.25) as conn:
                row = conn.execute("SELECT state FROM browser_auth WHERE id=1").fetchone()
                exists = conn.execute("SELECT 1 FROM sqlite_master WHERE name='browser_session_check'").fetchone()
                check = conn.execute("SELECT * FROM browser_session_check WHERE id=1").fetchone() if exists else None
                has_guard = conn.execute("SELECT 1 FROM sqlite_master WHERE name='browser_auth_guard'").fetchone()
                if has_guard:
                    from shopping_agent.browser.auth_guard import is_locked
                    if is_locked(conn):
                        raise CredentialError('Manual verification required')
        except sqlite3.Error:
            raise CredentialError("Monitor login required") from None
        requires_verified = external is None or bool(check and check['attempted_at'])
        if (row and row['state'] == 'invalid') or (requires_verified and (not row or row['state'] != 'verified')):
            raise CredentialError("Monitor login required")
        return check
    permission()
    payload, mtime, shared = read_monitor_login(config)
    # Recheck the gate after I/O so concurrent invalidation or a pending new
    # check cannot release credentials using a stale authorization decision.
    check = permission()
    if check and check['fingerprint'] and credential_fingerprint(payload) != check['fingerprint']:
        raise CredentialError("Monitor login required")
    return payload, mtime, shared
