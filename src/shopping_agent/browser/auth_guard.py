"""Persistent manual-intervention requirement, independent of login/probe jobs.

Helpers operate in the caller's transaction. Only the verified manual-login
completion path may clear this record; ordinary state setters never do.
"""
from shopping_agent.db import utc_now_iso

COLLECTION_GUARD_REASONS = {"verification_required", "verification_inconclusive"}


def require_manual(conn, *, reason, source):
    now = utc_now_iso()
    invalidates_login = reason not in COLLECTION_GUARD_REASONS
    conn.execute('INSERT OR IGNORE INTO browser_auth_guard(id) VALUES(1)')
    current = conn.execute('SELECT * FROM browser_auth_guard WHERE id=1').fetchone()
    # Never downgrade a known security challenge to an unspecified login error.
    if current and current['required'] and current['reason'] == 'verification_required':
        reason, source = current['reason'], current['source']
    conn.execute("""UPDATE browser_auth_guard SET required=1,reason=?,source=?,
        revision=revision+1,triggered_at=?,cleared_at=NULL WHERE id=1""", (reason, source, now))
    if invalidates_login:
        conn.execute("UPDATE browser_auth SET state='invalid' WHERE id=1")
    # Invalidate an in-flight automatic result without repurposing its phase.
    conn.execute("UPDATE browser_session_check SET generation='' WHERE id=1")
    # Waiting tasks cannot silently resume when the account is later unlocked.
    conn.execute("""UPDATE monitors SET state='paused',next_run_at=NULL,desired_state=NULL,
        error_code=?,updated_at=? WHERE state='waiting'""", (reason, now))


def ensure_guard(conn):
    """One-time additive migration plus fail-closed compatibility with old writers."""
    created = conn.execute('INSERT OR IGNORE INTO browser_auth_guard(id) VALUES(1)').rowcount
    current = conn.execute('SELECT * FROM browser_auth_guard WHERE id=1').fetchone()
    if current['required']:
        return current
    auth = conn.execute('SELECT state FROM browser_auth WHERE id=1').fetchone()
    check = conn.execute('SELECT phase,reason FROM browser_session_check WHERE id=1').fetchone()
    if check and check['phase'] == 'verification_required':
        require_manual(conn, reason='verification_required', source='legacy_session_probe')
    elif auth and auth['state'] == 'invalid':
        # Some older collector versions only wrote browser_auth=invalid. Inspect
        # the current monitor error, but uncertainty must still require a human.
        challenge = conn.execute("SELECT 1 FROM monitors WHERE error_code='verification_required' LIMIT 1").fetchone()
        expired = check and check['phase'] == 'invalid' and check['reason'] == 'session_expired'
        require_manual(conn, reason='verification_required' if challenge else 'login_required' if expired else 'legacy_auth_invalid',
                       source='legacy_monitor' if challenge else 'legacy_session_probe' if expired else 'legacy_unknown')
    elif pending := conn.execute("""SELECT error_code FROM monitors
            WHERE error_code IN ('verification_required','verification_inconclusive') AND
            (? IS NULL OR julianday(?) IS NULL OR julianday(updated_at) IS NULL OR
             julianday(updated_at)>julianday(?))
            ORDER BY error_code='verification_required' DESC LIMIT 1""",
            (current['cleared_at'], current['cleared_at'], current['cleared_at'])).fetchone():
        # This also covers an old failure to persist invalid authentication.
        # No reliable post-challenge manual-success receipt existed in that schema.
        require_manual(conn, reason=pending['error_code'], source='legacy_monitor' if created else 'monitor_recovery')
    return conn.execute('SELECT * FROM browser_auth_guard WHERE id=1').fetchone()


def is_locked(conn):
    row = conn.execute('SELECT required FROM browser_auth_guard WHERE id=1').fetchone()
    return row is None or bool(row['required'])
