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
        assert other.event["request_kind"] == "seller_home"
        assert other.event["signal"] == "verification_widget" and other.event["subject_hash"]
        assert "private-seller" not in json.dumps(other.event)
    asyncio.run(run())
