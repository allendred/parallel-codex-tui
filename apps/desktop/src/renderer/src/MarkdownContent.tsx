import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { normalizeMarkdownSource } from "./markdown-source";

export function MarkdownContent({
  text,
  className = ""
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={["markdown-body", className].filter(Boolean).join(" ")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, ...props }) => (
            <a {...props} target="_blank" rel="noreferrer">{children}</a>
          )
        }}
      >
        {normalizeMarkdownSource(text)}
      </ReactMarkdown>
    </div>
  );
}
