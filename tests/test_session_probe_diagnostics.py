"""Probe -> lifecycle -> JSONL evidence, with no external network transport."""
import asyncio
import json

import pytest
from playwright.async_api import async_playwright

from shopping_agent.browser import session_probe
from shopping_agent.workbench_lifecycle import Lifecycle, emit


@pytest.mark.parametrize('url,origin,path', [
    ('https://user:password@www.goofish.com/personal?token=secret#private',
     'https://www.goofish.com', '/personal'),
    ('https://h5api.m.goofish.com/h5/private-seller-123/?cookie=secret',
     'https://h5api.m.goofish.com', '/h5/<redacted>'),
    ('https://private-account.example/seller-123', '<redacted>', '/<redacted>'),
    ('https://www.goofish.com/assets/private-account.js?token=secret',
     'https://www.goofish.com', '/assets/<redacted>'),
    ('https://[invalid', '<redacted>', '/<redacted>'),
])
def test_location_never_retains_credentials_queries_or_identifiers(url, origin, path):
    assert session_probe.request_location(url) == dict(origin=origin, path=path)


def test_actual_chromium_decisions_and_responses_reach_final_jsonl(tmp_path):
    async def exercise():
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(proxy={'server': 'http://127.0.0.1:9'})
            context = await browser.new_context(service_workers='block')
            policy = session_probe.RequestPolicy()
            failures = []
            context.on('requestfailed', lambda request: failures.append(request.resource_type))
            context.on('response', policy.response)
            html = '''<body>private-body-never-log
              <script src="/assets/private-account.js"></script>
              <link rel="stylesheet" href="/assets/private-account.css">
              <script>
              fetch('/item/private-listing?token=private-token#private-fragment').catch(()=>{});
              fetch('/seller/private-seller', {method:'POST',body:'private-request-body',
                headers:{Authorization:'private-authorization'}}).catch(()=>{});
              new WebSocket('wss://www.goofish.com/private-socket?token=private-token');
              </script></body>'''
            async def route(native):
                class Wrapped:
                    request = native.request
                    abort = native.abort
                    async def continue_(self):
                        document = native.request.resource_type == 'document'
                        await native.fulfill(status=200 if document else 201,
                            content_type='text/html' if document else 'text/css' if native.request.resource_type == 'stylesheet' else 'application/javascript',
                            headers={'Set-Cookie': 'private-cookie=private-value'},
                            body=html if document else '')
                await policy.route(Wrapped())
            await context.route('**/*', route)
            await context.route_web_socket('**/*', policy.websocket)
            page = await context.new_page()
            policy.page = page
            await page.goto(session_probe.PERSONAL)
            await page.wait_for_timeout(500)
            assert failures.count('fetch') == 2
            emit('session_probe_finished', phase='unknown', reason='requests_blocked')
            await context.close()
            await browser.close()
    with Lifecycle(tmp_path / 'logs'):
        asyncio.run(exercise())
    text = (tmp_path / 'logs/service.jsonl').read_text(encoding='utf-8')
    events = [json.loads(line) for line in text.splitlines()]
    requests = [row for row in events if row['event'] == 'session_probe_request']
    responses = [row for row in events if row['event'] == 'session_probe_response']
    assert len(requests) == 6
    assert sorted(row['request_seq'] for row in requests) == list(range(1, 7))
    required = {'request_seq', 'phase', 'request_type', 'resource_type', 'origin', 'path', 'allowed', 'reason'}
    assert all(required <= row.keys() and row['phase'] == 'request' for row in requests)
    assert all('method' in row for row in requests if row['resource_type'] != 'websocket')
    assert all('http_status' not in row for row in requests)
    assert len(responses) == 3
    assert sorted(row['http_status'] for row in responses) == [200, 201, 201]
    for row in responses:
        original = next(r for r in requests if r['request_seq'] == row['request_seq'])
        assert original['allowed'] and row['phase'] == 'response'
        assert row['path'] == original['path']
    assert {row['reason'] for row in requests} == {
        'personal_navigation', 'static_allowlist', 'url_query_present',
        'method_not_allowed', 'websocket_not_allowed'}
    assert not any(secret in text for secret in (
        'private-', 'Authorization', 'Set-Cookie', 'token=', '?', '#'))
    assert events[-1]['phase'] == 'unknown'
