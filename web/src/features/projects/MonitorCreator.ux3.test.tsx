import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MonitorCreator} from './MonitorCreator';
import {projectApi,type WindowDraft} from '../../api/projectClient';
afterEach(()=>{cleanup();vi.restoreAllMocks()});
it('prefills a suggested scope but still requires preview and explicit confirmation',()=>{const create=vi.spyOn(projectApi,'createMonitor');render(<MonitorCreator id={1} goal="MacBook Pro M1 或 M2" initialKeyword="MacBook Pro M2" close={()=>{}} saved={async()=>{}}/>);expect(screen.getByLabelText('搜索关键词')).toHaveValue('MacBook Pro M2');expect(screen.queryByRole('button',{name:'明确确认并启动监控'})).toBeNull();expect(create).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'预览计划'}));expect(screen.getByRole('button',{name:'明确确认并启动监控'})).toBeEnabled();expect(create).not.toHaveBeenCalled()});
function open(){render(<MonitorCreator id={1} goal="选购手柄" close={()=>{}} saved={async()=>{}}/>);fireEvent.change(screen.getByLabelText('监控名称'),{target:{value:'单次'}});fireEvent.change(screen.getByLabelText('搜索关键词'),{target:{value:'手柄'}});}
it('opening and editing never generates a draft or starts collection',()=>{const draft=vi.spyOn(projectApi,'monitorDraft');const create=vi.spyOn(projectApi,'createMonitor');open();expect(draft).not.toHaveBeenCalled();expect(create).not.toHaveBeenCalled()});
it('invalid page limit cannot reach execution confirmation',()=>{open();fireEvent.change(screen.getByLabelText('每轮搜索页数上限'),{target:{value:'0'}});fireEvent.click(screen.getByRole('button',{name:'预览计划'}));expect(screen.getByRole('alert')).toHaveTextContent('搜索页数1–50');expect(screen.queryByRole('button',{name:'明确确认并启动监控'})).toBeNull()});
it('preview exposes the real external scope and a double click submits only once',async()=>{const create=vi.spyOn(projectApi,'createMonitor').mockImplementation(()=>new Promise(()=>{}));open();fireEvent.click(screen.getByRole('button',{name:'预览计划'}));expect(screen.getByText(/每轮最多 3 页搜索、50 件详情/)).toHaveTextContent('不访问卖家主页');const button=screen.getByRole('button',{name:'明确确认并启动监控'});fireEvent.click(button);fireEvent.click(button);await waitFor(()=>expect(create).toHaveBeenCalledTimes(1))});
it('a real API rejection keeps manual configuration and never starts collection',async()=>{vi.spyOn(projectApi,'monitorDraft').mockRejectedValue(new Error('权限不足'));const create=vi.spyOn(projectApi,'createMonitor');open();fireEvent.click(screen.getByRole('button',{name:'AI 生成可编辑草案'}));await screen.findByText(/权限不足/);expect(screen.getByLabelText('搜索关键词')).toHaveValue('手柄');expect(create).not.toHaveBeenCalled()});

it('inherits the complete goal but keeps edits local to each monitor draft',()=>{
 const goal='想买原装 NS2 Pro 手柄，预算 400 元以内。\n不能有摇杆漂移，需提供功能测试。';
 const view=render(<MonitorCreator id={1} goal={goal} goalFromProject close={()=>{}} saved={async()=>{}}/>);
 const input=screen.getByRole('textbox',{name:'自然语言监控要求'});
 expect(input).toHaveValue(goal);
 expect(input).toHaveAccessibleDescription(expect.stringContaining('已根据选购项目目标自动填充'));
 fireEvent.change(input,{target:{value:'本次只搜索全新未拆封手柄'}});
 view.rerender(<MonitorCreator id={1} goal="后台刷新的项目目标" goalFromProject close={()=>{}} saved={async()=>{}}/>);
 expect(input).toHaveValue('本次只搜索全新未拆封手柄');
 view.unmount();
 render(<MonitorCreator id={1} goal={goal} goalFromProject close={()=>{}} saved={async()=>{}}/>);
 expect(screen.getByRole('textbox',{name:'自然语言监控要求'})).toHaveValue(goal);
});

it('honors another entry requirement and sends the current edited text to AI',async()=>{
 const draft=vi.spyOn(projectApi,'monitorDraft').mockRejectedValue(new Error('离线测试'));
 const create=vi.spyOn(projectApi,'createMonitor');
 render(<MonitorCreator id={1} goal="Agent 建议：补充搜索日版原装手柄" close={()=>{}} saved={async()=>{}}/>);
 const input=screen.getByRole('textbox',{name:'自然语言监控要求'});
 expect(input).toHaveValue('Agent 建议：补充搜索日版原装手柄');
 expect(input).toHaveAccessibleDescription(expect.stringContaining('已根据当前入口预填充'));
 fireEvent.change(input,{target:{value:'本次改搜国行全新手柄'}});
 fireEvent.click(screen.getByRole('button',{name:'AI 生成可编辑草案'}));
 await screen.findByText(/离线测试/);
 expect(draft).toHaveBeenCalledWith(1,'本次改搜国行全新手柄');
 expect(input).toHaveValue('本次改搜国行全新手柄');
 expect(create).not.toHaveBeenCalled();
});

const aiDraft: WindowDraft = { name: 'AI 监控名称', keyword: 'AI 搜索词', mode: 'once', duration_seconds: 1200, interval_seconds: 600, max_pages: 4, max_items: 20, collect_seller_profiles: false };
function pendingDraft() {
 let resolve!: (value: WindowDraft) => void;
 const request=vi.spyOn(projectApi,'monitorDraft').mockReturnValue(new Promise(done=>{resolve=done}));
 const create=vi.spyOn(projectApi,'createMonitor');
 render(<MonitorCreator id={1} goal="选购手柄" close={()=>{}} saved={async()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:'AI 生成可编辑草案'}));
 return {resolve,request,create};
}

it('keeps a seller-profile choice made while waiting and fills the other AI fields without another request',async()=>{
 const {resolve,request,create}=pendingDraft();
 fireEvent.click(screen.getByRole('checkbox',{name:'允许采集公开卖家主页与发布记录'}));
 await act(async()=>resolve(aiDraft));
 expect(screen.getByRole('checkbox',{name:'允许采集公开卖家主页与发布记录'})).toBeChecked();
 expect(screen.getByLabelText('监控名称')).toHaveValue(aiDraft.name);
 expect(screen.getByLabelText('搜索关键词')).toHaveValue(aiDraft.keyword);
 expect(screen.getByLabelText('每轮搜索页数上限')).toHaveValue(4);
 expect(screen.getByText(/保留你修改的卖家主页采集/)).toBeVisible();
 expect(request).toHaveBeenCalledTimes(1);
 expect(create).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'明确确认并启动监控'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'预览计划'}));
 expect(screen.getByText(/每轮最多 4 页搜索、20 件详情/)).toHaveTextContent('包含公开卖家主页');
 expect(screen.getByRole('button',{name:'明确确认并启动监控'})).toBeEnabled();
 expect(create).not.toHaveBeenCalled();
});

it('protects every edited field, including values changed back or cleared while waiting',async()=>{
 const {resolve}=pendingDraft();
 fireEvent.change(screen.getByLabelText('监控名称'),{target:{value:'临时名称'}});
 fireEvent.change(screen.getByLabelText('监控名称'),{target:{value:''}});
 fireEvent.change(screen.getByLabelText('搜索关键词'),{target:{value:'手写关键词'}});
 fireEvent.change(screen.getByRole('combobox',{name:'运行方式'}),{target:{value:'ongoing'}});
 fireEvent.change(screen.getByRole('combobox',{name:'运行方式'}),{target:{value:'timed'}});
 fireEvent.change(screen.getByLabelText('运行窗口（分钟）'),{target:{value:'45'}});
 fireEvent.change(screen.getByLabelText('检查间隔（分钟）'),{target:{value:'60'}});
 fireEvent.change(screen.getByLabelText('每轮搜索页数上限'),{target:{value:'2'}});
 fireEvent.change(screen.getByLabelText('每轮详情处理上限'),{target:{value:'12'}});
 const seller=screen.getByRole('checkbox',{name:'允许采集公开卖家主页与发布记录'});
 fireEvent.click(seller); fireEvent.click(seller);
 await act(async()=>resolve({...aiDraft,collect_seller_profiles:true}));
 expect(screen.getByLabelText('监控名称')).toHaveValue('');
 expect(screen.getByLabelText('搜索关键词')).toHaveValue('手写关键词');
 expect(screen.getByRole('combobox',{name:'运行方式'})).toHaveValue('timed');
 expect(screen.getByLabelText('运行窗口（分钟）')).toHaveValue(45);
 expect(screen.getByLabelText('检查间隔（分钟）')).toHaveValue(60);
 expect(screen.getByLabelText('每轮搜索页数上限')).toHaveValue(2);
 expect(screen.getByLabelText('每轮详情处理上限')).toHaveValue(12);
 expect(seller).not.toBeChecked();
});

it.each(['新的监控要求','选购手柄'])('rejects the whole stale result after editing the source requirement to %s',async(finalGoal)=>{
 const {resolve,request,create}=pendingDraft();
 const natural=screen.getByRole('textbox',{name:'自然语言监控要求'});
 fireEvent.change(natural,{target:{value:'新的监控要求'}});
 if(finalGoal==='选购手柄') fireEvent.change(natural,{target:{value:finalGoal}});
 fireEvent.change(screen.getByLabelText('搜索关键词'),{target:{value:'用户关键词'}});
 await act(async()=>resolve(aiDraft));
 expect(screen.getByText('监控要求已修改，请重新生成')).toBeVisible();
 expect(natural).toHaveValue(finalGoal);
 expect(screen.getByLabelText('监控名称')).toHaveValue('');
 expect(screen.getByLabelText('搜索关键词')).toHaveValue('用户关键词');
 expect(request).toHaveBeenCalledWith(1,'选购手柄');
 expect(create).not.toHaveBeenCalled();
});
