"""Bounded round coverage for the standalone worker and its parent."""

FAILURE_REASONS = frozenset({
    "initial_response_timeout", "click_timeout", "response_timeout", "invalid_response", "invalid_search_payload", "search_interrupted",
})
COVERAGE_STATES = frozenset({"complete", "empty", "partial", "failed"})


class CollectionProgress:
    def __init__(self, max_pages, max_items, stats, safety):
        self.max_pages = max_pages
        self.max_items = max_items
        self.stats = stats
        self.safety = safety
        self.current_page = 1
        self.pages_completed = 0
        self.first_failure = None
        self.natural_end = False
        self.empty_first_page = False
        self.loop_completed = False
        self.detail_attempted = 0
        self.detail_failed = 0
        self._saved_before_detail = 0

    def search_started(self, page):
        self.current_page = page

    def search_stop(self, page, reason):
        if reason == "no_next_button":
            self.natural_end = True
        elif self.first_failure is None:
            self.first_failure = (page, reason if reason in FAILURE_REASONS else "search_interrupted")

    def search_page(self, page, payload, parsed):
        data = payload.get("data") if isinstance(payload, dict) else None
        items = data.get("resultList") if isinstance(data, dict) else None
        codes = payload.get("ret") if isinstance(payload, dict) else None
        success = isinstance(codes, list) and any(
            isinstance(code, str) and code.split("::", 1)[0] == "SUCCESS" for code in codes
        )
        if isinstance(items, list) and items and parsed and (codes is None or success):
            return True  # Count it only once the search records have been saved.
        if isinstance(items, list) and not items and success:
            self.search_saved()
            self.natural_end = True
            self.empty_first_page = page == 1
        else:
            self.search_stop(page, "invalid_search_payload")
        return False

    def search_saved(self):
        self.pages_completed += 1

    def search_finished(self):
        self.loop_completed = True

    def detail_started(self):
        self._saved_before_detail = self.stats["raw_saved"]
        self.detail_attempted += 1

    def detail_finished(self):
        if not self.safety.blocked and self.stats["raw_saved"] == self._saved_before_detail:
            self.detail_failed += 1

    def summary(self, error):
        saved = self.stats["raw_saved"]
        if not error and not self.first_failure and (
            not self.loop_completed
            or (not self.natural_end and self.pages_completed < self.max_pages and saved < self.max_items)
        ):
            self.search_stop(self.current_page, "search_interrupted")
        if error or self.first_failure or self.detail_failed:
            state = "partial" if self.pages_completed or saved else "failed"
        elif self.empty_first_page:
            state = "empty"
        else:
            state = "complete"
        result = dict(state=state, pages_requested=self.max_pages, pages_completed=self.pages_completed,
                      detail_attempted=self.detail_attempted, detail_failed=self.detail_failed)
        if self.first_failure:
            result["first_failed_page"], result["search_stop"] = self.first_failure
        return result


def read_collection_coverage(value):
    if not isinstance(value, dict) or not isinstance(value.get("state"), str) or value["state"] not in COVERAGE_STATES:
        return None
    keys = ("pages_requested", "pages_completed", "detail_attempted", "detail_failed")
    if not all(type(value.get(key)) is int and 0 <= value[key] <= 2**31 for key in keys):
        return None
    if (not 0 <= value["pages_completed"] <= value["pages_requested"] <= 50
            or value["pages_requested"] == 0 or value["detail_failed"] > value["detail_attempted"]):
        return None
    coverage = {key: value[key] for key in ("state", *keys)}
    page, reason = value.get("first_failed_page"), value.get("search_stop")
    if type(page) is int and 1 <= page <= value["pages_requested"] and isinstance(reason, str) and reason in FAILURE_REASONS:
        coverage.update(first_failed_page=page, search_stop=reason)
    return coverage
