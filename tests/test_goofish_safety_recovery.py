"""Safety-stop recovery uses temporary stores and never launches collection."""
from fastapi.testclient import TestClient

from shopping_agent.db import connect, create_search_run, attach_run_to_task, upsert_listing, add_listing_snapshot
from shopping_agent.web.app import create_app


def test_ongoing_verification_requires_verified_login_and_explicit_new_window(tmp_path, monkeypatch):
    config = tmp_path / "config.toml"
    config.write_text(f'database_path="{(tmp_path / "test.sqlite").as_posix()}"\n'
        f'browser_profile_dir="{(tmp_path / "profile").as_posix()}"\n[monitor_engine]\nenabled=true\n'
        f'work_dir="{(tmp_path / "engine").as_posix()}"\n')
    app = create_app(config, tmp_path / "settings.json")
    with TestClient(app, base_url="http://127.0.0.1") as client:
        # No scheduler is allowed to dispatch any real engine work in this test.
        app.state.monitor_coordinator.shutdown()
        service = app.state.project_research
        store = app.state.monitor_store
        tid = service.create("test", "controller", 300, [], [], 2, False)["id"]
        mid = service.create_window(tid, "ongoing", "ongoing", None,
            dict(keyword="controller", max_pages=1, max_items=2, interval_seconds=60,
                 collect_seller_profiles=False))["monitor_id"]
        with connect(service.config.database_path) as conn:
            search = create_search_run(conn, "controller", "")
            attach_run_to_task(conn, tid, search)
            saved = upsert_listing(conn, "xianyu", "https://www.goofish.com/item?id=synthetic")
            add_listing_snapshot(conn, saved, search, title="saved controller", price_text="250")
        assert store.claim_due()["id"] == mid
        store.finish(mid, dict(error_code="verification_required", imported=1))
        service.settle_windows()
        current = service.windows(tid)["items"][0]
        old = current["runs"][0]
        assert old["state"] == "failed" and old["error"] == "verification_required"
        assert current["monitor"]["state"] == "needs_attention"
        assert store.claim_due() is None
        url = f"/api/projects/{tid}/monitors/{mid}/runs"
        for auth in ("invalid", "unknown"):
            app.state.browser_store.set_auth(auth)
            assert client.post(url).status_code == 409
            assert len(service.windows(tid)["items"][0]["runs"]) == 1
        import asyncio
        from test_auth_guard import install_manual_browser
        from shopping_agent.browser_collection import BrowserCollectionBackend
        auth = app.state.browser_store
        install_manual_browser(monkeypatch, auth, 'success', emulate_snapshot=True)
        job = auth.create_login(); auth.claim(job['id']); auth.update(job['id'], verify_requested=True)
        result = asyncio.run(BrowserCollectionBackend().run(auth.get(job['id']), auth, auth.config))
        auth.finish(job['id'], 'completed', result)
        # A login update alone neither dispatches nor creates another window.
        assert store.claim_due() is None
        assert len(service.windows(tid)["items"][0]["runs"]) == 1
        assert client.post(url).status_code == 202
        runs = service.windows(tid)["items"][0]["runs"]
        assert len(runs) == 2 and runs[0]["id"] != old["id"]
        assert runs[1]["id"] == old["id"] and runs[1]["state"] == "failed"
        with connect(service.config.database_path) as conn:
            assert conn.execute("SELECT id FROM listings WHERE id=?", (saved,)).fetchone()
        assert store.claim_due()["id"] == mid
