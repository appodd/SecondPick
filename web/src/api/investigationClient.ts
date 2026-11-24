import { request } from "./client";
export interface InvestigationDetailScope { listing_id: number; goal_revision: number; evidence_key: string }
export interface Investigation extends InvestigationDetailScope {
  id: number; kind: "detail" | "manual" | "seller_public";
  state: string; outdated: boolean; job_id: number | null; job_state: string | null; stage: string | null; error_code: string | null;
  plan: { title: string; objective: string; reason: string; evidence_gaps: string[]; expected_information: string[];
    capability: string; manual_questions: string[]; seller_public_questions: string[]; source_study_ids: number[];
    automatic_detail?: { study_id: number } };
  outcome: { new_evidence?: boolean; detail_snapshot_ids?: number[]; updated_fields?: string[]; missing_fields?: string[];
    manually_reassessed?: boolean; reassessed?: boolean };
}
export interface AutomaticDetailPolicy { active: boolean; enabled: boolean; revision: number; goal_revision: number | null; daily_limit: number }
export interface Investigations { items: Investigation[]; skipped: { listing_id: number; reason: string }[]; automatic_research_held: boolean;
  max_listings: number; automatic_detail?: AutomaticDetailPolicy }
export interface InvestigationSuggestion extends InvestigationDetailScope {
  kind: Investigation["kind"];
  plan: Pick<Investigation["plan"], "title" | "expected_information" | "manual_questions" | "seller_public_questions">;
}
const base = (project: number) => `/api/projects/${project}/investigations`;
const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });
export const investigationApi = {
  list: (project: number, listing?: number) => request<Investigations>(`${base(project)}${listing ? `?listing=${listing}` : ""}`),
  suggestions: (project: number, listing?: number) => request<{items: InvestigationSuggestion[]}>(`${base(project)}/suggestions${listing ? `?listing=${listing}` : ""}`),
  collectDetail: (project: number, scope: InvestigationDetailScope) =>
    request<Investigations>(`${base(project)}/collect-detail`, post({ ...scope, confirmed: true })),
  setAutomaticDetail: (project: number, policy: AutomaticDetailPolicy, enabled: boolean) =>
    request<AutomaticDetailPolicy>(`${base(project)}/automatic-detail`, { method:"PUT", body:JSON.stringify({
      confirmed:true, enabled, expected_revision:policy.revision, goal_revision:policy.goal_revision,
    }) }),
  cancel: (project: number, id: number) => request<Investigations>(`${base(project)}/${id}/cancel`, post()),
};
