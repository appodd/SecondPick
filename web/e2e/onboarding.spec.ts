import {expect,test,type Page} from '@playwright/test';

// Readiness is a response fixture, never a real account or CLI probe.
async function readiness(page:Page,{empty=false,ai=false,completed=false}={}) {
  let done=completed;
  const patches:unknown[]=[];
  if(empty)await page.route('**/api/tasks?*',r=>r.fulfill({json:{items:[],total_count:0}}));
  await page.route('**/api/settings',async r=>{
    const original=await(await r.fetch()).json();
    if(r.request().method()==='PATCH'){patches.push(r.request().postDataJSON());done=true;}
    await r.fulfill({json:{...original,setup_completed:done,setup_mode:'basic'}});
  });
  await page.route('**/api/setup/status',r=>r.fulfill({json:{setup_completed:done,environment:[{name:'config',ok:true,detail:'synthetic'},{name:'database',ok:true,detail:'temporary'}],codex:{cli_available:ai,auth_available:ai,process_running:false,detail:'Offline fixture'},xianyu:{profile_present:false,auth_status:'unknown'},can_browse_existing_data:true,can_start_research:false}}));
  await page.route('**/api/browser/status',r=>r.fulfill({json:{auth_status:'verified',enabled:true,max_pages:3,active_job:null,login_job:null}}));
  await page.route('**/api/monitor-engine/check',r=>r.fulfill({json:r.request().method()==='GET'?{result:{ready:true,checks:[{code:'configuration',ok:true}],checked_at:new Date().toISOString()}}:{ready:true,checks:[{code:'configuration',ok:true}],checked_at:new Date().toISOString()}}));
  return patches;
}
const steps=(page:Page)=>page.getByRole('navigation',{name:'使用引导步骤'});
test.afterEach(async({page})=>page.unrouteAll({behavior:'wait'}));

test('manual safety requirement overrides historical verified status without issuing actions', async ({page}, info) => {
  await readiness(page);
  const writes: string[] = [];
  page.on('request', request => { if (!['GET','HEAD'].includes(request.method())) writes.push(request.url()); });
  await page.route('**/api/browser/status', route => route.fulfill({json:{
    auth_status:'verified', enabled:true, max_pages:3, active_job:null, login_job:null,
    session_check:{phase:'verified',reason:'positive_account_evidence',attempted_at:null,checked_at:null,verified_at:null},
    manual_requirement:{required:true,reason:'verification_required',source:'monitor_engine',triggered_at:null},
  }}));
  for (const locale of ['zh-CN','en']) {
    await page.goto('/onboarding?mode=review&capability=basic&step=1');
    await page.locator('.sp-language select').selectOption(locale);
    await expect(page.getByText(locale === 'en' ? 'Xianyu Security Verification Required' : '需要完成闲鱼安全验证',{exact:true}).first()).toBeVisible();
    await expect(page.getByRole('button',{name:locale === 'en' ? 'Check Saved Session' : '检查已保存的登录状态',exact:true})).toBeDisabled();
    await expect(page.getByText(locale === 'en'
      ? 'The account is verified. Monitors paused after a restart still require you to resume them explicitly. Collection will not start automatically.'
      : '账号已验证。重启后暂停的监控仍需你明确恢复，不会自动开始采集。',{exact:true})).toHaveCount(0);
    await page.screenshot({path:info.outputPath(`${locale}-manual-requirement.png`),fullPage:true});
    await page.locator('.ss-wizard-side nav button').last().click();
    await expect(page.locator('.ss-wizard-footer .sp-primary')).toBeDisabled();
  }
  expect(writes).toEqual([]);
});

test('saved-session status stays conservative and explains explicit monitor recovery in both languages', async ({page}, info) => {
  await readiness(page);
  const writes: string[] = [];
  page.on('request', request => { if (!['GET','HEAD'].includes(request.method())) writes.push(request.url()); });
  for (const locale of ['zh-CN','en']) {
    for (const phase of ['checking','unknown','invalid','verification_required','verified']) {
      await page.route('**/api/browser/status', route => route.fulfill({json:{
        auth_status: phase === 'verified' ? 'verified' : phase === 'invalid' || phase === 'verification_required' ? 'invalid' : 'unknown',
        enabled: true, max_pages: 3, active_job: null, login_job: null,
        session_check: {phase,reason: phase === 'unknown' ? 'requests_blocked' : '',attempted_at:null,checked_at:null,verified_at:null},
      }}));
      await page.goto('/onboarding?mode=review&capability=basic&step=1');
      await page.locator('.sp-language select').selectOption(locale);
      const labels = locale === 'en'
        ? {checking:'Checking the Saved Session',unknown:'Login Status Unconfirmed',invalid:'Sign In Again',verification_required:'Xianyu Security Verification Required',verified:'Authenticated'}
        : {checking:'正在检查已保存的登录状态',unknown:'暂时无法确认登录状态',invalid:'需要重新登录',verification_required:'需要完成闲鱼安全验证',verified:'已验证'};
      await expect(page.getByText(labels[phase as keyof typeof labels],{exact:true}).first()).toBeVisible();
      const recheck = page.getByRole('button',{name:locale === 'en' ? 'Check Saved Session' : '检查已保存的登录状态',exact:true});
      if (['checking','invalid','verification_required'].includes(phase)) await expect(recheck).toBeDisabled();
      else await expect(recheck).toBeEnabled();
      if (phase === 'unknown') await expect(page.getByText(locale === 'en'
        ? 'Strict request rules blocked resources needed for verification. Login status remains unconfirmed; the request scope was not expanded.'
        : '验证所需的动态请求或资源被严格策略拦截，无法确认登录状态；未放宽请求范围。',{exact:true})).toBeVisible();
      if (phase === 'verified') {
        await expect(page.locator('.ss-login-reminder')).toHaveCount(0);
        await expect(page.getByText(locale === 'en'
          ? 'The account is verified. Monitors paused after a restart still require you to resume them explicitly. Collection will not start automatically.'
          : '账号已验证。重启后暂停的监控仍需你明确恢复，不会自动开始采集。',{exact:true})).toBeVisible();
        await page.screenshot({path:info.outputPath(`${locale}-saved-session.png`),fullPage:true});
      }
    }
  }
  expect(writes).toEqual([]);
});

for (const locale of ['zh-CN', 'en'] as const) {
  for (const capability of ['basic', 'ai'] as const) {
    test(`setup flow matches actual steps: ${locale} / ${capability}`, async ({page}, info) => {
      const patches = await readiness(page);
      const writes: string[] = [];
      page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.url()); });
      await page.goto(`/onboarding?mode=review&step=0&capability=${capability}`);
      await page.locator('.sp-language select').selectOption(locale);
      await expect(page.locator('.sp-language')).not.toContainText('文 / EN');
      await expect(page.locator('.sp-language svg')).toBeVisible();
      const labels = locale === 'en'
        ? ['App & Collection Environment', 'Xianyu Connection', ...(capability === 'ai' ? ['AI Driver'] : []), 'Readiness Check']
        : ['基础与采集环境', '闲鱼连接', ...(capability === 'ai' ? ['AI 驱动'] : []), '就绪检查'];
      await expect(page.locator('.ss-setup-flow-node')).toHaveText(labels);
      await expect(page.locator('.ss-wizard-side nav button')).toHaveCount(labels.length);
      for (let i = 0; i < labels.length; i++) await expect(page.locator('.ss-wizard-side nav button').nth(i)).toHaveText(`${i + 1}${labels[i]}`);
      await expect(page.locator('.sp-eyebrow')).toHaveText(`${locale === 'en' ? 'STEP 01' : '第 01 步'} / ${labels[0]}`);
      await expect(page.locator(`input[name="setup-mode"]`).nth(capability === 'basic' ? 0 : 1)).toBeChecked();
      await expect(page.locator('.ss-wizard-title + p')).toContainText(locale === 'en' ? 'Vision models are optional in both modes.' : '视觉模型始终可选。');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (locale === 'en') {
        // Language names stay in their native scripts inside the selector.
        expect(await page.locator('.ss-wizard-side h1, .ss-wizard-side > p, .ss-wizard-side nav, .sp-eyebrow, .ss-wizard-title, .ss-wizard-title + p, .ss-setup-modes, .ss-setup-flow').allTextContents()).not.toEqual(expect.arrayContaining([expect.stringMatching(/[\u3400-\u9fff]/)]));
      }
      await page.screenshot({path:info.outputPath(`${locale}-${capability}.png`),fullPage:true,animations:'disabled'});
      await page.reload();
      await expect(page.locator('.sp-language select')).toHaveValue(locale);
      await expect(page.locator('.ss-setup-flow-node')).toHaveText(labels);
      await page.locator('.ss-wizard-side nav button').last().click();
      await expect(page.locator('.sp-eyebrow')).toContainText(`${locale === 'en' ? 'STEP' : '第'} 0${labels.length}`);
      await expect(page.locator('.ss-wizard-footer .sp-primary')).toHaveText(locale === 'en'
        ? capability === 'basic' ? 'Finish Basic Setup & Start' : 'Finish AI-enhanced Setup & Start'
        : capability === 'basic' ? '完成基础配置并开始使用' : '完成 AI 增强配置并开始使用');
      expect(patches).toEqual([]); expect(writes).toEqual([]);
    });
  }
}

test('language and mode switches preserve the setup step without authorizing anything', async ({page}) => {
  const patches = await readiness(page);
  await page.goto('/onboarding?mode=review&capability=ai&step=2');
  await page.locator('.sp-language select').selectOption('en');
  await expect(page.getByRole('heading', {name:'Check the AI Driver',exact:true})).toBeVisible();
  await expect(page).toHaveURL(/step=2/);
  await page.getByRole('radio',{name:'Basic Mode',exact:true}).click();
  await expect(page.getByRole('radio',{name:'Basic Mode',exact:true})).toBeChecked();
  await expect(page).toHaveURL(/step=3/);
  await expect(page.locator('.ss-wizard-side nav button')).toHaveCount(3);
  await page.locator('.sp-language select').selectOption('zh-CN');
  await expect(page.getByRole('radio',{name:'基础模式',exact:true})).toBeChecked();
  await expect(page.getByRole('heading',{name:'确认当前可用能力',exact:true})).toBeVisible();
  expect(patches).toEqual([]);
});

test('missing engine has installation guidance and recheck can confirm readiness without installation side effects', async ({page}) => {
  await readiness(page);
  const actions:string[]=[];
  page.on('request', request => { if(request.method()==='POST') actions.push(new URL(request.url()).pathname); });
  await page.route('**/api/monitor-engine/check', route => {
    const ready=route.request().method()==='POST';
    const result={ready,checked_at:new Date().toISOString(),checks:[{code:'configuration',ok:true},{code:'source',ok:ready}]};
    return route.fulfill({json:ready?result:{result}});
  });
  await page.goto('/onboarding?step=0');
  await expect(page.getByText('采集引擎尚未安装',{exact:true})).toBeVisible();
  await expect(page.getByText('python scripts/setup_monitor.py',{exact:true})).toBeVisible();
  await expect(page.getByText('引擎版本兼容性',{exact:true})).toHaveCount(0);
  expect(actions).toEqual([]);
  await page.getByRole('button',{name:'检查采集引擎环境',exact:true}).click();
  await expect(page.getByText('环境检查通过',{exact:true})).toBeVisible();
  expect(actions).toEqual(['/api/monitor-engine/check']);
});

test('settings reads local status without starting platform or model actions',async({page})=>{
  const writes:string[]=[];page.on('request',r=>{if(r.method()==='POST')writes.push(r.url())});
  await page.goto('/settings?section=codex');
  await expect(page.getByRole('heading',{name:'系统设置',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'系统状态'}).getByRole('link',{name:/^基础与采集环境 /})).toBeVisible();
  await expect(page.locator('.ss-row').filter({hasText:'版本与当前运行状态'}).getByText('未知',{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
});
test('first run preserves mode and step across dismissal and reload',async({page})=>{
  await readiness(page,{empty:true});await page.goto('/');
  await expect(page).toHaveURL(/onboarding/);
  await expect(page).toHaveURL(/capability=basic/);
  await page.getByRole('radio',{name:'AI 增强模式',exact:true}).click();await expect(page.getByRole('radio',{name:'AI 增强模式',exact:true})).toBeChecked();
  await steps(page).getByRole('button',{name:/AI 驱动/}).click();
  await expect(page.getByRole('heading',{name:'检查 AI 研究驱动'})).toBeVisible();
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'暂时关闭',exact:true}).click();
  await page.reload();await expect(page).not.toHaveURL(/onboarding/);
  await page.getByRole('link',{name:/首次配置尚未完成/}).click();
  await expect(page.getByRole('heading',{name:'检查 AI 研究驱动'})).toBeVisible();
});
test('Basic completion requires no CLI and only saves mode and completion before opening creator',async({page})=>{
  const patches=await readiness(page,{empty:true});await page.goto('/onboarding');
  await steps(page).getByRole('button',{name:/就绪检查/}).click();
  await expect(steps(page).getByRole('button',{name:/AI 驱动/})).toHaveCount(0);
  await page.getByRole('button',{name:'完成基础配置并开始使用'}).click();
  await expect(page.getByRole('dialog',{name:'新建选购项目'})).toBeVisible();
  expect(patches).toEqual([{setup_completed:true,setup_mode:'basic'}]);
  await expect(page.getByRole('textbox',{name:'选购目标',exact:true})).toBeVisible();
});
test('AI mode adds CLI authorization readiness and does not silently fall back to Basic',async({page})=>{
  await readiness(page);await page.goto('/onboarding?capability=ai&step=3');
  await expect(page.getByRole('button',{name:'完成 AI 增强配置并开始使用'})).toBeDisabled();
  await page.reload();await expect(page.getByRole('radio',{name:'AI 增强模式',exact:true})).toBeChecked();
  await expect(page.getByRole('button',{name:'完成 AI 增强配置并开始使用'})).toBeDisabled();
});
test('authorized synthetic AI readiness completes without research authorization or vision',async({page})=>{
  const patches=await readiness(page,{ai:true});const writes:string[]=[];page.on('request',r=>{if(r.method()==='POST')writes.push(r.url())});
  await page.goto('/onboarding?capability=ai&step=3');
  await page.getByRole('button',{name:'完成 AI 增强配置并开始使用'}).click();
  await expect(page).toHaveURL('/');expect(patches).toEqual([{setup_completed:true,setup_mode:'ai'}]);expect(writes).toEqual([]);
});
test('settings review starts at first step and preserves exact return location and browser history',async({page})=>{
  const patches=await readiness(page,{completed:true});const source='/settings?section=codex&returnTo=%2Fprojects%2F1%3Fview%3Dproducts';
  await page.goto(source);await page.getByRole('link',{name:'使用引导',exact:true}).click();
  await expect(page.getByRole('heading',{name:'准备基础与采集环境'})).toBeVisible();
  await steps(page).getByRole('button',{name:/闲鱼连接/}).click();await page.reload();
  await expect(page.getByRole('heading',{name:'连接闲鱼账户'})).toBeVisible();
  await page.goBack();await expect(page.getByRole('heading',{name:'准备基础与采集环境'})).toBeVisible();
  await page.goForward();await page.getByRole('button',{name:'暂时关闭',exact:true}).click();await expect(page).toHaveURL(source);expect(patches).toEqual([]);
});
test('unsafe wizard return cannot leave workbench',async({page})=>{
  await readiness(page);await page.goto('/onboarding?returnTo=https%3A%2F%2Fexample.com&step=3');
  // Wait for the mocked readiness responses; closing before they arrive asks
  // for confirmation and the browser dismisses an unhandled dialog.
  await expect(page.getByRole('button',{name:'完成基础配置并开始使用'})).toBeEnabled();
  await page.getByRole('button',{name:'暂时关闭',exact:true}).click();await expect(page).toHaveURL('/');
});
test('unfinished configuration opened from a project restores its filters',async({page})=>{
  await readiness(page);const source='/projects/10?view=products&display=cards&q=ThinkPad&sort=price&page=1';
  await page.goto(source);await page.getByRole('link',{name:/首次配置/}).click();
  await steps(page).getByRole('button',{name:/闲鱼连接/}).click();await page.reload();
  await page.getByRole('button',{name:'暂时关闭',exact:true}).click();await expect(page).toHaveURL(source);
});
test('failed browser status stays unknown and cannot open login',async({page})=>{
  await page.route('**/api/browser/status',r=>r.fulfill({status:503,json:{error:{code:'unavailable',message:'连接状态服务暂不可用'}}}));
  await page.goto('/settings?section=xianyu');
  await expect(page.getByRole('region',{name:'系统状态'}).getByRole('link',{name:'闲鱼账户 状态暂不可确认'})).toBeVisible();
  await expect(page.locator('.ss-section-read-error')).toContainText('闲鱼状态 · 连接状态服务暂不可用');
  await expect(page.getByRole('button',{name:'打开闲鱼登录窗口'})).toBeDisabled();
});
test('failed completion keeps readiness and never acknowledges saved settings',async({page})=>{
  await readiness(page);await page.route('**/api/settings',r=>r.request().method()==='PATCH'?r.fulfill({status:503,json:{error:{code:'write_failed',message:'无法保存配置记录'}}}):r.fallback());
  await page.goto('/onboarding?step=3');await page.getByRole('button',{name:'完成基础配置并开始使用'}).click();
  await expect(page.getByRole('alert')).toContainText('无法保存配置记录');await expect(page.getByRole('heading',{name:'确认当前可用能力'})).toBeVisible();
});
test('diagnostics invokes only explicitly requested checks',async({page})=>{
  await readiness(page);const actions:string[]=[];page.on('request',r=>{if(r.method()==='POST')actions.push(new URL(r.url()).pathname)});
  await page.goto('/settings?section=diagnostics');await page.getByRole('button',{name:'检查应用基础环境',exact:true}).click();
  await expect.poll(()=>actions.length).toBe(1);await page.getByRole('button',{name:'检查采集引擎环境',exact:true}).click();
  await expect.poll(()=>actions.length).toBe(2);expect(actions).toEqual(['/api/setup/check-environment','/api/monitor-engine/check']);
});
test('offline login job restores after reload and is explicitly cancelled',async({page})=>{
  await page.goto('/settings?section=xianyu');await page.getByRole('button',{name:/打开.*登录窗口/}).click();
  await expect(page.getByRole('button',{name:'我已登录，验证连接'})).toBeEnabled();await page.reload();
  await page.getByRole('button',{name:'取消登录任务'}).click();await expect(page.locator('.ss-notice').filter({hasText:'登录任务 #'})).toContainText('cancelled');
  await expect.poll(async()=>(await(await page.request.get('/api/browser/status')).json()).active_job).toBeNull();
});
test('login verification keeps the primary button aligned and hides the previous success state', async ({ page }) => {
  let job = {
    id: 22, kind: 'login', state: 'running', stage: 'waiting_login', error_code: null, error_detail: null,
    task_id: null, request_id: null, retry_of: null, query: '', max_pages: 1, actions: [], listing_ids: [],
    verify_requested: false, stop_requested: false, result: { run_ids: [], listing_count: 0 },
    created_at: '', completed_at: null,
  };
  let verifies = 0;
  await page.route('**/api/browser/status', route => route.fulfill({ json: {
    auth_status: 'verified', enabled: true, max_pages: 3, login_job: job, active_job: job,
  } }));
  await page.route('**/api/browser/jobs/22/verify', route => {
    verifies++;
    job = { ...job, stage: 'verifying_login' };
    return route.fulfill({ json: job });
  });
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/settings?section=xianyu');
  const primary = page.locator('.ss-login-primary');
  const position = () => primary.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const footer = button.closest('.ss-xianyu-actions')!.getBoundingClientRect();
    return { width: bounds.width, rightGap: footer.right - bounds.right };
  });
  await expect(primary).toHaveText('我已登录，验证连接');
  const before = await position();
  await primary.click();
  await expect(primary).toHaveText('正在验证连接…');
  await expect(primary).toBeDisabled();
  expect(await position()).toEqual(before);
  await expect(page.getByRole('button', { name: '取消登录任务' })).toBeEnabled();
  await expect(page.getByText(/账号已验证。/)).toHaveCount(0);
  expect(verifies).toBe(1);
});
test('expired account and unavailable CLI authorization remain separate',async({page})=>{
  await readiness(page);await page.route('**/api/browser/status',r=>r.fulfill({json:{auth_status:'invalid',enabled:true,max_pages:3,active_job:null,login_job:null}}));
  await page.route('**/api/setup/status',async r=>{const d=await(await r.fetch()).json();await r.fulfill({json:{...d,codex:{cli_available:true,auth_available:false,process_running:false,detail:'authentication required'}}})});
  await page.goto('/settings');
  const status = page.getByRole('region',{name:'系统状态'});
  await status.getByRole('link',{name:'闲鱼账户 需要重新登录',exact:true}).click();
  await expect(page.getByRole('heading',{name:'闲鱼账户',exact:true})).toBeVisible();
  await page.getByRole('navigation',{name:'系统配置'}).getByRole('button',{name:'AI 研究驱动',exact:true}).click();
  await expect(page.locator('.ss-card').getByText('授权未通过',{exact:true}).first()).toBeVisible();
  await expect(status.getByRole('link',{name:'闲鱼账户 需要重新登录',exact:true})).toBeVisible();
});
test('settings and wizard fit supported desktop viewports',async({page})=>{
  for(const width of [1440,1280,1024]){await page.setViewportSize({width,height:900});for(const url of ['/settings','/settings?section=xianyu','/onboarding']){await page.goto(url);await expect(page.getByRole('main')).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)}}
});
