/** Markdown 渲染（react-markdown + remark-gfm；默认不解析原始 HTML，避免 XSS，S-06） */
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownView({ content, className = "" }: { content: string; className?: string }) {
  return (
    <div className={`md-body text-sm leading-relaxed text-slate-800 ${className}`} data-no-i18n>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, ...rest }) => {
            const safe = typeof href === "string" && /^https?:\/\//i.test(href) ? href : "#";
            return (
              <a
                href={safe}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  if (safe === "#") e.preventDefault();
                }}
                {...rest}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            const safe = typeof src === "string" && /^(https?:\/\/|data:image\/)/i.test(src) ? src : "";
            if (!safe) return null;
            return <img src={safe} alt={alt ?? ""} className="max-w-full rounded-lg" loading="lazy" />;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

/** 极简文本 Markdown（不解析任何 html / 链接自动换行）用于来源摘要等不可信文本 */
export function SafeText({ text, className = "" }: { text: string; className?: string }) {
  return <span className={`whitespace-pre-wrap break-words ${className}`}>{text}</span>;
}
