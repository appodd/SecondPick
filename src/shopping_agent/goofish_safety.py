"""Per-round safety latch and browser request admission, usable standalone."""
import asyncio
from collections import OrderedDict
from datetime import datetime, timezone
import hashlib
import json
import re
from urllib.parse import parse_qs, urlsplit
from types import SimpleNamespace


CONTROL_ERRORS = {"verification_required", "login_required"}
API_KINDS = {
    "mtop.taobao.idle.pc.detail": "detail",
    "mtop.taobao.idlemtopsearch.pc.search": "search",
    "mtop.idle.web.user.page.head": "seller_home",
    "mtop.idle.web.xyh.item.list": "seller_items",
    "mtop.idle.web.trade.rate.list": "seller_ratings",
}
VERIFICATION_WIDGET_SELECTORS = ("div.baxia-dialog-mask", "div.J_MIDDLEWARE_FRAME_WIDGET")


class CollectionStopped(asyncio.CancelledError):
    """Control cancellation must not become an ordinary per-item error."""


def is_verification_response(data):
    """Match the business code, not incidental response text or HTTP status."""
    ret = data.get("ret") if isinstance(data, dict) else None
    values = [ret] if isinstance(ret, str) else ret if isinstance(ret, list) else []
    return any(isinstance(v, str) and v.split("::", 1)[0] == "FAIL_SYS_USER_VALIDATE" for v in values)


def request_metadata(request):
    """Never retain URLs, query tokens, cookies, response text, or raw identities."""
    parts = urlsplit(request.url)
    host = (parts.hostname or "").lower()
    platform = host == "goofish.com" or host.endswith(".goofish.com")
    kind = next((v for k, v in API_KINDS.items() if platform and k in parts.path), "other")
    query = parse_qs(parts.query)
    if platform and parts.path == "/personal":
        kind = "seller_home"
    elif platform and parts.path == "/item":
        kind = "detail"
    identity = next((query[k][0] for k in ("id", "itemId", "userId") if query.get(k)), None)
    try:
        body = request.post_data or ""
        if len(body) <= 32768:
            encoded = parse_qs(body).get("data") or query.get("data") or ["{}"]
            data = json.loads(encoded[0]) if len(encoded[0]) <= 32768 else {}
            if isinstance(data, dict):
                identity = next((data[k] for k in ("itemId", "item_id", "userId", "user_id", "sellerId")
                                 if isinstance(data.get(k), (str, int))), identity)
    except (ValueError, TypeError, AttributeError):
        pass
    result = {"request_kind": kind}
    if identity is not None:
        result["subject_hash"] = hashlib.sha256(str(identity).encode()).hexdigest()[:20]
    return result


def verification_frame_marker(page):
    """Check already attached child frames for a hint. Never persist their names or URLs."""
    try:
        for frame in page.frames:
            if frame.parent_frame is not None:
                url = urlsplit(frame.url)
                if any(token in f"{frame.name} {url.hostname or ''} {url.path}".lower()
                       for token in ("baxia", "captcha", "j_middleware_frame_widget")):
                    return True
        return False
    except Exception:
        return None


async def visible_verification_widget(page, kind):
    for selector in VERIFICATION_WIDGET_SELECTORS:
        if await page.locator(selector).is_visible():
            try:
                metadata = request_metadata(SimpleNamespace(url=page.url, post_data=None))
            except (AttributeError, ValueError):
                metadata = {}  # A diagnostic URL failure cannot suppress a visible challenge.
            return {**metadata, "request_kind": kind, "signal": "verification_widget", "widget_selector": selector,
                    "verification_frame_marker": verification_frame_marker(page)}
    return None


async def verification_widget_content(page, selector):
    """Sample the matched container locally and return booleans only."""
    try:
        async with asyncio.timeout(.25):
            evidence = await page.locator(selector).evaluate(r"""container => {
                const controls = container.querySelectorAll(
                    'input[autocomplete="one-time-code"], .nc_scale .btn_slide, [role="slider"][id^="nc_"]'
                );
                const visible = control => {
                    const bounds = control.getBoundingClientRect();
                    return bounds.width > 0 && bounds.height > 0 &&
                        getComputedStyle(control).visibility === "visible";
                };
                if (!container.isConnected || !visible(container)) return {};
                const prompt = /请(?:完成|进行)(?:安全)?验证|(?:滑动|拖动)滑块|请输入验证码|verify (?:that )?you are human|complete (?:the )?security verification|slide to verify/i;
                return {
                    verification_control_visible: Array.from(controls).some(visible),
                    verification_prompt_visible: prompt.test((container.innerText || "").slice(0, 4096))
                };
            }""")
        return {key: evidence[key] for key in ("verification_control_visible", "verification_prompt_visible")
                if type(evidence.get(key)) is bool}
    except Exception:
        return {}  # A closed page or a timeout provides no evidence either way.


class CollectionSafety:
    """One event-loop-owned latch shared by all browser contexts and dispatchers.

    The route callback checks/assigns admission without yielding. Requests already
    admitted are in flight; every route arriving after latch is aborted. This is
    also the final barrier when upstream catches an exception or a queue wakes.
    """
    def __init__(self, on_stop=None):
        self.error_code = None
        self.event = None
        self.owner = None
        self.on_stop = on_stop
        self.callbacks = []
        self.observers = set()
        self.requests = OrderedDict()
        self.sequence = 0
        self.requests_denied_after_latch = 0
        self.widget_diagnostics = None

    def check(self):
        if self.error_code:
            raise CollectionStopped(self.error_code)

    def subscribe(self, callback):
        self.callbacks.append(callback)
        if self.error_code:
            callback()

    def latch(self, code, metadata=None, business_code=None, *, widget_page=None):
        if code not in CONTROL_ERRORS:
            return
        first = self.error_code is None
        if not first and not (self.error_code == "login_required" and code == "verification_required"):
            return
        self.error_code = code
        now = datetime.now(timezone.utc).isoformat()
        raw, safe = metadata or {}, {}
        if raw.get("request_kind") in {*API_KINDS.values(), "other"}:
            safe["request_kind"] = raw["request_kind"]
        for key, low, high in (("request_sequence", 1, 2**63-1), ("http_status", 100, 599)):
            if type(raw.get(key)) is int and low <= raw[key] <= high:
                safe[key] = raw[key]
        if isinstance(raw.get("subject_hash"), str) and re.fullmatch("[0-9a-f]{20}", raw["subject_hash"]):
            safe["subject_hash"] = raw["subject_hash"]
        try:
            value = raw.get("request_started_at", "")
            if isinstance(value, str) and len(value) <= 64:
                datetime.fromisoformat(value)
                safe["request_started_at"] = value
        except ValueError:
            pass
        if raw.get("signal") == "verification_widget":
            safe["signal"] = raw["signal"]
            if raw.get("widget_selector") in VERIFICATION_WIDGET_SELECTORS:
                safe["widget_selector"] = raw["widget_selector"]
            if type(raw.get("verification_frame_marker")) is bool:
                safe["verification_frame_marker"] = raw["verification_frame_marker"]
        self.event = {"event": "collection_safety_stop", "error_code": code,
                      "detected_at": now, "latched_at": now, "request_admissions_at_latch": self.sequence, **safe}
        if business_code == "FAIL_SYS_USER_VALIDATE":
            self.event["business_code"] = business_code
        # Lock first, report second. Diagnostics must never reopen the gate.
        try:
            if self.on_stop:
                self.on_stop(self.event)
        except Exception:
            pass
        if widget_page is not None and "widget_selector" in safe:
            self.widget_diagnostics = asyncio.create_task(verification_widget_content(widget_page, safe["widget_selector"]))
        for callback in self.callbacks if first else ():
            try:
                callback()
            except Exception:
                pass
        if first and self.owner and self.owner is not asyncio.current_task():
            self.owner.cancel()

    async def route(self, route):
        if self.error_code:
            self.requests_denied_after_latch += 1
            await route.abort()
            return
        self.sequence += 1
        meta = {**request_metadata(route.request), "request_sequence": self.sequence,
                "request_started_at": datetime.now(timezone.utc).isoformat()}
        self.requests[route.request] = meta
        if len(self.requests) > 2048:
            self.requests.popitem(last=False)
        await route.continue_()

    async def inspect_response(self, response):
        try:
            meta = dict(self.requests.get(response.request) or request_metadata(response.request))
            status = response.status
            if type(status) is int and 100 <= status <= 599:
                meta["http_status"] = status
            url = urlsplit(response.url)
            if url.hostname == "passport.goofish.com" or (
                (url.hostname or "").endswith(".goofish.com") and "mini_login" in url.path
            ):
                self.latch("login_required", meta)
                return
            if not any(k in url.path for k in API_KINDS) or meta["request_kind"] == "other":
                return
            data = await response.json()
            # Only the known business code, never arbitrary text or HTTP status.
            if is_verification_response(data):
                self.latch("verification_required", meta, "FAIL_SYS_USER_VALIDATE")
        except (Exception, asyncio.CancelledError):
            pass  # Ordinary network/JSON errors retain their native policy.

    def observe_response(self, response):
        meta = self.requests.get(response.request)
        if meta is not None and type(response.status) is int and 100 <= response.status <= 599:
            meta["http_status"] = response.status
        self._observe(self.inspect_response(response))

    def latest(self, kind):
        return next((dict(m) for m in reversed(self.requests.values()) if m["request_kind"] == kind), {"request_kind": kind})

    def _observe(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.observers.add(task)
        task.add_done_callback(self.observers.discard)

    def observe_page(self, page):
        self._observe(self.watch_page(page))

    async def watch_page(self, page):
        try:
            while not self.error_code and not page.is_closed():
                url = urlsplit(page.url)
                if url.hostname == "passport.goofish.com":
                    self.latch("login_required")
                    break
                if url.hostname == "goofish.com" or (url.hostname or "").endswith(".goofish.com"):
                    kind = "seller_home" if url.path == "/personal" else "detail" if url.path == "/item" else "search"
                    widget = await visible_verification_widget(page, kind)
                    if widget:
                        self.latch("verification_required", widget, widget_page=page)
                        return
                await asyncio.sleep(.2)
        except (Exception, asyncio.CancelledError):
            pass

    async def install(self, context):
        await context.route("**/*", self.route)
        context.on("response", self.observe_response)
        context.on("page", self.observe_page)

    async def close(self):
        tasks = tuple(self.observers)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if self.widget_diagnostics is not None:
            self.event.update(await self.widget_diagnostics)
