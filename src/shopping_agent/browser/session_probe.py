"""Single-account, deny-by-default saved-session check. Never a collector."""
import asyncio
from contextlib import suppress
from datetime import datetime, timedelta
import json
import re
from urllib.parse import urlsplit
import uuid

from playwright.async_api import async_playwright

from shopping_agent.browser.monitor_auth import read_monitor_login, credential_fingerprint
from shopping_agent.browser.session import _is_access_blocked, _is_login_required, _visible_frame_urls
from shopping_agent.browser_collection import verified_login
from shopping_agent.db import utc_now_iso
from shopping_agent.goofish_browser import CredentialError
from shopping_agent.goofish_browser import (browser_compatibility_options, protected_context_options,
                                          protected_launch_options, worker_browser_channel)
from shopping_agent.workbench_lifecycle import emit
from shopping_agent.browser.auth_guard import ensure_guard, require_manual
from shopping_agent.browser.session_probe_diagnostics import resource_metadata, reference_fingerprint, DocumentReferences, MAX_HTML_BYTES

PERSONAL = 'https://www.goofish.com/personal'
TIMEOUT = 20
COOLDOWN = 300


def request_location(raw):
    """Fixed diagnostic categories only; never retain arbitrary URL segments."""
    try:
        url = urlsplit(raw)
        hosts = {'www.goofish.com', 'g.alicdn.com', 'h5api.m.goofish.com'}
        origin = (url.scheme + '://' + url.hostname
                  if url.scheme in {'https', 'wss'} and url.hostname in hosts else '<redacted>')
        if url.hostname == 'www.goofish.com' and url.path == '/personal':
            path = '/personal'
        else:
            path = '/<redacted>'
            for prefix in ('/assets/', '/code/lib/', '/app/', '/h5/'):
                if url.path.startswith(prefix):
                    path = prefix + '<redacted>'
                    break
        return dict(origin=origin, path=path)
    except Exception:
        return dict(origin='<redacted>', path='/<redacted>')


class RequestPolicy:
    """No dynamic APIs, credentials in URLs, redirects, frames or popup traffic.

    Static allowlist is deliberately small. Missing assets are not a reason to
    extend it automatically; a site depending on other traffic remains unknown.
    """
    def __init__(self):
        self.page = None
        self.navigated = False
        self.stopped = False
        self.blocked = 0
        self.logged = 0
        self.request_seq = 0
        self.requests = {}
        self.observed = []
        self.response_sequences = set()
        self.reference_keys = {}

    async def document_evidence(self, response):
        """Inspect the already-received body; diagnostics never affect auth."""
        if response is None:
            return
        try:
            body = await asyncio.wait_for(response.body(), timeout=.5)
            if len(body) > MAX_HTML_BYTES:
                emit('session_probe_document', phase='document', reason='html_size_limit',
                     dom_content_loaded=True)
                return
            parser = DocumentReferences(PERSONAL)
            parser.feed(body.decode('utf-8', errors='replace'))
            refs = parser.fingerprints()
            text = ' '.join(parser.text)
            phase, _ = classify(text, [])
            emit('session_probe_document', phase='document', dom_content_loaded=True,
                 direct_script_count=sum(kind == 'script' for _, kind in refs),
                 direct_stylesheet_count=sum(kind == 'stylesheet' for _, kind in refs),
                 static_request_count=sum(r['resource_type'] in {'script', 'stylesheet'} for r in self.observed),
                 static_blocked_count=sum(r['resource_type'] in {'script', 'stylesheet'} and not r['allowed'] for r in self.observed),
                 static_response_count=sum(r['resource_type'] in {'script', 'stylesheet'} and r['request_seq'] in self.response_sequences for r in self.observed),
                 app_initialization='unknown',
                 html_positive_marker=phase == 'verified',
                 html_expired_marker=phase == 'invalid', html_challenge_marker=phase == 'verification_required')
            for record in self.observed:
                if record['resource_type'] in {'script', 'stylesheet'}:
                    direct = (self.reference_keys.get(record['request_seq']), record['resource_type']) in refs
                    emit('session_probe_dependency', **record, phase='dependency',
                         direct_html_reference=direct,
                         dependency_source='html_direct' if direct else 'unknown')
        except Exception:
            emit('session_probe_document', phase='document', reason='html_evidence_unavailable',
                 dom_content_loaded=True)

    def diagnostic_reason(self, request, allowed, navigated):
        """Explain the existing decision, without making an admission decision."""
        if allowed:
            return 'personal_navigation' if request.resource_type == 'document' else 'static_allowlist'
        try:
            url = urlsplit(request.url)
            if self.stopped:
                return 'probe_stopped'
            if request.method != 'GET':
                return 'method_not_allowed'
            if url.scheme != 'https' or url.port not in (None, 443):
                return 'scheme_or_port_not_allowed'
            if url.username or url.password:
                return 'url_credentials_present'
            if url.query:
                return 'url_query_present'
            if url.fragment:
                return 'url_fragment_present'
            if request.frame.page is not self.page or request.frame is not self.page.main_frame:
                return 'frame_or_popup_not_allowed'
            if request.resource_type == 'document':
                if navigated or request.redirected_from is not None:
                    return 'repeat_navigation_or_redirect'
                return 'navigation_not_allowlisted'
            if request.resource_type not in {'script', 'stylesheet'}:
                return 'resource_type_not_allowed'
            return 'static_url_not_allowlisted'
        except Exception:
            return 'request_metadata_unavailable'

    def response(self, response):
        record = self.requests.pop(response.request, None)
        if record is not None:
            self.response_sequences.add(record['request_seq'])
            emit('session_probe_response', **record, phase='response', http_status=response.status)

    def allowed(self, request):
        if self.stopped or request.method != 'GET':
            return False
        try:
            url = urlsplit(request.url)
            if url.scheme != 'https' or url.port not in (None, 443) or url.username or url.password or url.query or url.fragment:
                return False
            if request.frame.page is not self.page or request.frame is not self.page.main_frame:
                return False
            if request.resource_type == 'document':
                if self.navigated or request.redirected_from is not None or request.url != PERSONAL:
                    return False
                self.navigated = True
                return True
            # Only static scripts/styles in explicit directories. XHR/fetch,
            # images, fonts, workers, ping/beacon and every other type are denied.
            paths = {'www.goofish.com': ('/assets/',), 'g.alicdn.com': ('/code/lib/', '/app/')}
            suffix = '.js' if request.resource_type == 'script' else '.css' if request.resource_type == 'stylesheet' else None
            return bool(suffix and url.hostname in paths and url.path.startswith(paths[url.hostname])
                        and re.fullmatch(r'/[A-Za-z0-9_./@-]+', url.path)
                        and '..' not in url.path and url.path.endswith(suffix))
        except Exception:
            return False

    async def route(self, route):
        navigated = self.navigated
        allowed = self.allowed(route.request)
        self.request_seq += 1
        if not allowed:
            self.blocked += 1
        if self.logged < 100:
            kind = route.request.resource_type
            kind = kind if kind in {'document', 'stylesheet', 'image', 'media', 'font', 'script',
                                   'texttrack', 'xhr', 'fetch', 'eventsource', 'websocket',
                                   'manifest', 'ping', 'other'} else 'other'
            method = route.request.method
            record = dict(request_seq=self.request_seq, request_type=kind, resource_type=kind,
                          method=method if method in {'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'} else 'OTHER',
                          **request_location(route.request.url), **resource_metadata(route.request.url), allowed=allowed,
                          reason=self.diagnostic_reason(route.request, allowed, navigated))
            emit('session_probe_request', **record, phase='request')
            self.observed.append(record)
            self.reference_keys[self.request_seq] = reference_fingerprint(route.request.url)
            if allowed:
                self.requests[route.request] = record
            self.logged += 1
        if allowed:
            with suppress(Exception):
                await route.continue_()
        else:
            with suppress(Exception):
                await route.abort('blockedbyclient')

    async def websocket(self, socket):
        self.blocked += 1
        self.request_seq += 1
        if self.logged < 100:
            emit('session_probe_request', request_seq=self.request_seq, phase='request',
                 request_type='websocket', resource_type='websocket',
                 **request_location(socket.url), **resource_metadata(socket.url),
                 allowed=False, reason='websocket_not_allowed')
            self.logged += 1
        with suppress(Exception):
            await socket.close()


def classify(text, frames):
    if _is_access_blocked(text, frames):
        return 'verification_required', 'platform_verification'
    # A generic "sign in" button can be the unhydrated shell when account XHR
    # is blocked. It is not proof that saved credentials have expired.
    if _is_login_required('xianyu', frames) or any(marker in text for marker in ('登录已失效', '登录已过期', '会话已过期', '请重新登录')):
        return 'invalid', 'session_expired'
    if verified_login(text, frames):
        return 'verified', 'positive_account_evidence'
    return 'unknown', 'no_positive_evidence'


async def _probe(config, payload, observed):
    policy = RequestPolicy()
    # Fresh non-persistent context; no browser profile, extension, service worker,
    # tracing, downloads, cookie export or snapshot write.
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(**protected_launch_options(
            worker_browser_channel(config.monitor_engine.browser_channel)))
        try:
            context = await browser.new_context(**protected_context_options(
                json.loads(payload), browser_compatibility_options()))
            try:
                # These transports are not covered by HTTP routing. They have
                # no role in a read-only account-page check, including workers
                # that could create their own transport globals.
                await context.add_init_script("""for (const name of ['WebTransport','RTCPeerConnection',
                    'webkitRTCPeerConnection','Worker','SharedWorker']) {
                    Object.defineProperty(globalThis,name,{value:undefined,writable:false,configurable:false});
                }""")
                await context.route('**/*', policy.route)
                await context.route_web_socket('**/*', policy.websocket)
                page = await context.new_page()
                policy.page = page
                context.on('response', policy.response)
                async def dismiss(dialog):
                    with suppress(Exception):
                        await dialog.dismiss()
                page.on('dialog', dismiss)
                async def close_popup(popup):
                    with suppress(Exception):
                        await popup.close()
                page.on('popup', close_popup)
                try:
                    response = await page.goto(PERSONAL, wait_until='domcontentloaded', timeout=12000)
                except Exception:
                    if policy.blocked:
                        return 'unknown', 'requests_blocked'
                    raise
                status = response.status if response else None
                await policy.document_evidence(response)
                if page.url != PERSONAL:
                    return 'unknown', 'navigation_not_confirmed'
                if status != 200:
                    # HTTP errors alone are never authentication evidence, but
                    # an explicit security challenge remains a stop signal.
                    text = await page.locator('body').inner_text(timeout=1500)
                    if _is_access_blocked(text, await _visible_frame_urls(page)):
                        observed[:] = ['verification_required', 'platform_verification']
                        return tuple(observed)
                    return 'unknown', 'navigation_not_confirmed'
                # Bounded observation of existing UI only; never click or submit.
                for _ in range(8):
                    text = await page.locator('body').inner_text(timeout=1500)
                    phase, reason = classify(text, await _visible_frame_urls(page))
                    emit('session_probe_dom', phase='dom', positive_marker=phase == 'verified',
                         expired_marker=phase == 'invalid', challenge_marker=phase == 'verification_required')
                    if phase != 'unknown':
                        if phase in {'invalid', 'verification_required'}:
                            observed[:] = [phase, reason]
                        return phase, reason
                    await asyncio.sleep(.25)
                return 'unknown', 'requests_blocked' if policy.blocked else 'no_positive_evidence'
            finally:
                policy.stopped = True
                with suppress(Exception):
                    await asyncio.wait_for(context.close(), timeout=2)
        finally:
            policy.stopped = True
            with suppress(Exception):
                await asyncio.wait_for(browser.close(), timeout=2)


async def probe(config, payload):
    observed = []
    try:
        return await _probe(config, payload, observed)
    except (Exception, asyncio.CancelledError):
        if observed:
            # Playwright-manager teardown must not erase a confirmed rejection.
            return tuple(observed)
        raise


class SavedSessionVerifier:
    def __init__(self, store, *, check=probe, timeout=TIMEOUT):
        self.store, self.check, self.timeout = store, check, timeout
        self.task = None
        self.started = False

    def start(self, *, explicit=False):
        if self.task and not self.task.done() or self.started and not explicit:
            return
        self.started = True
        self.task = asyncio.create_task(self.run())

    async def cancel(self):
        if self.task:
            if not self.task.done():
                self.task.cancel()
            try:
                await self.task
            except asyncio.CancelledError:
                pass

    async def shutdown(self):
        await self.cancel()

    async def run(self):
        config = self.store.config
        if not config.allow_login or 'xianyu' not in config.platforms:
            return
        generation = uuid.uuid4().hex
        now = utc_now_iso()
        with self.store.transaction() as conn:
            if ensure_guard(conn)['required']:
                return
            previous = conn.execute('SELECT * FROM browser_session_check WHERE id=1').fetchone()
            if previous['phase'] in {'invalid', 'verification_required'}:
                return
            if conn.execute("SELECT 1 FROM browser_jobs WHERE state IN ('queued','running')").fetchone():
                return
            if conn.execute("SELECT 1 FROM monitors WHERE state='running'").fetchone():
                return
            auth = conn.execute('SELECT state FROM browser_auth WHERE id=1').fetchone()['state']
            verified = auth == 'verified' and previous['phase'] in {'verified', 'manual'}
            cutoff = datetime.fromisoformat(now) - timedelta(seconds=COOLDOWN)
            verified_at = previous['verified_at']
            # A recent successful manual login already checked the saved session.
            # Keep its authorization when an explicit check follows immediately.
            if verified and verified_at and datetime.fromisoformat(verified_at) > cutoff:
                return
            # Persistent timestamp prevents restart loops from repeatedly making
            # platform requests. GET status and browser refresh never start checks.
            attempted = previous['attempted_at']
            if attempted and datetime.fromisoformat(attempted) > cutoff:
                if verified:
                    return
                conn.execute("UPDATE browser_session_check SET phase='unknown',reason='rate_limited' WHERE id=1")
                conn.execute("UPDATE browser_auth SET state='unknown' WHERE id=1")
                return
            conn.execute("UPDATE browser_session_check SET generation=?,phase='checking',reason='',attempted_at=?,fingerprint=NULL WHERE id=1", (generation, now))
            conn.execute("UPDATE browser_auth SET state='unknown' WHERE id=1")
        emit('session_probe_started')
        fingerprint = None
        try:
            try:
                payload, _, _ = read_monitor_login(config)
                fingerprint = credential_fingerprint(payload)
            except CredentialError:
                phase, reason = 'unknown', 'snapshot_unavailable'
            else:
                phase, reason = await asyncio.wait_for(self.check(config, payload), timeout=self.timeout)
                if phase not in {'verified', 'invalid', 'verification_required', 'unknown'}:
                    phase, reason = 'unknown', 'check_failed'
                # A changed snapshot must be checked again; a late result must
                # never bless different cookies or overwrite a manual login.
                if phase not in {'invalid', 'verification_required'}:
                    current, _, _ = read_monitor_login(config)
                    if credential_fingerprint(current) != fingerprint:
                        phase, reason = 'unknown', 'snapshot_changed'
        except asyncio.CancelledError:
            self.finish(generation, 'unknown', 'check_cancelled', None)
            raise
        except (TimeoutError, asyncio.TimeoutError):
            phase, reason = 'unknown', 'check_timeout'
        except Exception:
            # Exceptions can contain URLs or credentials. Persist a category only.
            phase, reason = 'unknown', 'check_failed'
        self.finish(generation, phase, reason, fingerprint if phase == 'verified' else None)

    def finish(self, generation, phase, reason, fingerprint):
        now = utc_now_iso()
        with self.store.transaction() as conn:
            if ensure_guard(conn)['required']:
                return
            current = conn.execute('SELECT generation FROM browser_session_check WHERE id=1').fetchone()
            if current['generation'] != generation:
                return
            if conn.execute("SELECT 1 FROM browser_jobs WHERE state IN ('queued','running')").fetchone():
                phase, reason, fingerprint = 'unknown', 'manual_login_in_progress', None
            state = 'verified' if phase == 'verified' else 'invalid' if phase == 'invalid' else 'unknown'
            if phase == 'verification_required':
                require_manual(conn, reason='verification_required', source='session_probe')
            else:
                conn.execute('UPDATE browser_auth SET state=? WHERE id=1', (state,))
            conn.execute("""UPDATE browser_session_check SET phase=?,reason=?,checked_at=?,
                verified_at=CASE WHEN ?='verified' THEN ? ELSE verified_at END,
                fingerprint=CASE WHEN ?='verification_required' THEN fingerprint ELSE ? END WHERE id=1""",
                         (phase, reason, now, phase, now, phase, fingerprint))
        emit('session_probe_finished', phase=phase, reason=reason)
