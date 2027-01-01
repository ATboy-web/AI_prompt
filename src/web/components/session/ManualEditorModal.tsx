/** 手动编辑弹窗（F07）：整篇 Markdown 编辑器 + 单模块正文编辑器；草稿自动保存；Ctrl/Cmd+S 保存；Esc 取消；内容未变提示 */
import { useEffect, useRef, useState } from "react";
import type { PromptVersion } from "../../../shared/types";
import { LIMITS } from "../../../shared/constants";
import { Button, Modal, Banner } from "../common";
import { clearEditDraft, loadEditDraft, saveEditDraft } from "../../lib/storage";
import { IconEdit, IconAlert } from "../Icons";

export function ManualEditorModal({
  open,
  sessionId,
  version,
  mode,
  moduleKey,
  onClose,
  onSave,
}: {
  open: boolean;
  sessionId: string;
  version: PromptVersion;
  mode: "whole" | "module";
  moduleKey?: string;
  onClose: () => void;
  onSave: (payload: { mode: "whole"; contentMd: string } | { mode: "module"; moduleKey: string; body: string }) => Promise<void>;
}) {
  const mod = moduleKey ? version.modules.find((m) => m.key === moduleKey) : null;
  const original = mode === "whole" ? version.contentMd : (mod?.body ?? "");
  const [text, setText] = useState(original);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restorePrompt, setRestorePrompt] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [noChangeHint, setNoChangeHint] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 打开时初始化 / 恢复草稿（F07-08）
  useEffect(() => {
    if (!open) return;
    setError(null);
    setNoChangeHint(false);
    setConfirmDiscard(false);
    const draft = loadEditDraft(sessionId);
    if (
      draft &&
      draft.baseVersionId === version.id &&
      draft.mode === mode &&
      (mode === "whole" || draft.moduleKey === moduleKey) &&
      draft.content !== original
    ) {
      setRestorePrompt(draft.content);
      setText(original);
    } else {
      setRestorePrompt(null);
      setText(original);
    }
    setTimeout(() => taRef.current?.focus(), 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, version.id, mode, moduleKey]);

  // 草稿自动保存（200ms 防抖）
  useEffect(() => {
    if (!open) return;
    if (text === original) return;
    const t = setTimeout(() => {
      saveEditDraft(sessionId, { mode, moduleKey, content: text, baseVersionId: version.id, savedAt: Date.now() });
    }, 200);
    return () => clearTimeout(t);
  }, [open, text, original, sessionId, version.id, mode, moduleKey]);

  const dirty = text !== original;
  const charCount = text.length;
  const tooLong = mode === "whole" ? charCount > LIMITS.editorMax : charCount > 8000;
  const unchangedNormalized = text.replace(/\r\n?/g, "\n").trim() === original.replace(/\r\n?/g, "\n").trim();

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    if (!text.trim()) {
      setError("内容不能为空");
      return;
    }
    if (tooLong) {
      setError(mode === "whole" ? `整篇内容最多 ${LIMITS.editorMax} 字，当前 ${charCount} 字` : "模块正文最多 8000 字");
      return;
    }
    if (unchangedNormalized) {
      setNoChangeHint(true);
      return;
    }
    setSaving(true);
    try {
      if (mode === "whole") await onSave({ mode: "whole", contentMd: text });
      else await onSave({ mode: "module", moduleKey: moduleKey!, body: text });
      clearEditDraft(sessionId);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const tryClose = () => {
    if (dirty) setConfirmDiscard(true);
    else {
      clearEditDraft(sessionId);
      onClose();
    }
  };

  const restoreDraft = () => {
    if (restorePrompt !== null) {
      setText(restorePrompt);
      setRestorePrompt(null);
    }
  };
  const dismissDraft = () => {
    clearEditDraft(sessionId);
    setRestorePrompt(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSave();
    }
  };

  const title = mode === "whole" ? "手动编辑提示词（整篇 Markdown）" : `编辑模块：${mod?.title ?? moduleKey ?? ""}`;
  const helper =
    mode === "whole"
      ? `直接编辑完整 Markdown；支持 Ctrl/Cmd+S 保存、Esc 取消；最多 ${LIMITS.editorMax} 字。保存后会生成一个“手动编辑”新版本，历史版本不会被覆盖。`
      : "仅替换该模块的正文（标题保持不变）；正文可为空，保存后显示为“（空）”。保存后生成新版本。";

  return (
    <Modal
      open={open}
      onClose={tryClose}
      title={
        <span className="flex items-center gap-1.5">
          <IconEdit size={17} /> {title}
        </span>
      }
      size="xl"
      footer={
        <>
          {noChangeHint && <span className="mr-auto text-xs text-amber-700">内容没有变化，未保存等</span>}
          <Button onClick={tryClose} disabled={saving}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void handleSave()} disabled={tooLong}>
            保存为新版本
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {restorePrompt !== null && (
          <Banner
            tone="info"
            action={
              <>
                <Button size="sm" variant="primary" onClick={restoreDraft}>
                  恢复未保存草稿
                </Button>
                <Button size="sm" variant="ghost" onClick={dismissDraft}>
                  丢弃草稿
                </Button>
              </>
            }
          >
            检测到上次未保存的编辑草稿，是否恢复？
          </Banner>
        )}
        {confirmDiscard && (
          <Banner
            tone="warning"
            action={
              <>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    clearEditDraft(sessionId);
                    onClose();
                  }}
                >
                  放弃修改
                </Button>
                <Button size="sm" onClick={() => setConfirmDiscard(false)}>
                  继续编辑
                </Button>
              </>
            }
          >
            放弃未保存的修改？草稿会保留在本地，下次打开可恢复。
          </Banner>
        )}
        <p className="text-xs leading-relaxed text-slate-500">{helper}</p>
        {mode === "module" && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500">
            模块标题 <span className="font-mono text-slate-700">## {mod?.title ?? ""}</span> 保持不变
          </div>
        )}
        <textarea
          ref={taRef}
          className="h-[50vh] min-h-[280px] w-full resize-y rounded-xl border border-slate-300 bg-white p-3 font-mono text-[13px] leading-relaxed text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setNoChangeHint(false);
            setError(null);
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          aria-label={title}
          placeholder={mode === "whole" ? "## 1. 角色与定位\n\n……" : "模块正文内容"}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-400">
            <span>Ctrl/Cmd+S 保存 · Esc 取消</span>
            {mode === "whole" && (
              <button
                type="button"
                className="underline hover:text-slate-600"
                onClick={() => {
                  const normalized =
                    text
                      .replace(/\r\n?/g, "\n")
                      .replace(/\n{3,}/g, "\n\n")
                      .trim() + "\n";
                  setText(normalized);
                }}
                title="把空行规范为最多 2 个连续空行并去除首尾空白"
              >
                规范化空行
              </button>
            )}
            {dirty && <span className="text-amber-600">草稿已自动保存到本机</span>}
          </div>
          <span
            className={
              tooLong
                ? "font-medium text-red-600"
                : charCount > (mode === "whole" ? LIMITS.editorMax : 8000) * 0.9
                  ? "text-amber-600"
                  : "text-slate-400"
            }
          >
            {`${charCount} / ${mode === "whole" ? LIMITS.editorMax : 8000} 字`}
          </span>
        </div>
        {(error || tooLong) && (
          <Banner tone="error">
            <span className="inline-flex items-center gap-1.5">
              <IconAlert size={14} />{" "}
              {error || (mode === "whole" ? `已超出 ${LIMITS.editorMax} 字上限，请精简后再保存` : "模块正文最多 8000 字")}
            </span>
          </Banner>
        )}
      </div>
    </Modal>
  );
}
