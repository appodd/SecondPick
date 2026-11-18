"""Local reference fixtures and diagnostic evidence; no platform transport."""
import asyncio
import json
from types import SimpleNamespace

import pytest
from playwright.async_api import async_playwright

from shopping_agent.browser import session_probe as probe
from shopping_agent.browser.session_probe_diagnostics import DocumentReferences, resource_metadata, reference_fingerprint
from shopping_agent.workbench_lifecycle import Lifecycle


def test_direct_references_base_relative_and_inline_code():
    parser = DocumentReferences(probe.PERSONAL)
    parser.feed('''<base href="https://g.alicdn.com/app/">
      <script src="private-account.js?token=private-token"></script>
      <link rel="stylesheet" href="private-account.css#private-fragment">
      <script>fetch('/private-api'); var example='<script src="/indirect.js">';</script>
      <link rel="preload" href="/not-stylesheet.js">
      <style>.private-account{}</style><body>退出登录</body>''')
    refs = parser.fingerprints()
    assert refs == {
        (reference_fingerprint('https://g.alicdn.com/app/private-account.js?token=private-token'), 'script'),
        (reference_fingerprint('https://g.alicdn.com/app/private-account.css'), 'stylesheet')}
    assert reference_fingerprint('https://g.alicdn.com/app/private-account.js?token=other') not in {key for key, _ in refs}
    assert 'private-api' not in ' '.join(parser.text)
    assert '退出登录' in ' '.join(parser.text)


@pytest.mark.parametrize('url,reason,flags', [
    ('https://user:secret@g.alicdn.com/app/a.js', 'url_credentials_present', (True, False, False)),
    ('https://g.alicdn.com/app/a.js?token=secret', 'url_query_present', (False, True, False)),
    ('https://g.alicdn.com/app/a.js#secret', 'url_fragment_present', (False, False, True)),
    ('https://user:secret@g.alicdn.com/app/a.js?secret#secret', 'url_credentials_present', (True, True, True)),
])
def test_separate_reasons_flags_and_stable_private_fingerprint(url, reason, flags):
    policy = probe.RequestPolicy()
    request = SimpleNamespace(url=url, method='GET', resource_type='script')
    assert policy.diagnostic_reason(request, False, False) == reason
    metadata = resource_metadata(url)
    assert tuple(metadata[k] for k in ('has_url_credentials', 'has_query', 'has_fragment')) == flags
    assert metadata['resource_fingerprint'] == resource_metadata('https://g.alicdn.com/app/a.js')['resource_fingerprint']
    assert metadata['resource_fingerprint'] != resource_metadata('https://g.alicdn.com/app/b.js')['resource_fingerprint']
    assert metadata['hostname'] == 'g.alicdn.com' and metadata['extension'] == '.js'
    assert metadata['path_template'] == '/app/<file>.js'
    assert 'secret' not in json.dumps(metadata)


def test_real_browser_reference_and_dom_evidence_are_diagnostic_only(tmp_path):
    async def exercise():
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(proxy={'server': 'http://127.0.0.1:9'})
            context = await browser.new_context(service_workers='block')
            policy = probe.RequestPolicy()
            context.on('response', policy.response)
            html = '''<link rel="stylesheet" href="https://g.alicdn.com/private-account.css">
            <script src="/assets/direct.js"></script><script>
              const s=document.createElement('script');s.src='/assets/indirect.js';document.head.append(s);
              fetch('/private-account-api?token=private-token').catch(()=>{});
            </script><body>登录</body>'''
            async def intercept(native):
                class Route:
                    request = native.request
                    abort = native.abort
                    async def continue_(self):
                        await native.fulfill(status=200, content_type='text/html' if native.request.resource_type == 'document' else 'application/javascript',
                                             body=html if native.request.resource_type == 'document' else '')
                await policy.route(Route())
            await context.route('**/*', intercept)
            page = await context.new_page(); policy.page = page
            response = await page.goto(probe.PERSONAL, wait_until='domcontentloaded')
            await page.wait_for_timeout(100)
            count = policy.request_seq
            await policy.document_evidence(response)
            assert policy.request_seq == count  # HTML inspection generates no requests.
            assert probe.classify(await page.locator('body').inner_text(), [])[0] == 'unknown'
            await context.close(); await browser.close()
    with Lifecycle(tmp_path/'logs'):
        asyncio.run(exercise())
    text = (tmp_path/'logs/service.jsonl').read_text(encoding='utf-8')
    events = [json.loads(line) for line in text.splitlines()]
    dependencies = [e for e in events if e['event'] == 'session_probe_dependency']
    assert len(dependencies) == 3
    assert sum(e['direct_html_reference'] for e in dependencies) == 2
    assert sum(e['dependency_source'] == 'unknown' for e in dependencies) == 1
    summary = next(e for e in events if e['event'] == 'session_probe_document')
    assert summary['dom_content_loaded'] and not summary['html_positive_marker']
    assert summary['direct_script_count'] == summary['direct_stylesheet_count'] == 1
    assert summary['static_request_count'] == 3 and summary['static_blocked_count'] == 1
    assert summary['static_response_count'] == 2 and summary['app_initialization'] == 'unknown'
    assert not any(secret in text for secret in ('private-account', 'private-token', 'direct.js', 'indirect.js', '退出登录', 'fetch('))
