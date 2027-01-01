/** 本地草稿与偏好（localStorage，键约定见 §4.1 / §4.6 / §4.8 / F06-06） */

export function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota */
  }
}

export function lsRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export const DraftKeys = {
  home: "pc.draft.home",
  edit: (sessionId: string) => `pc.draft.edit.${sessionId}`,
  clarify: (sessionId: string) => `pc.draft.clarify.${sessionId}`,
  runConfig: (sessionId: string) => `pc.run.config.${sessionId}`,
  referenceHidden: "pc.ui.reference.hidden",
  searchNoticeSeen: "pc.ui.search.notice.seen",
  guideDismissed: "pc.ui.model.guide.dismissed",
  helpSeen: "pc.ui.help.seen",
};

export interface EditDraft {
  mode: "whole" | "module";
  moduleKey?: string;
  content: string;
  baseVersionId: string;
  savedAt: number;
}

export interface ClarifyDraft {
  round: number;
  analysisId: string;
  answers: Record<
    string,
    { kind: "option" | "multiple" | "text" | "other" | "skip"; value?: string; values?: string[]; otherText?: string }
  >;
  extraNote: string;
  savedAt: number;
}

export function saveEditDraft(sessionId: string, draft: EditDraft) {
  lsSet(DraftKeys.edit(sessionId), draft);
}
export function loadEditDraft(sessionId: string): EditDraft | null {
  const d = lsGet<EditDraft | null>(DraftKeys.edit(sessionId), null);
  if (!d || typeof d.content !== "string") return null;
  return d;
}
export function clearEditDraft(sessionId: string) {
  lsRemove(DraftKeys.edit(sessionId));
}

export function saveClarifyDraft(sessionId: string, draft: ClarifyDraft) {
  lsSet(DraftKeys.clarify(sessionId), draft);
}
export function loadClarifyDraft(sessionId: string): ClarifyDraft | null {
  const d = lsGet<ClarifyDraft | null>(DraftKeys.clarify(sessionId), null);
  if (!d) return null;
  if (Date.now() - (d.savedAt ?? 0) > 24 * 3600 * 1000) {
    lsRemove(DraftKeys.clarify(sessionId));
    return null;
  }
  return d;
}
export function clearClarifyDraft(sessionId: string) {
  lsRemove(DraftKeys.clarify(sessionId));
}
