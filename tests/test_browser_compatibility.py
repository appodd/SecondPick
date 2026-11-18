"""Compatibility parity, without upstream imports, production data or transport."""
import ast
import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from playwright.async_api import async_playwright

from shopping_agent.browser import session_probe
from shopping_agent.config import AppConfig, MonitorEngineConfig
from shopping_agent.goofish_browser import (
    browser_compatibility_options, protected_context_options, protected_launch_options,
    protected_playwright, worker_browser_channel, monitor_cookies,
)


def test_reviewed_baseline_matches_pinned_upstream_effective_defaults():
    source = Path(__file__).resolve().parents[1]/'data/research/ai-goofish-monitor/src/scraper.py'
    if not source.exists():
        pytest.skip('Optional pinned engine checkout not installed')
    tree = ast.parse(source.read_text(encoding='utf-8'))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == '_default_context_options')
    upstream = ast.literal_eval(fn.body[0].value)
    # The old wrapper's exact allowlist, before this change.
    approved = ('user_agent', 'viewport', 'device_scale_factor', 'is_mobile',
                'has_touch', 'locale', 'timezone_id', 'color_scheme')
    assert browser_compatibility_options() == {k: upstream[k] for k in approved}
    assert 'geolocation' not in browser_compatibility_options()
    # Preserve the known legacy channel fallback in the worker's clean env.
    assert worker_browser_channel() == 'chrome'


@pytest.mark.parametrize('channel', ['chromium', 'chrome', 'msedge', None])
def test_channel_and_protection_are_shared_without_headers_or_mutable_defaults(channel):
    resolved = worker_browser_channel(channel)
    assert protected_launch_options(resolved)['channel'] == (channel or 'chrome')
    state = monitor_cookies({'cookies': [{'name': 'synthetic', 'value': 'not-real',
                            'domain': '.goofish.com', 'path': '/'}]})
    options = browser_compatibility_options()
    options.update(extra_http_headers={'Authorization': 'never-replay'}, geolocation={'latitude': 0},
                   permissions=['geolocation'], storage_state='never-read')
    context = protected_context_options(state, options)
    assert not {'extra_http_headers', 'geolocation'} & context.keys()
    assert context['permissions'] == [] and context['storage_state'] == state
    context['viewport']['width'] = 99
    context['storage_state']['cookies'].clear()
    assert browser_compatibility_options()['viewport']['width'] == options['viewport']['width'] == 412
    assert state['cookies']
    assert context['service_workers'] == 'block' and context['ignore_https_errors'] is False


def test_real_worker_and_probe_context_properties_and_conservative_result(tmp_path, monkeypatch):
    state = monitor_cookies({'cookies': [{'name': 'synthetic', 'value': 'not-real',
                            'domain': '.goofish.com', 'path': '/'}]})
    cfg = AppConfig(database_path=tmp_path/'isolated.sqlite',
                    monitor_engine=MonitorEngineConfig(browser_channel='chromium'))
    contexts, properties, launches = [], [], []
    headers = []

    @asynccontextmanager
    async def factory():
        async with async_playwright() as native:
            class Browser:
                def __init__(self, value): self.value = value
                async def new_context(self, **kwargs):
                    contexts.append(kwargs)
                    context = await self.value.new_context(**kwargs)
                    page = await context.new_page()
                    await page.set_content('<meta name="viewport" content="width=device-width, initial-scale=1"><body>local</body>')
                    properties.append(await page.evaluate('''() => ({ua:navigator.userAgent,
                        locale:navigator.language, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
                        width:innerWidth,height:innerHeight,dpr:devicePixelRatio,
                        touch:navigator.maxTouchPoints>0,webdriver:navigator.webdriver,
                        dark:matchMedia('(prefers-color-scheme:dark)').matches})'''))
                    await page.close()
                    route = context.route
                    async def install(pattern, callback):
                        async def intercept(real):
                            class Route:
                                request = real.request
                                abort = real.abort
                                async def continue_(self):
                                    headers.append(await real.request.all_headers())
                                    await real.fulfill(status=200, content_type='text/html', body='''<body>登录
                                        <script>fetch('/business-blocked').catch(()=>{})</script></body>''')
                            await callback(Route())
                        await route(pattern, intercept)
                    context.route = install
                    return context
                async def close(self): await self.value.close()
            class Chromium:
                async def launch(self, **kwargs):
                    launches.append(kwargs)
                    return Browser(await native.chromium.launch(**kwargs, proxy={'server':'http://127.0.0.1:9'}))
            yield SimpleNamespace(chromium=Chromium())

    monkeypatch.setattr(session_probe, 'async_playwright', factory)
    async def exercise():
        # Same boundary used by the standalone worker, with its approved defaults.
        async with protected_playwright(factory, state, browser_channel='chromium')() as pw:
            browser = await pw.chromium.launch()
            context = await browser.new_context(**browser_compatibility_options())
            await context.close(); await browser.close()
        result = await session_probe.probe(cfg, json.dumps(state).encode())
        assert result == ('unknown', 'requests_blocked')
    asyncio.run(exercise())
    assert launches[0] == launches[1]
    assert contexts[0] == contexts[1] == protected_context_options(state, browser_compatibility_options())
    assert properties[0] == properties[1]
    observed = properties[0]
    expected = browser_compatibility_options()
    assert observed['ua'] == expected['user_agent']
    assert observed['locale'] == 'zh-CN' and observed['timezone'] == 'Asia/Shanghai'
    assert (observed['width'], observed['height'], observed['dpr']) == (412, 915, 2.625)
    assert observed['touch'] and observed['webdriver'] and not observed['dark']
    assert len(headers) == 1 and 'authorization' not in headers[0]
    assert headers[0].get('cookie') == 'synthetic=not-real'
    assert 'extra_http_headers' not in contexts[0]
    assert browser_compatibility_options()['viewport']['width'] == 412


def test_failed_probe_cannot_mutate_worker_defaults_or_credentials(monkeypatch):
    state = monitor_cookies({'cookies': [{'name': 'synthetic', 'value': 'not-real',
                            'domain': '.goofish.com', 'path': '/'}]})
    baseline = browser_compatibility_options()
    closed = []
    class Browser:
        async def new_context(self, **kwargs):
            kwargs['viewport']['width'] = 99
            kwargs['storage_state']['cookies'].clear()
            raise OSError('synthetic context failure')
        async def close(self): closed.append(True)
    @asynccontextmanager
    async def factory():
        async def launch(**kwargs):
            kwargs['args'].append('synthetic-mutation')
            return Browser()
        yield SimpleNamespace(chromium=SimpleNamespace(launch=launch))
    monkeypatch.setattr(session_probe, 'async_playwright', factory)
    with pytest.raises(OSError, match='synthetic context failure'):
        asyncio.run(session_probe.probe(AppConfig(), json.dumps(state).encode()))
    assert closed == [True] and state['cookies']
    assert browser_compatibility_options() == baseline
    assert protected_launch_options('chromium')['args'] == ['--disable-dev-shm-usage', '--enable-automation']
