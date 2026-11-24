import {useState} from 'react';
import {render,screen,within,cleanup,fireEvent,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter,useLocation} from 'react-router-dom';
import {afterEach,describe,it,expect,vi} from 'vitest';
import type {ProjectOverview} from '../../api/projectClient';
import {projectApi} from '../../api/projectClient';
import {shoppingFixture} from '../../test/shoppingFixture';
import {GoalContinuityProvider} from './GoalContinuity';
import {Shortlist} from './Shortlist';
import {Products} from './Products';
const open=vi.hoisted(()=>vi.fn());
vi.mock('./ProjectAgent',()=>({useProjectAgent:()=>({open})}));
vi.mock('../inspector/VisualSummary',()=>({VisualSummary:()=> <span>暂无有效图片观察</span>}));
afterEach(()=>{cleanup();vi.restoreAllMocks();open.mockClear()});
function setup(kind:'products'|'shortlist',d=shoppingFixture(),query=''){
 const select=vi.fn(),openImageEvidence=vi.fn(),action=vi.fn(async(fn:()=>Promise<unknown>)=>{await fn()});
 function Page(){const [selected,setSelected]=useState<number[]>([]),location=useLocation();return <><output data-testid="location">{location.search}</output>{kind==='products'?<Products data={d} selected={selected} setSelected={setSelected} select={select} action={action} busy={false}/>:<Shortlist data={d} select={select} openImageEvidence={openImageEvidence} action={action}/>}</>}
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/projects/3?view='+kind+query]}><GoalContinuityProvider data={d}><Page/></GoalContinuityProvider></MemoryRouter></QueryClientProvider>);
 return {select,openImageEvidence,action};
}
describe('candidate decision workbench',()=>{
 it('shows a compact report source only in the report tab and opens the saved report',()=>{
   const d=shoppingFixture();
   setup('shortlist',d);
   expect(screen.getAllByRole('article')).toHaveLength(3);
   expect(within(screen.getAllByRole('article')[1]).getByText(/我的收藏/)).toBeVisible();
   expect(screen.queryByText(/来自报告 #/)).toBeNull();
   const tabs=within(screen.getByRole('group',{name:'候选来源筛选'}));
   fireEvent.click(tabs.getByRole('button',{name:/报告候选/}));
   expect(screen.getByText(new RegExp(`来自报告 #${d.report!.id}`))).toBeVisible();
   fireEvent.click(screen.getByRole('button',{name:'查看报告 →'}));
   expect(within(screen.getByRole('dialog',{name:'完整研究报告'})).getByRole('heading',{name:`研究报告 #${d.report!.id}`})).toBeVisible();
   fireEvent.keyDown(document,{key:'Escape'});
   fireEvent.click(tabs.getByRole('button',{name:/我的收藏/}));
   expect(screen.queryByText(/来自报告 #/)).toBeNull();
 });
 it('shows explicit risk, missing evidence and seller basis',()=>{setup('shortlist');const cards=screen.getAllByRole('article');expect(within(cards[0].querySelector('.ux2-card-unknowns')!).getByText('没有维修记录。')).toBeVisible();expect(screen.getAllByText('两处成色描述不一致。')[0]).toBeVisible();expect(screen.getAllByText('卖家描述 · 未独立核实')[0]).toBeVisible()});
 it('does not compare implicitly or submit when selecting',()=>{const {action}=setup('shortlist');expect(screen.queryByLabelText('候选结构化比较')).toBeNull();expect(screen.queryByLabelText('已选比较商品')).toBeNull();fireEvent.click(screen.getByRole('checkbox',{name:'对比 NS2 Pro 手柄 1'}));fireEvent.click(screen.getByRole('checkbox',{name:'对比 NS2 Pro 手柄 2'}));expect(open).not.toHaveBeenCalled();expect(action).not.toHaveBeenCalled();expect(screen.getByRole('table')).toHaveTextContent('卖家自述成色');fireEvent.click(screen.getByRole('button',{name:'向 Agent 提问'}));expect(open).toHaveBeenCalledWith(expect.objectContaining({role:'decision',ids:[1,2]}));expect(action).not.toHaveBeenCalled()});
 it('retains selections across source filters and explicit URL refresh',()=>{setup('shortlist',shoppingFixture(),'&compare=1,2');expect(screen.getByRole('table')).toBeVisible();fireEvent.click(within(screen.getByRole('group',{name:'候选来源筛选'})).getByRole('button',{name:/我的收藏/}));expect(screen.getByTestId('location')).toHaveTextContent('compare=1%2C2');expect(screen.getByRole('table')).toHaveTextContent('NS2 Pro 手柄 1');});
 it('does not permit more than four selections or truncate an oversized URL into an AI call',()=>{const d=shoppingFixture();d.favorites=[2,3,4,5];setup('shortlist',d,'&compare=1,2,3,4,5');expect(screen.getByRole('alert')).toHaveTextContent('最多并排比较 4 件');expect(screen.getByRole('button',{name:'向 Agent 提问'})).toBeDisabled();expect(screen.queryByRole('table')).toBeNull();expect(open).not.toHaveBeenCalled()});
 it('labels old nominations and does not label old criteria current',()=>{const d=shoppingFixture();d.goal_context!.current_revision=2;d.goal_context!.report_current=false;setup('shortlist',d);expect(screen.getByText(/推荐来自历史报告/)).toHaveAttribute('role','status');expect(screen.queryByText('当前目标下的逐项判断')).toBeNull();expect(screen.getAllByText('报告当时的判断 · 适用性需核对')).toHaveLength(2)});
 it('opens the same correct detail and a scoped question draft',()=>{const {select,action}=setup('shortlist');const card=screen.getAllByRole('article')[0];fireEvent.click(within(card).getByRole('button',{name:/查看商品与证据/}));expect(select).toHaveBeenCalledWith(1);fireEvent.click(within(card).getByRole('button',{name:'准备追问'}));expect(open).toHaveBeenCalledWith(expect.objectContaining({ids:[1],role:'products'}));expect(action).not.toHaveBeenCalled()});
 it('opens image evidence separately from the default details',()=>{
   const {select,openImageEvidence,action}=setup('shortlist');
   const candidate=within(screen.getAllByRole('article')[0]);
   fireEvent.click(candidate.getByText('完整判断与来源'));
   fireEvent.click(candidate.getByRole('button',{name:'查看逐图证据'}));
   expect(openImageEvidence).toHaveBeenCalledWith(1);
   expect(select).not.toHaveBeenCalled();
   expect(action).not.toHaveBeenCalled();
 });
 it('uses only the existing favorite API on explicit action',async()=>{const favorite=vi.spyOn(projectApi,'favorite').mockResolvedValue({});setup('shortlist');expect(favorite).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'收藏商品 #1'}));await waitFor(()=>expect(favorite).toHaveBeenCalledWith(3,1,true));expect(open).not.toHaveBeenCalled()});
 it('preserves unavailable report IDs as an explicit count',()=>{const d=shoppingFixture();d.report!.candidate_ids_json='[1,2,999]';setup('shortlist',d);expect(screen.getByText('报告中有 1 件商品资料暂不可读取。')).toBeVisible()});
 it('distinguishes missing version information from a confirmed change',()=>{const d=shoppingFixture();delete d.report!.goal_revision;setup('shortlist',d);expect(screen.getByText('报告的目标或证据版本暂无法确认，适用性待确认。')).toBeVisible();expect(screen.queryByText(/目标或证据已变化/)).toBeNull()});
 it('distinguishes a finished report without candidates from a report that has not been generated',()=>{
   const d=shoppingFixture();
   d.report!.candidate_ids_json='[]';
   setup('shortlist',d,'&collection=report');
   expect(screen.getByRole('heading',{name:`报告 #${d.report!.id} 未列出候选`})).toBeVisible();
   expect(screen.getByRole('link',{name:'浏览全部商品 →'})).toBeVisible();
   expect(screen.getByRole('button',{name:'查看报告 →'})).toBeVisible();
   cleanup();
   d.report=null;
   setup('shortlist',d,'&collection=report');
   expect(screen.getByRole('heading',{name:'尚未生成研究报告'})).toBeVisible();
   expect(screen.queryByRole('button',{name:'查看报告 →'})).toBeNull();
 });
 it('keeps an empty shortlist honest instead of promoting ordinary products',()=>{const d=shoppingFixture();d.report=null;d.favorites=[];setup('shortlist',d);expect(screen.getByRole('heading',{name:'先留下几件值得比较的商品'})).toBeVisible();expect(screen.queryAllByRole('article')).toHaveLength(0);expect(open).not.toHaveBeenCalled()});
});
describe('product browsing continuity',()=>{
 it('searches the saved listing ID without losing the active display',()=>{setup('products');fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'#2'}});expect(screen.getByText('NS2 Pro 手柄 2')).toBeVisible();expect(screen.queryByText('NS2 Pro 手柄 1')).toBeNull()});
 it('defaults to a readable compact table and keeps optional fields available',()=>{setup('products');expect(screen.getByRole('columnheader',{name:'商品信息'})).toBeVisible();expect(screen.queryByRole('columnheader',{name:'采集来源'})).toBeNull();fireEvent.click(screen.getByText('字段显隐'));fireEvent.click(screen.getByRole('checkbox',{name:'采集来源'}));expect(screen.getByRole('columnheader',{name:'采集来源'})).toBeVisible()});
 it('opens a card using the listing ID and the current sorted list',()=>{const {select}=setup('products');fireEvent.click(screen.getByRole('button',{name:'卡片'}));const cards=screen.getAllByRole('checkbox',{name:/选择 NS2 Pro/});expect(cards).toHaveLength(5);fireEvent.click(screen.getAllByRole('button',{name:/查看 NS2 Pro 手柄 1 的图片与详情/})[0]);expect(select).toHaveBeenCalledWith(1,[5,4,3,2,1])});
 it('clears selections outside the filtered results and removes the bulk toolbar',()=>{setup('products');fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'}));fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'手柄 2'}});expect(screen.queryByText('已选择 1 件')).toBeNull();expect(screen.queryByRole('button',{name:'比较所选'})).toBeNull();fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:''}});expect(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'})).not.toBeChecked()});
 it('connects explicit product selection to comparison without modifying favorites',()=>{const {action}=setup('products');fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'}));fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 2'}));fireEvent.click(screen.getByRole('button',{name:'比较所选'}));expect(screen.getByTestId('location')).toHaveTextContent('view=shortlist');expect(screen.getByTestId('location')).toHaveTextContent('compare=1%2C2');expect(action).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled()});
 it('shows no-match state without pretending products do not exist',()=>{setup('products');fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'不会匹配的文字'}});expect(screen.getByRole('heading',{name:'没有匹配的商品'})).toBeVisible();fireEvent.click(screen.getAllByRole('button',{name:'清除筛选'})[0]);expect(screen.getByRole('table')).toBeVisible()});
 it('uses the table header for page selection and keeps the card-view action',()=>{
   setup('products');
   const selectPage=screen.getByRole('checkbox',{name:'全选当前页'});
   expect(screen.queryByRole('button',{name:'选择当前页'})).toBeNull();
   fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'}));
   expect(selectPage).toBePartiallyChecked();
   fireEvent.click(selectPage);
   expect(selectPage).toBeChecked();
   fireEvent.click(selectPage);
   expect(selectPage).not.toBeChecked();
   fireEvent.click(screen.getByRole('button',{name:'卡片'}));
   fireEvent.click(screen.getByRole('button',{name:'选择当前页'}));
   screen.getAllByRole('checkbox',{name:/选择 NS2 Pro/}).forEach(input=>expect(input).toBeChecked());
 });
});

describe('IME composition and filtered selection safety',()=>{
 it('does not filter intermediate Chinese composition and commits the final value once',()=>{setup('products');const input=screen.getByRole('textbox',{name:'搜索商品'});fireEvent.compositionStart(input);fireEvent.change(input,{target:{value:'shou'}});expect(screen.getByRole('table')).toBeVisible();expect(screen.getByTestId('location')).not.toHaveTextContent('q=');fireEvent.change(input,{target:{value:'手柄 2'}});fireEvent.compositionEnd(input,{data:'手柄 2'});fireEvent.change(input,{target:{value:'手柄 2'}});expect(input).toHaveValue('手柄 2');expect(screen.getByText('NS2 Pro 手柄 2')).toBeVisible();expect(screen.queryByText('NS2 Pro 手柄 1')).toBeNull();expect(new URLSearchParams(screen.getByTestId('location').textContent!).get('q')).toBe('手柄 2')});
 it('zero results immediately removes selected product actions',()=>{setup('products');fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'}));fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 2'}));fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'完全不匹配'}});expect(screen.getByRole('heading',{name:'没有匹配的商品'})).toBeVisible();expect(screen.queryByText('已选择 2 件')).toBeNull();expect(screen.queryByRole('button',{name:'比较所选'})).toBeNull();expect(open).not.toHaveBeenCalled()});
 it('preserves selected products that still match a filter',()=>{setup('products');fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 1'}));fireEvent.click(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 2'}));fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'手柄 2'}});expect(screen.getByText('已选择 1 件')).toBeVisible();expect(screen.getByRole('checkbox',{name:'选择 NS2 Pro 手柄 2'})).toBeChecked()});
});

describe('product pagination position',()=>{
 it('states the total pages for a single page',()=>{setup('products');expect(screen.getByRole('navigation',{name:'商品分页'})).toHaveTextContent('共 5 件 · 每页 40 件 · 第 1 / 1 页');expect(screen.getByRole('button',{name:'下一页'})).toBeDisabled()});
 it('shows zero pages for no results and disables both directions',()=>{setup('products');fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'完全不匹配'}});expect(screen.getByRole('navigation',{name:'商品分页'})).toHaveTextContent('共 0 件 · 每页 40 件 · 第 0 / 0 页');expect(screen.getByRole('button',{name:'上一页'})).toBeDisabled();expect(screen.getByRole('button',{name:'下一页'})).toBeDisabled()});
 it('jumps directly to the last page and still supports adjacent pages',()=>{
   const d=shoppingFixture(),base=d.cards[0];
   d.cards=Array.from({length:341},(_,i)=>({...base,listing_id:i+1,title:`分页商品 ${i+1}`}));
   d.total=d.cards.length;
   setup('products',d,'&sort=new');
   const pages=within(screen.getByRole('navigation',{name:'商品分页'}));
   expect(pages.getByRole('button',{name:'第 1 页'})).toHaveAttribute('aria-current','page');
   expect(pages.queryByRole('button',{name:'第 5 页'})).not.toBeInTheDocument();
   fireEvent.click(pages.getByRole('button',{name:'第 9 页'}));
   expect(pages.getByRole('button',{name:'第 9 页'})).toHaveAttribute('aria-current','page');
   expect(pages.getByRole('button',{name:'下一页'})).toBeDisabled();
   expect(screen.getByTestId('location')).toHaveTextContent('sort=new&page=8');
   fireEvent.click(pages.getByRole('button',{name:'上一页'}));
   expect(pages.getByRole('button',{name:'第 8 页'})).toHaveAttribute('aria-current','page');
   fireEvent.change(screen.getByRole('textbox',{name:'搜索商品'}),{target:{value:'#341'}});
   expect(pages.getByText(/第 1 \/ 1 页/)).toBeVisible();
   expect(pages.queryByText('…')).not.toBeInTheDocument();
 });
});

describe('field picker dismissal',()=>{
 function picker(){return screen.getByText('字段显隐').closest('details')!}
 it('closes on outside pointer without swallowing the outside action',()=>{setup('products');fireEvent.click(screen.getByText('字段显隐'));expect(picker()).toHaveAttribute('open');const cards=screen.getByRole('button',{name:'卡片'});fireEvent.pointerDown(cards);expect(picker()).not.toHaveAttribute('open');fireEvent.click(cards);expect(cards).toHaveAttribute('aria-pressed','true')});
 it('keeps the menu open for continuous field changes',()=>{setup('products');fireEvent.click(screen.getByText('字段显隐'));const source=screen.getByRole('checkbox',{name:'采集来源'});fireEvent.pointerDown(source);fireEvent.click(source);expect(picker()).toHaveAttribute('open');expect(source).toBeChecked();expect(screen.getByRole('columnheader',{name:'采集来源'})).toBeVisible()});
 it('Escape closes the picker and returns internal focus to its trigger',()=>{setup('products');const trigger=screen.getByText('字段显隐');fireEvent.click(trigger);screen.getByRole('checkbox',{name:'采集来源'}).focus();fireEvent.keyDown(document.activeElement!,{key:'Escape'});expect(picker()).not.toHaveAttribute('open');expect(trigger).toHaveFocus()});
 it('the trigger retains its native open/close behavior',()=>{setup('products');const trigger=screen.getByText('字段显隐');fireEvent.click(trigger);expect(picker()).toHaveAttribute('open');fireEvent.pointerDown(trigger);fireEvent.click(trigger);expect(picker()).not.toHaveAttribute('open')});
});
