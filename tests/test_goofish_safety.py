import asyncio
import json
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest

from shopping_agent.goofish_safety import API_KINDS, CollectionSafety, CollectionStopped


class Request:
    def __init__(self, api):
        self.url = f"https://h5api.m.goofish.com/h5/{api}/1.0/?token=never-log-this"
        self.post_data = urlencode({"data": json.dumps({"userId": "private-seller", "itemId": "private-item"})})


class Route:
    def __init__(self, request):
        self.request = request
        self.admitted = self.aborted = False

    async def continue_(self):
        self.admitted = True

    async def abort(self):
        self.aborted = True


class Response:
    def __init__(self, request, data, status=200):
        self.request, self.url, self.status, self.data = request, request.url, status, data

    async def json(self):
        if isinstance(self.data, Exception):
            raise self.data
        return self.data


@pytest.mark.parametrize("api,kind", API_KINDS.items())
def test_all_platform_api_verification_signals_latch_with_safe_diagnostics(api, kind):
    async def run():
        events = []
        safety = CollectionSafety(events.append)
        route = Route(Request(api))
        await safety.route(route)
        await safety.inspect_response(Response(route.request, {"ret": ["FAIL_SYS_USER_VALIDATE::secret response"]}))
        assert safety.error_code == "verification_required"
        event = events[0]
        assert event["request_kind"] == kind and event["request_sequence"] == 1
        assert event["http_status"] == 200 and event["business_code"] == "FAIL_SYS_USER_VALIDATE"
        assert "verification_control_visible" not in event and "verification_prompt_visible" not in event
        assert event["request_started_at"] <= event["latched_at"]
        assert len(event["subject_hash"]) == 20
        for secret in ("private-item", "private-seller", "never-log-this", "secret response", "https://"):
            assert secret not in json.dumps(event)
        for _ in range(3):
            blocked = Route(Request(api))
            await safety.route(blocked)
            assert blocked.aborted and not blocked.admitted
        await safety.inspect_response(Response(route.request, {"ret": "FAIL_SYS_USER_VALIDATE"}))
        assert len(events) == 1 and safety.sequence == 1
        assert event["request_admissions_at_latch"] == 1
        assert safety.requests_denied_after_latch == 3
    asyncio.run(run())


@pytest.mark.parametrize("status,data", [(403, {}), (500, {"ret": ["FAIL_SYS_ERROR"]}),
    (200, {"ret": ["FAIL_SYS_SESSION_EXPIRED"]}), (200, {"message": "verification required"}),
    (200, None), (200, ValueError("not JSON")), (200, TimeoutError()),
    (200, {"ret": ["OTHER_FAIL_SYS_USER_VALIDATE"]})])
def test_ordinary_failures_do_not_become_verification(status, data):
    async def run():
        safety = CollectionSafety()
        await safety.inspect_response(Response(Request(next(iter(API_KINDS))), data, status))
        assert safety.error_code is None
    asyncio.run(run())


def test_get_api_identity_is_hashed_without_exporting_query_data():
    async def run():
        safety = CollectionSafety()
        request = Request("mtop.idle.web.xyh.item.list")
        request.url += "&" + request.post_data
        request.post_data = None
        route = Route(request)
        await safety.route(route)
        await safety.inspect_response(Response(request, {"ret": ["FAIL_SYS_USER_VALIDATE"]}))
        assert safety.event["subject_hash"] and "private-" not in json.dumps(safety.event)
    asyncio.run(run())


def test_concurrent_admission_cleanup_and_broken_diagnostics_cannot_reopen_gate():
    async def run():
        def broken(event):
            assert safety.error_code == "verification_required"
            raise OSError("diagnostic disk unavailable")
        safety = CollectionSafety(broken)
        started, release = asyncio.Event(), asyncio.Event()
        first = Route(Request(next(iter(API_KINDS))))
        async def in_flight():
            first.admitted = True
            started.set()
            await release.wait()
        first.continue_ = in_flight
        active = asyncio.create_task(safety.route(first))
        await started.wait()
        safety.latch("verification_required")
        pending = [Route(Request(api)) for api in API_KINDS]
        await asyncio.gather(*(safety.route(route) for route in pending))
        release.set()
        await active
        assert first.admitted and all(r.aborted and not r.admitted for r in pending)
        assert safety.sequence == 1
        with pytest.raises(CollectionStopped):
            safety.check()
    asyncio.run(run())


def test_background_response_cancels_owner_and_preserves_verification_over_login():
    async def run():
        safety = CollectionSafety()
        async def owner():
            safety.owner = asyncio.current_task()
            await asyncio.Event().wait()
        task = asyncio.create_task(owner())
        await asyncio.sleep(0)
        safety.observe_response(Response(Request("mtop.idle.web.trade.rate.list"), {"ret": ["FAIL_SYS_USER_VALIDATE"]}))
        with pytest.raises(asyncio.CancelledError):
            await task
        safety.latch("login_required")
        assert safety.error_code == "verification_required"
        await safety.close()
    asyncio.run(run())


def test_login_and_verification_widgets_are_distinct_and_seller_is_identifiable():
    async def run():
        safety = CollectionSafety()
        request = Request("other")
        request.url = "https://passport.goofish.com/login"
        await safety.inspect_response(Response(request, {}))
        assert safety.error_code == "login_required"
        async def visible():
            return True
        page = SimpleNamespace(url="https://www.goofish.com/personal?userId=private-seller",
            is_closed=lambda: False, locator=lambda _: SimpleNamespace(is_visible=visible))
        other = CollectionSafety()
        await other.watch_page(page)
        await other.close()
        assert other.event["request_kind"] == "seller_home"
        assert other.event["signal"] == "verification_widget" and other.event["subject_hash"]
        assert "private-seller" not in json.dumps(other.event)
        assert "verification_control_visible" not in other.event
        assert "verification_prompt_visible" not in other.event
    asyncio.run(run())


def test_widget_diagnostics_distinguish_overlay_and_frame_evidence_in_local_browser():
    from playwright.async_api import async_playwright
    from shopping_agent.goofish_safety import visible_verification_widget

    async def run():
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(proxy={"server": "http://127.0.0.1:9"})
            page = await browser.new_page()
            await page.route("https://www.goofish.com/item?*", lambda route: route.fulfill(
                content_type="text/html", body="<main>Local fixture</main>"))
            await page.goto("https://www.goofish.com/item?id=private-item")
            await page.set_content('''
                <div class="loading-overlay">Loading</div>
                <div class="baxia-dialog-mask" hidden>Hidden template</div>
                <iframe name="ordinary-frame-private" srcdoc="ordinary fixture"></iframe>
            ''')
            assert await visible_verification_widget(page, "detail") is None

            await page.set_content('''
                <p>Please verify you are human</p>
                <div class="J_MIDDLEWARE_FRAME_WIDGET">Container fixture
                    <span hidden>请完成安全验证</span>
                    <input autocomplete="one-time-code" hidden>
                </div>
            ''')
            mask = CollectionSafety()
            await mask.watch_page(page)
            assert mask.error_code == "verification_required"
            blocked = Route(Request(next(iter(API_KINDS))))
            await mask.route(blocked)
            assert blocked.aborted and not blocked.admitted
            await mask.close()
            assert mask.event["widget_selector"] == "div.J_MIDDLEWARE_FRAME_WIDGET"
            assert mask.event["verification_frame_marker"] is False
            assert mask.event["verification_control_visible"] is False
            assert mask.event["verification_prompt_visible"] is False

            await page.set_content('''
                <div class="J_MIDDLEWARE_FRAME_WIDGET">
                    <p>请完成安全验证</p>
                    <input autocomplete="one-time-code" value="private-code">
                </div>
                <iframe name="captcha-private-frame" srcdoc="private fixture"></iframe>
            ''')
            widget = CollectionSafety()
            await widget.watch_page(page)
            await widget.close()
            event = widget.event
            assert event["widget_selector"] == "div.J_MIDDLEWARE_FRAME_WIDGET"
            assert event["verification_frame_marker"] is True
            assert event["verification_control_visible"] is True
            assert event["verification_prompt_visible"] is True
            assert "http_status" not in event and "request_sequence" not in event
            assert "private" not in json.dumps(event)
            assert "请完成安全验证" not in json.dumps(event, ensure_ascii=False)
            await browser.close()

    asyncio.run(run())
