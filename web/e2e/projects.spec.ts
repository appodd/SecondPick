import { test, expect } from "@playwright/test";

test("AI draft merges untouched fields while preserving a seller-profile choice made during generation", async ({ page }) => {
  let release!: () => void;
  const responseGate = new Promise<void>(resolve => { release = resolve; });
  let received!: () => void;
  const requestReceived = new Promise<void>(resolve => { received = resolve; });
  const writes: string[] = [];
  page.on("request", request => { if (request.method() === "POST") writes.push(new URL(request.url()).pathname); });
  await page.route("**/api/projects/10/monitor-drafts", async route => {
    received();
    await responseGate;
    await route.fulfill({ json: {
      name: "Synthetic AI monitor", keyword: "Synthetic AI keyword", mode: "once", duration_seconds: 1800,
      interval_seconds: 1800, max_pages: 2, max_items: 10, collect_seller_profiles: false,
    } });
  });
  await page.goto("/projects/10?view=monitors&setup=1");
  const monitor = page.getByRole("dialog", { name: "新建监控任务", exact: true });
  await monitor.getByRole("button", { name: "AI 生成可编辑草案", exact: true }).click();
  await requestReceived;
  const seller = monitor.getByRole("checkbox", { name: "允许采集公开卖家主页与发布记录" });
  await seller.check();
  release();
  await expect(monitor.getByLabel("监控名称", { exact: true })).toHaveValue("Synthetic AI monitor");
  await expect(monitor.getByLabel("搜索关键词", { exact: true })).toHaveValue("Synthetic AI keyword");
  await expect(seller).toBeChecked();
  await expect(monitor.getByRole("status")).toContainText("保留你修改的卖家主页采集");
  await expect(monitor.getByRole("button", { name: "明确确认并启动监控", exact: true })).toHaveCount(0);
  await monitor.getByRole("button", { name: "预览计划", exact: true }).click();
  await expect(monitor.getByText(/每轮最多 2 页搜索、10 件详情/)).toContainText("包含公开卖家主页");
  await expect(monitor.getByRole("button", { name: "明确确认并启动监控", exact: true })).toBeEnabled();
  expect(writes).toEqual(["/api/projects/10/monitor-drafts"]);
});

test("project success survives the automatic handoff without creating a monitor", async ({ page }, testInfo) => {
  let release!: () => void;
  const responseGate = new Promise<void>(resolve => { release = resolve; });
  let received!: () => void;
  const requestReceived = new Promise<void>(resolve => { received = resolve; });
  const writes: string[] = [];
  let creating = false;
  let releaseList!: () => void;
  const listGate = new Promise<void>(resolve => { releaseList = resolve; });
  let refreshing!: () => void;
  const listRefreshing = new Promise<void>(resolve => { refreshing = resolve; });
  await page.route("**/api/tasks?*", async route => {
    if (creating) { refreshing(); await listGate; }
    await route.continue();
  });
  await page.route("**/api/projects/*/overview", async route => {
    if (creating && !new URL(route.request().url()).pathname.includes("/projects/10/")) await listGate;
    await route.continue();
  });
  page.on("request", request => { if (request.method() === "POST") writes.push(new URL(request.url()).pathname); });
  await page.route("**/api/projects", async route => {
    if (route.request().method() !== "POST") return route.continue();
    creating = true;
    received();
    await responseGate;
    await route.continue();
  });
  await page.goto("/projects/10?view=products");
  await page.getByRole("button", { name: "新建选购项目", exact: true }).first().click();
  const creator = page.getByRole("dialog", { name: "新建选购项目" });
  const drawerNode = await creator.elementHandle();
  await creator.getByLabel("选购目标", { exact: true }).fill("Synthetic first monitor goal");
  await creator.getByLabel("项目名称", { exact: true }).fill("Synthetic handoff project");
  await creator.getByRole("button", { name: "确认需求并配置监控", exact: true }).click();
  await requestReceived;
  await expect(creator).toBeVisible();
  await expect(page.getByText(/选购项目已创建/)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "新建监控任务" })).toHaveCount(0);
  await page.evaluate(() => {
    const state = { watching: true, gaps: 0 };
    Object.assign(window, { handoffFrames: state });
    const check = () => {
      if (!state.watching) return;
      if (!document.querySelector('[role="dialog"]')) state.gaps++;
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  release();
  await listRefreshing;
  const monitor = page.getByRole("dialog", { name: "新建监控任务", exact: true });
  await expect(monitor).toBeVisible();
  await expect(monitor.getByRole("status")).toContainText("选购项目已创建");
  await expect(monitor.getByRole("status")).toContainText("Synthetic handoff project");
  expect(await monitor.evaluate((node, previous) => node === previous, drawerNode)).toBe(true);
  await expect(monitor.getByRole("heading", { name: "新建监控任务", exact: true })).toBeFocused();
  expect(await monitor.locator(".responsive-drawer__content").evaluate(node => node.scrollTop)).toBe(0);
  await expect(monitor.getByLabel("自然语言监控要求")).toHaveValue("Synthetic first monitor goal");
  await page.screenshot({ path: testInfo.outputPath("handoff-during-list-refresh.png") });
  expect(await page.evaluate(() => {
    const state = (window as unknown as { handoffFrames: { watching: boolean; gaps: number } }).handoffFrames;
    state.watching = false;
    return state.gaps;
  })).toBe(0);
  releaseList();
  await expect(creator).toBeHidden();
  await expect(monitor.getByRole("heading", { name: "新建监控任务", exact: true })).toHaveCount(1);
  await expect(monitor.getByRole("status")).toContainText("选购项目已创建");
  await expect(monitor.getByText("所属选购项目：Synthetic handoff project", { exact: true })).toBeVisible();
  await monitor.getByLabel("监控名称", { exact: true }).fill("First draft");
  await monitor.getByLabel("搜索关键词", { exact: true }).fill("Synthetic keyword");
  await monitor.getByRole("button", { name: "预览计划", exact: true }).click();
  await expect(monitor.getByRole("status")).toBeVisible();
  await expect(monitor.getByRole("button", { name: "明确确认并启动监控", exact: true })).toBeVisible();
  expect(writes).toEqual(["/api/projects"]);
  const id = new URL(page.url()).pathname.split("/").at(-1);
  expect((await (await page.request.get(`/api/tasks/${id}/monitors`)).json()).items).toEqual([]);
  await monitor.getByRole("button", { name: "关闭新建监控任务", exact: true }).click();
  await page.getByRole("button", { name: "新建监控", exact: true }).click();
  await expect(monitor).toBeVisible();
  await expect(monitor.getByText(/选购项目已创建/)).toHaveCount(0);
  await expect(monitor.getByText("所属选购项目：Synthetic handoff project", { exact: true })).toBeVisible();
  expect(writes).toEqual(["/api/projects"]);
});

test("failed project creation keeps inputs and never enters the monitor step", async ({ page }) => {
  await page.route("**/api/projects", route => route.request().method() === "POST"
    ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Synthetic create unavailable" } } }) : route.continue());
  await page.goto("/projects/10?view=products");
  await page.getByRole("button", { name: "新建选购项目", exact: true }).first().click();
  const creator = page.getByRole("dialog", { name: "新建选购项目" });
  await creator.getByLabel("选购目标", { exact: true }).fill("Synthetic preserved goal");
  await creator.getByLabel("项目名称", { exact: true }).fill("Synthetic preserved title");
  await creator.getByRole("button", { name: "确认需求并配置监控", exact: true }).click();
  await expect(creator.getByRole("alert")).toContainText("Synthetic create unavailable");
  await expect(creator.getByRole("textbox", { name: "选购目标", exact: true })).toHaveValue("Synthetic preserved goal");
  await expect(creator.getByLabel("项目名称", { exact: true })).toHaveValue("Synthetic preserved title");
  await expect(page.getByText("选购项目已创建", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "新建监控任务" })).toHaveCount(0);
  await expect(creator.getByRole("button", { name: "确认需求并配置监控", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(creator).toBeHidden();
});

test("setup link restores the monitor panel on reload without claiming a new creation", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => { if (request.method() === "POST") writes.push(request.url()); });
  await page.goto("/projects/10?view=monitors&setup=1");
  const monitor = page.getByRole("dialog", { name: "新建监控任务", exact: true });
  await expect(monitor).toBeVisible();
  await page.reload();
  await expect(monitor).toBeVisible();
  await expect(monitor.locator(".sp-monitor-project-context strong")).not.toBeEmpty();
  await expect(monitor.getByText("选购项目已创建", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(monitor).toBeHidden();
  expect(new URL(page.url()).searchParams.has("setup")).toBe(false);
  await page.reload();
  await expect(monitor).toHaveCount(0);
  expect(writes).toEqual([]);
});

for (const width of [1440, 390, 320]) test(`creation drawer and monitor draft remain usable at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const writes: string[] = [];
  page.on("request", request => { if (request.method() === "POST") writes.push(new URL(request.url()).pathname); });
  await page.route("**/api/projects/*/monitor-drafts", route => route.fulfill({ json: {
    name: "Synthetic first monitor", keyword: "Synthetic keyword", mode: "once", duration_seconds: 1800,
    interval_seconds: 1800, max_pages: 3, max_items: 50, collect_seller_profiles: false,
  } }));
  await page.goto("/?create=1");
  const creator = page.getByRole("dialog", { name: "新建选购项目" });
  await creator.getByLabel("选购目标", { exact: true }).fill("Synthetic responsive goal");
  const title = "Synthetic_" + "LongProjectName".repeat(3);
  await creator.getByLabel("项目名称", { exact: true }).fill(title);
  const drawerNode = await creator.elementHandle();
  await creator.getByRole("button", { name: "确认需求并配置监控", exact: true }).click();
  const monitor = page.getByRole("dialog", { name: "新建监控任务", exact: true });
  await expect(monitor).toBeVisible();
  expect(await monitor.evaluate((node, previous) => node === previous, drawerNode)).toBe(true);
  await expect(monitor.getByRole("status")).toContainText(title);
  await expect(monitor.getByRole("list", { name: "创建流程" })).toBeVisible();
  await expect(monitor.locator(".sp-creation-stage")).toHaveCSS("animation-name", "none");
  const fieldBounds = await monitor.getByLabel("监控名称", { exact: true }).boundingBox();
  const drawerBounds = await monitor.boundingBox();
  expect(fieldBounds!.width).toBeGreaterThan(drawerBounds!.width * .8);
  await monitor.getByRole("button", { name: "AI 生成可编辑草案", exact: true }).click();
  await expect(monitor.getByLabel("搜索关键词", { exact: true })).toHaveValue("Synthetic keyword");
  await monitor.getByRole("combobox", { name: "运行方式", exact: true }).selectOption("ongoing");
  await expect(monitor.getByLabel("检查间隔（分钟）", { exact: true })).toBeVisible();
  await monitor.getByRole("combobox", { name: "运行方式", exact: true }).selectOption("timed");
  await expect(monitor.getByLabel("运行窗口（分钟）", { exact: true })).toBeVisible();
  await monitor.getByRole("combobox", { name: "运行方式", exact: true }).selectOption("once");
  await monitor.getByRole("button", { name: "预览计划", exact: true }).click();
  await expect(monitor.getByRole("button", { name: "明确确认并启动监控", exact: true })).toBeVisible();
  await expect(monitor.getByRole("status").filter({ hasText: "选购项目已创建" })).toBeInViewport();
  expect(await monitor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`creation-${width}.png`) });
  const id = new URL(page.url()).pathname.split("/").at(-1);
  expect(writes).toEqual(["/api/projects", `/api/projects/${id}/monitor-drafts`]);
  expect((await (await page.request.get(`/api/tasks/${id}/monitors`)).json()).items).toEqual([]);
  await monitor.getByRole("button", { name: "关闭新建监控任务", exact: true }).click();
  await expect(monitor).toBeHidden();
});

test("project pages and evidence drawer stay usable at 1024/1280/1440", async ({
  page,
}) => {
  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/projects/10?view=products");
    await expect(page.getByRole("table")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    await page.locator(".sp-product-cell").first().click();
    await expect(
      page.getByRole("dialog", { name: "商品详情", exact: true }),
    ).toBeVisible();
    await page.getByText("更多商品与卖家证据", { exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "卖家研究", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "商品详情", exact: true }),
    ).toHaveCount(0);
  }
});

test('persisted research, favorites, comparison and project creation stay separate',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/projects/10?view=products');await page.getByRole('checkbox',{name:'全选当前页'}).check();
  await expect(page.getByRole('button',{name:'AI 分析选中商品'})).toBeDisabled();
  await page.getByRole('button',{name:'取消选择',exact:true}).click();
  await page.getByRole('checkbox',{name:/^选择 /}).first().check();await page.getByRole('button',{name:'AI 分析选中商品'}).click();
  const agent=page.getByRole('complementary',{name:'SecondPick Agent 对话栏'});
  await agent.getByRole('textbox',{name:'给 Agent 的指令'}).fill('深入调查这件商品');await agent.getByRole('button',{name:'发送',exact:true}).click();
  await agent.getByRole('button',{name:'确认并创建研究任务'}).click();await expect(agent).toContainText(/研究 #\d+\s+已创建/);
  await agent.getByRole('link',{name:'查看任务与结果 →'}).click();
  const study=page.getByRole('article').filter({has:page.getByRole('heading',{name:'深入调查这件商品',exact:true})});
  await expect(study.getByText(/研究 #\d+ · 定向调查/)).toBeVisible();
  await expect(study.getByText('本次研究已完成',{exact:true})).toBeVisible({timeout:15000});
  // An explicitly scoped answer does not become a whole-project report.
  const result=await(await page.request.get('/api/projects/10/overview')).json();expect(result.report).toBeNull();
  await page.getByRole('navigation',{name:'当前项目',exact:true}).getByRole('button',{name:'全部商品',exact:true}).click();
  const favorite=page.getByRole('button',{name:/^收藏商品 #/}).first();const id=Number((await favorite.getAttribute('aria-label'))!.match(/#(\d+)/)![1]);await favorite.click();
  await page.reload();await expect(page.getByRole('button',{name:`取消收藏商品 #${id}`,exact:true})).toBeVisible();
  await page.getByRole('navigation',{name:'当前项目',exact:true}).getByRole('button',{name:'候选清单',exact:true}).click();
  const tabs=page.getByRole('group',{name:'候选来源筛选'});
  await tabs.getByRole('button',{name:/报告候选/}).click();
  await expect(page.getByRole('heading',{name:'尚未生成研究报告',exact:true})).toBeVisible();
  await tabs.getByRole('button',{name:/我的收藏/}).click();
  await page.getByRole('checkbox',{name:/^对比 /}).first().click();await expect(page.getByRole('checkbox',{name:/^对比 /}).first()).toBeChecked();await expect(page.getByRole('region',{name:'候选结构化比较'})).toBeVisible();
  await page.getByRole('button',{name:'新建选购项目',exact:true}).first().click();const creator=page.getByRole('dialog',{name:'新建选购项目'});
  await creator.getByLabel('选购目标',{exact:true}).fill('Synthetic collection-only project');await creator.getByLabel('项目名称',{exact:true}).fill('Synthetic independent project');
  const autoResearch = creator.getByRole('checkbox', { name: /授权自动批次研究/ });
  await expect(autoResearch).toBeChecked();
  await autoResearch.uncheck();
  await creator.getByRole('checkbox', { name: /自动访问闲鱼/ }).uncheck();
  await creator.getByRole('button',{name:'仅创建项目',exact:true}).click();await expect(creator).toBeHidden();
  await expect(page.locator('.sp-project-goal-text')).toHaveText('Synthetic collection-only project');
  const projectId=new URL(page.url()).pathname.split('/').at(-1);const created=await(await page.request.get(`/api/projects/${projectId}/overview`)).json();
  expect(created.total).toBe(0);expect(created.report).toBeNull();expect(created.policy.auto_research).toBe(0);expect(created.studies).toEqual([]);
  await page.getByRole('navigation',{name:'当前项目',exact:true}).getByRole('button',{name:'监控任务',exact:true}).click();
  await page.getByRole('button',{name:'新建监控',exact:true}).click();const monitor=page.getByRole('dialog',{name:'新建监控任务'});
  await monitor.getByLabel('监控名称').fill('Synthetic draft only');await monitor.getByLabel('搜索关键词',{exact:true}).fill('Synthetic camera');await monitor.getByRole('button',{name:'预览计划',exact:true}).click();
  await expect(monitor).toContainText('待确认 · 尚未执行');expect((await(await page.request.get(`/api/tasks/${projectId}/monitors`)).json()).items).toEqual([]);expect(errors).toEqual([]);
});
