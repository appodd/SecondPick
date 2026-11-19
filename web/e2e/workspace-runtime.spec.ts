import { expect, test, type Page } from "@playwright/test";

async function fixture(page: Page, count = 2) {
  const template = await (await page.request.get("/api/projects/10/overview")).json();
  let failed = false, paused = false;
  const names = ["选购二手 MacBook Pro", "选购适合 CAD 的二手 iMac"];
  const removed = new Set<number>();
  const tasks = Array.from({ length: count }, (_, i) => ({ id: i + 1, title: names[i] ?? (i === 19 ? "适合专业设计和多种复杂工作场景的超长选购项目名称与配置说明" : `项目 ${i + 1}`), city: "上海", status: "active", run_count: 0, report_count: 0, updated_at: "2026-10-22T00:00:00Z" }));
  await page.route("**/api/tasks?*", route => {
    const params = new URL(route.request().url()).searchParams, offset = Number(params.get("offset") ?? 0), limit = Number(params.get("limit") ?? 100);
    const remaining = tasks.filter(task => !removed.has(task.id));
    const items = remaining.slice(offset, offset + limit), hasMore = offset + limit < remaining.length;
    return route.fulfill({ json: { items, total_count: remaining.length, returned_count: items.length, truncated: hasMore, page: { offset, limit, has_more: hasMore, next_offset: hasMore ? offset + limit : null } } });
  });
  await page.route(/\/api\/tasks\/\d+\/monitors$/, route => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    if (failed && id === 1) return route.fulfill({ status: 503, json: { detail: "unavailable" } });
    return route.fulfill({ json: { enabled: true, platform_enabled: true, candidate_pool_count: 0, items: id > 2 ? [] : [{ id, task_id: id,
      keyword: id === 1 ? "MacBook Pro M" : "imac", state: id === 2 ? "running" : paused ? "paused" : "waiting", desired_state: null, rounds: 1, imported: 0,
      max_rounds: 100, max_pages: 3, max_items: 50, interval_seconds: 1800, collect_seller_profiles: false, error_code: null,
      updated_at: new Date().toISOString(), next_run_at: new Date(Date.now() + 3600000).toISOString(), result: { worker_status: { phase: "collecting", error_code: null } } }] } });
  });
  await page.route(/\/api\/projects\/\d+\/overview$/, route => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    if (failed && id === 1) return route.fulfill({ status: 503, json: { detail: "unavailable" } });
    return route.fulfill({ json: { ...template, project: { ...template.project, id, title: tasks[id - 1]?.title, status: "active" }, cards: [], total: 0, eligible: 0, report: null,
      studies: id === 2 ? [{ id: 22, kind: "incremental", state: "running", listing_ids: [], snapshot_at: new Date().toISOString(), created_at: new Date().toISOString(), finished_at: null, error: null, result: null }] : [],
      phase: "collecting_baseline", policy: { ...template.policy, auto_research: 1, paused: paused && id === 1 ? 1 : 0, completed: 0 }, coverage: { ...template.coverage, under_ai: 0 } } });
  });
  const writes: string[] = []; page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
  return { writes, fail: () => { failed = true; }, pause: () => { paused = true; }, remove: (id: number) => removed.add(id) };
}
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "wait" }); });

test("sidebar distinguishes waiting, collection, research and pause across projects", async ({ page }) => {
  const data = await fixture(page, 3);
  await page.goto("/projects/1");
  const first = page.locator('[data-runtime-project="1"]'), second = page.locator('[data-runtime-project="2"]');
  const third = page.locator('[data-runtime-project="3"]');
  await expect(first.getByText("采集等待", { exact: true })).toHaveCSS("font-weight", "650");
  await expect(first.getByText("AI 空闲", { exact: true })).toHaveCSS("font-weight", "500");
  await expect(third.getByText("尚无监控", { exact: true })).toHaveCSS("font-weight", "500");
  await expect(second.getByText("采集中", { exact: true })).toHaveCSS("font-weight", "650");
  await expect(second).toContainText("AI 研究中");
  await second.click();
  await expect(second).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/projects\/2$/);
  await second.press("F2");
  const name = second.getByRole("textbox", { name: "项目名称" });
  await expect(name).toHaveValue("选购适合 CAD 的二手 iMac");
  await name.press("Escape");
  await expect(second).toHaveAttribute("aria-current", "page");
  data.pause();
  await expect(first).toContainText("采集暂停", { timeout: 12000 });
  await expect(first).toContainText("AI 暂停", { timeout: 15000 });
  expect(data.writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("one project's failed refresh cannot revoke another project's confirmed running state", async ({ page }) => {
  const data = await fixture(page);
  await page.goto("/projects/2");
  await expect(page.locator('[data-runtime-project="1"]')).toContainText("采集等待");
  data.fail();
  await expect(page.locator('[data-runtime-project="1"] .sp-status').first()).toHaveAttribute("data-kind", "unknown", { timeout: 12000 });
  await expect(page.locator('[data-runtime-project="2"] .sp-status').first()).toHaveAttribute("data-kind", "running");
  expect(data.writes).toEqual([]);
});

test("legacy runtime flags preserve task details and research anchors without opening a drawer", async ({ page }) => {
  const data = await fixture(page);
  await page.goto("/projects/2?runtime=1&view=research#research-run-22");
  await expect(page).toHaveURL(/projects\/2\?view=research#research-run-22$/);
  const rail = page.locator(".sp-side");
  await expect(rail.getByRole("button", { name: "Agent 研究", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(rail.getByRole("navigation", { name: "全局工作空间", exact: true })).toHaveCount(0);
  await expect(rail.getByRole("button", { name: "运行中心", exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "工作空间运行概况", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "研究 #22 · 增量研究", exact: true })).toBeInViewport();
  await rail.getByRole("link", { name: "设置", exact: true }).click();
  await page.getByRole("link", { name: "返回 Agent 研究", exact: true }).click();
  await expect(page).toHaveURL(/projects\/2\?view=research#research-run-22$/);
  await page.goto("/projects/2?view=monitors&runtime=1&monitor=2");
  await expect(page).toHaveURL(/projects\/2\?view=monitors&monitor=2$/);
  await expect(rail.getByRole("button", { name: "监控任务", exact: true })).toHaveAttribute("aria-current", "page");
  expect(data.writes).toEqual([]);
});

test("sidebar keeps fixed entries visible with one, two, five, ten and twenty projects across window heights", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop rail; narrow layout is covered by project navigation tests.");
  test.setTimeout(60000);
  for (const count of [1, 2, 5, 10, 20]) {
    const data = await fixture(page, count);
    await page.goto("/projects/1");
    const list = page.getByRole("region", { name: "选购项目列表", exact: true });
    while (await list.getByRole("button", { name: /显示更多项目/ }).count()) await list.getByRole("button", { name: /显示更多项目/ }).click();
    await expect(list.locator("a[data-runtime-project]")).toHaveCount(count);
    for (const height of [1000, 820, 720, 640]) {
      await page.setViewportSize({ width: 1440, height });
      for (const entry of [page.getByRole("button", { name: "新建选购项目", exact: true }), page.getByRole("button", { name: "Agent 研究", exact: true }), page.locator(".ss-sidebar-bottom").getByRole("link", { name: "设置", exact: true })]) {
        await expect(entry).toBeInViewport();
      }
      expect(await page.locator(".sp-side").evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
      expect(await list.evaluate(node => node.clientHeight)).toBeGreaterThan(30);
      const gap = await page.locator(".sp-project-region").evaluate(node => node.nextElementSibling!.getBoundingClientRect().top - node.getBoundingClientRect().bottom);
      expect(gap).toBeLessThan(25);
      if (count <= 2 && height === 1000) {
        expect(await list.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
        const space = await page.locator(".ss-sidebar-bottom").evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling!.getBoundingClientRect().bottom);
        expect(space).toBeGreaterThan(80);
      }
    }
    await page.setViewportSize({ width: 1440, height: 480 });
    const settings = page.locator(".ss-sidebar-bottom").getByRole("link", { name: "设置", exact: true });
    await settings.focus(); await expect(settings).toBeInViewport();
    await expect(page.getByRole("button", { name: "新建选购项目", exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "研究概览", exact: true }).focus();
    await expect(page.getByRole("button", { name: "研究概览", exact: true })).toBeInViewport();
    expect(data.writes).toEqual([]);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("project list supports wheel and keyboard, reveals changed selection, and preserves scroll across polling", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop project list has a mobile select alternative.");
  const data = await fixture(page, 20);
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.goto("/projects/1");
  const list = page.getByRole("region", { name: "选购项目列表", exact: true });
  await expect(list.locator('[data-runtime-project="1"]')).toBeVisible();
  while (await list.getByRole("button", { name: /显示更多项目/ }).count()) await list.getByRole("button", { name: /显示更多项目/ }).click();
  await list.evaluate(node => { node.scrollTop = 0; });
  await list.hover(); await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await page.locator(".sp-side").evaluate(node => node.scrollTop)).toBe(0);
  await list.focus(); await page.keyboard.press("End");
  await expect(list.locator('[data-runtime-project="20"]')).toBeInViewport();
  const title = list.locator('[data-runtime-project="20"] strong');
  expect(await title.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === "ellipsis")).toBe(true);
  await expect(title).toHaveAttribute("title", /超长选购项目/);
  await expect(list.locator('[data-runtime-project="20"] .sp-status')).toHaveCount(2);
  await list.locator('[data-runtime-project="20"]').click();
  await expect(page).toHaveURL(/projects\/20$/);
  await expect(list.locator('[data-runtime-project="20"]')).toBeInViewport();
  await list.evaluate(node => { node.scrollTop = 100; });
  const scroll = await list.evaluate(node => node.scrollTop);
  await page.waitForResponse(response => response.url().endsWith("/api/tasks/20/monitors"));
  expect(await list.evaluate(node => node.scrollTop)).toBe(scroll);
  await page.goBack();
  await expect(list.locator('[data-runtime-project="1"]')).toBeInViewport();
  expect(data.writes).toEqual([]);
});

test("switches between project menus with one click", async ({ page }) => {
  const data = await fixture(page);
  await page.goto("/projects/1");
  const list = page.getByRole("region", { name: "选购项目列表" });
  const first = list.getByLabel("选购二手 MacBook Pro 的更多操作");
  const second = list.getByLabel("选购适合 CAD 的二手 iMac 的更多操作");
  const openMenu = list.locator("details.sp-project-actions[open]");

  await first.click();
  await expect(openMenu.locator("summary")).toHaveAccessibleName("选购二手 MacBook Pro 的更多操作");
  await second.click();
  await expect(openMenu.locator("summary")).toHaveAccessibleName("选购适合 CAD 的二手 iMac 的更多操作");

  await first.press("Enter");
  await expect(openMenu.locator("summary")).toHaveAccessibleName("选购二手 MacBook Pro 的更多操作");
  await first.press("Escape");
  await expect(openMenu).toHaveCount(0);
  await expect(first).toBeFocused();

  await second.click();
  await second.click();
  await expect(openMenu).toHaveCount(0);
  await second.click();
  await list.locator('[data-runtime-project="1"] strong').click();
  await expect(openMenu).toHaveCount(0);
  await expect(page).toHaveURL(/projects\/1$/);
  expect(data.writes).toEqual([]);
});

test("project menus keep the target separate from selection and only remove after success", async ({ page }) => {
  const data = await fixture(page, 3);
  const deletions: number[] = [];
  await page.route(/\/api\/projects\/\d+$/, async route => {
    const target = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    expect(route.request().method()).toBe("DELETE");
    expect(route.request().postDataJSON()).toEqual({
      expected_title: target === 2 ? "选购适合 CAD 的二手 iMac" : "选购二手 MacBook Pro",
      confirmed: true,
    });
    deletions.push(target);
    if (deletions.length === 1) return route.fulfill({ status: 409, json: {
      error: { code: "http_error", message: "请先暂停此项目的监控，并等待采集退出。" },
    } });
    data.remove(target);
    await route.fulfill({ json: { id: target, deleted: true } });
  });
  await page.goto("/projects/1?view=research");
  const list = page.getByRole("region", { name: "选购项目列表" });
  async function selectRemoval(name: string) {
    const more = list.getByLabel(`${name} 的更多操作`);
    await more.press("Enter");
    await list.getByRole("button", { name: "永久删除项目", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "永久删除选购项目" });
    const confirm = dialog.getByRole("button", { name: "永久删除项目", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("输入完整项目名称以确认删除").fill(name);
    return { dialog, confirm };
  }
  const inactive = await selectRemoval("选购适合 CAD 的二手 iMac");
  await inactive.confirm.click();
  await expect(inactive.dialog.getByRole("alert")).toContainText("请先暂停");
  await expect(list.locator('[data-runtime-project="2"]')).toBeVisible();
  await inactive.confirm.click();
  await expect(inactive.dialog).toHaveCount(0);
  await expect(list.locator('[data-runtime-project="2"]')).toHaveCount(0);
  await expect(page).toHaveURL(/projects\/1\?view=research$/);

  const active = await selectRemoval("选购二手 MacBook Pro");
  await active.confirm.click();
  await expect(page).toHaveURL(/projects\/3$/);
  await expect(list.locator('[data-runtime-project="1"]')).toHaveCount(0);
  expect(deletions).toEqual([2, 2, 1]);
});

test("the inactive project's menu renames and finishes without selecting or deleting it", async ({ page }) => {
  const data = await fixture(page);
  await page.route("**/api/projects/2/research/complete_keep", route => route.fulfill({ json: { action: "complete_keep" } }));
  await page.goto("/projects/1");
  const list = page.getByRole("region", { name: "选购项目列表" });
  const more = list.getByLabel("选购适合 CAD 的二手 iMac 的更多操作");
  await more.press("Enter");
  await list.getByRole("button", { name: "重命名", exact: true }).click();
  const input = list.locator('[data-runtime-project="2"]').getByRole("textbox", { name: "项目名称" });
  await expect(input).toHaveValue("选购适合 CAD 的二手 iMac");
  await input.press("Escape");
  await more.press("Enter");
  await list.getByRole("button", { name: "结束选购", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "结束选购", exact: true });
  await expect(dialog).toContainText("选购适合 CAD 的二手 iMac");
  await dialog.getByRole("checkbox", { name: "同时暂停此项目的监控" }).uncheck();
  await dialog.getByRole("button", { name: "确认结束选购", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(list.locator('[data-runtime-project="2"]')).toBeVisible();
  await expect(page).toHaveURL(/projects\/1$/);
  expect(data.writes).toHaveLength(1);
  expect(data.writes[0]).toMatch(/\/api\/projects\/2\/research\/complete_keep$/);
});
