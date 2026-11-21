"""Cross-entry safety latch tests. Synthetic cookies/browser and isolated DBs only."""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from shopping_agent.browser import session_probe, monitor_auth
from shopping_agent.browser_jobs import BrowserJobStore, BrowserJobCoordinator, BrowserJobError
from shopping_agent.browser_collection import BrowserCollectionBackend
from shopping_agent.config import AppConfig
from shopping_agent.db import connect, initialize, create_research_task
from shopping_agent.monitoring import MonitorStore, MonitorError
from shopping_agent.goofish_browser import CredentialError
from shopping_agent.web.app import create_app
from test_monitor_engine import engine


def snapshot_cookie(value):
    return {'name':'synthetic', 'value':value, 'domain':'.goofish.com', 'path':'/'}


def locked_store(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'db.sqlite', browser_profile_dir=tmp_path/'profile',
                    reports_dir=tmp_path/'reports', screenshots_dir=tmp_path/'shots')
    store = BrowserJobStore(cfg)
    store.set_auth('verified')
    with store.transaction() as conn:
        conn.execute("UPDATE browser_session_check SET phase='verified',attempted_at=? WHERE id=1",
                     ((datetime.now(timezone.utc)-timedelta(minutes=10)).isoformat(),))
    store.require_manual(source='monitor_engine')
    return store


def test_engine_rejection_blocks_start_restart_explicit_api_and_expired_cooldown(engine, tmp_path):
    value, monitor = engine
    store = BrowserJobStore(value.config)
    store.set_auth('verified')
    with store.transaction() as conn:
        conn.execute("UPDATE browser_session_check SET phase='verified',attempted_at=NULL WHERE id=1")
    monitor['keyword'] = 'risk-detail'
    outcome = value.run(monitor, __import__('threading').Event())
    assert outcome['error_code'] == 'verification_required'
    before = store.status()['manual_requirement']
    assert before['required'] and before['reason'] == 'verification_required' and before['source'] == 'monitor_engine'
    assert store.status()['session_check']['phase'] == 'verified'
    called = []
    async def forbidden(*args):
        called.append(True)
        return 'verified', 'positive_account_evidence'
    asyncio.run(session_probe.SavedSessionVerifier(store, check=forbidden).run())
    assert called == []
    store.set_auth('unknown')
    assert store.status()['manual_requirement'] == before
    with pytest.raises(BrowserJobError):
        store.set_auth('verified')
    with pytest.raises(CredentialError):
        monitor_auth.load_monitor_login(value.config)
    config = tmp_path/'app.toml'
    config.write_text(f'database_path="{value.config.database_path.as_posix()}"\n'
        f'browser_profile_dir="{(tmp_path/"profile").as_posix()}"\n'
        f'[monitor_engine]\nstate_file="{value.config.monitor_engine.state_file.as_posix()}"\n')
    app = create_app(config, tmp_path/'settings.json')
    app.state.session_probe = forbidden
    with TestClient(app, base_url='http://127.0.0.1') as client:
        for _ in range(3):
            status = client.get('/api/browser/status').json()
            assert status['manual_requirement'] == before
        response = client.post('/api/browser/session-check')
        assert response.status_code == 409 and response.json()['error']['code'] == 'manual_verification_required'
        assert called == []
    assert BrowserJobStore(value.config).status()['manual_requirement'] == before


@pytest.mark.parametrize('legacy', ['invalid_unknown', 'invalid_monitor', 'probe_challenge', 'lost_invalid_write'])
def test_legacy_migration_is_conservative_and_idempotent(tmp_path, legacy):
    cfg = AppConfig(database_path=tmp_path/'legacy.sqlite')
    initialize(cfg.database_path)
    with connect(cfg.database_path) as conn:
        task = create_research_task(conn, 'synthetic', 'controller', '')
    monitor = MonitorStore(cfg).create(task, keyword='controller', confirmed=True)
    with connect(cfg.database_path) as conn:
        conn.execute('DROP TABLE browser_auth_guard')
        conn.execute("UPDATE browser_auth SET state=? WHERE id=1", ('invalid' if legacy.startswith('invalid') else 'unknown',))
        conn.execute("UPDATE browser_session_check SET phase=? WHERE id=1", ('verification_required' if legacy=='probe_challenge' else 'verified',))
        if legacy in {'invalid_monitor','lost_invalid_write'}:
            conn.execute("UPDATE monitors SET error_code='verification_required' WHERE id=?", (monitor['id'],))
    store = BrowserJobStore(cfg)
    guard = store.status()['manual_requirement']
    assert guard['required'] and store.status()['auth_status'] == ('invalid' if legacy.startswith('invalid') else 'unknown')
    assert guard['source'] == {'invalid_unknown':'legacy_unknown','invalid_monitor':'legacy_monitor',
                               'probe_challenge':'legacy_session_probe','lost_invalid_write':'legacy_monitor'}[legacy]
    for _ in range(2):
        initialize(cfg.database_path)
        store.recover_interrupted()
    assert store.status()['manual_requirement'] == guard
    assert MonitorStore(cfg).list(task)[0]['state'] == 'paused'


def test_pending_probe_cannot_overwrite_new_latch(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'db.sqlite', browser_profile_dir=tmp_path/'profile')
    store = BrowserJobStore(cfg)
    async def check(*args):
        store.require_manual(source='monitor_engine')
        return 'verified', 'positive_account_evidence'
    # Avoid real snapshot I/O in this concurrency-only scenario.
    original = session_probe.read_monitor_login
    session_probe.read_monitor_login = lambda config: (b'{"cookies":[]}', 0, True)
    try:
        asyncio.run(session_probe.SavedSessionVerifier(store, check=check).run())
    finally:
        session_probe.read_monitor_login = original
    assert store.status()['manual_requirement']['required']
    assert store.status()['auth_status'] == 'unknown'


def test_old_invalid_writer_cannot_be_hidden_by_verified_probe_phase(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'db.sqlite')
    store = BrowserJobStore(cfg)
    store.set_auth('verified')
    with store.transaction() as conn:
        conn.execute("UPDATE browser_session_check SET phase='verified',attempted_at=NULL WHERE id=1")
        conn.execute("UPDATE browser_auth SET state='invalid' WHERE id=1")
    async def forbidden(*args):
        pytest.fail('Old invalid writers must not be followed by an automatic probe')
    asyncio.run(session_probe.SavedSessionVerifier(store, check=forbidden).run())
    assert store.status()['manual_requirement']['required']
    assert store.status()['manual_requirement']['source'] == 'legacy_unknown'
    assert store.status()['session_check']['phase'] == 'verified'


def test_monitor_result_persists_latch_even_if_engine_did_not(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'db.sqlite')
    store = BrowserJobStore(cfg)
    monitors = MonitorStore(cfg)
    with connect(cfg.database_path) as conn:
        tid = create_research_task(conn, 'synthetic', 'controller', '')
    mid = monitors.create(tid, keyword='controller', confirmed=True)['id']
    monitors.claim_due()
    monitors.finish(mid, {'error_code':'verification_required','imported':1})
    requirement = store.status()['manual_requirement']
    assert requirement['required'] and requirement['source'] == 'monitor_result'
    assert monitors.list(tid)[0]['state'] == 'needs_attention'
    assert monitors.claim_due() is None


class ManualContext:
    def __init__(self, store, scenario):
        self.store, self.scenario = store, scenario
        self.page = ManualPage(store, scenario)
        self.pages = [self.page]
    async def cookies(self):
        if self.scenario == 'new_challenge':
            self.store.require_manual(source='monitor_engine')
        return [snapshot_cookie('new-synthetic-login')]
    async def add_cookies(self, cookies):
        pass
    async def close(self):
        if self.scenario == 'cleanup_failure':
            raise RuntimeError('synthetic close failure')


class ManualPage:
    def __init__(self, store, scenario):
        self.store, self.scenario, self.calls = store, scenario, []
    async def goto(self, url, **kwargs):
        self.calls.append(url)  # Never makes a request.
    def is_closed(self):
        return self.scenario == 'closed' or getattr(self, 'closed_after_save', False)
    async def wait_for_timeout(self, value):
        pass
    def locator(self, selector):
        async def text():
            return '登录' if self.scenario == 'failed' else '退出登录'
        return SimpleNamespace(inner_text=text)


def install_manual_browser(monkeypatch, store, scenario, *, emulate_snapshot=False):
    from shopping_agent import browser_collection as module
    context = ManualContext(store, scenario)
    @asynccontextmanager
    async def factory():
        async def launch(*args, **kw):
            return context
        yield SimpleNamespace(chromium=SimpleNamespace(launch_persistent_context=launch))
    async def frames(*args):
        return []
    monkeypatch.setattr(module, 'async_playwright', factory)
    monkeypatch.setattr(module, '_visible_frame_urls', frames)
    if emulate_snapshot:
        # Platform-neutral state-flow tests inject the snapshot provider. The
        # dedicated Windows cases below exercise actual DPAPI persistence.
        import json
        from shopping_agent.goofish_browser import monitor_cookies
        async def save(context, directory):
            payload = json.dumps(monitor_cookies({'cookies':await context.cookies()}), separators=(',',':')).encode()
            monkeypatch.setattr(monitor_auth, 'read_monitor_login', lambda config: (payload,0,True))
            return monitor_auth.credential_fingerprint(payload)
        monkeypatch.setattr(module, 'save_monitor_login', save)
        async def save_legacy(*args):
            pass
        monkeypatch.setattr(module, 'save_session_cookies', save_legacy)
    if scenario == 'snapshot_failure':
        async def failed(*args):
            raise OSError('synthetic durable snapshot failure')
        monkeypatch.setattr(module, 'save_monitor_login', failed)
    if scenario in {'cancel_after_snapshot','close_after_snapshot'}:
        save = module.save_monitor_login
        async def interrupted(context_value, directory):
            receipt = await save(context_value, directory)
            if scenario == 'cancel_after_snapshot':
                store.update(store.status()['active_job']['id'], stop_requested=True)
            else:
                context.page.closed_after_save = True
            return receipt
        monkeypatch.setattr(module, 'save_monitor_login', interrupted)
    return context


@pytest.mark.skipif(os.name != 'nt', reason='Manual handoff uses Windows DPAPI')
@pytest.mark.parametrize('scenario', ['closed','cancelled','failed','snapshot_failure','state_failure','new_challenge','cleanup_failure','cancel_after_snapshot','close_after_snapshot','success'])
def test_real_manual_flow_only_unlocks_after_positive_evidence_and_durable_snapshot(tmp_path, monkeypatch, scenario):
    store = locked_store(tmp_path)
    before = store.status()['manual_requirement']
    store.config.browser_profile_dir.mkdir(parents=True)
    class OldContext:
        async def cookies(self):
            return [snapshot_cookie('old-synthetic-login')]
    asyncio.run(monitor_auth.save_monitor_login(OldContext(), store.config.browser_profile_dir))
    snapshot = store.config.browser_profile_dir/monitor_auth.MONITOR_STATE_NAME
    old_bytes = snapshot.read_bytes()
    if scenario == 'state_failure':
        with store.transaction() as conn:
            conn.execute("""CREATE TRIGGER reject_unlock BEFORE UPDATE OF required ON browser_auth_guard
                WHEN NEW.required=0 BEGIN SELECT RAISE(ABORT,'synthetic state failure'); END""")
    context = install_manual_browser(monkeypatch, store, scenario)
    job = store.create_login()
    assert store.claim(job['id'])
    if scenario not in {'closed','cancelled','failed','cleanup_failure'}:
        store.update(job['id'], verify_requested=True)
    async def exercise():
        task = asyncio.create_task(BrowserCollectionBackend().run(store.get(job['id']), store, store.config))
        for _ in range(100):
            if task.done() or store.get(job['id'])['stage'] == 'waiting_login':
                break
            await asyncio.sleep(.001)
        if scenario != 'success':
            assert store.status()['manual_requirement']['required']
        if scenario == 'failed':
            store.update(job['id'], verify_requested=True)
            for _ in range(100):
                if store.get(job['id'])['stage'] == 'login_not_verified':
                    break
                await asyncio.sleep(.01)
            assert store.get(job['id'])['stage'] == 'login_not_verified'
        if scenario in {'cancelled','failed','cleanup_failure'}:
            store.update(job['id'], stop_requested=True)
            task.cancel()
        if scenario == 'success':
            result = await task
            store.finish(job['id'], 'completed', result)
        else:
            with pytest.raises((Exception, asyncio.CancelledError)):
                await task
            store.finish(job['id'], 'cancelled' if scenario=='cancelled' else 'failed')
    asyncio.run(exercise())
    if scenario == 'success':
        assert not store.status()['manual_requirement']['required']
        assert store.status()['auth_status'] == 'verified'
        assert monitor_auth.load_monitor_login(store.config)[0]
    else:
        guard = store.status()['manual_requirement']
        assert guard['required'] and guard['reason'] == before['reason'] and guard['source'] == before['source']
        assert store.status()['auth_status'] == 'verified'
        store.recover_interrupted()
        called = []
        async def forbidden(*args):
            called.append(True)
            return 'verified', 'positive_account_evidence'
        asyncio.run(session_probe.SavedSessionVerifier(store, check=forbidden).run())
        assert called == []
        with pytest.raises(CredentialError):
            monitor_auth.load_monitor_login(store.config)
        if scenario in {'closed','cancelled','failed','snapshot_failure','cleanup_failure'}:
            assert snapshot.read_bytes() == old_bytes


@pytest.mark.skipif(os.name != 'nt', reason='Manual handoff uses Windows DPAPI')
def test_unlock_keeps_monitor_paused_until_user_resume(tmp_path, monkeypatch):
    cfg = AppConfig(database_path=tmp_path/'db.sqlite', browser_profile_dir=tmp_path/'profile',
                    reports_dir=tmp_path/'reports', screenshots_dir=tmp_path/'shots')
    store = BrowserJobStore(cfg)
    monitors = MonitorStore(cfg)
    with connect(cfg.database_path) as conn:
        tid = create_research_task(conn, 'synthetic', 'controller', '')
    mid = monitors.create(tid, keyword='controller', confirmed=True)['id']
    store.require_manual(source='monitor_engine')
    with pytest.raises(MonitorError):
        monitors.control(tid, mid, 'resume')
    assert monitors.list(tid)[0]['state'] == 'paused' and monitors.claim_due() is None
    install_manual_browser(monkeypatch, store, 'success')
    cfg.browser_profile_dir.mkdir()
    job = store.create_login(); store.claim(job['id']); store.update(job['id'], verify_requested=True)
    result = asyncio.run(BrowserCollectionBackend().run(store.get(job['id']), store, cfg))
    store.finish(job['id'], 'completed', result)
    initialize(cfg.database_path)
    assert not store.status()['manual_requirement']['required']
    assert monitors.list(tid)[0]['state'] == 'paused' and monitors.claim_due() is None
    assert monitors.control(tid, mid, 'resume')['state'] == 'waiting'


def test_coordinator_cancel_keeps_requirement_without_saving_snapshot(tmp_path, monkeypatch):
    import time
    store = locked_store(tmp_path)
    before = store.status()['manual_requirement']
    install_manual_browser(monkeypatch, store, 'cancelled')
    job = store.create_login()
    coordinator = BrowserJobCoordinator(store, BrowserCollectionBackend())
    try:
        coordinator.start(job['id'])
        for _ in range(200):
            if store.get(job['id'])['stage'] == 'waiting_login':
                break
            time.sleep(.01)
        assert store.get(job['id'])['stage'] == 'waiting_login'
        coordinator.cancel(job['id'])
        for _ in range(200):
            if store.get(job['id'])['state'] == 'cancelled':
                break
            time.sleep(.01)
        assert store.get(job['id'])['state'] == 'cancelled'
        store.recover_interrupted()
        assert store.status()['manual_requirement'] == before
        assert not (store.config.browser_profile_dir/monitor_auth.MONITOR_STATE_NAME).exists()
    finally:
        coordinator.shutdown()
