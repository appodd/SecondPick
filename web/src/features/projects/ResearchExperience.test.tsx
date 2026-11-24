import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {shoppingFixture} from '../../test/shoppingFixture';
import {projectApi, type ProjectOverview, type Study} from '../../api/projectClient';
import {Research} from './Research';
import {GoalContinuityProvider} from './GoalContinuity';
const open=vi.hoisted(()=>vi.fn());
vi.mock('./ProjectAgent',()=>({useProjectAgent:()=>({open})}));
vi.mock('./Investigations',()=>({
  Investigations:()=>null,
  useInvestigationList:()=>({data:undefined,isError:false}),
  useInvestigationSuggestions:()=>({data:undefined,isError:false}),
}));
vi.mock('./ReportHistory',()=>({ReportHistory:()=>null}));
vi.mock('../inspector/VisualEvidence',()=>({VisualEvidence:()=>null}));
const originalScroll = HTMLElement.prototype.scrollIntoView;
beforeEach(()=>{HTMLElement.prototype.scrollIntoView=vi.fn()});
afterEach(()=>{cleanup();open.mockClear();HTMLElement.prototype.scrollIntoView=originalScroll});
function mount(study: Partial<Study> = {}, policy: Partial<ProjectOverview["policy"]> = {}) {
  const d = shoppingFixture();
  Object.assign(d.studies[0], {origin: 'confirmed_snapshot'}, study);
  Object.assign(d.policy, policy);
  const action = vi.fn();
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><GoalContinuityProvider data={d}><Research data={d} action={action} busy={false}/></GoalContinuityProvider></MemoryRouter></QueryClientProvider>);
  return {d, action};
}

it('offers a quick retry for the current blocking study and links to its driver settings', async () => {
  const retry = vi.spyOn(projectApi, 'retry').mockResolvedValue({id: 1});
  try {
    const {action} = mount({state: 'failed', error: 'Codex request failed (unsupported_configuration).'},
      {paused: 0, auto_research: 1});
    const tools = within(screen.getByRole('group', {name: '研究操作'}));
    expect(screen.getByText('研究 #1 未完成，自动研究暂时受阻。')).toBeVisible();
    expect(screen.getByRole('link', {name: '检查 AI 研究驱动'})).toHaveAttribute('href', expect.stringContaining('/settings?section=codex'));
    fireEvent.click(tools.getByRole('button', {name: '重试研究'}));
    expect(action).toHaveBeenCalledTimes(1);
    await action.mock.calls[0][0]();
    expect(retry).toHaveBeenCalledWith(3, 1, 1);
  } finally {
    retry.mockRestore();
  }
});

it.each([
  ['paused', {state: 'failed'}, {paused: 1, auto_research: 1}],
  ['old goal', {state: 'failed', goal_revision: 0}, {paused: 0, auto_research: 1}],
  ['limited follow-up', {state: 'failed', kind: 'followup'}, {paused: 0, auto_research: 1}],
] as const)('does not offer a top-level retry for %s', (_label, study, policy) => {
  mount(study, policy);
  expect(screen.queryByRole('button', {name: '重试研究'})).not.toBeInTheDocument();
});

it('shows the saved research question above the run type and keeps the full long question in the details', () => {
  const question = '核对配件是否齐全。'.repeat(20);
  mount({kind: 'selected', instruction: `${question}\n交易地区：系统附加条件\n商品条件判断统一口径：内部规则`});
  const record = within(screen.getByRole('article'));
  expect(record.getByRole('heading')).toHaveTextContent(`${question.slice(0, 96)}…`);
  expect(record.getByText(/研究 #1 · 定向调查 · 用户发起/)).toBeVisible();
  expect(record.queryByText(/系统附加条件|内部规则/)).not.toBeInTheDocument();
  fireEvent.click(record.getByText('任务详情与证据'));
  fireEvent.click(record.getByText('研究重点'));
  expect(record.getByText(question)).toBeVisible();
});

it('uses the task type when the only saved instruction is the default prompt', () => {
  mount({kind: 'selected', instruction: '请基于本次固定输入和已有证据研究选购目标。按配置分组比较观测挂牌价。'});
  expect(screen.getByRole('heading', {name: '研究 #1 · 定向调查'})).toBeVisible();
  expect(screen.queryByText(/请基于本次固定输入/)).not.toBeInTheDocument();
});
it('continues a result through the shared Agent with an actual study binding', () => {
  const {action} = mount();
  const record = screen.getByRole('article');
  expect(within(record).getByText('建议先核实配件，再决定购买。')).toBeVisible();
  fireEvent.click(within(record).getByText('任务详情与证据'));
  fireEvent.click(within(record).getByRole('button', {name: '追问这次研究'}));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({studyId: 1, ids: [1,2], role: 'interpret'}));
  expect(action).not.toHaveBeenCalled();
});

it('prepares a bounded Agent draft without executing a task', () => {
  const {action} = mount();
  fireEvent.click(screen.getByText('手动研究', {selector: 'summary'}));
  fireEvent.click(screen.getByRole('button', {name: '指定商品或问题'}));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ids: [3,4,5], question: expect.stringContaining('深入调查')}));
  expect(action).not.toHaveBeenCalled();
});

it('keeps evidence and scheduling controls secondary while the pause status stays visible', () => {
  mount();
  expect(screen.getByText('已逐项分析 2 件')).toBeVisible();
  expect(screen.queryByLabelText('待处理取证')).not.toBeInTheDocument();
  expect(screen.queryByText('商品证据变化')).not.toBeInTheDocument();
  const detail = screen.getByText('任务详情与证据').closest('details')!;
  expect(detail).not.toHaveAttribute('open');
  for (const paragraph of within(detail).getAllByText(/固定快照/)) expect(paragraph).not.toBeVisible();
  expect(screen.getByRole('region', {name: '当前执行状态'})).toHaveTextContent('研究调度已暂停');
  fireEvent.click(screen.getByText('手动研究', {selector: 'summary'}));
  expect(screen.getByRole('button', {name: '研究下一个有限批次'})).toBeDisabled();
  const settings = screen.getByRole('button', {name: '研究设置'});
  fireEvent.click(settings);
  expect(within(screen.getByRole('dialog')).getByRole('button', {name: '恢复研究调度'})).toBeVisible();
});
