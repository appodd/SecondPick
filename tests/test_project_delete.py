import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from shopping_agent.auto_covers import AutoCovers, load_state, state_edit
from shopping_agent.browser_jobs import BrowserJobStore
from shopping_agent.config import AppConfig
from shopping_agent.db import add_listing_snapshot, attach_run_to_task, create_search_run, upsert_listing
from shopping_agent.monitor_logs import monitor_directory
from shopping_agent.monitoring import MonitorStore
from shopping_agent.project_delete import (
    PROJECT_TABLES, SOURCE_TABLES, ProjectCleanupPending, ProjectDeleteConflict, ProjectRequests, delete_project,
)
from shopping_agent.project_research import ProjectResearch
from shopping_agent.web.project_routes import register_project_routes


@pytest.fixture
def projects(tmp_path):
    config = AppConfig(database_path=tmp_path / 'native.sqlite', media_dir=tmp_path / 'media')
    config.monitor_engine.work_dir = tmp_path / 'monitor-work'
    research = ProjectResearch(config, None, MonitorStore(config))
    first = research.create('First', 'First goal', None, [], [], 2, False)['id']
    second = research.create('Second', 'Second goal', None, [], [], 2, False)['id']
    return research, first, second


def seed(research, first, second):
    with research.source_db() as conn:
        run = create_search_run(conn, 'mock', '')
        for task in (first, second):
            attach_run_to_task(conn, task, run)
        listing = upsert_listing(conn, 'xianyu', 'https://example.test/item')
        add_listing_snapshot(conn, listing, run, title='Shared listing', price_text='100')
        conn.execute("INSERT INTO media_assets(listing_id,media_type,source_url,local_path,created_at) VALUES(?, 'product_image_url', 'https://example.test/image', '', 'now')", (listing,))
        message = conn.execute("INSERT INTO conversation_messages(task_id,role,content,created_at) VALUES(?,'user','queued','now')", (first,)).lastrowid
        operation = conn.execute("INSERT INTO operations(task_id,user_message_id,kind,state,created_at) VALUES(?,?,'codex_message','queued','now')", (first, message)).lastrowid
        conn.execute('UPDATE conversation_messages SET operation_id=? WHERE id=?', (operation, message))
        conn.execute("INSERT INTO browser_jobs(kind,task_id,state,created_at) VALUES('collection',?,'queued','now')", (first,))
    now = research.clock()
    with research.db() as conn:
        for task in (first, second):
            conn.execute('INSERT INTO favorites VALUES(?,?,?)', (task, listing, now))
            study = conn.execute("""INSERT INTO studies(task_id,kind,state,request_json,versions_json,snapshot_at,created_at,request_key)
                VALUES(?,'initial','queued','{}','[]',?,?,?)""", (task, now, now, str(task))).lastrowid
            conn.execute('INSERT INTO study_priorities VALUES(?,?)', (study, 10))
            report = conn.execute('INSERT INTO reports(task_id,study_id,content,candidate_ids_json,snapshot_at,created_at,limited) VALUES(?,?,?,?,?,?,1)',
                                  (task, study, 'summary', '[]', now, now)).lastrowid
            conn.execute('INSERT INTO report_members VALUES(?,?,?)', (report, listing, 'same'))
        conn.execute("INSERT INTO sellers(seller_id,profile_json,observed_at) VALUES('1','{}',?)", (now,))
    return run, listing


def test_delete_both_databases_and_queued_work_preserves_shared_evidence(projects):
    research, first, second = projects
    run, listing = seed(research, first, second)
    monitor = research.create_window(first, 'Watch', 'ongoing', None, dict(
        keyword='mock', interval_seconds=60, max_pages=1, max_items=5, collect_seller_profiles=False))['monitor_id']
    research.monitors.control(first, monitor, 'pause')
    directory = monitor_directory(research.config, monitor)
    directory.mkdir(parents=True)
    (directory / 'log.txt').write_text('mock')
    AutoCovers(research.config).activate()
    with state_edit(research.config) as cover:
        cover['jobs']['first'] = {'task': first, 'state': 'queued'}
        cover['jobs']['second'] = {'task': second, 'state': 'queued'}
    assert delete_project(research, first, 'First') == {'id': first, 'deleted': True}
    assert delete_project(research, first, 'First') == {'id': first, 'deleted': True}
    assert not directory.exists()
    assert list(load_state(research.config)['jobs']) == ['second']
    with research.source_db() as conn:
        for table in SOURCE_TABLES:
            assert not conn.execute(f'SELECT 1 FROM {table} WHERE task_id=?', (first,)).fetchone(), table
        assert conn.execute('SELECT 1 FROM task_runs WHERE task_id=? AND run_id=?', (second, run)).fetchone()
        assert conn.execute('SELECT 1 FROM listings WHERE id=?', (listing,)).fetchone()
        assert conn.execute('SELECT 1 FROM media_assets WHERE listing_id=?', (listing,)).fetchone()
        assert not conn.execute('PRAGMA foreign_key_check').fetchall()
    with research.db() as conn:
        for table in PROJECT_TABLES:
            assert not conn.execute(f'SELECT 1 FROM {table} WHERE task_id=?', (first,)).fetchone(), table
        assert conn.execute('SELECT 1 FROM report_members').fetchall()
        assert conn.execute('SELECT 1 FROM sellers').fetchone()
        assert conn.execute('SELECT 1 FROM favorites WHERE task_id=?', (second,)).fetchone()
        with pytest.raises(sqlite3.IntegrityError, match='project_deleted'):
            conn.execute('INSERT INTO favorites VALUES(?,?,?)', (first, listing, 'late'))


def test_source_database_failure_rolls_back_both_databases_and_retries(projects):
    research, first, second = projects
    seed(research, first, second)
    with research.source_db() as conn:
        conn.execute("""CREATE TRIGGER block_delete BEFORE DELETE ON research_tasks
                        BEGIN SELECT RAISE(ABORT, 'injected native error'); END""")
    with pytest.raises(sqlite3.IntegrityError, match='injected native error'):
        delete_project(research, first, 'First')
    assert research.require(first)['title'] == 'First'
    with research.db() as conn:
        assert conn.execute('SELECT 1 FROM reports WHERE task_id=?', (first,)).fetchone()
        assert not conn.execute('SELECT 1 FROM project_deletions').fetchone()
    with research.source_db() as conn:
        assert conn.execute('SELECT 1 FROM operations WHERE task_id=?', (first,)).fetchone()
        conn.execute('DROP TRIGGER block_delete')
    assert delete_project(research, first, 'First')['deleted']
    assert research.require(second)['title'] == 'Second'


@pytest.mark.parametrize('active', ['monitor', 'monitor_running', 'study', 'operation', 'browser', 'cover'])
def test_refuses_active_project_work(projects, active):
    research, first, second = projects
    seed(research, first, second)
    if active.startswith('monitor'):
        research.create_window(first, 'Watch', 'ongoing', None, dict(
            keyword='mock', interval_seconds=60, max_pages=1, max_items=5, collect_seller_profiles=False))
        if active == 'monitor_running':
            with research.source_db() as conn:
                conn.execute("UPDATE monitors SET state='running', desired_state='paused' WHERE task_id=?", (first,))
    elif active == 'cover':
        AutoCovers(research.config).activate()
        with state_edit(research.config) as cover:
            cover['jobs']['first'] = {'task': first, 'state': 'fetching'}
    else:
        database = research.db if active == 'study' else research.source_db
        table = {'study': 'studies', 'operation': 'operations', 'browser': 'browser_jobs'}[active]
        with database() as conn:
            conn.execute(f"UPDATE {table} SET state='running' WHERE task_id=?", (first,))
    with pytest.raises(ProjectDeleteConflict):
        delete_project(research, first, 'First')
    assert research.require(first)['title'] == 'First'
    assert delete_project(research, second, 'Second')['deleted']


def test_file_failure_can_be_retried_after_reopening(projects, monkeypatch):
    research, first, second = projects
    monitor = research.create_window(first, 'Watch', 'ongoing', None, dict(
        keyword='mock', interval_seconds=60, max_pages=1, max_items=5, collect_seller_profiles=False))['monitor_id']
    research.monitors.control(first, monitor, 'pause')
    directory = monitor_directory(research.config, monitor)
    directory.mkdir(parents=True)
    with monkeypatch.context() as patch:
        def locked(_path):
            raise OSError('injected file lock')
        patch.setattr('shopping_agent.project_delete.shutil.rmtree', locked)
        with pytest.raises(ProjectCleanupPending):
            delete_project(research, first, 'First')
    assert directory.exists()
    reopened = ProjectResearch(research.config, None, research.monitors)
    assert delete_project(reopened, first, 'First')['deleted']
    assert not directory.exists()
    assert reopened.require(second)['title'] == 'Second'


def test_delete_endpoint_requires_confirmation_and_current_title(projects):
    research, first, second = projects
    app = FastAPI()
    app.state.project_research = research
    register_project_routes(app)
    with TestClient(app) as client:
        def remove(title, confirmed):
            return client.request('DELETE', f'/api/projects/{first}', json={'expected_title': title, 'confirmed': confirmed})
        assert remove('First', False).status_code == 422
        assert remove('Second', True).status_code == 409
        assert remove('First', True).json() == {'id': first, 'deleted': True}
    assert research.require(second)['title'] == 'Second'


def test_mutations_and_deletion_exclude_each_other_only_for_target():
    gate = ProjectRequests()
    with gate.use(1, deleting=False), pytest.raises(ProjectDeleteConflict):
        with gate.use(1, deleting=True):
            pytest.fail('admitted deletion during a mutation')
    with gate.use(1, deleting=True), gate.use(2, deleting=False), pytest.raises(ProjectDeleteConflict):
        with gate.use(1, deleting=False):
            pytest.fail('admitted mutation during deletion')


def test_queued_browser_claim_waiting_on_deletion_cannot_start(projects, monkeypatch):
    from shopping_agent import project_delete
    research, first, second = projects
    seed(research, first, second)
    store = BrowserJobStore(research.config)
    with research.source_db() as conn:
        job = conn.execute('SELECT id FROM browser_jobs WHERE task_id=?', (first,)).fetchone()[0]
    deleting, release = Event(), Event()
    remove = project_delete._delete_children

    def hold(conn, task_id):
        deleting.set()
        assert release.wait(5)
        remove(conn, task_id)

    monkeypatch.setattr(project_delete, '_delete_children', hold)
    with ThreadPoolExecutor(2) as pool:
        deletion = pool.submit(delete_project, research, first, 'First')
        try:
            assert deleting.wait(5)
            claim = pool.submit(store.claim, job)
        finally:
            release.set()
        assert deletion.result(timeout=10)['deleted']
        assert claim.result(timeout=10) is False


def test_cancelled_agent_worker_must_exit_before_deletion(projects):
    research, first, second = projects
    seed(research, first, second)
    with research.source_db() as conn:
        operation = conn.execute("UPDATE operations SET state='cancelled' WHERE task_id=? RETURNING id", (first,)).fetchone()[0]
    with pytest.raises(ProjectDeleteConflict, match='Agent'):
        delete_project(research, first, 'First', operation_workers=lambda: (operation,))
    assert delete_project(research, first, 'First')['deleted']


def test_non_atomic_journal_mode_fails_closed(projects):
    research, first, second = projects
    with research.source_db() as conn:
        assert conn.execute('PRAGMA journal_mode=WAL').fetchone()[0] == 'wal'
    with pytest.raises(ProjectDeleteConflict, match='日志模式'):
        delete_project(research, first, 'First')
    assert research.require(first)['title'] == 'First'
    assert research.require(second)['title'] == 'Second'


def test_only_owned_visual_artifacts_are_removed(projects):
    research, first, _ = projects
    directories = []
    with research.db() as conn:
        for marker in ['owned', 'unbound']:
            study = conn.execute("""INSERT INTO studies(task_id,kind,state,request_json,versions_json,snapshot_at,created_at,request_key)
                VALUES(?,'visual','completed','{}','[]','now','now',?)""", (first, marker)).lastrowid
            digest = 'a' * 64
            conn.execute('INSERT INTO study_evidence_context VALUES(?,?)',
                         (study, json.dumps({'visual': {'approval': {'request_sha256': digest}}})))
            path = research.config.media_dir / 'visual-research' / str(study)
            path.mkdir(parents=True)
            (path / 'attempt.json').write_text(json.dumps({'request_body_sha256': digest if marker == 'owned' else 'b' * 64}))
            directories.append(path)
    assert delete_project(research, first, 'First')['deleted']
    assert not directories[0].exists()
    assert directories[1].exists()
