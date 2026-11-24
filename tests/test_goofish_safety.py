import asyncio
import json
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest

from shopping_agent.goofish_safety import API_KINDS, FRAME_DIAGNOSTIC_LIMIT, CollectionSafety, CollectionStopped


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
        request.url = "https://passport.goofish.com/assets/app.js"
        await safety.inspect_response(Response(request, {}))
        assert safety.error_code is None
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
        assert other.event["widget_probe_failure"] == "unavailable"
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
                <div class="J_MIDDLEWARE_FRAME_WIDGET" style="height:20px;pointer-events:none"></div>
            ''')
            assert await page.locator("div.J_MIDDLEWARE_FRAME_WIDGET").is_visible()
            assert await visible_verification_widget(page, "detail") is None
            await page.locator("div.J_MIDDLEWARE_FRAME_WIDGET").evaluate("element => element.style.pointerEvents = 'auto'")
            assert (await visible_verification_widget(page, "detail"))["verification_empty_placeholder"] is False

            await page.set_content('''
                <p>Please verify you are human</p>
                <div class="J_MIDDLEWARE_FRAME_WIDGET">Container fixture
                    <span hidden>请完成安全验证</span>
                    <input autocomplete="one-time-code" hidden>
                </div>
            ''')
            mask = CollectionSafety(observation_seconds=.12)
            await mask.watch_page(page)
            assert mask.verification_state == "SUSPECTED" and mask.error_code is None
            blocked = Route(Request(next(iter(API_KINDS))))
            await mask.route(blocked)
            assert blocked.aborted and not blocked.admitted
            await mask.close()
            assert mask.error_code == "verification_inconclusive"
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
            published = []
            widget = CollectionSafety(on_stop=lambda event: published.append(dict(event)), observation_seconds=.12)
            await widget.watch_page(page)
            await widget.close()
            event = widget.event
            assert event["widget_selector"] == "div.J_MIDDLEWARE_FRAME_WIDGET"
            assert event["verification_frame_marker"] is True
            assert event["verification_control_visible"] is True
            assert event["verification_prompt_visible"] is True
            assert published[0]["verification_control_visible"] is True
            assert published[0]["verification_prompt_visible"] is True
            assert "http_status" not in event and "request_sequence" not in event
            assert "private" not in json.dumps(event)
            assert "请完成安全验证" not in json.dumps(event, ensure_ascii=False)
            await browser.close()

    asyncio.run(run())


def test_widget_snapshot_waits_for_brief_delay_and_reports_unavailable_sample():
    from shopping_agent.goofish_safety import VERIFICATION_WIDGET_SELECTORS

    async def run():
        async def sample(_):
            await asyncio.sleep(.35)
            return {"widget_visible": True, "verification_prompt_visible": True}

        async def timed_out(_):
            raise TimeoutError

        async def visible():
            return True

        locator = SimpleNamespace(evaluate_all=sample, is_visible=visible)
        page = SimpleNamespace(url="https://www.goofish.com/item?id=fixture", frames=[],
            locator=lambda selector: locator if selector == VERIFICATION_WIDGET_SELECTORS[0] else None,
            is_closed=lambda: False)
        safety = CollectionSafety(observation_seconds=.02)
        await safety.watch_page(page)
        await safety.close()
        assert safety.event["verification_prompt_visible"] is True
        assert "widget_probe_failure" not in safety.event
        locator.evaluate_all = timed_out
        fallback = CollectionSafety(observation_seconds=.02)
        await fallback.watch_page(page)
        await fallback.close()
        assert fallback.error_code == "verification_inconclusive"
        assert fallback.event["widget_probe_failure"] == "timeout"
        assert "verification_prompt_visible" not in fallback.event

    asyncio.run(run())


@pytest.mark.parametrize("scenario", ["admitted", "blocked", "detached", "no_marker"])
def test_saved_detail_then_overlay_gates_requests_and_observes_cross_origin_frame(tmp_path, scenario):
    from playwright.async_api import async_playwright
    from shopping_agent.config import AppConfig
    from shopping_agent.db import connect, create_research_task
    from shopping_agent.goofish_import import import_goofish_jsonl
    from shopping_agent.goofish_pipeline import EvidenceJournal
    from shopping_agent.goofish_screenshot import capture_viewport
    from shopping_agent.monitoring import MonitorStore

    config = AppConfig(database_path=tmp_path / "isolated.sqlite")
    store = MonitorStore(config)
    with connect(config.database_path) as conn:
        task_id = create_research_task(conn, "synthetic", "controller", "")
    monitor = store.create(task_id, keyword="controller", confirmed=True)
    assert store.claim_due()["id"] == monitor["id"]
    journal = EvidenceJournal(tmp_path / "products.jsonl")
    root = "https://www.goofish.com"
    detail_api = f"{root}/h5/mtop.taobao.idle.pc.detail/1.0/"
    frame_url = "https://captcha-private-host.alicdn.com/_____tmd_____/punish?secret=private-query"
    frame_script = "https://captcha-private-host.alicdn.com/private-resource.js"
    source_task = f"shopping-monitor-{monitor['id']}"

    async def run():
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(proxy={"server": "http://127.0.0.1:9"})
            context = await browser.new_context(service_workers="block")
            frame_admitted, release_frame, pending = asyncio.Event(), asyncio.Event(), asyncio.Event()
            events, requests = [], []
            screenshots = []

            async def capture(page):
                assert safety.blocked
                screenshots.append(await capture_viewport(page))

            safety = CollectionSafety(on_stop=events.append, on_pending=pending.set, on_suspected=capture)

            async def fixture_route(route):
                requests.append(route.request.url)
                if route.request.url == detail_api:
                    await route.fulfill(json={"ret": ["SUCCESS"]})
                elif route.request.url == frame_url:
                    frame_admitted.set()
                    await release_frame.wait()
                    try:
                        body = (f'<p>Private fixture content</p><script src="{frame_script}"></script>'
                                if scenario == "no_marker"
                                else '<p>Please verify you are human</p><div class="nc_scale">Slide</div>')
                        await route.fulfill(content_type="text/html", body=body)
                    except Exception:
                        if scenario != "detached":
                            raise
                else:
                    await route.fulfill(content_type="text/html", body="<main>Local fixture</main>")

            class LocalRoute:
                # Fallback reaches only the local synthetic fixture, never the network.
                def __init__(self, native):
                    self.native, self.request = native, native.request

                async def continue_(self):
                    await self.native.fallback()

                async def abort(self):
                    await self.native.abort()

            async def enforce(route):
                await safety.route(LocalRoute(route))

            await context.route("**/*", fixture_route)
            await context.route("**/*", enforce)
            context.on("page", safety.observe_page)
            context.on("response", safety.observe_response)
            page = await context.new_page()
            await page.goto(f"{root}/item?id=fixture")
            assert await page.evaluate("(api) => fetch(api).then(r => r.json())", detail_api) == {"ret": ["SUCCESS"]}
            journal.append({"任务名称": source_task, "搜索关键字": "controller", "爬取时间": "2026-10-22T00:00:00+00:00",
                            "商品信息": {"商品ID": "8477", "商品链接": f"{root}/item?id=8477",
                                     "商品标题": "Synthetic item", "当前售价": "100"}}, "card")

            async def append_frame():
                await page.evaluate("([url, hidden]) => {const f=document.createElement('iframe');f.hidden=hidden;f.name='captcha-private-name';f.src=url;document.body.append(f)}",
                                    [frame_url, scenario in {"admitted", "no_marker"}])

            if scenario != "blocked":
                await append_frame()
                await asyncio.wait_for(frame_admitted.wait(), 2)
            await page.evaluate("() => {const d=document.createElement('div');d.className='baxia-dialog-mask';d.textContent='overlay';document.body.append(d)}")
            await asyncio.wait_for(pending.wait(), 2)
            assert safety.error_code is None and safety.verification_state == "SUSPECTED"
            with pytest.raises(CollectionStopped):
                safety.check()
            if scenario == "blocked":
                await append_frame()
            if scenario == "detached":
                await page.locator("iframe").evaluate("el => el.remove()")
            for api in API_KINDS:
                url = f"{root}/h5/{api}/1.0/?blocked"
                assert await page.evaluate("(url) => fetch(url).then(() => false, () => true)", url)
                assert url not in requests
            closer = asyncio.create_task(page.close())
            await asyncio.sleep(.03)
            assert not page.is_closed()  # Upstream teardown must leave the trigger page readable.
            if scenario in {"admitted", "no_marker"}:
                await page.locator("iframe").evaluate("el => {el.hidden=false}")
            release_frame.set()
            await asyncio.wait_for(closer, 4)
            await safety.close()
            expected = "verification_required" if scenario == "admitted" else "verification_inconclusive"
            assert safety.error_code == expected and len(events) == 1
            diagnostics = events[0]["frame_diagnostics"]
            trace = diagnostics["events"]
            denials = events[0]["request_denials"]["observing"]
            resources = {"trigger_main_frame": {"fetch": len(API_KINDS)}}
            subresources = len(API_KINDS)
            if scenario == "no_marker":
                resources["trigger_candidate_frame"] = {"script": 1}
                subresources += 1
                assert frame_script not in requests
            assert safety.denied_observation_resources == resources
            assert denials["non_navigation"] == {
                "attempts": subresources, "aborted": subresources, "abort_failed": 0, "abort_cancelled": 0}
            if scenario in {"admitted", "no_marker"}:
                sample = next(row for row in trace if row["id"] == diagnostics["decisive_sample_id"])
                assert sample["visible"] and sample["document_ready_state"] in {"interactive", "complete"}
                assert sample["origin_category"] == "alicdn.com" and sample["parent_frame_id"] is not None
                assert any(row["event"] == "navigated" and row["frame_id"] == sample["frame_id"] for row in trace)
            if scenario == "admitted":
                assert events[0]["verification_frame_confirmed"] is True
                assert sample["prompt"] is True
            elif scenario == "no_marker":
                assert events[0]["observation_reason"] == "frame_no_marker"
                assert sample["prompt"] is False and sample["control"] is False
                [(status, image)] = screenshots
                assert status == "captured" and image.startswith(b"\xff\xd8")
            elif scenario == "blocked":
                assert events[0]["observation_reason"] == "frame_navigation_blocked"
                assert frame_url not in requests
                assert any(row["event"] == "attached" for row in trace)
                assert sum(denials.get(key, {}).get("aborted", 0) for key in
                           ("trigger_child_navigation", "unattributed_navigation_with_hint")) == 1
                assert diagnostics["decisive_sample_id"] is None
            elif scenario == "detached":
                assert any(row["event"] == "detached" for row in trace)
            serialized = json.dumps(events)
            for private in ("https://", "private-query", "captcha-private-host", "captcha-private-name", "Private fixture content"):
                assert private not in serialized
            await browser.close()
            return expected

    error = asyncio.run(run())
    assert json.loads(journal.path.read_text(encoding="utf-8"))["商品信息"]["商品标题"] == "Synthetic item"
    imported = import_goofish_jsonl(config, path=journal.path, task_id=task_id,
        keyword="controller", source_task=source_task, incremental=True)
    assert imported["imported"] == 1
    store.finish(monitor["id"], {"error_code": error, "imported": imported["imported"]})
    final = store.list(task_id)[0]
    assert final["state"] == "needs_attention" and final["next_run_at"] is None and final["imported"] == 1


def test_pending_screenshot_does_not_delay_safety_close():
    async def run():
        started, cancelled = asyncio.Event(), asyncio.Event()
        calls, stops = [], []

        async def capture(page):
            calls.append(page)
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        safety = CollectionSafety(stops.append, on_suspected=capture, observation_seconds=.05)
        page = SimpleNamespace(frames=[], is_closed=lambda: False)
        safety.suspect(page, {"signal": "verification_widget"})
        safety.suspect(page, {"signal": "verification_widget"})
        await asyncio.wait_for(started.wait(), .5)
        await asyncio.wait_for(safety.close(), .5)
        assert calls == [page] and cancelled.is_set()
        assert len(stops) == 1 and stops[0]["error_code"] == "verification_inconclusive"

    asyncio.run(run())


def test_viewport_screenshot_retains_only_its_own_recent_files(tmp_path):
    from shopping_agent.goofish_screenshot import MAX_SCREENSHOTS, save_viewport

    event = tmp_path / "safety-stop-fixture.json"
    event.write_text("{}")
    image = b"\xff\xd8fixture\xff\xd9"
    for index in range(MAX_SCREENSHOTS + 1):
        save_viewport(tmp_path, f"{index:032x}", image)
    files = list(tmp_path.glob("safety-viewport-*.jpg"))
    assert len(files) == MAX_SCREENSHOTS and all(path.read_bytes() == image for path in files)
    assert event.read_text() == "{}"
    assert not list(tmp_path.glob("*.tmp"))


def test_late_exact_business_signal_upgrades_pending_evidence_only_once():
    async def run():
        stops, pending = [], []
        safety = CollectionSafety(stops.append, on_pending=lambda: pending.append(True))
        page = SimpleNamespace(frames=[], is_closed=lambda: False)
        for _ in range(3):
            safety.suspect(page, {"signal": "verification_widget"})
        assert pending == [True] and safety.verification_state == "SUSPECTED"
        request = Request(next(iter(API_KINDS)))
        responses = [Response(request, {"ret": ["FAIL_SYS_USER_VALIDATE"]}) for _ in range(3)]
        await asyncio.gather(*(safety.inspect_response(response) for response in responses))
        await safety.close()
        assert safety.verification_state == "CONFIRMED" and len(stops) == 1
        assert stops[0]["business_code"] == "FAIL_SYS_USER_VALIDATE"

    asyncio.run(run())


def test_unreadable_candidate_frame_is_inconclusive_without_logging_frame_content():
    async def run():
        async def broken():
            raise RuntimeError("private frame data")

        frame = SimpleNamespace(parent_frame=True, url="https://captcha.alicdn.com/_____tmd_____/punish?secret=hidden",
                                name="captcha-frame", frame_element=broken)
        safety = CollectionSafety(observation_seconds=.03)
        safety.suspect(SimpleNamespace(frames=[frame]), {"signal": "verification_frame"})
        await safety.close()
        assert safety.error_code == "verification_inconclusive"
        assert safety.event["observation_reason"] == "frame_unreadable"
        diagnostics = safety.event["frame_diagnostics"]
        sample = next(row for row in diagnostics["events"] if row["id"] == diagnostics["decisive_sample_id"])
        assert sample["stage"] == "visibility" and sample["outcome"] == "frame_unreadable"
        assert "private frame data" not in json.dumps(safety.event) and "secret" not in json.dumps(safety.event)

    asyncio.run(run())


def test_frame_trace_is_bounded_and_denial_summary_distinguishes_cleanup_and_abort_failure():
    async def run():
        async def failed_abort():
            raise OSError("private request data")

        class EarlyNavigation:
            url = "https://private.example/ordinary"

            def is_navigation_request(self):
                return True

            @property
            def frame(self):
                raise ValueError("private frame data")

        safety = CollectionSafety()
        page = SimpleNamespace(frames=[], is_closed=lambda: False)
        safety.suspect(page, {"signal": "verification_widget"})
        decisive = safety.frame_diagnostics.record("sample", outcome="frame_no_marker")
        for _ in range(FRAME_DIAGNOSTIC_LIMIT + 5):
            safety.frame_diagnostics.record("attached", SimpleNamespace(
                parent_frame=None, url="https://private.example/", name="private"))
        safety.frame_diagnostics.decisive_sample = decisive
        assert safety.frame_diagnostics.snapshot()["decisive_sample"] == decisive
        safety.frame_diagnostics.decisive_sample = None
        with pytest.raises(OSError):
            await safety.route(SimpleNamespace(request=EarlyNavigation(), abort=failed_abort))
        assert not safety.frame_navigation_blocked
        safety.latch("verification_required", business_code="FAIL_SYS_USER_VALIDATE")
        cleanup = Route(SimpleNamespace(is_navigation_request=lambda: False))
        await safety.route(cleanup)
        await safety.close()
        trace = safety.event["frame_diagnostics"]
        assert len(trace["events"]) == FRAME_DIAGNOSTIC_LIMIT and trace["dropped_events"] == 6
        assert trace["decisive_sample_id"] is None
        assert safety.event["request_denials"]["observing"]["unattributed_navigation"]["abort_failed"] == 1
        assert safety.request_denial_summary()["after_terminal"]["non_navigation"]["aborted"] == 1
        assert "private" not in json.dumps(safety.event)

    asyncio.run(run())
