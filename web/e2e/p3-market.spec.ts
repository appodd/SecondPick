import {expect,test} from '@playwright/test';
import {syntheticMarket} from './synthetic-market';

test('saved cohort layers retain traceable peers, exclude target and perform no writes',async({page})=>{
  await syntheticMarket(page);const writes:string[]=[];page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
  await page.goto('/projects/10?view=products&display=market&marketFor=101');
  await expect(page.getByLabel('商品 101 挂牌参考')).toContainText('¥100.5');
  await expect(page.getByRole('heading',{name:'比较样本 · 1 件',exact:true})).toBeVisible();
  await page.getByRole('button', { name: '宽泛参考 2 件' }).click();
  await expect(page.locator('.sp-market-samples > button')).toHaveCount(2);
  await expect(page.locator('.sp-market-samples')).not.toContainText('#101');
  await page.locator('.sp-market-bin').first().click();await page.getByRole('button',{name:'显示本层全部样本',exact:true}).click();
  await expect(page.locator('.sp-market-marker line')).toHaveCount(1);
  await page.getByText('样本条件、来源与限制',{exact:true}).click();await expect(page.getByLabel('商品 101 挂牌参考').getByText(/挂牌不是成交价/)).toBeVisible();
  expect(writes).toEqual([]);
});

test('market views keep their own sample scope when switching from a listing detail', async ({ page }) => {
  const data = await syntheticMarket(page, 'Camera');
  const group = data.market.groups[0];
  data.market.groups = [
    { ...group, key: 'E', member_ids: [101] },
    { ...group, key: 'Z', member_ids: [102, 103] },
  ];
  data.market.profiles = {
    101: { category: 'generic', comparison_dimensions: ['mount'], specs: { mount: 'E' }, attribute_labels: { mount: '卡口' } },
    102: { category: 'generic', comparison_dimensions: ['mount'], specs: { mount: 'Z' }, attribute_labels: { mount: '卡口' } },
  };
  await page.goto('/projects/10?view=products');
  await page.getByRole('button', { name: '行情分析', exact: true }).click();
  const tabs = page.getByRole('navigation', { name: '挂牌行情视图' });
  const project = tabs.getByRole('link', { name: '项目行情' });
  const listing = tabs.getByRole('link', { name: '单品对照' });
  await expect(project).toHaveAttribute('aria-current', 'page');
  await listing.click();
  await expect(page.getByText(/选择要对照的商品/)).toBeVisible();
  await expect(page.getByLabel('可比商品分组')).toHaveCount(0);
  await project.click();
  const mount = page.getByLabel('卡口', { exact: true });
  await mount.selectOption('E');
  await page.locator('.sp-market-samples').getByRole('button', { name: /#101/ }).click();
  const drawer = page.getByRole('dialog', { name: '商品详情', exact: true });
  await drawer.getByRole('button', { name: '查看行情参考', exact: true }).click();
  await expect(listing).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('正在对照商品 #101')).toBeVisible();
  await expect(mount).toHaveCount(0);
  await expect(page.getByRole('button', { name: '严格对照 1 件' })).toHaveAttribute('aria-pressed', 'true');
  const broad = page.getByRole('button', { name: '宽泛参考 2 件' });
  await broad.click();
  await project.click();
  await expect(mount).toHaveValue('E');
  await expect(page.getByLabel('可比商品分组')).toHaveValue('E');
  await listing.click();
  await expect(broad).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '比较样本 · 2 件' })).toBeVisible();
});
test('explicit Intel M1 M2 groups stay separate and unknown identity is not a cohort',async({page})=>{
  const data=await syntheticMarket(page,'MacBook Pro');
  data.market.groups=['Intel','M1','M2'].map((chip,i)=>({key:chip,label:`MacBook Pro ${chip}`,model:`MacBook Pro ${chip}`,member_ids:[101+i],summary:{count:1,median:100+i}}));
  await page.goto('/projects/10?view=products&display=market');
  const groups=page.getByLabel('可比商品分组').locator('option');
  await expect(groups).toHaveCount(3);
  const options=await groups.allTextContents();
  for(const chip of ['Intel','M1','M2'])expect(options.some(o=>o.includes(chip))).toBe(true);
  for(const option of options)expect((option.match(/Intel|M1|M2/g)??[]).length).toBeLessThanOrEqual(1);
});

test('new saved listings refresh their group and the selected range without switching reference', async ({ page }) => {
  const data = await syntheticMarket(page, 'MacBook Pro');
  const main = data.market.groups[0];
  const other = { ...main, key: 'M2', label: 'MacBook Pro M2', member_ids: [104] };
  data.market.groups = [main, other];
  const profile = (chip: string) => ({ category: 'computer', model: 'MacBook Pro', chip, memory: chip === 'M3' ? '16GB' : '8GB' });
  data.market.profiles = { 101: profile('M3'), 102: profile('M3'), 103: profile('M3'), 104: profile('M2') };
  data.market.scope_count = 4;
  const newCard = (id: number, price: number) => ({
    ...data.cards[0], listing_id: id, title: `Simulated listing #${id}`, price_value: price,
  });
  data.cards.push(newCard(104, 90));

  await page.goto('/projects/10?view=products&display=market');
  const group = page.getByLabel('可比商品分组');
  const chip = page.getByLabel('处理器', { exact: true });
  await expect(group).toHaveValue(main.key);
  await expect(page.getByRole('heading', { name: '比较样本 · 3 件' })).toBeVisible();
  await chip.selectOption('M2');
  await expect(group).toHaveValue(other.key);
  await expect(group.locator('option')).toHaveCount(1);
  await expect(page.getByLabel('本组挂牌统计')).toContainText('¥90');
  await expect(page.getByRole('heading', { name: '比较样本 · 1 件' })).toBeVisible();
  await chip.selectOption('');
  await expect(group).toHaveValue(main.key);
  await expect(page.getByLabel('本组挂牌统计')).toContainText('¥110');

  await group.selectOption(other.key);
  await chip.selectOption('M3');
  await expect(group).toHaveValue(main.key);
  await chip.selectOption('');
  await expect(group).toHaveValue(other.key);

  await group.selectOption(main.key);
  await chip.selectOption('M2');
  await page.getByLabel('内存', { exact: true }).selectOption('16GB');
  await expect(group).toBeDisabled();
  await expect(page.getByText('没有符合筛选条件的行情分组。')).toBeVisible();
  await expect(page.locator('.sp-market-bin')).toHaveCount(0);
  await expect(page.getByLabel('本组挂牌统计')).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(chip).toHaveValue('');
  await expect(group).toHaveValue(main.key);
  await chip.selectOption('M3');
  await page.locator('.sp-market-bin').first().click();
  await expect(page.getByRole('heading', { name: '比较样本 · 1 件' })).toBeVisible();

  data.cards.push(newCard(105, 104), newCard(106, 91), newCard(107, 92), newCard(108, 93), newCard(109, 94));
  main.member_ids.push(105);
  other.member_ids.push(106, 107, 108, 109);
  data.market.profiles[105] = profile('M3');
  data.market.scope_count = 9;
  data.market.groups = [other, main];

  await expect(page.getByText('已收录 9 件商品')).toBeVisible({ timeout: 12_000 });
  await expect(group).toHaveValue(main.key);
  await expect(chip).toHaveValue('M3');
  await expect(page.getByRole('heading', { name: '比较样本 · 2 件' })).toBeVisible();
  await expect(page.getByText('Simulated listing #105', { exact: true })).toBeVisible();
  await expect(page.getByText('Simulated listing #109', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '显示本层全部样本' }).click();
  await expect(page.getByRole('heading', { name: '比较样本 · 4 件' })).toBeVisible();
  await chip.selectOption('M2');
  await expect(group).toHaveValue(other.key);
  await expect(page.getByRole('heading', { name: '比较样本 · 5 件' })).toBeVisible();
});

test('evidence drawer shares saved baseline without rewriting research',async({page})=>{
  await syntheticMarket(page);const writes:string[]=[];page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
  await page.goto('/projects/10?view=products&q=sample%201');await page.locator('button.sp-product-cell').first().click();
  const drawer=page.getByRole('dialog',{name:'商品详情',exact:true});
  await expect(drawer.getByRole('region',{name:'挂牌价格参考'})).toContainText('挂牌参考样本不足');
  await expect(drawer.locator('.sp-listing-range-track')).toHaveCount(0);
  await drawer.getByRole('button',{name:'查看行情参考',exact:true}).click();
  await expect(page.getByRole('heading',{name:/市场行情参考/})).toBeVisible();expect(writes).toEqual([]);
});
