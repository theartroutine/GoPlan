"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { Highlighter } from "@/features/chat/presentation/highlight-code";
import { highlightLanguages } from "@/features/chat/presentation/highlight-languages";

type Props = {
  language: string;
  code: string;
};

export function CodeBlock({ language, code }: Props) {
  const [copied, setCopied] = useState(false);

  const [highlighter, setHighlighter] = useState<Highlighter | null>(null);
  const supported = code && highlightLanguages.has(language.toLowerCase()) ? language : null;

  useEffect(() => {
    if (!supported) return;
    let active = true;
    import("./highlight-code")
      .then(async ({ loadHighlighter }) => {
        if (!active) return;
        const loaded = await loadHighlighter(supported);
        if (active) setHighlighter(loaded);
      })
      .catch(() => {
        // The escaped code and Copy button work without the optional chunks.
      });
    return () => {
      active = false;
    };
  }, [supported]);

  const highlightedCode = useMemo(
    () => (highlighter?.language === supported ? highlighter.highlight(code) : null),
    [code, highlighter, supported],
  );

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
        {highlightedCode ?? <code className="hljs">{code}</code>}
      </pre>
    </div>
  );
}
