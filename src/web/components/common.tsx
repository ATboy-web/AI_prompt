/** 通用 UI 组件：按钮、弹窗（焦点锁定 + Esc 关闭）、Toast、提示条、折叠面板等 */
import React, { useEffect, useId, useRef, useState } from "react";
import { IconCheck, IconX, IconAlert, IconInfo, IconChevronDown, IconCopy } from "./Icons";
import { useUiStore } from "../lib/uiStore";
import { copyText } from "../lib/utils";

// ---------------- Button ----------------
type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "warning";

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  children,
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: React.ReactNode;
}) {
  const base =
    "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed select-none whitespace-nowrap";
  const variants: Record<ButtonVariant, string> = {
    primary: "bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800 shadow-sm",
    secondary: "bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 active:bg-slate-100",
    ghost: "text-slate-600 hover:bg-slate-100 active:bg-slate-200",
    danger: "bg-red-600 text-white hover:bg-red-700",
    warning: "bg-amber-500 text-white hover:bg-amber-600",
  };
  const sizes = { sm: "h-7 px-2.5 text-xs", md: "h-9 px-3.5 text-sm", lg: "h-11 px-5 text-[15px]" };
  return (
    <button
      type="button"
      className={`${base} ${variants[variant]} ${sizes[size]} ${className}`}
      disabled={rest.disabled || loading}
      {...rest}
    >
      {loading ? (
        <span
          className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
          aria-hidden="true"
        />
      ) : (
        icon
      )}
      {children}
    </button>
  );
}

// ---------------- Modal（焦点锁定 + Esc 关闭） ----------------
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  closeOnBackdrop = false,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl" | "full";
  closeOnBackdrop?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<Element | null>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    previouslyFocused.current = document.activeElement;
    const dialog = dialogRef.current;
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    const t = setTimeout(() => {
      const f = focusables();
      if (f.length > 0) f[0].focus();
    }, 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "Tab") {
        const f = focusables();
        if (f.length === 0) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", onKey, true);
      if (previouslyFocused.current instanceof HTMLElement) previouslyFocused.current.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl", xl: "max-w-5xl", full: "max-w-[96vw]" };
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      role="presentation"
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="absolute inset-0 bg-slate-900/45 backdrop-blur-[1px]" aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`relative z-10 flex max-h-[92vh] w-full ${widths[size]} flex-col rounded-xl bg-white shadow-2xl animate-slide-up`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            {title}
          </h2>
          <button type="button" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" onClick={onClose} aria-label="关闭">
            <IconX size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 sm:px-5">{footer}</div>
        )}
      </div>
    </div>
  );
}

// ---------------- ConfirmDialog ----------------
export function ConfirmDialog({
  open,
  title,
  message,
  confirmText = "确定",
  cancelText = "取消",
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onCancel}>{cancelText}</Button>
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>
            {confirmText}
          </Button>
        </>
      }
    >
      <div className="text-sm text-slate-600">{message}</div>
    </Modal>
  );
}

// ---------------- Toaster ----------------
export function Toaster() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex w-full max-w-xl -translate-x-1/2 flex-col items-center gap-2 px-4"
      aria-live="polite"
      role="status"
    >
      {toasts.map((t) => {
        const colors =
          t.type === "success"
            ? "border-emerald-200 bg-emerald-50 text-emerald-900"
            : t.type === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : t.type === "warning"
                ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-slate-200 bg-white text-slate-800";
        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex w-full max-w-lg items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm shadow-lg animate-slide-up ${colors}`}
          >
            <span className="shrink-0">
              {t.type === "success" ? (
                <IconCheck size={16} />
              ) : t.type === "error" || t.type === "warning" ? (
                <IconAlert size={16} />
              ) : (
                <IconInfo size={16} />
              )}
            </span>
            <span className="min-w-0 flex-1 break-words">{t.message}</span>
            {t.actionLabel && (
              <button
                type="button"
                className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium underline underline-offset-2 hover:bg-black/5"
                onClick={() => {
                  t.onAction?.();
                  dismiss(t.id);
                }}
              >
                {t.actionLabel}
              </button>
            )}
            {t.actionLabel2 && (
              <button
                type="button"
                className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium underline underline-offset-2 hover:bg-black/5"
                onClick={() => {
                  t.onAction2?.();
                  dismiss(t.id);
                }}
              >
                {t.actionLabel2}
              </button>
            )}
            <button
              type="button"
              className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
              onClick={() => dismiss(t.id)}
              aria-label="关闭提示"
            >
              <IconX size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ---------------- Banner ----------------
export function Banner({
  tone = "warning",
  children,
  action,
  className = "",
}: {
  tone?: "warning" | "error" | "info" | "success";
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  const tones = {
    warning: "border-amber-200 bg-amber-50 text-amber-900",
    error: "border-red-200 bg-red-50 text-red-900",
    info: "border-sky-200 bg-sky-50 text-sky-900",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  };
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm ${tones[tone]} ${className}`} role="alert">
      <span className="shrink-0">
        {tone === "success" ? <IconCheck size={15} /> : tone === "info" ? <IconInfo size={15} /> : <IconAlert size={15} />}
      </span>
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

// ---------------- Collapsible ----------------
export function Collapsible({
  title,
  defaultOpen = false,
  children,
  right,
  className = "",
}: {
  title: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`rounded-xl border border-slate-200 bg-white ${className}`}>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-medium text-slate-700 hover:text-slate-900"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <IconChevronDown size={15} className={`shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
          <span className="min-w-0 truncate">{title}</span>
        </button>
        {right}
      </div>
      {open && <div className="border-t border-slate-100 px-3 py-3 text-sm">{children}</div>}
    </div>
  );
}

// ---------------- CopyButton ----------------
export function CopyButton({
  text,
  label = "复制",
  size = "sm",
  variant = "secondary",
  className = "",
  onCopied,
}: {
  text: string;
  label?: string;
  size?: "sm" | "md";
  variant?: ButtonVariant;
  className?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      icon={copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      onClick={async (e) => {
        e.stopPropagation();
        const ok = await copyText(text);
        if (ok) {
          setCopied(true);
          onCopied?.();
          setTimeout(() => setCopied(false), 1800);
        } else {
          useUiStore.getState().pushToast({ type: "warning", message: "复制失败，请手动选择文本复制" });
        }
      }}
    >
      {copied ? "已复制" : label}
    </Button>
  );
}

// ---------------- Toggle ----------------
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  id,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${checked ? "bg-brand-600" : "bg-slate-300"}`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[18px]" : "translate-x-[4px]"}`}
      />
    </button>
  );
}

// ---------------- Spinner ----------------
export function Spinner({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}

// ---------------- Field ----------------
export function Field({
  label,
  hint,
  error,
  required,
  children,
  htmlFor,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  children: React.ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="ml-0.5 text-red-500">*</span>}
      </label>
      {children}
      {hint && !error && <div className="text-xs leading-relaxed text-slate-500">{hint}</div>}
      {error && <div className="text-xs text-red-600">{error}</div>}
    </div>
  );
}

export const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50 disabled:text-slate-500";

export function SpinnerBlock({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 py-8 text-sm text-slate-500" role="status">
      <Spinner size={18} className="text-brand-600" />
      <span>{text}</span>
    </div>
  );
}
