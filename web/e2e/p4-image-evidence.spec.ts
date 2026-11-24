import {expect,test} from '@playwright/test';
import {createHash} from 'node:crypto';
import {syntheticMarket} from './synthetic-market';

// The old attachment-proof panel was replaced by VisualEvidence. Test the
// current binding checks with synthetic pixels and observations, never a model.
for(const invalid of ['none','listing','hash','text-only','no-image-input','mock'])test(`visual provenance: ${invalid}`,async({page})=>{
  await syntheticMarket(page);
  const pixels='<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="blue"/></svg>';
  const hash=createHash('sha256').update(pixels).digest('hex'),writes:string[]=[];
  const image={media_id:1,sha256:hash,width:2,height:2,source_url:'https://example.test/synthetic.png'};
  const observation={id:'visual:101:987:synthetic',listing_id:invalid==='listing'?999:101,study_id:987,run_id:'123',media_id:1,
    sha256:invalid==='hash'?'b'.repeat(64):hash,visible_content:'SYNTHETIC OBSERVATION',limited_inference:'',uncertainty:'Synthetic pixels cannot prove real condition',
    status:'visible',origin:invalid==='text-only'?'text':'pixels',source_type:'image_observation',provider:'offline',model:'synthetic',review_state:'accepted',independently_verified:false,mode:'mock',references:[]};
  await page.route('**/api/projects/10/listings/101/visual-evidence',route=>route.fulfill({json:{task_id:10,listing_id:101,goal_revision:1,state:'idle',approval_allowed:false,approval_blocked_reason:'Offline only',execution_enabled:false,
    visual_decision:invalid==='none'?{action:'needs_analysis',state:'blocked',reasons:[],gates:[],reusable_observation_ids:[],execution_enabled:false,
      suggested_checks:[{criterion_id:'model',description:'在铭牌上核对具体型号',priority:'hard',status:'UNKNOWN'}]}:undefined,
    images:invalid==='no-image-input'?[]:[image],observations:invalid==='none'?[]:[observation],rejected_observations:0,unavailable_images:0,failures:[]}}));
  await page.route('**/visual-images/1?*',route=>route.fulfill({contentType:'image/svg+xml',body:pixels}));
  page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
  await page.goto('/projects/10?view=products&q=sample%201');await page.locator('button.sp-product-cell').first().click();
  await page.locator('.sp-listing-visual > summary').click();
  const proof=page.getByRole('region',{name:'图片观察与审批'});
  await expect(proof).toContainText('AI 看图不等于实物已核验');
  if(invalid==='none'){
    await proof.getByRole('button',{name:'在铭牌上核对具体型号'}).click();
    await expect(proof.getByRole('textbox',{name:'本次观察用途'})).toHaveValue('核对照片中可见的这项条件：在铭牌上核对具体型号');
    const selected=proof.getByRole('checkbox',{name:/图片 #1/});
    await expect(selected).not.toBeChecked();
    await expect(proof.getByRole('link',{name:'查看已保存的图片 #1'})).toHaveAttribute('href',new RegExp(`/visual-images/1\\?sha256=${hash}`));
    await selected.check();
    await expect(proof.getByRole('button',{name:'审查图片分析范围'})).toBeDisabled();
  }
  if(invalid==='mock'){
    await expect(proof).toContainText('离线 Mock');await expect(proof).toContainText('非独立核验');
    await expect(proof.getByRole('img')).toHaveAttribute('src',new RegExp(`sha256=${hash}`));
  }else{
    await expect(proof).toContainText('暂无有效 AI 图片观察');
    await expect(proof).not.toContainText('SYNTHETIC OBSERVATION');
  }
  expect(writes).toEqual([]);
});

test('current automatic photo findings appear directly in the product drawer',async({page},info)=>{
  await syntheticMarket(page);
  const hash='a'.repeat(64), writes:string[]=[];
  await page.route('**/api/projects/10/listings/101/visual-evidence',route=>route.fulfill({json:{
    task_id:10,listing_id:101,goal_revision:1,state:'image_observation',approval_allowed:true,execution_enabled:true,
    images:[{media_id:1,sha256:hash,width:20,height:20,source_url:'https://example.test/synthetic.png'}],
    observations:[{id:'visual:101:987:synthetic',listing_id:101,study_id:987,run_id:'123',media_id:1,
      sha256:hash,visible_content:'配置截图中可见 32 GB',limited_inference:'',uncertainty:'待确认截图对应实物',
      status:'visible',subject:'label',origin:'pixels',source_type:'image_observation',provider:'codex',model:'cli-default',
      review_state:'pending_review',freshness:'stale',freshness_reasons:['requires_human_review'],
      automatic:true,decision_relevant:true,independently_verified:false,mode:'codex_cli',references:[]}],
    rejected_observations:0,unavailable_images:0,failures:[],
  }}));
  page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
  await page.goto('/projects/10?view=products&q=sample%201');
  await page.locator('button.sp-product-cell').first().click();
  const observations=page.getByRole('region',{name:'图片发现',exact:true});
  await expect(observations).toContainText('配置截图中可见 32 GB');
  await expect(observations).toContainText('待确认截图对应实物');
  await expect(observations.getByRole('link')).toHaveAttribute('href',new RegExp('sha256='+hash));
  await expect(page.locator('details.sp-listing-visual')).not.toHaveAttribute('open');
  expect(writes).toEqual([]);
  await observations.screenshot({path:info.outputPath('automatic-photo-findings.png')});
});

test('automatic image review needs project consent and can be revoked',async({page})=>{
  await syntheticMarket(page);
  const scope='b'.repeat(64), writes:unknown[]=[];
  let policy={revision:0,enabled:false,active:false,ready:true,provider:'codex',model:'cli-default',scope,
    limits:{listings_per_batch:3,images_per_listing:3,requests_per_day:6}};
  await page.route('**/api/projects/10/automatic-visual',route=>{
    if(route.request().method()==='PUT'){
      const body=route.request().postDataJSON();
      writes.push(body);
      expect(body).toMatchObject({confirmed:true,expected_revision:policy.revision,expected_scope:scope});
      policy={...policy,revision:policy.revision+1,active:body.enabled,enabled:body.enabled,limits:body.limits??policy.limits};
    }
    return route.fulfill({json:policy});
  });
  await page.goto('/projects/10?view=research');
  await page.getByRole('button',{name:'研究设置',exact:true}).click();
  const panel=page.getByRole('dialog',{name:'研究设置'}).getByRole('region',{name:'自动看图'});
  const enable=panel.getByRole('button',{name:'授权本项目自动看图'});
  await expect(enable).toBeVisible();
  await expect(panel.getByRole('group',{name:'自动看图额度上限'})).toBeVisible();
  await expect(panel.getByLabel('每批商品数')).toHaveValue('3');
  await expect(panel.getByLabel('每件图片数')).toHaveValue('3');
  await expect(panel.getByLabel('每 24 小时请求数')).toHaveValue('6');
  expect(writes).toEqual([]);
  page.once('dialog',dialog=>dialog.dismiss());
  await enable.click();
  expect(writes).toEqual([]);
  page.once('dialog',dialog=>dialog.accept());
  await enable.click();
  await expect(panel.getByText('已授权',{exact:true})).toBeVisible();
  await panel.getByLabel('每 24 小时请求数').selectOption('8');
  expect(writes).toHaveLength(1);
  page.once('dialog',dialog=>dialog.accept());
  await panel.getByRole('button',{name:'更新额度'}).click();
  await expect(panel.getByRole('button',{name:'更新额度'})).toHaveCount(0);
  await panel.getByRole('button',{name:'关闭自动看图'}).click();
  await expect(panel.getByText('未授权',{exact:true})).toBeVisible();
  expect(writes).toHaveLength(3);
  expect(writes[1]).toMatchObject({limits:{requests_per_day:8}});
});

test('research model links to Vision settings and refreshes after returning', async ({ page }) => {
  await syntheticMarket(page);
  let settings = {
    revision: 1, source: 'codex', enabled: true, current_id: 'test-vision', storage: 'memory',
    codex: { available: true, state: 'verified' }, providers: [{ id: 'deepseek', models: ['deepseek-flash'] }],
    profiles: [{ id: 'test-vision', revision: 1, provider: 'deepseek', model: 'deepseek-flash', current: true, verification: { state: 'verified' } }],
  };
  await page.route('**/api/vision/profiles', route => route.fulfill({ json: settings }));
  await page.route('**/api/vision/source', route => {
    expect(route.request().postDataJSON()).toMatchObject({ source: 'external', expected_revision: 1 });
    settings = { ...settings, source: 'external', enabled: false, revision: 2 };
    return route.fulfill({ json: settings });
  });
  await page.route('**/api/projects/10/automatic-visual', route => {
    expect(route.request().method()).toBe('GET');
    const codex = settings.source === 'codex';
    return route.fulfill({ json: {
      revision: 1, enabled: true, active: codex, ready: codex, configured: true,
      provider: codex ? 'codex' : 'deepseek', model: codex ? 'cli-default' : 'deepseek-flash',
      limits: { listings_per_batch: 3, images_per_listing: 3, requests_per_day: 6 },
    } });
  });
  await page.goto('/projects/10?view=research');
  const panel = page.getByRole('dialog', { name: '研究设置' }).getByRole('region', { name: '自动看图' });
  const openSettings = page.getByRole('button', { name: '研究设置', exact: true });
  await openSettings.click();
  await expect(panel.getByText('Codex CLI 默认模型', { exact: true })).toBeVisible();
  await panel.getByRole('link', { name: '查看视觉模型设置' }).click();
  await expect(page).toHaveURL(/section=vision/);
  const vision = page.getByRole('region', { name: '视觉模型配置' });
  await expect(vision.getByRole('radio', { name: '复用 Codex CLI' })).toBeChecked();
  await vision.getByRole('radio', { name: '独立视觉模型' }).click();
  await expect(vision.getByRole('radio', { name: '独立视觉模型' })).toBeChecked();
  await page.getByRole('link', { name: '返回 Agent 研究' }).click();
  await expect(page).toHaveURL('/projects/10?view=research');
  await openSettings.click();
  await expect(panel.getByText('DeepSeek / deepseek-flash', { exact: true })).toBeVisible();
  await expect(panel.getByText('待重新确认', { exact: true })).toBeVisible();
  await expect(panel.getByRole('link', { name: '查看视觉模型设置' })).toBeVisible();
});
