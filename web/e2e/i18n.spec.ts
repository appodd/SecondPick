import { expect, test } from '@playwright/test';

const pages = [
  ['overview', '研究概览', 'Research Overview'], ['products', '全部商品', 'All Listings'],
  ['shortlist', '候选清单', 'Shortlist'], ['monitors', '监控任务', 'Monitoring Tasks'],
  ['research', 'Agent 研究', 'Agent Research'],
] as const;

test('compact language and Agent entries remain accessible while the workspace scrolls', async ({page}, info) => {
  for (const locale of ['zh-CN', 'en']) {
    await page.goto('/projects/10?view=products');
    await page.locator('.sp-language select').selectOption(locale);
    const launcher = page.locator('.sp-top .ua-floating');
    await expect(launcher).toBeVisible();
    await expect(page.locator('.sp-language')).not.toContainText('文 / EN');
    await expect(page.locator('.sp-language svg')).toBeVisible();
    await page.mouse.move(900, 600);
    await page.mouse.wheel(0, 1200);
    await expect(launcher).toBeInViewport();
    await expect(page.locator('.sp-language select')).toBeInViewport();
    await launcher.click();
    await expect(page.locator('.ua-dock')).toBeVisible();
    await page.locator('.ua-dock-header button').click();
    await expect(launcher).toBeVisible();
    expect(await launcher.evaluate(el => getComputedStyle(el).position)).not.toBe('fixed');
    await page.screenshot({path:info.outputPath(`${locale}-header.png`),animations:'disabled'});
  }
});

test('both languages cover the five desktop pages without horizontal overflow', async ({ page }, info) => {
  const writes: string[] = [];
  page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.url()); });
  const audit: Record<string, string[]> = {};
  for (const locale of ['zh-CN', 'en']) {
    await page.goto('/projects/10?view=overview');
    await page.locator('.sp-language select').selectOption(locale);
    for (const [view, zh, en] of pages) {
      await page.goto(`/projects/10?view=${view}`);
      await expect(page.locator('.sp-language select')).toHaveValue(locale);
      await expect(page.getByRole('heading', { level: 1, name: locale === 'en' ? en : zh, exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      audit[`${locale}-${view}`] = await page.locator('main button,main h2,main label,main th').allTextContents();
      await page.screenshot({ path: info.outputPath(`${locale}-${view}.png`) });
    }
  }
  await info.attach('ui-copy-audit', { body: JSON.stringify(audit, null, 2), contentType: 'application/json' });
  expect(writes).toEqual([]);
});

test('switching preserves IME search, selection, raw listing text and language across reload and reopening', async ({ page, context }) => {
  await page.goto('/projects/10?view=products');
  await expect(page.locator('.sp-language select')).toHaveValue('zh-CN');
  const data = await (await page.request.get('/api/projects/10/overview')).json();
  const title = data.cards[0].title as string;
  const search = page.locator('.sp-search input');
  await search.dispatchEvent('compositionstart');
  await search.fill(title);
  expect(new URL(page.url()).searchParams.get('q')).toBeNull();
  await search.dispatchEvent('compositionend');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(title);
  const selection = page.locator('main input[type=checkbox]').first();
  await selection.check();
  await page.locator('.sp-language select').selectOption('en');
  await expect(search).toHaveValue(title);
  await expect(selection).toBeChecked();
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('.sp-language select')).toHaveValue('en');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All Listings');
  const reopened = await context.newPage();
  await reopened.goto('/projects/10?view=research');
  await expect(reopened.locator('.sp-language select')).toHaveValue('en');
  await reopened.locator('.sp-language select').selectOption('zh-CN');
  await page.bringToFront();
  await expect(page.locator('.sp-language select')).toHaveValue('zh-CN');
  await reopened.close();
});

test('Agent draft and monitor form survive a language switch without submitting work', async ({ page }, info) => {
  await page.goto('/projects/10?view=products');
  await page.locator('.ua-floating').click();
  const input = page.locator('.ua-composer textarea');
  await input.fill('请检查维修记录，不要启动采集');
  const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
  await page.locator('.sp-language select').selectOption('en');
  await expect(input).toHaveValue('请检查维修记录，不要启动采集');
  await expect(page.locator('.ua-composer button')).toHaveText('Send');
  await page.screenshot({ path: info.outputPath('en-agent.png') });
  await page.locator('.ua-dock-header button').click();
  await page.goto('/projects/10?view=monitors');
  await page.getByRole('button', { name: 'New Monitor', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'New Monitor' })).toBeVisible();
  const requirements = dialog.locator('textarea').first();
  await requirements.fill('原装手柄，预算三百元');
  await page.locator('.sp-language select').selectOption('zh-CN', { force: true });
  await expect(requirements).toHaveValue('原装手柄，预算三百元');
  await expect(dialog.getByRole('heading', { name: '新建监控任务' })).toBeVisible();
  expect(posts).toEqual([]);
});

test('settings, listing details and monitor error feedback switch live using isolated responses', async ({ page }, info) => {
  await page.goto('/settings');
  await page.locator('.sp-language select').selectOption('en');
  await expect(page.getByRole('heading', { name: 'System Settings', exact: true })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'System Configuration', exact: true });
  await expect(navigation.getByRole('button')).toHaveCount(4);
  await expect(navigation).not.toContainText(/[\u3400-\u9fff]/);
  await expect(page.getByRole('region', { name: 'System status', exact: true })).not.toContainText(/[\u3400-\u9fff]/);
  for (const section of ['diagnostics', 'xianyu', 'codex', 'vision']) {
    await page.goto(`/settings?section=${section}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(`en-settings-${section}.png`), fullPage: true });
  }
  await page.goto('/projects/10?view=products');
  await page.locator('tbody tr').first().getByRole('button', { name: /details/i }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: info.outputPath('en-listing-details.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.goto('/projects/10?view=monitors');
  await page.getByRole('button', { name: 'New Monitor', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await page.route('**/api/projects/10/monitor-drafts', route => route.fulfill({ status: 503, json: { detail: 'Synthetic offline diagnostic' } }));
  await dialog.locator('textarea').first().fill('原装手柄，不启动采集');
  await dialog.getByRole('button', { name: 'Generate Editable Draft with AI', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Draft Generation Failed');
  await expect(dialog.getByRole('alert')).not.toContainText(/[\u3400-\u9fff]/);
  await page.screenshot({ path: info.outputPath('en-monitor-error.png'), fullPage: true });
  await page.locator('.sp-language select').selectOption('zh-CN', { force: true });
  await expect(dialog.getByRole('alert')).toContainText('监控草案未生成');
  await expect(dialog.locator('textarea').first()).toHaveValue('原装手柄，不启动采集');
});

test('saved listings and shortlist selection retain their business context across languages', async ({ page }) => {
  const data = await (await page.request.get('/api/projects/10/overview')).json();
  const listing = data.cards[0];
  const methods: string[] = [];
  // A single listing keeps this interaction independent of sort and pagination.
  data.cards = [listing];
  data.total = 1;
  data.favorites = [];
  await page.route('**/api/projects/10/overview', route => route.fulfill({ json: data }));
  await page.route(`**/api/projects/10/favorites/${listing.listing_id}`, route => {
    methods.push(route.request().method());
    data.favorites = [listing.listing_id];
    return route.fulfill({ json: { saved: true } });
  });
  await page.goto('/projects/10?view=products');
  await page.locator('.sp-language select').selectOption('en');
  await page.locator('tbody tr').filter({ hasText: listing.title }).first().locator('.ux2-product-actions button').last().click();
  await expect.poll(() => methods).toEqual(['PUT']);
  await page.goto('/projects/10?view=shortlist');
  const card = page.locator('.ux2-decision-card').filter({ hasText: listing.title });
  await expect(card).toBeVisible();
  await card.locator('.ux2-pick input').click();
  await expect(card.locator('.ux2-pick input')).toBeChecked();
  await page.locator('.sp-language select').selectOption('zh-CN');
  await expect(card.locator('.ux2-pick input')).toBeChecked();
  await expect(card).toContainText(listing.title);
  expect(methods).toEqual(['PUT']);
  await page.goto('/onboarding?mode=review');
  await page.locator('.sp-language select').selectOption('en');
  await expect(page.getByRole('navigation', { name: 'Setup Steps' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('acceptance fixes: chart currency and candidate verification disclaimer match both languages', async ({page}, info) => {
  const data = await (await page.request.get('/api/projects/10/overview')).json();
  const id = data.cards[0].listing_id;
  data.cards = data.cards.slice(0, 2).map((card: { price_value: number }, index: number) => ({ ...card, price_value: 5101 + index }));
  data.total = 2;
  data.goal_context = {...data.goal_context, current_revision: 1, report_current: true};
  data.report = {id: 9001, goal_revision: 1, evidence_current: true, candidate_ids_json: JSON.stringify([id]), content: '保留报告原文，不翻译', created_at: '2026-11-09T12:00:00Z', snapshot_at: '2026-11-09T12:00:00Z', limited: 1};
  await page.route('**/api/projects/10/overview', route => route.fulfill({json: data}));
  for (const locale of ['zh-CN', 'en']) {
    await page.goto('/projects/10?view=products&display=market');
    await page.locator('.sp-language select').selectOption(locale);
    await expect(page.locator('.sp-market-chart svg')).toBeVisible();
    await expect(page.locator('.sp-market-chart svg')).toContainText(locale === 'en' ? 'Asking Price Range (CNY)' : '挂牌价格区间（元）');
    await expect(page.locator('.sp-market-chart svg')).not.toContainText(/dollars|USD/);
    await expect(page.locator('.sp-market-samples')).toContainText('¥5,101');
    await page.locator('.sp-market-chart').screenshot({path: info.outputPath(`${locale}-currency.png`), animations: 'disabled'});
    await page.goto('/projects/10?view=products');
    await page.locator('tbody tr').filter({hasText: data.cards[0].title}).locator('.sp-product-cell').click();
    await page.getByText(locale === 'en' ? 'More Listing and Seller Evidence' : '更多商品与卖家证据', { exact: true }).click();
    await expect(page.locator('.le-recommendation')).toContainText(locale === 'en' ? 'item or seller has been independently verified' : '不等于已完成实物或卖家核验');
    await page.locator('.le-recommendation').scrollIntoViewIfNeeded();
    await page.screenshot({path: info.outputPath(`${locale}-candidate-disclaimer.png`), animations: 'disabled'});
    await page.keyboard.press('Escape');
  }
});

test('acceptance fixes: populated shortlist, research reasons and vision connection use translated UI', async ({page}, info) => {
  const data = await (await page.request.get('/api/projects/10/overview')).json();
  data.cards = data.cards.slice(0, 2); data.total = 2; data.favorites = data.cards.map((card: {listing_id:number}) => card.listing_id);
  await page.route('**/api/projects/10/overview', route => route.fulfill({json: data}));
  await page.goto('/projects/10?view=shortlist');
  await page.locator('.sp-language select').selectOption('en');
  await expect(page.locator('.ux2-decision-reason').first()).toContainText('Saved; no item-by-item research is available yet.');
  await expect(page.locator('.ux2-decision-reason').first()).not.toContainText(/[\u3400-\u9fff]/);
  await expect(page.locator('.ux2-card-footer').first()).toContainText('Prepare Seller Follow-up');
  await expect(page.locator('.ux2-card-footer').first()).toContainText('Saved');
  await expect(page.locator('.ux2-card-footer').first()).not.toContainText('Collected');
  await expect(page.locator('[data-runtime-project="10"] .sp-status').last()).not.toHaveAttribute('title', /[\u3400-\u9fff]/);
  const firstCard = page.locator('.ux2-decision-card').first();
  await firstCard.locator('.sp-copy-help > summary').first().click();
  await firstCard.locator('.sp-local-market > details > summary').click();
  for (const copy of await firstCard.locator('.sp-local-market > details > p, .sp-local-market > details > ul > li').allTextContents()) {
    expect(copy).not.toMatch(/[\u3400-\u9fff]/);
  }
  await page.screenshot({path: info.outputPath('en-shortlist.png'), animations: 'disabled', fullPage: true});
  await page.goto('/projects/10?view=research');
  await expect(page.getByText('Auto-research not enabled', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Coverage and sample selection', exact: true}).click();
  await page.locator('.sp-research-coverage > summary').click();
  await page.locator('.sp-research-coverage details > summary').click();
  await expect(page.locator('.sp-research-coverage details ul')).not.toContainText(/[\u3400-\u9fff]/);
  await expect(page.getByRole('heading', {name: 'Research activity'})).toBeVisible();
  await page.screenshot({path: info.outputPath('en-research-reasons.png'), animations: 'disabled', fullPage: true});
  await page.route('**/api/vision/profiles', route => route.fulfill({json: {revision:1,enabled:false,current_id:'synthetic',storage:'windows_dpapi',providers:[{id:'deepseek',endpoint:'https://example.invalid',models:['synthetic-vision']}],profiles:[{id:'synthetic',revision:1,provider:'deepseek',model:'synthetic-vision',timeout_seconds:300,max_output_tokens:3000,current:true,key_configured:true,capability_declared:true,verification:{state:'verified'}}]}}));
  await page.goto('/settings?section=vision');
  await expect(page.locator('.vision-connection')).toHaveText('Connection Verified');
  await page.screenshot({path: info.outputPath('en-vision.png'), animations: 'disabled'});
  await page.locator('.sp-language select').selectOption('zh-CN');
  await expect(page.locator('.vision-connection')).toHaveText('连接已验证');
});

test('acceptance fixes: monitor failure localizes live without concatenating punctuation or losing server details', async ({page}, info) => {
  await page.goto('/projects/10?view=monitors');
  await page.getByRole('button', {name: '新建监控', exact: true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('textarea').first().fill('原装手柄，不启动真实采集');
  let specific = false;
  await page.route('**/api/projects/10/monitor-drafts', route => route.fulfill(specific ? {status: 503, json: {error:{code:'synthetic_failure',message:'RAW-42 原始诊断'}}} : {status: 503, contentType: 'text/plain', body:'Service unavailable'}));
  await dialog.getByRole('button', {name: 'AI 生成可编辑草案'}).click();
  await expect(dialog.getByRole('alert')).toContainText('请求失败。');
  await expect(dialog.getByRole('alert')).not.toContainText('Request failed');
  await expect(dialog).toContainText('可重试或继续手动填写。');
  await page.screenshot({path: info.outputPath('zh-CN-monitor-failure.png'), animations: 'disabled'});
  await page.locator('.sp-language select').selectOption('en', {force:true});
  await expect(dialog.getByRole('alert')).toContainText('Request failed.');
  await expect(dialog.getByRole('alert')).not.toContainText(/[\u3400-\u9fff]|\.。|。。|\.\./);
  await expect(dialog).toContainText('Try again or continue entering the rules manually.');
  await expect(dialog.locator('textarea').first()).toHaveValue('原装手柄，不启动真实采集');
  await page.screenshot({path: info.outputPath('en-monitor-failure.png'), animations: 'disabled'});
  specific = true;
  await dialog.getByRole('button', {name: 'Try Again', exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('RAW-42 原始诊断');
});

test('acceptance fixes: global Agent never covers page actions at desktop sizes', async ({page}, info) => {
  const data = await (await page.request.get('/api/projects/10/overview')).json();
  data.cards = data.cards.slice(0, 2); data.total = 2; data.favorites = data.cards.map((card:{listing_id:number}) => card.listing_id);
  await page.route('**/api/projects/10/overview', route => route.fulfill({json:data}));
  for (const [width,height] of [[1280,800],[1440,900],[1920,1080]]) {
    await page.setViewportSize({width,height});
    for (const locale of ['zh-CN','en']) {
      for (const view of ['shortlist','products','monitors','research','overview']) {
        await page.goto(`/projects/10?view=${view}`);
        await page.locator('.sp-language select').selectOption(locale);
        const launcher = page.locator('.sp-top .ua-floating');
        await expect(launcher).toBeVisible();
        const overlap = await page.evaluate(() => {
          const rect = document.querySelector('.ua-floating')!.getBoundingClientRect();
          return [...document.querySelectorAll('main button')].some(el => {
            const b = el.getBoundingClientRect();
            return b.width > 0 && b.height > 0 && Math.min(rect.right,b.right)>Math.max(rect.left,b.left) && Math.min(rect.bottom,b.bottom)>Math.max(rect.top,b.top);
          });
        });
        expect(overlap).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        if (view === 'shortlist') {
          const save = page.locator('.ux2-card-footer').last().locator('button').last();
          await save.click({trial:true});
          await launcher.click();
          await expect(page.locator('.ua-dock')).toBeVisible();
          await page.locator('.ua-dock-header button').click();
          await expect(launcher).toBeVisible();
          if (width === 1440) {
            const cards = page.locator('.ux2-decision-card');
            const first = await cards.nth(0).boundingBox(), second = await cards.nth(1).boundingBox();
            expect(Math.abs(first!.y-second!.y)).toBeLessThan(2);
            await page.screenshot({path:info.outputPath(`${locale}-shortlist-1440.png`),animations:'disabled'});
          }
        }
      }
    }
  }
});
