"""Local-only visual context for a suspected verification stop."""

import asyncio
import base64
from pathlib import Path
import re
from tempfile import NamedTemporaryFile


MAX_SCREENSHOT_BYTES = 512 * 1024
MAX_SCREENSHOTS = 5
SCREENSHOT_NAME = re.compile(r"safety-viewport-[0-9a-f]{32}\.jpg")


async def capture_viewport(page):
    session = None
    try:
        async with asyncio.timeout(.65):
            session = await page.context.new_cdp_session(page)
            # Capture the rendered surface without navigating, scrolling, or
            # waiting for fonts or other resources on the blocked page.
            result = await session.send("Page.captureScreenshot", {
                "format": "jpeg", "quality": 55, "captureBeyondViewport": False,
            })
            encoded = result["data"]
            if len(encoded) > 4 * ((MAX_SCREENSHOT_BYTES + 2) // 3):
                return "too_large", None
            image = base64.b64decode(encoded, validate=True)
            if len(image) > MAX_SCREENSHOT_BYTES:
                return "too_large", None
            if not image.startswith(b"\xff\xd8") or not image.endswith(b"\xff\xd9"):
                return "unavailable", None
            return "captured", image
    except TimeoutError:
        return "timeout", None
    except Exception:
        return "unavailable", None
    finally:
        if session is not None:
            try:
                async with asyncio.timeout(.05):
                    await session.detach()
            except Exception:
                pass


def save_viewport(directory, round_id, image):
    name = f"safety-viewport-{round_id}.jpg"
    if not SCREENSHOT_NAME.fullmatch(name) or directory.is_symlink():
        raise ValueError("Invalid screenshot destination")
    directory.mkdir(exist_ok=True)
    target = directory / name
    pending = None
    try:
        with NamedTemporaryFile(dir=directory, prefix=target.stem + "-", suffix=".tmp", delete=False) as stream:
            pending = Path(stream.name)
            stream.write(image)
        pending.replace(target)
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)

    try:
        older = sorted(
            (path for path in directory.glob("safety-viewport-*.jpg")
             if path != target and SCREENSHOT_NAME.fullmatch(path.name)
             and not path.is_symlink() and path.is_file()),
            key=lambda path: path.stat().st_mtime_ns, reverse=True,
        )
        for path in older[MAX_SCREENSHOTS - 1:]:
            path.unlink(missing_ok=True)
    except OSError:
        pass  # Retention failure cannot invalidate a successfully saved image.
