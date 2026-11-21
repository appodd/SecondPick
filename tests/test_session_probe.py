import asyncio
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from contextlib import asynccontextmanager

import pytest
from playwright.async_api import async_playwright

from shopping_agent.browser import session_probe as module
from shopping_agent.browser.monitor_auth import load_monitor_login
from shopping_agent.browser_jobs import BrowserJobStore
from shopping_agent.config import AppConfig, MonitorEngineConfig
from shopping_agent.db import connect, create_research_task
from shopping_agent.goofish_browser import CredentialError
from shopping_agent.monitoring import MonitorStore
from shopping_agent.browser.monitor_auth import save_monitor_login, MONITOR_STATE_NAME
import os


def fixture(tmp_path):
    source = tmp_path / 'synthetic.json'
    source.write_text(json.dumps({'cookies': [{'name': 'test', 'value': 'not-a-real-secret', 'domain': '.goofish.com', 'path': '/'}]}))
    cfg = AppConfig(database_path=tmp_path / 'test.sqlite', browser_profile_dir=tmp_path / 'profile',
                    monitor_engine=MonitorEngineConfig(state_file=source, browser_channel='chromium'))
    return BrowserJobStore(cfg), source


@pytest.mark.parametrize('phase,reason,expected', [
    ('verified', 'positive_account_evidence', 'verified'),
    ('invalid', 'session_expired', 'invalid'),
    ('verification_required', 'platform_verification', 'unknown'),
    ('unknown', 'requests_blocked', 'unknown'),
])
def test_saved_credentials_and_conservative_results_preserve_snapshot(tmp_path, phase, reason, expected):
    store, source = fixture(tmp_path)
    before = source.read_bytes()
    seen = []
    async def check(config, payload):
        seen.append(payload)
        return phase, reason
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    assert len(seen) == 1 and json.loads(seen[0])['origins'] == []
    assert store.status()['auth_status'] == expected
    assert store.status()['session_check']['phase'] == phase
    assert store.status()['session_check']['checked_at']
    assert source.read_bytes() == before
    if phase == 'verified':
        assert store.status()['session_check']['verified_at']
        assert load_monitor_login(store.config)[0] == seen[0]
        source.write_text(before.decode().replace('not-a-real-secret', 'changed-synthetic-cookie'))
    with pytest.raises(CredentialError):
        load_monitor_login(store.config)


@pytest.mark.parametrize('problem', ['missing', 'malformed', 'decrypt', 'timeout', 'network', 'changed'])
def test_failure_never_deletes_or_overwrites_snapshot(tmp_path, monkeypatch, problem):
    store, source = fixture(tmp_path)
    if problem == 'missing':
        source.unlink()
    if problem == 'malformed':
        source.write_text('not json')
    if problem == 'decrypt':
        def fail(config):
            raise CredentialError('synthetic decryption failure')
        monkeypatch.setattr(module, 'read_monitor_login', fail)
    before = source.read_bytes() if source.exists() else None
    async def check(config, payload):
        if problem == 'timeout':
            await asyncio.sleep(10)
        if problem == 'network':
            raise OSError('https://private.invalid/?cookie=not-a-real-secret')
        if problem == 'changed':
            source.write_text(before.decode().replace('not-a-real-secret', 'new-synthetic-cookie'))
        return 'verified', 'positive_account_evidence'
    asyncio.run(module.SavedSessionVerifier(store, check=check, timeout=.01).run())
    assert store.status()['auth_status'] == 'unknown'
    assert store.status()['session_check']['phase'] == 'unknown'
    if problem != 'changed':
        assert (source.read_bytes() if source.exists() else None) == before
    assert 'private.invalid' not in json.dumps(store.status())
    assert 'not-a-real-secret' not in json.dumps(store.status())


def test_single_start_persistent_cooldown_and_prior_verification_require_manual_action(tmp_path):
    store, _ = fixture(tmp_path)
    calls = []
    async def check(*args):
        calls.append(True)
        return 'verified', 'positive_account_evidence'
    async def run():
        verifier = module.SavedSessionVerifier(store, check=check)
        verifier.start(); verifier.start()
        await verifier.task
        verifier.start()
        # Read-only status cannot create a task or trigger another request.
        for _ in range(10):
            store.status()
        assert len(calls) == 1
        verifier.start(explicit=True)
        await verifier.task
        assert len(calls) == 1 and store.status()['auth_status'] == 'verified'
        store.recover_interrupted()
        another = module.SavedSessionVerifier(store, check=check)
        another.start()
        await another.task
        assert len(calls) == 1 and store.status()['auth_status'] == 'unknown'
        assert store.status()['session_check']['reason'] == 'rate_limited'
        with store.transaction() as conn:
            conn.execute("UPDATE browser_session_check SET phase='verification_required',attempted_at=NULL WHERE id=1")
            conn.execute("UPDATE browser_auth SET state='invalid' WHERE id=1")
        store.recover_interrupted()
        blocked = module.SavedSessionVerifier(store, check=check)
        blocked.start(explicit=True)
        await blocked.task
        assert len(calls) == 1
        assert store.status()['session_check']['phase'] == 'verification_required'
    asyncio.run(run())


@pytest.mark.parametrize('later_result', ['invalid', 'verification_required'])
def test_recent_manual_verification_is_reused_before_explicit_recheck(tmp_path, later_result):
    store, source = fixture(tmp_path)
    store.require_manual(source='monitor_engine')
    revision = store.manual_guard_revision()
    job = store.create_login()
    assert store.claim(job['id'])
    store.update(job['id'], stage='verifying_login')
    payload, _, _ = module.read_monitor_login(store.config)
    store.complete_manual_login(job['id'], snapshot_fingerprint=module.credential_fingerprint(payload),
                                guard_revision=revision)
    store.finish(job['id'], 'completed', {'authenticated': True})
    before = store.status()
    snapshot = source.read_bytes()
    calls = []

    async def check(_config, received):
        calls.append(received)
        return later_result, 'test_rejection'

    async def run():
        verifier = module.SavedSessionVerifier(store, check=check)
        verifier.start(explicit=True)
        await verifier.task
        assert calls == []
        assert store.status() == before
        assert load_monitor_login(store.config)[0] == payload

        expired = (datetime.now(timezone.utc) - timedelta(seconds=module.COOLDOWN + 1)).isoformat()
        with store.transaction() as conn:
            conn.execute('UPDATE browser_session_check SET verified_at=? WHERE id=1', (expired,))
        verifier.start(explicit=True)
        await verifier.task
        assert calls == [payload]
        status = store.status()
        assert status['auth_status'] == ('invalid' if later_result == 'invalid' else 'unknown')
        assert status['session_check']['phase'] == later_result
        assert status['manual_requirement']['required'] == (later_result == 'verification_required')
        assert source.read_bytes() == snapshot
        with pytest.raises(CredentialError):
            load_monitor_login(store.config)

    asyncio.run(run())


def test_late_result_cannot_overwrite_manual_login(tmp_path):
    store, _ = fixture(tmp_path)
    async def check(*args):
        store.set_auth('invalid')
        return 'verified', 'positive_account_evidence'
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    assert store.status()['auth_status'] == 'invalid'
    with pytest.raises(CredentialError):
        load_monitor_login(store.config)


def test_worker_rechecks_authorization_after_reading_snapshot(tmp_path, monkeypatch):
    from shopping_agent.browser import monitor_auth
    store, _ = fixture(tmp_path)
    async def check(*args):
        return 'verified', 'positive_account_evidence'
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    original = monitor_auth.read_monitor_login
    def changed(config):
        result = original(config)
        store.set_auth('invalid')
        return result
    monkeypatch.setattr(monitor_auth, 'read_monitor_login', changed)
    with pytest.raises(CredentialError):
        monitor_auth.load_monitor_login(store.config)


def test_snapshot_read_failure_after_security_signal_does_not_erase_rejection(tmp_path):
    store, source = fixture(tmp_path)
    async def check(*args):
        source.write_text('changed by the synthetic test, not by the verifier')
        return 'verification_required', 'platform_verification'
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    assert store.status()['auth_status'] == 'unknown'
    assert store.status()['session_check']['phase'] == 'verification_required'


@pytest.mark.skipif(os.name != 'nt', reason='DPAPI is Windows-only')
def test_automatic_validation_uses_same_encrypted_snapshot_as_worker(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'encrypted.sqlite', browser_profile_dir=tmp_path/'profile')
    cfg.browser_profile_dir.mkdir()
    store = BrowserJobStore(cfg)
    class Context:
        async def cookies(self):
            return [{'name': 'test', 'value': 'synthetic-encrypted-cookie', 'domain': '.goofish.com', 'path': '/'}]
    asyncio.run(save_monitor_login(Context(), cfg.browser_profile_dir))
    source = cfg.browser_profile_dir/MONITOR_STATE_NAME
    before = source.read_bytes()
    seen = []
    async def check(config, payload):
        seen.append(payload)
        return 'verified', 'positive_account_evidence'
    store.recover_interrupted()
    with pytest.raises(CredentialError):
        load_monitor_login(cfg)
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    assert load_monitor_login(cfg)[0] == seen[0]
    assert source.read_bytes() == before and b'synthetic-encrypted-cookie' not in before


@pytest.mark.skipif(os.name != 'nt', reason='DPAPI is Windows-only')
def test_real_decryption_failure_keeps_corrupted_snapshot_and_never_launches_browser(tmp_path):
    cfg = AppConfig(database_path=tmp_path/'corrupted.sqlite', browser_profile_dir=tmp_path/'profile')
    cfg.browser_profile_dir.mkdir()
    source = cfg.browser_profile_dir/MONITOR_STATE_NAME
    source.write_bytes(b'synthetic-not-a-dpapi-blob')
    store = BrowserJobStore(cfg)
    async def forbidden(*args):
        pytest.fail('A corrupt snapshot must not reach the browser')
    asyncio.run(module.SavedSessionVerifier(store, check=forbidden).run())
    assert store.status()['auth_status'] == 'unknown'
    assert store.status()['session_check']['reason'] == 'snapshot_unavailable'
    assert source.read_bytes() == b'synthetic-not-a-dpapi-blob'


def test_lifespan_recovers_saved_account_but_keeps_original_window_paused(tmp_path):
    from fastapi.testclient import TestClient
    from shopping_agent.web.app import create_app
    store, source = fixture(tmp_path)
    config = tmp_path/'config.toml'
    config.write_text(f'database_path="{store.config.database_path.as_posix()}"\n'
        f'browser_profile_dir="{store.config.browser_profile_dir.as_posix()}"\n[monitor_engine]\nenabled=true\n'
        f'state_file="{source.as_posix()}"\nwork_dir="{(tmp_path/"engine").as_posix()}"\n')
    calls = []
    collection_calls = []
    async def check(config, payload):
        calls.append(payload)
        return 'verified', 'positive_account_evidence'
    class NoCollection:
        def run(self, *args):
            collection_calls.append(args)
            raise RuntimeError('No collection may be automatically dispatched')
    app = create_app(config, tmp_path/'settings.json')
    app.state.session_probe = check; app.state.monitor_engine = NoCollection()
    with TestClient(app, base_url='http://127.0.0.1') as client:
        app.state.monitor_coordinator.shutdown()
        research = app.state.project_research
        task = research.create('synthetic', 'controller', 300, [], [], 2, False)['id']
        mid = research.create_window(task, 'ongoing', 'ongoing', None,
            dict(keyword='controller', max_pages=1, max_items=2, interval_seconds=60, collect_seller_profiles=False))['monitor_id']
        original = research.windows(task)['items'][0]['runs'][0]['id']
    # Force the cooldown to have elapsed, without sleeping or touching a real DB.
    with store.transaction() as conn:
        conn.execute('UPDATE browser_session_check SET attempted_at=? WHERE id=1',
                     ((datetime.now(timezone.utc)-timedelta(minutes=6)).isoformat(),))
    restarted = create_app(config, tmp_path/'settings.json')
    restarted.state.session_probe = check; restarted.state.monitor_engine = NoCollection()
    with TestClient(restarted, base_url='http://127.0.0.1') as client:
        # Calls across two starts are bounded; GETs never create more checks.
        import time
        for _ in range(50):
            state = client.get('/api/browser/status').json()
            if state['auth_status'] == 'verified':
                break
            time.sleep(.01)
        assert state['auth_status'] == 'verified' and len(calls) == 2
        window = restarted.state.project_research.windows(task)['items'][0]
        assert window['monitor']['id'] == mid and window['monitor']['state'] == 'paused'
        assert len(window['runs']) == 1 and window['runs'][0]['id'] == original
        for _ in range(4):
            client.get('/api/browser/status')
        assert len(calls) == 2
        assert collection_calls == []
        restarted.state.monitor_coordinator.shutdown()
        response = client.post(f'/api/tasks/{task}/monitors/{mid}/resume')
        assert response.status_code == 200
        runs = restarted.state.project_research.windows(task)['items'][0]['runs']
        assert len(runs) == 1 and runs[0]['id'] == original
        assert restarted.state.monitor_store.list(task)[0]['state'] == 'waiting'
        assert collection_calls == []


def test_auto_verified_login_does_not_resume_monitors_or_change_history(tmp_path):
    store, _ = fixture(tmp_path)
    monitors = MonitorStore(store.config)
    with connect(store.config.database_path) as conn:
        task = create_research_task(conn, 'synthetic', 'controller', '')
    monitor = monitors.create(task, keyword='controller', confirmed=True)
    monitors.recover_interrupted()
    store.recover_interrupted()
    async def check(*args):
        return 'verified', 'positive_account_evidence'
    before = monitors.list(task)
    asyncio.run(module.SavedSessionVerifier(store, check=check).run())
    assert store.status()['auth_status'] == 'verified'
    assert monitors.list(task) == before and before[0]['state'] == 'paused'
    assert monitors.claim_due() is None
    with connect(store.config.database_path) as conn:
        assert conn.execute('SELECT COUNT(*) FROM browser_jobs').fetchone()[0] == 0


@pytest.mark.parametrize('text,frames,expected', [
    ('退出登录', [], 'verified'), ('我买到的 我卖出的', [], 'verified'),
    ('登录 我买到的 我卖出的', [], 'unknown'), ('登录', [], 'unknown'),
    ('请重新登录', [], 'invalid'), ('登录已过期', [], 'invalid'),
    ('安全验证 退出登录', [], 'verification_required'),
    ('退出登录', ['https://passport.goofish.com/mini_login'], 'invalid'),
    ('', [], 'unknown'),
])
def test_positive_evidence_and_error_priority(text, frames, expected):
    assert module.classify(text, frames)[0] == expected


def test_request_policy_rejects_redirects_wrong_types_and_deceptive_urls():
    policy = module.RequestPolicy()
    frame = SimpleNamespace(); page = SimpleNamespace(main_frame=frame); frame.page = page; policy.page = page
    def request(url, kind='script', method='GET', **kw):
        return SimpleNamespace(url=url, resource_type=kind, method=method, frame=frame, redirected_from=None, **kw)
    assert policy.allowed(request(module.PERSONAL, 'document'))
    assert not policy.allowed(request(module.PERSONAL, 'document'))
    assert policy.allowed(request('https://www.goofish.com/assets/app.js'))
    for url, kind, method in [
        ('https://www.goofish.com/assets/app.js', 'fetch', 'GET'),
        ('https://www.goofish.com/assets/app.js', 'script', 'POST'),
        ('https://www.goofish.com/assets/../item.js', 'script', 'GET'),
        ('https://www.goofish.com.evil.test/assets/app.js', 'script', 'GET'),
        ('https://www.goofish.com/assets/app.js?token=secret', 'script', 'GET'),
        ('https://h5api.m.goofish.com/h5/mtop.idle.web.user.page.head/1.0/', 'xhr', 'GET'),
    ]:
        assert not policy.allowed(request(url, kind, method))
    policy.stopped = True
    assert not policy.allowed(request('https://www.goofish.com/assets/app.js'))


def test_chromium_actually_aborts_business_traffic_and_sockets(monkeypatch):
    """Real Chromium routing, synthetic document, zero external transport.

    Only allowed resources are fulfilled locally. Denied traffic uses the native
    route.abort(), not a mock; the dead loopback proxy is an additional boundary.
    """
    audit = []
    monkeypatch.setattr(module, 'emit', lambda event, **fields: audit.append((event, fields)))
    async def run():
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(proxy={'server': 'http://127.0.0.1:9'})
            context = await browser.new_context(service_workers='block')
            policy = module.RequestPolicy()
            failures = []
            context.on('requestfailed', lambda req: failures.append(req.resource_type))
            html = '''<body>synthetic account shell<script>
            for (const api of ['mtop.taobao.idlemtopsearch.pc.search','mtop.taobao.idle.pc.detail',
              'mtop.idle.web.user.page.head','mtop.idle.web.xyh.item.list','mtop.idle.web.trade.rate.list']) {
                fetch('https://h5api.m.goofish.com/h5/'+api+'/1.0/').catch(()=>{});
            }
            let x=new XMLHttpRequest();x.open('GET','/dynamic');x.send();
            navigator.sendBeacon('/beacon','synthetic');
            new WebSocket('wss://www.goofish.com/socket');
            let img=new Image();img.src='/image.png';
            window.open('https://www.goofish.com/item?id=synthetic');
            </script></body>'''
            async def route(native):
                async def fulfill():
                    await native.fulfill(status=200, content_type='text/html; charset=utf-8', body=html)
                await policy.route(SimpleNamespace(request=native.request, continue_=fulfill, abort=native.abort))
            await context.route('**/*', route)
            await context.route_web_socket('**/*', policy.websocket)
            page = await context.new_page(); policy.page = page
            await page.goto(module.PERSONAL)
            await page.wait_for_timeout(500)
            assert failures.count('fetch') >= 5
            assert 'xhr' in failures and 'image' in failures and 'ping' in failures
            assert any(fields.get('request_type') == 'websocket' and fields['allowed'] is False for _, fields in audit)
            assert all(fields['allowed'] is False for _, fields in audit if fields.get('request_type') != 'document')
            assert policy.blocked >= 9
            await context.close(); await browser.close()
    asyncio.run(run())
    assert 'synthetic' not in json.dumps(audit)
    assert 'mtop' not in json.dumps(audit)


@pytest.mark.parametrize('text,status,expected', [
    ('退出登录', 200, 'verified'), ('安全验证 退出登录', 200, 'verification_required'),
    ('登录已过期', 200, 'invalid'), ('登录', 200, 'unknown'), ('退出登录', 503, 'unknown'),
    ('安全验证', 403, 'verification_required'), ('普通错误', 403, 'unknown'),
])
def test_real_probe_with_synthetic_page_clean_context_and_cleanup(tmp_path, monkeypatch, text, status, expected):
    store, source = fixture(tmp_path)
    payload, _, _ = module.read_monitor_login(store.config)
    launches, contexts, audit = [], [], []
    monkeypatch.setattr(module, 'emit', lambda event, **fields: audit.append((event, fields)))
    @asynccontextmanager
    async def factory():
        async with async_playwright() as native:
            class Browser:
                def __init__(self, browser):
                    self.browser = browser
                async def new_context(self, **kwargs):
                    contexts.append(kwargs)
                    context = await self.browser.new_context(**kwargs)
                    original = context.route
                    async def install(pattern, callback):
                        async def route(real):
                            async def fulfill():
                                await real.fulfill(status=status, content_type='text/html; charset=utf-8', body=f'''<body>{text}<script>
                                    if(typeof RTCPeerConnection!=='undefined'||typeof Worker!=='undefined') document.body.innerText='unsafe transports';
                                    fetch("/blocked-account-info").catch(()=>{{}})</script></body>''')
                            await callback(SimpleNamespace(request=real.request, continue_=fulfill, abort=real.abort))
                        await original(pattern, route)
                    context.route = install
                    return context
                async def close(self):
                    await self.browser.close()
                    # Auxiliary cleanup must not replace an explicit platform result.
                    raise RuntimeError('synthetic cleanup failure')
            class Chromium:
                async def launch(self, **kwargs):
                    launches.append(kwargs)
                    return Browser(await native.chromium.launch(**kwargs, proxy={'server':'http://127.0.0.1:9'}))
            yield SimpleNamespace(chromium=Chromium())
    monkeypatch.setattr(module, 'async_playwright', factory)
    phase, reason = asyncio.run(module.probe(store.config, payload))
    assert phase == expected
    assert len(launches) == len(contexts) == 1 and launches[0]['headless'] is True
    assert contexts[0]['storage_state'] == json.loads(payload)
    assert contexts[0]['service_workers'] == 'block'
    assert not store.config.browser_profile_dir.exists()
    if text == '登录' and status == 200:
        assert reason == 'requests_blocked'
    assert all('cookie' not in json.dumps(fields) for _, fields in audit)
