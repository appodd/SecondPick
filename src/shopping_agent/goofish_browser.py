"""Standalone collection browser boundary; credentials remain in memory."""
import copy
import math
import os
from types import SimpleNamespace

MAX_CREDENTIAL_BYTES = 1024 * 1024


def browser_compatibility_options():
    """Reviewed effective defaults of the pinned worker, shared with the probe.

    Preserve the existing worker's mobile compatibility baseline. This is not
    a captured device identity and includes no navigator overrides or headers.
    Return fresh nested values so a failed probe cannot mutate worker options.
    """
    return {
        "user_agent": "Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
        "viewport": {"width": 412, "height": 915},
        "device_scale_factor": 2.625,
        "is_mobile": True,
        "has_touch": True,
        "locale": "zh-CN",
        "timezone_id": "Asia/Shanghai",
        "color_scheme": "light",
    }


def worker_browser_channel(configured=None):
    # The worker's sanitized environment removes LOGIN_IS_EDGE and
    # RUNNING_IN_DOCKER; the pinned upstream therefore defaults to Chrome.
    return configured or 'chrome'


def protected_launch_options(channel=None):
    if channel not in (None, 'chrome', 'msedge', 'chromium'):
        raise RuntimeError('Unsupported monitor browser configuration')
    return dict(headless=True, chromium_sandbox=True,
                args=['--disable-dev-shm-usage', '--enable-automation'],
                **({'channel': channel} if channel else {}))


def protected_context_options(state, options):
    allowed = {key: copy.deepcopy(options[key]) for key in browser_compatibility_options() if key in options}
    return dict(**allowed, storage_state=copy.deepcopy(state), permissions=[],
                ignore_https_errors=False, accept_downloads=False, service_workers='block')


def collection_environment():
    keys = {"PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA",
            "APPDATA", "HOME", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "PLAYWRIGHT_BROWSERS_PATH", "LANG", "LC_ALL"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keys}
    env.update(RUN_HEADLESS="true", SKIP_AI_ANALYSIS="true", AI_DEBUG_MODE="false",
               ACCOUNT_ROTATION_ENABLED="false", PROXY_ROTATION_ENABLED="false", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1")
    return env


class CredentialError(ValueError):
    pass


def monitor_cookies(state):
    if not isinstance(state, dict) or not isinstance(state.get("cookies"), list):
        raise CredentialError("Invalid monitor credential")
    cookies = []
    if len(state["cookies"]) > 1000:
        raise CredentialError("Invalid monitor credential")
    for item in state["cookies"]:
        if not isinstance(item, dict):
            raise CredentialError("Invalid monitor credential")
        domain = item.get("domain", "")
        if not isinstance(domain, str):
            raise CredentialError("Invalid monitor credential")
        host = domain.lstrip(".").lower()
        if host != "goofish.com" and not host.endswith(".goofish.com"):
            continue
        if domain.startswith("..") or any(not label or label.startswith("-") or label.endswith("-") for label in host.split(".")):
            raise CredentialError("Invalid monitor credential")
        selected = {}
        for key, limit in (("name", 1024), ("value", 16384), ("path", 2048), ("domain", 253)):
            value = item.get(key)
            if not isinstance(value, str) or len(value) > limit or "\x00" in value:
                raise CredentialError("Invalid monitor credential")
            selected[key] = value
        if not selected["name"] or not selected["path"].startswith("/") or any(c not in "abcdefghijklmnopqrstuvwxyz0123456789.-" for c in host):
            raise CredentialError("Invalid monitor credential")
        expires = item.get("expires", -1)
        if type(expires) not in (int, float) or not math.isfinite(expires) or expires < 0 and expires != -1:
            raise CredentialError("Invalid monitor credential")
        selected["expires"] = expires
        for key in ("httpOnly", "secure"):
            value = item.get(key, False)
            if type(value) is not bool:
                raise CredentialError("Invalid monitor credential")
            selected[key] = value
        same_site = item.get("sameSite", "Lax")
        if same_site not in ("Lax", "Strict", "None"):
            raise CredentialError("Invalid monitor credential")
        selected["sameSite"] = same_site
        cookies.append(selected)
    if not cookies:
        raise CredentialError("Monitor login required")
    return dict(cookies=cookies, origins=[])


def protected_playwright(factory, state, *, browser_channel=None, safety=None):
    """Keep native navigation while enforcing launch/context protection."""
    class Browser:
        def __init__(self, native):
            self.native = native

        def __getattr__(self, name):
            return getattr(self.native, name)

        async def new_context(self, **kwargs):
            if safety:
                safety.check()
            context = await self.native.new_context(**protected_context_options(state, kwargs))
            if safety:
                await safety.install(context)
            return context

        async def close(self, **kwargs):
            if safety:
                await safety.wait_for_observation()
            return await self.native.close(**kwargs)

    class BrowserType:
        def __init__(self, native):
            self.native = native

        async def launch(self, **kwargs):
            channel = browser_channel if browser_channel is not None else kwargs.get("channel")
            if channel not in (None, "chrome", "msedge", "chromium") or kwargs.get("proxy"):
                raise RuntimeError("Unsupported monitor browser configuration")
            return Browser(await self.native.launch(**protected_launch_options(channel)))

    class Manager:
        def __init__(self):
            self.manager = factory()

        async def __aenter__(self):
            playwright = await self.manager.__aenter__()
            return SimpleNamespace(chromium=BrowserType(playwright.chromium))

        async def __aexit__(self, *args):
            return await self.manager.__aexit__(*args)

    return Manager
