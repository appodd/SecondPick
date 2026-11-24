import {expect,test} from '@playwright/test';
import {syntheticMarket} from './synthetic-market';

for(const model of ['Synthetic Camera Z9','Synthetic SSD Q2','Synthetic Chair V3','Previously Unseen Widget','Unknown'])test(`generic saved-attribute market: ${model}`,async({page})=>{
  await syntheticMarket(page,model,model==='Unknown');
  const writes:string[]=[];page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
  await page.goto('/projects/10?view=products&display=market&marketFor=101');
  await expect(page.getByText(/按已保存的型号与属性分组/)).toBeVisible();
  const reference=page.getByLabel('商品 101 挂牌参考');await expect(reference).toContainText('¥100.5');
  if(model==='Unknown'){
    await expect(reference.getByRole('status')).toContainText('所售型号未明确');
    await expect(page.locator('.sp-market-bin')).toHaveCount(0);
  }else{
    await expect(page.getByRole('button',{name:'严格对照 1 件'})).toHaveAttribute('aria-pressed','true');
    await expect(page.getByRole('heading',{name:'比较样本 · 1 件',exact:true})).toBeVisible();
    await expect(page.locator('.sp-market-samples')).toContainText('#102');
    await page.getByRole('button',{name:'宽泛参考 2 件'}).click();
    await expect(page.getByRole('heading',{name:'比较样本 · 2 件',exact:true})).toBeVisible();
    await page.goto('/projects/10?view=products&display=market');
    await expect(page.getByLabel('可比商品分组')).toContainText(model);
  }
  expect(writes).toEqual([]);
});

test('generic project applies the saved comparison dimensions to its own catalogue', async ({ page }) => {
  const data = await syntheticMarket(page, 'Camera');
  const profile = (mount: string) => ({
    category: 'generic', model: 'Camera', comparison_dimensions: ['mount'],
    specs: { mount }, attribute_labels: { mount: '卡口' },
  });
  data.market.profiles = { 101: profile('E'), 102: profile('Z'), 103: profile('Z') };
  const original = data.market.groups[0];
  data.market.groups = [
    { ...original, key: 'E', label: 'Camera · mount=E', member_ids: [101] },
    { ...original, key: 'Z', label: 'Camera · mount=Z', member_ids: [102, 103] },
  ];

  await page.goto('/projects/10?view=products&display=market');
  const controls = page.getByRole('group', { name: '筛选行情' });
  await expect(controls.getByRole('combobox')).toHaveCount(1);
  await controls.getByLabel('卡口', { exact: true }).selectOption('Z');
  await expect(page.getByLabel('可比商品分组')).toHaveValue('Z');
  await expect(page.getByRole('heading', { name: '比较样本 · 2 件' })).toBeVisible();
});

test('published research prioritizes supported market filters without changing the reference group', async ({ page }) => {
  const data = await syntheticMarket(page, 'MacBook Pro');
  const profile = (chip: string, memory: string, storage: string, screen: string) => ({
    category: 'computer', model: 'MacBook Pro', chip, memory, storage, screen,
    comparison_dimensions: ['chip', 'memory', 'storage', 'screen'],
  });
  data.market.profiles = { 101: profile('M3', '16GB', '512GB', '14'), 102: profile('M3', '24GB', '1TB', '16'),
    103: profile('M2', '16GB', '512GB', '14') };
  const original = data.market.groups[0];
  data.market.groups = ['base', 'large', 'earlier'].map((key, index) => ({
    ...original, key, member_ids: [101 + index],
  }));
  data.market.facet_suggestion = { study_id: 42, keys: ['screen', 'storage'] };

  await page.goto('/projects/10?view=products&display=market');
  const fields = page.getByRole('group', { name: '筛选行情' }).getByRole('combobox');
  await expect(fields).toHaveCount(3);
  await expect(fields.nth(0)).toHaveAccessibleName('屏幕');
  await expect(fields.nth(1)).toHaveAccessibleName('存储');
  await expect(fields.nth(2)).toHaveAccessibleName('处理器');
  await expect(page.getByText(/筛选参考研究 #42/)).toBeVisible();
  await expect(page.getByLabel('可比商品分组')).toHaveValue('base');
  await expect(page.getByLabel('本组挂牌统计')).toContainText('¥100.5');
});
