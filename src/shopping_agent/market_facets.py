"""Optional project research preferences for browsing existing market groups."""

import json
from collections import Counter, defaultdict

from shopping_agent.market_comparability import value_key


_BASIC_FIELDS = ("model", "condition", "region")
_UNKNOWN_VALUES = {"unknown", "conflict", "未明确", "未知", "不详", "未提供"}


def supported_facets(market):
    """Describe distinct known values on eligible saved listings only."""
    listing_ids = {str(listing_id) for group in market["groups"] for listing_id in group["member_ids"]}
    known_counts = Counter()
    distinct_values = defaultdict(set)
    labels = {}
    for listing_id in sorted(listing_ids):
        profile = market["profiles"][listing_id]
        specs = profile["specs"]
        fields = set(_BASIC_FIELDS) | set(profile["comparison_dimensions"])
        conflicts = {item["field"] for item in profile["conflicts"]}
        for key in fields - conflicts:
            if not key or len(key) > 80:
                continue
            value = specs.get(key, profile.get(key))
            if not isinstance(value, str):
                continue
            normalized = value_key(key, value)
            if not normalized or normalized in _UNKNOWN_VALUES:
                continue
            known_counts[key] += 1
            distinct_values[key].add(normalized)
            labels.setdefault(key, profile["attribute_labels"].get(key, key)[:80])
    return {
        key: dict(key=key, label=labels[key], known_count=count,
                  distinct_count=len(distinct_values[key]), sample_count=len(listing_ids))
        for key, count in sorted(known_counts.items(), key=lambda entry: (-entry[1], entry[0]))
        if len(distinct_values[key]) >= 2
    }


def latest_facet_study(conn, task_id, revision, *, with_suggestions=False):
    """Use the regular report publication guard and its frozen research result."""
    requirement = (" AND json_array_length(s.result_json,'$.market_facet_keys') > 0"
                   if with_suggestions else " AND json_array_length(s.request_json,'$.market_facet_options') > 0")
    return conn.execute("""
        SELECT s.id, json_extract(s.request_json,'$.market_facet_options') AS options,
               json_extract(s.result_json,'$.market_facet_keys') AS suggestions
        FROM reports r JOIN studies s ON s.id=r.study_id AND s.task_id=r.task_id
        JOIN study_goal_bindings b ON b.study_id=s.id AND b.task_id=s.task_id
        JOIN study_evidence_context x ON x.study_id=s.id
        WHERE r.task_id=? AND b.goal_revision=? AND s.state='completed'
        AND json_extract(x.context_json,'$.publication')='current'
        """ + requirement + " ORDER BY r.id DESC LIMIT 1", (task_id, revision)).fetchone()


def projected_facet_suggestion(market, study):
    if study is None:
        return None
    supported = supported_facets(market)
    keys = [key for key in json.loads(study["suggestions"]) if isinstance(key, str) and key in supported]
    return dict(study_id=study["id"], keys=keys) if keys else None
