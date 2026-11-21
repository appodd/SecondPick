"""Narrow in-memory repair for the pinned upstream collection contract.

No reference files are edited. Unknown shapes fail before browser startup.
"""
import ast
import copy
import inspect
import textwrap

if __package__:
    from .goofish_safety import is_login_navigation, is_verification_response, visible_verification_widget
else:
    from goofish_safety import is_login_navigation, is_verification_response, visible_verification_widget


class CompatibilityError(RuntimeError):
    pass


def _call(node, owner, method):
    return (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name) and node.func.value.id == owner
            and node.func.attr == method)


def _instrument_initial_search(function, *, validate_only):
    # Match the response wait separately from the homepage, search navigation,
    # and later UI/response waits. Only a completed navigation can qualify.
    waits = [(body, index, node) for parent in ast.walk(function)
             for _, body in ast.iter_fields(parent) if isinstance(body, list)
             for index, node in enumerate(body) if isinstance(node, ast.AsyncWith)
             and len(node.items) == 1 and isinstance(node.items[0].optional_vars, ast.Name)
             and node.items[0].optional_vars.id == "initial_response_info"
             and _call(node.items[0].context_expr, "page", "expect_response")]
    if len(waits) != 1:
        raise CompatibilityError()
    body, index, wait = waits[0]
    if (len(wait.body) != 1 or not isinstance(wait.body[0], ast.Expr)
            or not isinstance(wait.body[0].value, ast.Await) or not _call(wait.body[0].value.value, "page", "goto")):
        raise CompatibilityError()
    response = [i for i, node in enumerate(body) if isinstance(node, ast.Assign)
                and ast.unparse(node) == "initial_response = await initial_response_info.value"]
    if len(response) != 1 or response[0] <= index:
        raise CompatibilityError()
    if validate_only:
        return
    wait.body.extend(ast.parse("_shopping_monitor_search_navigated = True").body)
    catch = ast.parse("""
try:
    pass
except PlaywrightTimeoutError:
    if _shopping_monitor_search_navigated and not _shopping_monitor_is_login_navigation(page.url):
        _shopping_monitor_search_stop(1, "initial_response_timeout")
    raise
""").body[0]
    catch.body = body[index:response[0] + 1]
    body[index:response[0] + 1] = [ast.parse("_shopping_monitor_search_navigated = False").body[0], catch]


def _instrument_search(function, *, validate_only=False):
    loops = [node for node in ast.walk(function) if isinstance(node, ast.For)
             and ast.unparse(node.target) == "page_num"
             and ast.unparse(node.iter) == "range(1, max_pages + 1)"]
    if len(loops) != 1:
        raise CompatibilityError()
    loop = loops[0]
    enclosing = [parent for node in ast.walk(function) for _, parent in ast.iter_fields(node)
                 if isinstance(parent, list) and loop in parent]
    if len(enclosing) != 1:
        raise CompatibilityError()
    pagination = [node for node in ast.walk(loop) if isinstance(node, ast.If)
                  and ast.unparse(node.test) == "not page_advance_result.advanced"]
    invalid = [node for node in loop.body if isinstance(node, ast.If)
               and ast.unparse(node.test) == "not (current_response and current_response.ok)"]
    parsed = [node for node in loop.body if isinstance(node, ast.Assign)
              and isinstance(node.value, ast.Await) and isinstance(node.value.value, ast.Call)
              and ast.unparse(node.value.value.func) == "_parse_search_results_json"]
    saved = [i for i, node in enumerate(loop.body) if isinstance(node, ast.Expr)
             and any(isinstance(call, ast.Call) and ast.unparse(call.func) == "record_market_snapshots"
                     for call in ast.walk(node))]
    if len(pagination) != 1 or len(invalid) != 1 or len(parsed) != 1 or len(saved) != 1:
        raise CompatibilityError()
    assignment = parsed[0]
    parser = assignment.value.value
    if (len(parser.args) != 2 or ast.unparse(parser.args[0]) != "await current_response.json()"
            or len(assignment.targets) != 1 or ast.unparse(assignment.targets[0]) != "basic_items"):
        raise CompatibilityError()
    if validate_only:
        return
    pagination[0].body[:0] = ast.parse(
        "_shopping_monitor_search_stop(page_num, page_advance_result.stop_reason)").body
    invalid[0].body[:0] = ast.parse(
        "_shopping_monitor_search_stop(page_num, 'invalid_response')").body
    assignment.targets = ast.parse("basic_items, _shopping_monitor_valid_page = None").body[0].targets
    parser.func = ast.Name(id="_shopping_monitor_parse_search", ctx=ast.Load())
    parser.args[:1] = ast.parse("parse_search(page_num, current_response)", mode="eval").body.args
    loop.body.insert(saved[0] + 1, ast.parse(
        "if _shopping_monitor_valid_page:\n    _shopping_monitor_search_saved()").body[0])
    loop.body[:0] = ast.parse("_shopping_monitor_search_started(page_num)").body
    surrounding_body = enclosing[0]
    surrounding_body.insert(surrounding_body.index(loop) + 1, ast.parse("_shopping_monitor_search_finished()").body[0])


def repair_detail_control_flow(scraper, *, on_control_failure=None, on_suspected=None, progress=None):
    """Propagate verification/login failures; keep ordinary item errors local."""
    try:
        original = scraper.scrape_xianyu
        tree = ast.parse(textwrap.dedent(inspect.getsource(original)))
        function = tree.body[0]
        if (len(tree.body) != 1 or not isinstance(function, ast.AsyncFunctionDef)
                or function.name != "scrape_xianyu" or function.decorator_list):
            raise CompatibilityError()
        details = [n for n in ast.walk(function) if isinstance(n, ast.Try)
                   and any(_call(c, "detail_page", "close") for f in n.finalbody for c in ast.walk(f))
                   and any(_call(c, "detail_page", "expect_response") for b in n.body for c in ast.walk(b))]
        # The outer try also includes detail.close in its body, but not in its
        # finally: this identifies the actual per-item handler, not all catches.
        if len(details) != 1:
            raise CompatibilityError()
        detail = details[0]
        if [ast.unparse(h.type) if h.type else None for h in detail.handlers] != ["PlaywrightTimeoutError", "Exception"]:
            raise CompatibilityError()
        validation = [n for n in ast.walk(detail) if isinstance(n, ast.If)
                      and ast.unparse(n.test) == "'FAIL_SYS_USER_VALIDATE' in ret_string"]
        navigations = [n for n in ast.walk(detail) if isinstance(n, ast.Expr)
                       and isinstance(n.value, ast.Await) and _call(n.value.value, "detail_page", "goto")]
        if len(validation) != 1 or len(navigations) != 1:
            raise CompatibilityError()
        for name in ("RiskControlError", "LoginRequiredError"):
            if not issubclass(getattr(scraper, name), Exception):
                raise CompatibilityError()
        if not callable(scraper._is_login_url):
            raise CompatibilityError()

        # Detection already happened: do not sleep up to 60 seconds before
        # reporting it, or let the generic handler continue to the next item.
        validation[0].test = ast.parse('_shopping_monitor_is_verification(detail_json)', mode='eval').body
        validation[0].body = ast.parse('_shopping_monitor_control_failure("verification_required", business_code="FAIL_SYS_USER_VALIDATE")\nraise RiskControlError("FAIL_SYS_USER_VALIDATE")').body
        detail.handlers.insert(0, ast.parse("try:\n pass\nexcept (RiskControlError, LoginRequiredError):\n raise").body[0].handlers[0])
        checks = ast.parse('''
if _shopping_monitor_is_login_navigation(detail_page.url):
    _shopping_monitor_control_failure("login_required")
    raise LoginRequiredError("monitor_login_required")
if await _shopping_monitor_inspect_widget(detail_page, "detail"):
    raise RiskControlError("monitor_verification_stopped")
''').body
        navigation = navigations[0]

        class NavigationCheck(ast.NodeTransformer):
            def visit_Expr(self, node):
                if node is navigation:
                    return [node, *copy.deepcopy(checks)]
                return self.generic_visit(node)

            def visit_Try(self, node):
                # The pinned search loop has its own selector-based checks.
                # Route those signals through the same evidence classifier.
                tail = node.body[-1]
                first = node.body[0]
                if (isinstance(tail, ast.Raise) and tail.exc is not None
                        and ast.unparse(tail.exc) in {"RiskControlError('baxia-dialog')",
                                                    "RiskControlError('J_MIDDLEWARE_FRAME_WIDGET')"}
                        and isinstance(first, ast.Expr) and isinstance(first.value, ast.Await)
                        and any(_call(first.value.value, owner, "wait_for")
                                for owner in ("baxia_dialog", "middleware_widget"))):
                    check = ast.parse('if await _shopping_monitor_inspect_widget(page, "search"):\n    pass').body[0]
                    check.body = [tail]
                    node.body = [first, check]
                return self.generic_visit(node)

        NavigationCheck().visit(function)
        # A navigation/response timeout can itself be a login redirect or
        # verification layer. Check before keeping the native timeout behavior.
        detail.handlers[1].body[0:0] = copy.deepcopy(checks)
        if progress is not None:
            detail.body[:0] = ast.parse("_shopping_monitor_detail_started()").body
            detail.finalbody[:0] = ast.parse("_shopping_monitor_detail_finished()").body
        if callable(getattr(scraper, "advance_search_page", None)):
            _instrument_initial_search(function, validate_only=progress is None)
            _instrument_search(function, validate_only=progress is None)
        ast.fix_missing_locations(tree)
        code = compile(tree, original.__code__.co_filename, "exec")
    except (AttributeError, OSError, TypeError, ValueError, SyntaxError, IndexError):
        raise CompatibilityError("Unsupported monitor detail contract") from None
    except CompatibilityError:
        raise CompatibilityError("Unsupported monitor detail contract") from None
    def publish(code, **metadata):
        try:
            if on_control_failure:
                on_control_failure(code, **metadata)
        except Exception:
            pass  # Reporting cannot swallow the control exception that follows.
    scraper._shopping_monitor_control_failure = publish
    scraper._shopping_monitor_is_verification = is_verification_response
    scraper._shopping_monitor_is_login_navigation = is_login_navigation
    async def inspect_widget(page, kind):
        widget = await visible_verification_widget(page, kind)
        if widget:
            if on_suspected is not None:
                await on_suspected(page, widget)
            else:
                publish("verification_inconclusive", widget=widget)
        return widget is not None

    scraper._shopping_monitor_inspect_widget = inspect_widget
    if progress is not None:
        async def parse_search(page, response, source):
            try:
                data = await response.json()
                parsed = await scraper._parse_search_results_json(data, source)
            except Exception:
                progress.search_stop(page, "invalid_search_payload")
                raise
            return parsed, progress.search_page(page, data, parsed)

        scraper._shopping_monitor_parse_search = parse_search
        scraper._shopping_monitor_search_started = progress.search_started
        scraper._shopping_monitor_search_stop = progress.search_stop
        scraper._shopping_monitor_search_saved = progress.search_saved
        scraper._shopping_monitor_search_finished = progress.search_finished
        scraper._shopping_monitor_detail_started = progress.detail_started
        scraper._shopping_monitor_detail_finished = progress.detail_finished
    exec(code, scraper.__dict__)
