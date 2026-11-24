import { expect, test, type Page } from "@playwright/test";

test("technical default city is explained and legacy city requires confirmation without creating a condition", async ({ page }) => {
  await page.goto("/settings?section=diagnostics");
  await expect(page.getByText("此为兼容旧工具的技术配置，不代表项目交易地区偏好，也不限定监控采集地区。", { exact: true })).toBeVisible();
  await page.route("**/api/projects/10/overview", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), region_preference: { mode: "none", city: null, legacy_city: "上海", legacy_unverified: true } } });
  });
  await page.goto("/projects/10?view=overview");
  await expect(page.getByRole("note")).toContainText("来源待确认");
  await page.getByRole("link",{name:"调整目标 →",exact:true}).click();
  await page.getByRole("button",{name:"直接手动修改",exact:true}).click();
  await page.getByText("地区条件说明",{exact:true}).click();
  await expect(page.getByText(/历史城市记录为「上海」/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "保留的硬条件（每行一项）", exact: true })).not.toHaveValue(/上海/);
  await expect(page.getByRole("textbox", { name: "软偏好（每行一项）", exact: true })).not.toHaveValue(/上海/);
});

async function manyProjects(page: Page, count: number) {
  const template = await (await page.request.get("/api/projects/10/overview")).json();
  const tasks = Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `选购项目 ${i + 1} · 足够长的商品需求说明用于验证截断`, city: "上海", status: "active", run_count: 0, report_count: 0 }));
  await page.route("**/api/tasks?*", route => route.fulfill({ json: { items: tasks, total_count: count, returned_count: count, truncated: false, page: { offset: 0, limit: 100, has_more: false, next_offset: null } } }));
  await page.route(/\/api\/projects\/\d+\/overview$/, route => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    return route.fulfill({ json: { ...template, project: { ...template.project, id, title: tasks[id-1]?.title } } });
  });
}
test.afterEach(async ({ page }) => page.unrouteAll({ behavior: "wait" }));

test("vision sources have separate controls and require explicit verification", async ({ page }, info) => {
  let state = { source: "external", revision: 0, enabled: false, current_id: null,
    storage: "windows_dpapi", profiles: [], providers: [],
    codex: { available: true, state: "unverified", checked_at: null as string | null } };
  const sourceResponse = Promise.withResolvers<void>();
  const writes: string[] = [];
  await page.route("**/api/vision/**", async route => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: state });
    const endpoint = new URL(req.url()).pathname;
    const body = req.postDataJSON();
    expect(body.expected_revision).toBe(state.revision);
    writes.push(endpoint);
    if (endpoint.endsWith("/source")) {
      await sourceResponse.promise;
      state = { ...state, source: body.source, enabled: false };
    }
    if (endpoint.endsWith("/verify")) {
      expect(body.verification_confirmed).toBe(true);
      state.codex.state = "verified";
      state.codex.checked_at = "2026-11-23T11:00:00Z";
    }
    if (endpoint.endsWith("/feature")) {
      expect(state.codex.state).toBe("verified");
      state.enabled = body.enabled;
    }
    state.revision++;
    return route.fulfill({ json: state });
  });
  await page.setViewportSize({ width: 932, height: 897 });
  await page.goto("/settings?section=vision");
  const systemStatus = page.getByRole("region", { name: "系统状态", exact: true });
  await expect(systemStatus.getByRole("link", { name: "视觉模型 已关闭" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("radio", { name: "独立视觉模型" })).toBeChecked();
  await expect(page.getByRole("region", { name: "独立模型配置" }).getByRole("button", { name: "添加第一个配置" })).toBeVisible();
  await expect(page.getByRole("button", { name: /添加.*配置/ })).toHaveCount(1);
  expect(writes).toEqual([]);
  const sourceGroup = page.getByRole("group", { name: "图片分析来源" });
  const relativeSourceTop = () => sourceGroup.evaluate(group =>
    group.getBoundingClientRect().top - group.closest(".vision-settings")!.getBoundingClientRect().top);
  const initialSourceTop = await relativeSourceTop();
  const codexSource = page.getByRole("radio", { name: "复用 Codex CLI" });
  try {
    await codexSource.click();
    await expect(sourceGroup).toHaveAttribute("aria-busy", "true");
    expect(await relativeSourceTop()).toBeCloseTo(initialSourceTop, 1);
    await expect(page.getByText("正在处理，请勿重复提交…")).toHaveCount(0);
  } finally {
    sourceResponse.resolve();
  }
  await expect(codexSource).toBeChecked();
  expect(await relativeSourceTop()).toBeCloseTo(initialSourceTop, 1);
  await expect(page.locator(".vision-notice")).toHaveCount(0);
  const toggle = page.getByRole("switch", { name: "启用视觉研究" });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAccessibleDescription("打开时会先验证图片能力。");
  await expect(page.locator(".vision-codex").getByRole("button", { name: "验证图片能力" })).toBeVisible();
  page.once("dialog", async dialog => {
    expect(dialog.message()).toContain("验证通过后将开启视觉研究");
    await dialog.dismiss();
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(writes).toEqual(["/api/vision/source"]);
  page.once("dialog", dialog => dialog.accept());
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(systemStatus.getByRole("link", { name: "视觉模型 已启用" })).toBeVisible();
  expect(writes).toEqual(["/api/vision/source", "/api/vision/codex/verify", "/api/vision/feature"]);
  await page.locator(".sp-language select").selectOption("en");
  await expect(page.getByRole("radio", { name: "Use Codex CLI" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Enable visual research" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("region", { name: "Separate model configurations" })).toHaveCount(0);
  await expect(page.locator(".vision-feature").getByText(/Codex CLI/)).toBeVisible();
  await expect(page.locator(".vision-codex").getByText("Connection Verified")).toBeVisible();
  await expect(page.locator(".vision-codex .vision-help")).toBeVisible();
  await expect(page.locator(".vision-notice")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add configuration" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("codex-vision-settings.png"), fullPage: true });
  await page.locator(".sp-language select").selectOption("zh-CN");
  await page.getByRole("radio", { name: "独立视觉模型" }).click();
  await expect(page.getByRole("radio", { name: "独立视觉模型" })).toBeChecked();
  await expect(systemStatus.getByRole("link", { name: "视觉模型 已关闭" })).toBeVisible();
  expect(await relativeSourceTop()).toBeCloseTo(initialSourceTop, 1);
  await expect(page.locator(".vision-notice")).toHaveCount(0);
});

test("settings preserves the mounted workspace rail, selected project, source and single settings entry", async ({ page }, info) => {
  const writes: string[] = [];
  page.on("request", request => { if (!["GET", "HEAD"].includes(request.method())) writes.push(request.url()); });
  await page.goto("/projects/10?view=products&display=card&q=ThinkPad&sort=price&page=1");
  const rail = page.locator(".sp-side");
  await expect(rail.locator('[data-runtime-project="10"]')).toHaveClass("active");
  await rail.evaluate(node => { (node as HTMLElement).dataset.mountCheck = "persistent"; });
  const source = page.url();
  await rail.getByRole("link", { name: "设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
  await expect(rail).toHaveAttribute("data-mount-check", "persistent");
  await expect(page.locator(".sp-side")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "连接与设置", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "设置", exact: true })).toHaveCount(1);
  await expect(rail.getByRole("link", { name: "设置", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(rail.getByRole("navigation", { name: "当前项目", exact: true }).locator('[aria-current="page"]')).toHaveCount(0);
  await expect(rail.locator('[data-runtime-project="10"] .sp-status')).toHaveCount(2);
  await expect(page.locator(".ss-welcome")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "使用引导", exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "系统配置", exact: true }).getByRole("button", { name: "闲鱼账户", exact: true }).click();
  await page.reload();
  await expect(rail.locator('[data-runtime-project="10"]')).toHaveClass("active");
  await page.getByRole("link", { name: "返回商品列表", exact: true }).click();
  expect(page.url()).toBe(source);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
  await rail.getByRole("navigation", { name: "当前项目", exact: true }).getByRole("button", { name: "监控任务", exact: true }).click();
  await expect(page).toHaveURL(/projects\/10\?view=monitors$/);
  await rail.getByRole("link", { name: "设置", exact: true }).click();
  await expect(rail.getByRole("button", { name: "运行中心", exact: true })).toHaveCount(0);
  await page.goto("/settings"); // Direct URL uses the last safe project context.
  await expect(rail.locator('[data-runtime-project="10"]')).toHaveClass("active");
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(false);
  expect(writes).toEqual([]);
  await page.screenshot({ path: info.outputPath("shared-settings-navigation.png"), fullPage: true });
});

test("settings retains natural project list sizing and independent scrolling with 2, 10 and 20 projects", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Narrow layout retains its existing project select.");
  for (const count of [2, 10, 20]) {
    await manyProjects(page, count);
    await page.setViewportSize({ width: 1440, height: 780 });
    await page.goto("/projects/1?view=research");
    await expect(page.locator("#project-nav-label")).toHaveAttribute("title", /选购项目 1 · 足够长/);
    await expect(page.locator("#project-nav-label")).toHaveCSS("font-weight", "650");
    const list = page.getByRole("region", { name: "选购项目列表", exact: true });
    while (await list.getByRole("button", { name: /显示更多项目/ }).count()) await list.getByRole("button", { name: /显示更多项目/ }).click();
    await list.evaluate(node => { node.scrollTop = 80; });
    const scroll = await list.evaluate(node => node.scrollTop);
    await page.locator(".sp-side").getByRole("link", { name: "设置", exact: true }).click();
    await expect(page.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
    expect(await list.evaluate(node => node.scrollTop)).toBe(scroll);
    await expect(list.locator("[data-runtime-project]")).toHaveCount(count);
    if (count === 2) expect(await list.evaluate(node => node.scrollHeight-node.clientHeight)).toBeLessThanOrEqual(1);
    if (count > 2) {
      await list.hover(); await page.mouse.wheel(0, 200);
      await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
      await list.focus(); await page.keyboard.press("End");
      await expect(list.locator(`[data-runtime-project="${count}"]`)).toBeInViewport();
    }
    await page.setViewportSize({ width: 1440, height: 480 });
    const settings = page.locator(".sp-side").getByRole("link", { name: "设置", exact: true });
    await settings.focus(); await expect(settings).toBeInViewport();
    await expect(page.getByRole("button", { name: "新建选购项目", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(false);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("settings groups unread statuses and refreshes them without starting checks", async ({ page }) => {
  let unavailable = true;
  const writes: string[] = [];
  page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
  const failure = { status: 503, json: { error: { code: "offline", message: "隔离测试读取失败" } } };
  await page.route("**/api/browser/status", route => route.fulfill(unavailable ? failure : { json: {
    auth_status: "verified", active_job: null, login_job: null, max_pages: 3, enabled: true,
  } }));
  await page.route("**/api/monitor-engine/check", route => route.fulfill(unavailable ? failure : { json: {
    result: { ready: true, checked_at: new Date().toISOString(), checks: [{ code: "configuration", ok: true }] },
  } }));

  await page.goto("/settings?section=overview");
  const status = page.getByRole("region", { name: "系统状态", exact: true });
  await expect(status.getByRole("link", { name: "基础与采集环境 状态暂不可确认" })).toBeVisible();
  await expect(status.getByRole("link", { name: "闲鱼账户 状态暂不可确认" })).toBeVisible();
  await expect(page.locator(".ss-section-read-error")).toHaveCount(1);
  const engine = page.locator(".ss-card").filter({ has: page.getByRole("heading", { name: "采集引擎", exact: true }) });
  await expect(engine.getByText("状态暂不可确认", { exact: true })).toBeVisible();
  await expect(engine.locator("details")).not.toHaveAttribute("open");
  await status.getByRole("link", { name: "闲鱼账户 状态暂不可确认" }).click();
  await expect(page.locator(".ss-section-read-error")).toContainText("闲鱼状态");
  await expect(page.locator(".ss-section-read-error")).not.toContainText("采集环境");
  unavailable = false;
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(status.getByRole("link", { name: "闲鱼账户 已验证" })).toHaveAttribute("aria-current", "page");
  await expect(status.getByRole("link", { name: "基础与采集环境 检查通过" })).toBeVisible();
  await expect(page.locator(".ss-section-read-error")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("unfinished setup is prominent inside settings, while completed setup keeps only the compact rerun", async ({ page }) => {
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), setup_completed: false } });
  });
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "应用基础检查", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "使用引导", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "继续首次配置 →", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding\?/);
  await expect(page.getByRole("navigation", { name: "使用引导步骤", exact: true })).toBeVisible();
});
