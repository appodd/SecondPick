import type { ProjectOverview, Report, Study } from "../../api/projectClient";
import { evidenceText } from "../inspector/evidencePresentation";

export function reportCandidateIds(report: Report | null): number[] | null {
  if (!report) return [];
  try {
    const ids: unknown = JSON.parse(report.candidate_ids_json);
    return Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id > 0) ? [...new Set(ids as number[])] : null;
  } catch { return null; }
}

function reportStudy(report: Report, studies: Study[]) {
  // Selected questions and seller studies must never replace the report's evidence.
  return studies.find(study => study.state === "completed" && ["initial", "incremental", "integration"].includes(study.kind)
    && (report.study_id !== undefined ? study.id === report.study_id : study.snapshot_at === report.snapshot_at && study.result?.content === report.content));
}

export function zeroCandidateOutcome(report: Report, studies: Study[]) {
  if (reportCandidateIds(report)?.length !== 0) return null;

  const research = reportStudy(report, studies)?.result?.research;
  const assessments = research?.assessments ?? [];
  const hardCriteria = new Map(research?.criteria.filter(criterion => criterion.priority === "hard")
    .map(criterion => [criterion.criterion_id, criterion.description]));
  const outcomes = { not_met: 0, insufficient_evidence: 0, conditional: 0, consider: 0 };
  type Blocker = { status: "NOT_MET" | "UNKNOWN" | "CONFLICT"; description: string; listings: Set<number> };
  const blockers = new Map<string, Blocker>();
  let followUp: { listingId: number; description: string; reason: string } | null = null;

  for (const assessment of assessments) {
    outcomes[assessment.conclusion]++;
    if (assessment.conclusion === "consider") continue;
    const hardChecks = assessment.judgments.filter(judgment => hardCriteria.has(judgment.criterion_id));
    const unmet = hardChecks.filter(judgment => judgment.status === "NOT_MET");
    const issues = unmet.length ? unmet : hardChecks.filter(judgment => judgment.status !== "MET");
    for (const { criterion_id, status } of issues) {
      const description = hardCriteria.get(criterion_id);
      if (status === "MET" || !description) continue;
      const key = JSON.stringify([criterion_id, status]);
      const blocker = blockers.get(key) ?? { status, description, listings: new Set<number>() };
      blocker.listings.add(assessment.listing_id);
      blockers.set(key, blocker);
    }
    if (!followUp && assessment.conclusion === "conditional" && !unmet.length && issues.length === 1) {
      const issue = issues[0];
      const description = hardCriteria.get(issue.criterion_id);
      const reason = evidenceText(issue.reason);
      if (description && reason) followUp = { listingId: assessment.listing_id, description, reason };
    }
  }

  return {
    assessed: assessments.length,
    outcomes,
    blockers: [...blockers.values()].sort((a, b) => b.listings.size - a.listings.size).slice(0, 2),
    followUp,
  };
}

/** A labeled, verbatim opening is useful when a report has no conclusion section.
 * Preserve its entire scope/qualifiers. Never promote a later product paragraph
 * or a truncated sentence into an overall recommendation. */
export function reportOpening(content: string): string | null {
  const opening = content.trim().split(/\n\s*\n/)[0]?.trim() ?? "";
  return opening && opening.length <= 500 && !/^[#>*\-]|^\d+[.、]|https?:\/\//.test(opening) ? opening : null;
}

/** Verbatim complete sentence from an explicit conclusion section, or a narrowly marked introduction.
 * No character truncation, inferred recommendation, or scanning later product-specific paragraphs. */
export function reportConclusion(content: string): string | null {
  const paragraphs = content.trim().split(/\n\s*\n/);
  const heading = /^(?:#{1,6}\s*)?(?:一句话结论|综合结论|综合判断|当前结论|选购结论)(?:\s*[：:]\s*(.*)|\s*)$/;
  for (let i = 0; i < paragraphs.length; i++) {
    const block = paragraphs[i].trim();
    const firstLine = block.split("\n")[0].trim().replace(/\*\*/g, "");
    const match = firstLine.match(heading);
    if (!match) continue;
    const text = match[1] || block.split("\n").slice(1).join(" ") || paragraphs[i + 1] || "";
    const sentence = text.trim().match(/^[^。！？\n]+[。！？]/)?.[0];
    if (sentence && sentence.length <= 160 && !/^[#>*\-]|https?:\/\//.test(sentence)) return sentence;
  }
  const intro = paragraphs[0] ?? "";
  if (/^[#>*\-]|^\d+[.、]/.test(intro)) return null;
  // An explicit opening recommendation may name several candidates. Keep the
  // complete sentence, with its qualifications; never synthesize a shorter one.
  const explicit = intro.match(/^(?:当前建议保持|当前选购建议|本轮选购建议)[：:]\s*[^。！？\n]+[。！？]/)?.[0];
  if (explicit && explicit.length <= 280 && !/https?:\/\/|如果|假设|例如|示例/.test(explicit)) return explicit;
  const sentences = intro.match(/[^。！？\n]+[。！？]/g) ?? [];
  return sentences.find(sentence => sentence.length <= 160
    && /^(?:现有证据|当前证据|综合来看|综合判断|总体来看|目前建议|当前建议|本轮建议|本次建议)/.test(sentence.trim())
    && /核实|建议|购买|下单|观望|证据不足|暂不|优先/.test(sentence)
    && !/[#＃]|如果|假设|例如|示例|[“”「」]/.test(sentence))?.trim() ?? null;
}

export function candidateEmphasis(summary?: string): "primary" | "backup" | "standard" {
  // Use explicit wording in the saved per-item judgment. Its position and
  // price alone do not establish priority, and a condition is not a ranking.
  const lead = evidenceText(summary)?.split(/[。！？\n]/u)[0] ?? "";
  if (/(?:可作|可作为|仅作|仅作为|列为)(?:后备|备选)|\bonly as a (?:backup|fallback)\b/i.test(lead)) return "backup";
  if (/的优先核对项|值得优先核对|建议优先核对|\b(?:prioriti[sz]e verifying|worth checking first)\b/i.test(lead)
    && !/不(?:再|宜|应|建议|值得)?优先|暂不优先|不值得|\b(?:not|no longer|never|don['’]t)\b/iu.test(lead)) return "primary";
  return "standard";
}

export function overviewReport(data: ProjectOverview) {
  const report = data.report;
  const ids = reportCandidateIds(report);
  const study = report ? reportStudy(report, data.studies) : undefined;
  const research = study?.result?.research;
  const candidates = (ids ?? []).map(id => {
    const assessment = research?.assessments.find(item => item.listing_id === id);
    const emphasis = candidateEmphasis(assessment?.summary);
    return { id, card: data.cards.find(card => card.listing_id === id), assessment,
      emphasis: emphasis === "primary" && !["consider", "conditional"].includes(assessment?.conclusion ?? "") ? "standard" : emphasis };
  });
  const relevant = ids === null ? [] : research?.assessments.filter(item => ids.length ? ids.includes(item.listing_id) : true) ?? [];
  const concerns = relevant.flatMap(item => item.judgments.filter(judgment => judgment.status !== "MET" && evidenceText(judgment.reason)).map(judgment => ({
    listingId: item.listing_id, ...judgment, criterion: research?.criteria.find(criterion => criterion.criterion_id === judgment.criterion_id),
  }))).sort((a, b) => (a.status === "UNKNOWN" ? (a.criterion?.priority === "hard" ? 1 : 2) : 0)
    - (b.status === "UNKNOWN" ? (b.criterion?.priority === "hard" ? 1 : 2) : 0));
  // Important exceptions first; at the same priority, show different requirements before repeats.
  const priority = concerns.filter(item => item.status !== "UNKNOWN");
  function varied(items: typeof concerns) {
    const seen = new Set<string>();
    const first: typeof concerns = [], remaining: typeof concerns = [];
    for (const item of items) {
      (seen.has(item.criterion_id) ? remaining : first).push(item);
      seen.add(item.criterion_id);
    }
    return [...first, ...remaining];
  }
  const unknown = [
    ...varied(concerns.filter(item => item.status === "UNKNOWN" && item.criterion?.priority === "hard")),
    ...varied(concerns.filter(item => item.status === "UNKNOWN" && item.criterion?.priority !== "hard")),
  ];
  return { ids, study, candidates, concerns: [...priority, ...unknown].slice(0, 3), conclusion: report ? reportConclusion(report.content) : null };
}
