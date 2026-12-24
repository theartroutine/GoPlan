"use client";

import type { HLJSApi } from "highlight.js";
import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { highlightLanguages } from "@/features/chat/presentation/highlight-languages";

type Props = {
  language: string;
  code: string;
};

export function CodeBlock({ language, code }: Props) {
  const [copied, setCopied] = useState(false);

  const [hljs, setHljs] = useState<HLJSApi | null>(null);
  const shouldHighlight = code.length > 0 && highlightLanguages.has(language.toLowerCase());

  useEffect(() => {
    if (!shouldHighlight || hljs) return;
    let active = true;
    import("highlight.js")
      .then(({ default: highlighter }) => {
        if (active) setHljs(highlighter);
      })
      .catch(() => {
        // The escaped code and Copy button work without the optional chunk.
      });
    return () => {
      active = false;
    };
  }, [shouldHighlight, hljs]);

  const highlightedHtml = useMemo(() => {
    if (!shouldHighlight || !hljs) return null;
    try {
      return hljs.highlight(code, { language }).value;
    } catch {
      return null;
    }
  }, [code, language, hljs, shouldHighlight]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl bg-[#1e1e2e]">
      <div className="flex items-center justify-between gap-2 bg-[#181825] pl-3 pr-1">
        <span className="truncate font-mono text-[0.6875rem] uppercase tracking-wide text-white/75">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy"}
          className="flex min-h-11 min-w-18 shrink-0 items-center justify-center gap-1 rounded text-xs text-white/85 transition-colors hover:bg-white/5 hover:text-white"
        >
          {copied ? <Check size={14} strokeWidth={2.5} /> : <Copy size={14} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3 pb-3 pt-2 text-[0.75rem] leading-relaxed">
        {highlightedHtml ? (
          <code
            className={`language-${language} hljs`}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <code className="hljs">{code}</code>
        )}
      </pre>
    </div>
  );
}
