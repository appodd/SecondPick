"""Delete only project-owned state, with durable fencing and retryable file cleanup."""
from contextlib import closing, contextmanager
import json
import logging
import shutil
import sqlite3
import stat
from threading import Lock

from shopping_agent.auto_covers import state_edit
from shopping_agent.db import connect
from shopping_agent.monitor_logs import monitor_directory


class ProjectDeleteConflict(ValueError):
    pass


class ProjectCleanupPending(OSError):
    pass


class ProjectRequests:
    """Keep explicitly scoped HTTP operations out of the deletion window."""

    def __init__(self):
        self.lock = Lock()
        self.pending = {}
        self.deleting = set()

    @contextmanager
    def use(self, task_id, *, deleting):
        with self.lock:
            if task_id in self.deleting or (deleting and self.pending.get(task_id)):
                raise ProjectDeleteConflict('此项目有操作尚未结束，请稍后重试。')
            if deleting:
                self.deleting.add(task_id)
            else:
                self.pending[task_id] = self.pending.get(task_id, 0) + 1
        try:
            yield
        finally:
            with self.lock:
                if deleting:
                    self.deleting.remove(task_id)
                elif self.pending[task_id] == 1:
                    del self.pending[task_id]
                else:
                    self.pending[task_id] -= 1


PROJECT_TABLES = (
    'projects', 'project_requests', 'versions', 'studies', 'reports', 'findings',
    'favorites', 'read_cursors', 'finding_reads', 'windows', 'window_requests', 'window_research',
    'project_goal_revisions', 'study_goal_bindings',
)
SOURCE_TABLES = (
    'candidate_check_suggestions', 'candidate_checks', 'candidate_statements',
    'comparison_snapshots', 'history_reviews', 'research_assessments', 'requirement_standards',
    'project_automatic_detail', 'project_investigations', 'browser_jobs', 'action_requests', 'operation_events',
    'operations', 'conversation_messages', 'monitor_diagnostic_events',
    'monitor_import_records', 'monitor_stream_checkpoints', 'monitor_price_observations',
    'monitors', 'saved_reports', 'task_preference_revisions', 'task_runs',
)


def install_fence(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS project_deletions (
        task_id INTEGER PRIMARY KEY, files_json TEXT NOT NULL
    )""")
    for table in PROJECT_TABLES:
        conn.execute(f"""CREATE TRIGGER IF NOT EXISTS block_deleted_project_{table}
            BEFORE INSERT ON {table} WHEN EXISTS (
                SELECT 1 FROM project_deletions WHERE task_id=NEW.task_id
            ) BEGIN SELECT RAISE(ABORT, 'project_deleted'); END""")


def _delete_children(conn, task_id):
    # Explicit ownership joins; shared runs, listings, sellers, and media are untouched.
    conn.execute("""DELETE FROM main.window_run_scopes WHERE run_id IN (
        SELECT r.id FROM main.window_runs r JOIN main.windows w ON w.monitor_id=r.monitor_id
        WHERE w.task_id=?
    )""", (task_id,))
    children = (
        ('main.report_members', 'report_id', 'main.reports'),
        ('main.study_priorities', 'study_id', 'main.studies'),
        ('main.study_evidence_context', 'study_id', 'main.studies'),
        ('main.window_runs', 'monitor_id', 'main.windows'),
        ('main.window_changes', 'monitor_id', 'main.windows'),
        ('source.browser_job_events', 'job_id', 'source.browser_jobs'),
        ('source.review_assessment_links', 'review_id', 'source.history_reviews'),
        ('source.review_candidate_links', 'review_id', 'source.history_reviews'),
        ('source.review_nominations', 'review_id', 'source.history_reviews'),
        ('source.candidate_statement_changes', 'statement_id', 'source.candidate_statements'),
        ('source.candidate_check_changes', 'check_id', 'source.candidate_checks'),
        ('source.candidate_check_reviews', 'check_id', 'source.candidate_checks'),
    )
    for table, column, parent in children:
        key = 'monitor_id' if parent == 'main.windows' else 'id'
        conn.execute(f'DELETE FROM {table} WHERE {column} IN (SELECT {key} FROM {parent} WHERE task_id=?)', (task_id,))
    for schema, tables in (('main', PROJECT_TABLES), ('source', SOURCE_TABLES)):
        for table in tables:
            conn.execute(f'DELETE FROM {schema}.{table} WHERE task_id=?', (task_id,))
    conn.execute('DELETE FROM source.research_tasks WHERE id=?', (task_id,))


def _check_idle(conn, task_id, cover, operation_workers):
    checks = (
        ("source.monitors WHERE state IN ('waiting','running') OR desired_state IS NOT NULL",
         '请先暂停此项目的监控，并等待采集退出。'),
        ("main.studies WHERE state='running'", '请等待此项目正在执行的研究结束。'),
        ("source.operations WHERE state='running'", '请等待此项目正在执行的 Agent 操作结束。'),
        ("source.browser_jobs WHERE state='running'", '请先结束此项目正在执行的取证任务。'),
    )
    for query, message in checks:
        table, condition = query.split(' WHERE ', 1)
        if conn.execute(f'SELECT 1 FROM {table} WHERE task_id=? AND ({condition}) LIMIT 1', (task_id,)).fetchone():
            raise ProjectDeleteConflict(message)
    workers = operation_workers()
    if workers:
        active = ','.join('?' for _ in workers)
        if conn.execute(f"""SELECT 1 FROM source.operations
                           WHERE task_id=? AND state='cancelled' AND id IN ({active}) LIMIT 1""", (task_id, *workers)).fetchone():
            raise ProjectDeleteConflict('请等待此项目正在执行的 Agent 操作结束。')
    if cover and any(job['task'] == task_id and job['state'] == 'fetching' for job in cover['jobs'].values()):
        raise ProjectDeleteConflict('请等待此项目正在缓存的封面处理完毕。')


def _delete_records(config, project_path, task_id, expected_title, cover, operation_workers):
    # A disk-backed main DB with rollback journals enables SQLite's multi-file
    # commit. Fail closed if a database has been externally configured otherwise.
    with closing(connect(project_path, timeout=10)) as conn:
        conn.execute('ATTACH DATABASE ? AS source', (str(config.database_path),))
        for schema in ('main', 'source'):
            conn.execute(f'PRAGMA {schema}.synchronous=FULL')
        with conn:
            conn.execute('BEGIN IMMEDIATE')
            for schema in ('main', 'source'):
                if conn.execute(f'PRAGMA {schema}.journal_mode').fetchone()[0] not in {'delete', 'truncate', 'persist'}:
                    raise ProjectDeleteConflict('当前数据库日志模式不支持安全的跨库删除。')
            conn.execute('PRAGMA defer_foreign_keys=ON')
            receipt = conn.execute('SELECT files_json FROM project_deletions WHERE task_id=?', (task_id,)).fetchone()
            if receipt:
                return json.loads(receipt[0])
            task = conn.execute('SELECT title FROM source.research_tasks WHERE id=?', (task_id,)).fetchone()
            if task is None:
                raise ValueError(f'Research task not found: {task_id}')
            if task['title'] != expected_title:
                raise ProjectDeleteConflict('项目名称已变化，请刷新后重新确认删除。')
            _check_idle(conn, task_id, cover, operation_workers)
            files = {
                'monitors': [row[0] for row in conn.execute('SELECT id FROM source.monitors WHERE task_id=?', (task_id,))],
                'visual': [list(row) for row in conn.execute("""
                    SELECT s.id,json_extract(e.context_json,'$.visual.approval.request_sha256')
                    FROM main.studies s JOIN main.study_evidence_context e ON e.study_id=s.id
                    WHERE s.task_id=? AND s.kind='visual' AND s.state='completed' AND json_valid(e.context_json)
                """, (task_id,))],
            }
            _delete_children(conn, task_id)
            conn.execute('INSERT INTO main.project_deletions VALUES(?,?)', (task_id, json.dumps(files)))
            return files


def _is_link(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _remove_directory(directory, parent):
    parent = parent.resolve()
    if not directory.exists() and not directory.is_symlink():
        return
    if directory.resolve() != parent / directory.name or _is_link(directory):
        raise OSError('Unsafe project artifact directory')
    shutil.rmtree(directory)


def delete_project(research, task_id, expected_title, *, operation_workers=lambda: ()):
    with research.db() as conn:
        if conn.execute("SELECT 1 FROM project_deletions WHERE task_id=? AND files_json='{}'", (task_id,)).fetchone():
            return {'id': task_id, 'deleted': True}
    config = research.config
    # Cover workers hold this same lock while claiming. They cannot start
    # between the idle check and the commit that removes the task.
    files = None
    try:
        with state_edit(config) as cover:
            files = _delete_records(config, research.path, task_id, expected_title, cover, operation_workers)
            _remove_cover_state(cover, task_id)
        _finish_files(research, task_id, files)
    except (OSError, sqlite3.Error, RuntimeError) as exc:
        if files is None:
            raise
        raise ProjectCleanupPending from exc
    return {'id': task_id, 'deleted': True}


def _remove_cover_state(cover, task_id):
    if cover:
        cover['policies'].pop(str(task_id), None)
        cover['jobs'] = {key: job for key, job in cover['jobs'].items() if job['task'] != task_id}


def _finish_files(research, task_id, files):
    config = research.config
    for monitor_id in files.get('monitors', ()):
        directory = monitor_directory(config, monitor_id)
        if _is_link(directory.parent):
            raise OSError('Unsafe project monitor directory')
        _remove_directory(directory, directory.parent)
    # Visual output uses the configured app-private media root; image bytes
    # and media evidence live elsewhere and are preserved.
    visual_root = config.media_dir.resolve() / 'visual-research'
    for study_id, digest in files.get('visual', ()):
        if _is_link(visual_root):
            raise OSError('Unsafe visual artifact directory')
        directory = visual_root / str(study_id)
        receipt = directory / 'attempt.json'
        if not digest or _is_link(directory) or _is_link(receipt) or not receipt.is_file():
            continue  # A numeric directory name alone does not prove database ownership.
        try:
            with receipt.open('rb') as stream:
                evidence = json.loads(stream.read(65536))
        except ValueError:
            continue
        if isinstance(evidence, dict) and evidence.get('request_body_sha256') == digest:
            _remove_directory(directory, visual_root)
    if files:
        with research.db() as conn:
            conn.execute("UPDATE project_deletions SET files_json='{}' WHERE task_id=?", (task_id,))


def recover_cleanup(research):
    with research.db() as conn:
        pending = conn.execute("SELECT * FROM project_deletions WHERE files_json<>'{}'").fetchall()
    for task in pending:
        try:
            with state_edit(research.config) as cover:
                _remove_cover_state(cover, task['task_id'])
            _finish_files(research, task['task_id'], json.loads(task['files_json']))
        except (ValueError, OSError, sqlite3.Error, RuntimeError):
            logging.getLogger(__name__).warning('Project artifact cleanup will need another retry (project %s)', task['task_id'])
