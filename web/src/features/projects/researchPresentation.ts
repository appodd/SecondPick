import type {Study} from '../../api/projectClient';
export function researchOrigin(study:Study){return study.origin?.startsWith('automatic_')?'Agent 自主研究':study.origin==='confirmed_snapshot'?'用户发起':'来源未记录'}
export function researchPurpose(study: Study) {
  const instruction = study.instruction?.trim();
  if (!instruction) return "";
  const questionStart = /(?:^|\r?\n)用户本次问题：/.exec(instruction);
  const question = questionStart
    ? instruction.slice(questionStart.index + questionStart[0].length)
    : study.kind === "selected" && study.origin === "confirmed_snapshot" ? instruction : "";
  const purpose = question.split(/\r?\n(?:所追问的报告：|交易地区：|商品条件判断统一口径)/, 1)[0].trim();
  if (purpose.startsWith("请基于本次固定输入和已有证据研究选购目标。")) return "";
  return purpose.slice(0, 1600);
}
export function researchConclusion(content: string) {
  const prose = content.replace(/^ {0,3}#{1,6}\s+[^\r\n]*$/gm, "");
  const first = prose.split(/\n\s*\n/).find(paragraph => paragraph.trim())?.trim() ?? "";
  return first.length > 600 ? `${first.slice(0, 600)}…` : first;
}
