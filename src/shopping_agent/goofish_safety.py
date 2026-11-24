"""Per-round safety latch and browser request admission, usable standalone."""
import asyncio
from collections import OrderedDict, deque
from datetime import datetime, timezone
import hashlib
import json
import re
from urllib.parse import parse_qs, urlsplit
from types import SimpleNamespace


INCONCLUSIVE_ERROR = "verification_inconclusive"
CONTROL_ERRORS = {"verification_required", INCONCLUSIVE_ERROR, "login_required"}
OBSERVATION_SECONDS = 2.0
OBSERVATION_REASONS = {
    "no_confirming_evidence", "page_closed", "frame_not_ready", "frame_hidden", "frame_no_marker",
    "frame_read_timeout", "frame_unreadable", "frame_navigation_blocked", "frame_detached", "observation_unavailable",
}
API_KINDS = {
    "mtop.taobao.idle.pc.detail": "detail",
    "mtop.taobao.idlemtopsearch.pc.search": "search",
    "mtop.idle.web.user.page.head": "seller_home",
    "mtop.idle.web.xyh.item.list": "seller_items",
    "mtop.idle.web.trade.rate.list": "seller_ratings",
}
VERIFICATION_WIDGET_SELECTORS = ("div.baxia-dialog-mask", "div.J_MIDDLEWARE_FRAME_WIDGET")
WIDGET_PROBE_FAILURES = {"timeout", "page_closed", "context_changed", "invalid_snapshot", "unavailable"}
FRAME_HINTS = ("baxia", "captcha", "j_middleware_frame_widget", "/_____tmd_____/punish")
FRAME_ORIGIN_DOMAINS = ("goofish.com", "alicdn.com", "taobao.com")
FRAME_DIAGNOSTIC_LIMIT = 32
DIAGNOSTIC_RESOURCE_TYPES = {"script", "stylesheet", "image", "font", "xhr", "fetch"}


def _frame_origin(frame):
    parts = urlsplit(frame.url)
    host = parts.hostname or ""
    trusted = parts.scheme == "https" and any(
        host == domain or host.endswith("." + domain)
        for domain in FRAME_ORIGIN_DOMAINS
    )
    return parts, trusted


def frame_candidate_reason(frame):
    try:
        if frame.parent_frame is None:
            return "main_frame"
        parts, trusted = _frame_origin(frame)
        if not trusted and frame.url not in {"about:blank", "about:srcdoc"}:
            return "unsupported_origin"
        source = f"{frame.name} {parts.hostname or ''} {parts.path}".lower()
        return "hint_match" if any(token in source for token in FRAME_HINTS) else "no_hint"
    except (AttributeError, ValueError):
        return "metadata_unavailable"


def verification_frame_candidate(frame):
    return frame_candidate_reason(frame) == "hint_match"


async def verification_frame_visible(frame):
    element = await frame.frame_element()
    box = await element.bounding_box()
    return bool(box and box["width"] > 0 and box["height"] > 0 and await element.is_visible())


async def verification_frame_content(frame, diagnostic):
    """Read an already attached, recognized frame without navigating it."""
    try:
        async with asyncio.timeout(.35):
            diagnostic["stage"] = "visibility"
            diagnostic["visible"] = await verification_frame_visible(frame)
            if not diagnostic["visible"]:
                return False, "frame_hidden"
            diagnostic["stage"] = "origin"
            origin = frame.url
            if not _frame_origin(frame)[1]:
                return False, "frame_not_ready"
            diagnostic["stage"] = "document"
            snapshot = await frame.evaluate(r"""() => {
                const readyState = document.readyState;
                if (readyState === "loading") return {ready: false, readyState};
                const visible = node => {
                    const box = node.getBoundingClientRect(), style = getComputedStyle(node);
                    return box.width > 0 && box.height > 0 && style.visibility === "visible";
                };
                const text = (document.body?.innerText || "").slice(0, 4096);
                const prompt = /安全验证|请(?:完成|进行)验证|(?:滑动|拖动)滑块|请输入验证码|verify (?:that )?you are human|security verification|slide to verify/i.test(text);
                if (prompt) return {ready: true, readyState, marker: true, prompt};
                const control = Array.from(document.querySelectorAll(
                    'input[autocomplete="one-time-code"], .nc_scale, .btn_slide, [role="slider"][id^="nc_"]'
                )).some(visible);
                return {ready: true, readyState, marker: control, prompt, control};
            }""")
            # A navigation during the read cannot transfer trust to another document.
            if frame.url != origin:
                diagnostic["stage"] = "document_changed"
                return False, "frame_not_ready"
            ready_state = snapshot.get("readyState")
            if ready_state in ("loading", "interactive", "complete"):
                diagnostic["document_ready_state"] = ready_state
            if snapshot.get("ready") is not True:
                return False, "frame_not_ready"
            for key in ("prompt", "control"):
                if type(snapshot.get(key)) is bool:
                    diagnostic[key] = snapshot[key]
            return (True, None) if snapshot.get("marker") is True else (False, "frame_no_marker")
    except TimeoutError:
        return False, "frame_read_timeout"
    except Exception:
        return False, "frame_unreadable"


class FrameDiagnostics:
    """Bounded trace of the trigger page using observation-local frame IDs."""
    def __init__(self, started):
        self.started = started
        self.events = deque(maxlen=FRAME_DIAGNOSTIC_LIMIT)
        self.frames = {}
        self.sequence = 0
        self.decisive_sample = None
        self.baseline = None

    def capture_baseline(self, page):
        main_frame = getattr(page, "main_frame", None)
        children = [frame for frame in getattr(page, "frames", ()) if frame is not main_frame]
        self.baseline = {"child_frames": len(children),
                         "candidates": sum(verification_frame_candidate(frame) for frame in children)}
        for frame in children[:FRAME_DIAGNOSTIC_LIMIT]:
            self.record("present_at_gate", frame)

    def frame_id(self, frame):
        if id(frame) not in self.frames and len(self.frames) < FRAME_DIAGNOSTIC_LIMIT:
            self.frames[id(frame)] = (frame, len(self.frames) + 1)
        entry = self.frames.get(id(frame))
        return entry[1] if entry else None

    def record(self, event, frame=None, **facts):
        self.sequence += 1
        row = {"id": self.sequence, "event": event,
               "elapsed_ms": int((asyncio.get_running_loop().time() - self.started) * 1000), **facts}
        if frame is not None:
            try:
                parent = frame.parent_frame
                parts, trusted = _frame_origin(frame)
                host = parts.hostname or ""
                category = next((domain for domain in FRAME_ORIGIN_DOMAINS
                                 if host == domain or host.endswith("." + domain)), "other") if trusted else "other"
                if frame.url in {"about:blank", "about:srcdoc"}:
                    category = "placeholder"
                row.update(frame_id=self.frame_id(frame), parent_frame_id=self.frame_id(parent) if parent is not None else None,
                           origin_category=category, candidate_reason=frame_candidate_reason(frame))
            except Exception:
                row["frame_metadata_unavailable"] = True
        self.events.append(row)
        return row

    def snapshot(self):
        decisive_id = self.decisive_sample["id"] if self.decisive_sample else None
        snapshot = {"baseline": self.baseline, "events": list(self.events),
                    "dropped_events": self.sequence - len(self.events), "decisive_sample_id": decisive_id}
        if decisive_id is not None and decisive_id < self.events[0]["id"]:
            snapshot["decisive_sample"] = self.decisive_sample
        return snapshot


class CollectionStopped(asyncio.CancelledError):
    """Control cancellation must not become an ordinary per-item error."""


def is_verification_response(data):
    """Match the business code, not incidental response text or HTTP status."""
    ret = data.get("ret") if isinstance(data, dict) else None
    values = [ret] if isinstance(ret, str) else ret if isinstance(ret, list) else []
    return any(isinstance(v, str) and v.split("::", 1)[0] == "FAIL_SYS_USER_VALIDATE" for v in values)


def is_login_navigation(url):
    parts = urlsplit(url)
    host = parts.hostname or ""
    path = parts.path.rstrip("/")
    if parts.scheme != "https" or not (host == "goofish.com" or host.endswith(".goofish.com")):
        return False
    return path.endswith("/mini_login") or (host == "passport.goofish.com" and path.endswith("/login"))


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
        return any(verification_frame_candidate(frame) for frame in page.frames)
    except Exception:
        return None


async def visible_verification_widget(page, kind):
    for selector in VERIFICATION_WIDGET_SELECTORS:
        locator = page.locator(selector)
        evidence, failure = await verification_widget_content(locator)
        if failure:
            # A diagnostic timeout must not suppress the original safety signal.
            if not await locator.is_visible():
                continue
        elif not evidence["widget_visible"]:
            continue
        frame_marker = verification_frame_marker(page)
        # An empty, non-interactive middleware mount point is not a challenge.
        # A present or uninspectable frame, populated container, or unknown
        # snapshot keeps the conservative stop behavior.
        if (selector == "div.J_MIDDLEWARE_FRAME_WIDGET" and frame_marker is False
                and evidence.get("verification_empty_placeholder") is True):
            continue
        if failure:
            evidence["widget_probe_failure"] = failure
        try:
            metadata = request_metadata(SimpleNamespace(url=page.url, post_data=None))
        except (AttributeError, ValueError):
            metadata = {}  # A diagnostic URL failure cannot suppress a visible challenge.
        return {**metadata, "request_kind": kind, "signal": "verification_widget", "widget_selector": selector,
                "verification_frame_marker": frame_marker, **evidence}
    return None


async def verification_widget_content(locator):
    """Detect and sample the visible container in one local DOM snapshot."""
    try:
        async with asyncio.timeout(1):
            evidence = await locator.evaluate_all(r"""containers => {
                const visible = control => {
                    const bounds = control.getBoundingClientRect();
                    return bounds.width > 0 && bounds.height > 0 &&
                        getComputedStyle(control).visibility === "visible";
                };
                const container = containers.find(node => node.isConnected && visible(node));
                if (!container) return {widget_visible: false};
                const controls = container.querySelectorAll(
                    'input[autocomplete="one-time-code"], .nc_scale .btn_slide, [role="slider"][id^="nc_"]'
                );
                const prompt = /请(?:完成|进行)(?:安全)?验证|(?:滑动|拖动)滑块|请输入验证码|verify (?:that )?you are human|complete (?:the )?security verification|slide to verify/i;
                return {
                    widget_visible: true,
                    verification_control_visible: Array.from(controls).some(visible),
                    verification_prompt_visible: prompt.test((container.innerText || "").slice(0, 4096)),
                    verification_empty_placeholder: container.childElementCount === 0 &&
                        !(container.textContent || "").trim() &&
                        !container.shadowRoot &&
                        !container.hasAttribute("role") && !container.hasAttribute("tabindex") &&
                        !container.hasAttribute("aria-label") && !container.hasAttribute("aria-labelledby") &&
                        !container.isContentEditable && getComputedStyle(container).pointerEvents === "none"
                };
            }""")
        keys = ("widget_visible", "verification_control_visible", "verification_prompt_visible",
                "verification_empty_placeholder")
        if type(evidence.get("widget_visible")) is bool:
            return {key: evidence[key] for key in keys if type(evidence.get(key)) is bool}, None
        return {}, "invalid_snapshot"
    except TimeoutError:
        return {}, "timeout"
    except Exception as exc:
        message = str(exc).lower()
        if "has been closed" in message:
            return {}, "page_closed"
        if "execution context was destroyed" in message or "frame was detached" in message:
            return {}, "context_changed"
        return {}, "unavailable"


class CollectionSafety:
    """One event-loop-owned latch shared by all browser contexts and dispatchers.

    The route callback checks/assigns admission without yielding. Requests already
    admitted are in flight; every route arriving after latch is aborted. This is
    also the final barrier when upstream catches an exception or a queue wakes.
    """
    def __init__(self, on_stop=None, *, on_pending=None, on_suspected=None, observation_seconds=OBSERVATION_SECONDS):
        self.verification_state = "NORMAL"
        self.error_code = None
        self.event = None
        self.owner = None
        self.on_stop = on_stop
        self.on_pending = on_pending
        self.on_suspected = on_suspected
        self.observation_seconds = observation_seconds
        self.observation = None
        self.trigger_page = None
        self.observation_started = None
        self.admission_closed_at = None
        self.frame_changed = asyncio.Event()
        self.frames_seen = set()
        self.frame_detached = False
        self.frame_navigation_blocked = False
        self.callbacks = []
        self.observers = set()
        self.requests = OrderedDict()
        self.sequence = 0
        self.requests_denied_after_latch = 0
        self.frame_diagnostics = None
        self.denied_requests = {}
        self.denied_observation_resources = {}

    def check(self):
        if self.blocked:
            raise CollectionStopped(self.error_code or INCONCLUSIVE_ERROR)

    @property
    def blocked(self):
        return self.verification_state != "NORMAL" or self.error_code is not None

    def suspect(self, page, metadata):
        if self.blocked:
            return
        self.verification_state = "SUSPECTED"  # Close admission before any await or reporting.
        self.trigger_page = page
        self.observation_started = asyncio.get_running_loop().time()
        self.admission_closed_at = datetime.now(timezone.utc).isoformat()
        self.observation = asyncio.create_task(self.observe_suspect(page, metadata))
        if self.on_suspected:
            self._observe(self.on_suspected(page))
        try:
            if self.on_pending:
                self.on_pending()
        except Exception:
            pass  # Reporting cannot reopen admission.
        self.frame_diagnostics = FrameDiagnostics(self.observation_started)
        try:
            self.frame_diagnostics.capture_baseline(page)
        except Exception:
            pass  # Diagnostics cannot interrupt the existing observation.

    async def wait_for_observation(self, page=None):
        if self.verification_state == "SUSPECTED" and (page is None or page is self.trigger_page):
            await asyncio.shield(self.observation)

    async def observe_suspect(self, page, metadata):
        reason = "no_confirming_evidence"
        reason_sample = None
        deadline = self.observation_started + self.observation_seconds
        try:
            async with asyncio.timeout_at(deadline):
                while self.verification_state == "SUSPECTED":
                    if getattr(page, "is_closed", lambda: False)():
                        reason = "page_closed"
                        reason_sample = None
                        break
                    self.frame_changed.clear()
                    candidates = [frame for frame in getattr(page, "frames", ()) if verification_frame_candidate(frame)]
                    for frame in candidates[:16]:
                        self.frames_seen.add(id(frame))
                        diagnostic = {}
                        try:
                            confirmed, observed = await verification_frame_content(frame, diagnostic)
                        except asyncio.CancelledError:
                            self.frame_diagnostics.record("sample", frame, outcome="sample_cancelled", **diagnostic)
                            raise
                        sample = self.frame_diagnostics.record(
                            "sample", frame, outcome="confirmed" if confirmed else observed, **diagnostic)
                        if confirmed:
                            self.frame_diagnostics.decisive_sample = sample
                            self.latch("verification_required", {**metadata, "verification_frame_confirmed": True})
                            return
                        if observed:
                            reason, reason_sample = observed, sample
                    try:
                        await asyncio.wait_for(self.frame_changed.wait(), timeout=.15)
                    except TimeoutError:
                        pass  # Content can render after navigation without firing another frame event.
        except TimeoutError:
            pass
        except Exception:
            reason = "observation_unavailable"
            reason_sample = None
        if self.verification_state == "SUSPECTED":
            if self.frame_navigation_blocked:
                reason, reason_sample = "frame_navigation_blocked", None
            elif self.frame_detached and reason != "page_closed":
                reason, reason_sample = "frame_detached", None
            self.frame_diagnostics.decisive_sample = reason_sample
            self.latch(INCONCLUSIVE_ERROR, {**metadata, "observation_reason": reason})

    def subscribe(self, callback):
        self.callbacks.append(callback)
        if self.error_code:
            callback()

    def latch(self, code, metadata=None, business_code=None):
        if code not in CONTROL_ERRORS:
            return
        if self.error_code is not None:
            return
        self.error_code = code
        if code == "verification_required":
            self.verification_state = "CONFIRMED"
        elif code == INCONCLUSIVE_ERROR:
            self.verification_state = "INCONCLUSIVE"
        else:
            self.verification_state = "NORMAL"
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
        if raw.get("signal") in {"verification_widget", "verification_frame"}:
            safe["signal"] = raw["signal"]
            if raw.get("widget_selector") in VERIFICATION_WIDGET_SELECTORS:
                safe["widget_selector"] = raw["widget_selector"]
            for key in ("verification_frame_marker", "verification_control_visible", "verification_prompt_visible"):
                if type(raw.get(key)) is bool:
                    safe[key] = raw[key]
            if raw.get("widget_probe_failure") in WIDGET_PROBE_FAILURES:
                safe["widget_probe_failure"] = raw["widget_probe_failure"]
        if raw.get("verification_frame_confirmed") is True:
            safe["verification_frame_confirmed"] = True
        if raw.get("observation_reason") in OBSERVATION_REASONS:
            safe["observation_reason"] = raw["observation_reason"]
        if self.observation_started is not None:
            safe["observation_ms"] = int((asyncio.get_running_loop().time() - self.observation_started) * 1000)
        self.event = {"event": "collection_safety_stop", "error_code": code,
                      "verification_state": self.verification_state,
                      "detected_at": self.admission_closed_at or now, "latched_at": self.admission_closed_at or now,
                      "finalized_at": now, "request_admissions_at_latch": self.sequence, **safe}
        if business_code == "FAIL_SYS_USER_VALIDATE":
            self.event["business_code"] = business_code
        if self.frame_diagnostics is not None:
            self.event["frame_diagnostics"] = self.frame_diagnostics.snapshot()
        self.event["request_denials"] = self.request_denial_summary()
        # Lock first, report second. Diagnostics must never reopen the gate.
        try:
            if self.on_stop:
                self.on_stop(self.event)
        except Exception:
            pass
        for callback in self.callbacks:
            try:
                callback()
            except Exception:
                pass
        if self.owner and self.owner is not asyncio.current_task():
            self.owner.cancel()

    async def route(self, route):
        if self.blocked:
            self.requests_denied_after_latch += 1
            stage = "observing" if self.verification_state == "SUSPECTED" else "after_terminal"
            request = route.request
            kind = self.denied_request_kind(request)
            if stage == "observing" and kind in {"trigger_child_navigation", "unattributed_navigation_with_hint"}:
                self.frame_navigation_blocked = True
                self.frame_changed.set()
            counts = self.denied_requests.setdefault(stage, {}).setdefault(
                kind, {"attempts": 0, "aborted": 0, "abort_failed": 0, "abort_cancelled": 0})
            counts["attempts"] += 1
            try:
                await route.abort()
            except asyncio.CancelledError:
                counts["abort_cancelled"] += 1
                raise
            except Exception:
                counts["abort_failed"] += 1
                raise
            else:
                counts["aborted"] += 1
            finally:
                if stage == "observing" and kind == "non_navigation":
                    self.record_denied_observation_resource(request)
            return
        self.sequence += 1
        meta = {**request_metadata(route.request), "request_sequence": self.sequence,
                "request_started_at": datetime.now(timezone.utc).isoformat()}
        self.requests[route.request] = meta
        if len(self.requests) > 2048:
            self.requests.popitem(last=False)
        await route.continue_()

    def denied_request_kind(self, request):
        try:
            if not request.is_navigation_request():
                return "non_navigation"
            try:
                frame = request.frame
            except Exception:
                frame = None
            if frame is None:
                if any(marker in urlsplit(request.url).path.lower() for marker in FRAME_HINTS):
                    return "unattributed_navigation_with_hint"
                return "unattributed_navigation"
            if frame.parent_frame is not None:
                return "trigger_child_navigation" if frame.page is self.trigger_page else "other_child_navigation"
            return "main_frame_navigation"
        except Exception:
            return "unknown"

    def record_denied_observation_resource(self, request):
        """Count resource types by frame role without retaining request identifiers."""
        owner, resource = "unattributed", "other"
        try:
            kind = request.resource_type
            if kind in DIAGNOSTIC_RESOURCE_TYPES:
                resource = kind
            frame = request.frame
            if frame.page is not self.trigger_page:
                owner = "other_page"
            elif frame.parent_frame is None:
                owner = "trigger_main_frame"
            elif verification_frame_candidate(frame):
                owner = "trigger_candidate_frame"
            else:
                owner = "trigger_other_frame"
        except Exception:
            pass  # A request frame can detach or be unavailable during abort.
        counts = self.denied_observation_resources.setdefault(owner, {})
        counts[resource] = counts.get(resource, 0) + 1

    def request_denial_summary(self):
        return {stage: {kind: dict(counts) for kind, counts in kinds.items()}
                for stage, kinds in self.denied_requests.items()}

    async def inspect_response(self, response):
        try:
            meta = dict(self.requests.get(response.request) or request_metadata(response.request))
            status = response.status
            if type(status) is int and 100 <= status <= 599:
                meta["http_status"] = status
            url = urlsplit(response.url)
            if is_login_navigation(response.url):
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
        changed = asyncio.Event()

        def frame_changed(frame, event):
            changed.set()
            if page is self.trigger_page:
                if event == "detached" and (id(frame) in self.frames_seen or verification_frame_candidate(frame)):
                    self.frame_detached = True
                self.frame_changed.set()
                if self.verification_state == "SUSPECTED" and self.frame_diagnostics is not None:
                    self.frame_diagnostics.record(event, frame)

        page.on("frameattached", lambda frame: frame_changed(frame, "attached"))
        page.on("framenavigated", lambda frame: frame_changed(frame, "navigated"))
        page.on("framedetached", lambda frame: frame_changed(frame, "detached"))
        page.on("close", lambda *_: self.frame_changed.set() if page is self.trigger_page else None)
        close = page.close

        async def close_after_observation(*args, **kwargs):
            await self.wait_for_observation(page)
            return await close(*args, **kwargs)

        page.close = close_after_observation
        self._observe(self.watch_page(page, changed))

    async def watch_page(self, page, changed=None):
        try:
            while not self.blocked and not page.is_closed():
                if changed is not None:
                    changed.clear()
                url = urlsplit(page.url)
                if is_login_navigation(page.url):
                    self.latch("login_required")
                    break
                if url.hostname == "goofish.com" or (url.hostname or "").endswith(".goofish.com"):
                    kind = "seller_home" if url.path == "/personal" else "detail" if url.path == "/item" else "search"
                    widget = await visible_verification_widget(page, kind)
                    if widget:
                        self.suspect(page, widget)
                        return
                    candidates = [frame for frame in getattr(page, "frames", ()) if verification_frame_candidate(frame)]
                    for frame in candidates[:16]:
                        try:
                            async with asyncio.timeout(.35):
                                visible = await verification_frame_visible(frame)
                        except Exception:
                            continue
                        if visible:
                            self.suspect(page, {"request_kind": kind, "signal": "verification_frame",
                                                "verification_frame_marker": True})
                            return
                if changed is None:
                    await asyncio.sleep(.2)
                else:
                    try:
                        await asyncio.wait_for(changed.wait(), timeout=.2)
                    except TimeoutError:
                        pass
        except (Exception, asyncio.CancelledError):
            pass

    async def install(self, context):
        await context.route("**/*", self.route)
        context.on("response", self.observe_response)
        context.on("page", self.observe_page)

    async def close(self):
        await self.wait_for_observation()
        if self.observation is not None and not self.observation.done():
            self.observation.cancel()
            await asyncio.gather(self.observation, return_exceptions=True)
        tasks = tuple(self.observers)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
