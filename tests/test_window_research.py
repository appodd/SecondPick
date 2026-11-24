"""Timed window acceptance with real SQLite and a model double."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from shopping_agent import window_research
from shopping_agent.assessment import Criterion, ResearchResult
from shopping_agent.codex_runtime import AnswerResult
from test_project_research import ingest, research


def start_window(project):
    stamp = [datetime(2026, 10, 21, tzinfo=timezone.utc)]
    project.clock = lambda: stamp[0].isoformat()
    project.monitors.clock = lambda: stamp[0]
    project.monitors.window_guard = project.settle_windows
    project.monitors.continue_window = project.continue_window
    monitor = project.create_window(project.task_id, '限时研究', 'timed', 60, dict(
        keyword='MacBook', max_pages=1, max_items=50, interval_seconds=60, collect_seller_profiles=False))['monitor_id']
    assert project.monitors.claim_due()['id'] == monitor

    def expire():
        stamp[0] += timedelta(seconds=61)
        project.settle_windows()

    return monitor, expire


def import_listing(project, monitor, *, price='5000'):
    listing = ingest(project, price=price)
    with project.source_db() as conn:
        snapshot = conn.execute('SELECT MAX(id) FROM listing_snapshots WHERE listing_id=?', (listing,)).fetchone()[0]
        conn.execute('''INSERT INTO monitor_import_records(task_id,fingerprint,snapshot_id,source,source_task,imported_at)
            VALUES(?,?,?,'fixture',?,?)''', (project.task_id, str(snapshot), snapshot, f'shopping-monitor-{monitor}', project.clock()))
    return listing


def model(project):
    inputs = []

    def run(request, **_):
        ids = set(request.allowed_listing_ids)
        inputs.append(ids)
        if '撰写本次限时窗口' in request.messages[0].content:
            return AnswerResult(type='answer', content='窗口总结：仍需核实电池状态。', candidate_ids=sorted(ids)[:2])
        criteria = request.current_criteria or (Criterion(criterion_id='model', description='型号', priority='hard', source_refs=['task_goal']),)
        assessed = [dict(listing_id=ident, conclusion='insufficient_evidence', summary='需要核实具体配置',
            judgments=[dict(criterion_id=c.criterion_id, status='UNKNOWN', reason='资料不足', source_type='missing', evidence_refs=[]) for c in criteria]) for ident in sorted(ids)]
        return AnswerResult(type='answer', content='有限样本分析', candidate_ids=[], research=ResearchResult(criteria=list(criteria), assessments=assessed))

    project.runtime.run = run
    return inputs


def closeout(project):
    # All work goes through the same persistent scheduler/claim lifecycle.
    for _ in range(8):
        window_research.schedule(project)
        project.execute_next()


def test_timed_window_reuses_early_research_and_includes_last_import(research):
    monitor, expire = start_window(research)
    inputs = model(research)
    first = {import_listing(research, monitor), import_listing(research, monitor)}
    assert research.enqueue(research.task_id, automatic=True)
    assert research.execute_next()
    assert inputs == [first]

    expire()
    run = research.windows(research.task_id)['items'][0]['runs'][0]
    assert run['research_summary']['state'] == 'settling'
    assert window_research.schedule(research) == {research.task_id}
    assert not research.execute_next()
    final = import_listing(research, monitor)
    excluded = import_listing(research, monitor, price='9900')
    unrelated = import_listing(research, 999)
    research.monitors.finish(monitor, {'imported': 4, 'sync_pending': False})
    research.settle_windows()
    assert research.monitors.claim_due() is None
    assert research.windows(research.task_id)['items'][0]['runs'][0]['research_summary']['state'] == 'summarizing'

    # A rerun can start before the first summary finishes. Its evidence is excluded.
    new_run = research.rerun_window(research.task_id, monitor)['id']
    future = import_listing(research, monitor)
    closeout(research)
    runs = research.windows(research.task_id)['items'][0]['runs']
    summary = next(item for item in runs if item['id'] == run['id'])['research_summary']
    assert summary['state'] == 'completed' and '电池状态' in summary['content']
    assert (summary['total'], summary['reviewed'], summary['reused'], summary['excluded']) == (4, 3, 2, 1)
    assert inputs == [first, {final}, first | {final}]
    assert {excluded, unrelated, future}.isdisjoint(set().union(*inputs))
    assert next(item for item in runs if item['id'] == new_run)['research_summary'] is None
    assert len(research.report_history(research.task_id)['items']) == 1


def test_below_start_threshold_summarizes_in_multiple_bounded_batches(research, monkeypatch):
    monkeypatch.setattr(window_research, 'BATCH_SIZE', 2)
    monitor, expire = start_window(research)
    with research.db() as conn:
        conn.execute('UPDATE projects SET minimum=20 WHERE task_id=?', (research.task_id,))
    ids = {import_listing(research, monitor) for _ in range(3)}
    inputs = model(research)
    assert research.enqueue(research.task_id, automatic=True) is None
    expire()
    research.monitors.finish(monitor, {'sync_pending': False})
    research.settle_windows()
    closeout(research)
    run = research.windows(research.task_id)['items'][0]['runs'][0]
    assert run['research_summary']['state'] == 'completed'
    assert run['research_summary']['reviewed'] == 3
    assert [len(scope) for scope in inputs] == [2, 1, 2]
    assert inputs[0] | inputs[1] == ids and not inputs[0] & inputs[1]
    with research.db() as conn:
        assert conn.execute("SELECT COUNT(*) FROM studies WHERE kind='window_summary'").fetchone()[0] == 1


def test_failed_closeout_preserves_frozen_scope_and_can_retry(research):
    monitor, expire = start_window(research)
    listing = import_listing(research, monitor)
    expire()
    research.monitors.finish(monitor, {'sync_pending': False})
    research.settle_windows()
    window_research.schedule(research)
    window_research.schedule(research)
    with research.db() as conn:
        study = conn.execute("SELECT * FROM studies WHERE kind='window_review'").fetchone()
    research.control(research.task_id, 'pause')
    assert not research.execute_next()
    assert research.windows(research.task_id)['items'][0]['runs'][0]['research_summary']['state'] == 'paused'
    research.control(research.task_id, 'resume')
    # A summary-only model answer cannot count as item-level coverage.
    assert research.execute_next()
    assert research.windows(research.task_id)['items'][0]['runs'][0]['research_summary']['state'] == 'failed'
    assert not research.execute_next()
    assert research.retry(research.task_id, study['id']) == {'id': study['id']}
    inputs = model(research)
    closeout(research)
    assert inputs == [{listing}, {listing}]


def test_timed_window_closes_automatic_detail_dispatch_at_deadline(research):
    monitor, expire = start_window(research)
    ids = [import_listing(research, monitor) for _ in range(2)]
    study = research.enqueue(research.task_id, ids=ids)
    with research.db() as conn:
        assert not window_research.optional_access_expired(conn, study, research.clock())
    expire()
    with research.db() as conn:
        assert window_research.optional_access_expired(conn, study, research.clock())


@pytest.mark.parametrize('scenario', ['empty', 'disabled', 'sync_incomplete', 'sync_unknown'])
def test_closeout_requires_saved_evidence_authorization_and_settled_sync(research, scenario):
    monitor, expire = start_window(research)
    if scenario != 'empty':
        import_listing(research, monitor)
    if scenario == 'disabled':
        with research.db() as conn:
            conn.execute('UPDATE projects SET auto_research=0 WHERE task_id=?', (research.task_id,))
    expire()
    outcome = {'error_code': 'engine_failed'} if scenario == 'sync_unknown' else {'sync_pending': scenario == 'sync_incomplete'}
    research.monitors.finish(monitor, outcome)
    research.settle_windows()
    inputs = model(research)
    closeout(research)
    run = research.windows(research.task_id)['items'][0]['runs'][0]
    assert run['research_summary']['state'] == ('sync_incomplete' if scenario == 'sync_unknown' else scenario)
    assert not inputs
