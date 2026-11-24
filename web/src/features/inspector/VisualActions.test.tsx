import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {VisualActions} from './VisualActions';
import {ObservationReview} from './ObservationReview';
import type {VisualView} from './VisualEvidence';
const hash='a'.repeat(64),base='/api/projects/1/listings/2';
const view=(enabled=true):VisualView=>({task_id:1,listing_id:2,goal_revision:1,state:'image_available_uninspected',approval_allowed:true,approval_blocked_reason:'',execution_enabled:enabled,
 images:[{media_id:3,sha256:hash,width:24,height:16,source_url:'https://img.alicdn.com/mock.png'}],observations:[],rejected_observations:0,unavailable_images:0,failures:[],accepted_observation_ids:[],dependency_signature:hash});
function mock(fail=false){const calls:{url:string;body:any}[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
 calls.push({url,body:JSON.parse(String(init?.body))});
 const r=url.endsWith('/preview')?{approval_id:'preview-only-ticket',scope_sha256:hash,expires_at:9999999999,scope:{listing_id:2,goal_revision:1,provider:'deepseek',model:'deepseek-flash',purpose:'visible',images:view().images,text_input:{seller_claim:'untrusted'},instructions:'pixels only',request_sha256:hash,cost_estimate:{usd:.01,notice:'not a hard cap',price_snapshot:'2026-10-25'},timeout_seconds:300,max_output_tokens:3000}}:url.endsWith('/confirm')?{execution_ticket:'execution-once'}:{state:'completed'};
 return new Response(JSON.stringify(fail&&url.endsWith('/execute')?{error:{code:'mock_timeout',message:'stopped, no retries'}}:r),{status:fail&&url.endsWith('/execute')?400:200});
}));return calls;}
async function confirm(){fireEvent.click(screen.getByRole('checkbox',{name:/图片 #3/}));fireEvent.click(screen.getByRole('button',{name:'审查图片分析范围'}));await screen.findByText('冻结输入与执行范围');fireEvent.click(screen.getByRole('button',{name:'确认范围，暂不执行'}));await screen.findByText(/范围已确认/);}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('selection alone never submits and unselected input cannot preview',()=>{const calls=mock();render(<VisualActions data={view()} base={base} refresh={()=>{}}/>);expect(screen.getByRole('button',{name:'审查图片分析范围'})).toBeDisabled();fireEvent.click(screen.getByRole('checkbox',{name:/图片 #3/}));expect(calls).toHaveLength(0);});
it('uses a suggested question and only the locally previewable photo the user selects', async () => {
  const calls = mock(), data = view();
  data.images.push({ ...data.images[0], media_id: 4 });
  data.visual_decision = { action: 'needs_analysis', state: 'blocked', reasons: [], gates: [],
    reusable_observation_ids: [], execution_enabled: false,
    suggested_checks: [{ criterion_id: 'memory', description: 'iMac 内存至少 16 GB', priority: 'hard', status: 'UNKNOWN' }] };
  render(<VisualActions data={data} base={base} refresh={()=>{}} />);
  fireEvent.click(screen.getByRole('button', { name: 'iMac 内存至少 16 GB' }));
  expect(screen.getByRole('link', { name: '查看已保存的图片 #4' })).toHaveAttribute('href', base + '/visual-images/4?sha256=' + hash);
  expect(screen.getByRole('button', { name: '审查图片分析范围' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /图片 #4/ }));
  expect(screen.getByRole('checkbox', { name: /图片 #3/ })).not.toBeChecked();
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '审查图片分析范围' }));
  await screen.findByText('冻结输入与执行范围');
  expect(calls).toEqual([{
    url: base + '/visual-approval/preview',
    body: { media_ids: [4], purpose: '核对照片中可见的这项条件：iMac 内存至少 16 GB' },
  }]);
});
it('confirmation is not execution and the server gate stays authoritative',async()=>{const calls=mock();render(<VisualActions data={view(false)} base={base} refresh={()=>{}}/>);await confirm();fireEvent.click(screen.getByLabelText(/我授权发送本次文字与图片/));expect(screen.getByRole('button',{name:'执行一次视觉分析'})).toBeDisabled();expect(calls.map(x=>x.url)).toEqual([base+'/visual-approval/preview',base+'/visual-approval/confirm']);});
it('explicit double click only submits once and never starts followup',async()=>{const calls=mock(),refresh=vi.fn();render(<VisualActions data={view()} base={base} refresh={refresh}/>);await confirm();fireEvent.click(screen.getByLabelText(/我授权发送本次文字与图片/));const b=screen.getByRole('button',{name:'执行一次视觉分析'});fireEvent.click(b);fireEvent.click(b);await screen.findByText(/视觉分析完成/);expect(calls.filter(x=>x.url.endsWith('/execute'))).toHaveLength(1);expect(calls.some(x=>x.url.endsWith('/research'))).toBe(false);expect(refresh).toHaveBeenCalledOnce();expect(localStorage.length).toBe(0);});
it('execution failure consumes UI ticket without retry',async()=>{const calls=mock(true);render(<VisualActions data={view()} base={base} refresh={()=>{}}/>);await confirm();fireEvent.click(screen.getByLabelText(/我授权发送本次文字与图片/));fireEvent.click(screen.getByRole('button',{name:'执行一次视觉分析'}));await screen.findByText('stopped, no retries');expect(calls.filter(x=>x.url.endsWith('/execute'))).toHaveLength(1);expect(screen.queryByRole('button',{name:'执行一次视觉分析'})).not.toBeInTheDocument();});
it('approved observations are not automatically used for text research',async()=>{const calls=mock();const d=view();d.accepted_observation_ids=['visual:2:1:1:abc'];render(<VisualActions data={d} base={base} refresh={()=>{}}/>);expect(calls).toHaveLength(0);expect(screen.getByRole('button',{name:'使用认可证据研究此商品'})).toBeDisabled();fireEvent.click(screen.getByLabelText('明确使用这些辅助证据发起后续研究'));fireEvent.click(screen.getByRole('button',{name:'使用认可证据研究此商品'}));await waitFor(()=>expect(calls).toHaveLength(1));expect(calls[0].body.dependency_signature).toBe(hash);});
it('correction sends an annotation and does not overwrite original displayed wording',async()=>{const calls=mock();const o={id:'visual:2:1:1:abc',listing_id:2,study_id:1,run_id:'1',media_id:3,sha256:hash,visible_content:'original visible',original_visible_content:'original visible',limited_inference:'',uncertainty:'unknown',status:'visible',provider:'deepseek',model:'deepseek-flash',review_state:'pending_review',independently_verified:false as const,mode:'mock',references:[],review_revision:0};render(<ObservationReview o={o} base={base} refresh={()=>{}}/>);fireEvent.click(screen.getByRole('button',{name:'修正表述'}));fireEvent.change(screen.getByLabelText('审阅理由'),{target:{value:'wrong backlight claim'}});fireEvent.change(screen.getByLabelText('可见内容'),{target:{value:'keyboard visible, backlight unknown'}});fireEvent.click(screen.getByRole('button',{name:'保存修正并认可'}));await waitFor(()=>expect(calls).toHaveLength(1));expect(calls[0].body.action).toBe('correct');expect(calls[0].body.expected_revision).toBe(0);expect(calls[0].body.visible_content).toBe('keyboard visible, backlight unknown');expect(screen.getByText('original visible')).toBeInTheDocument();});
