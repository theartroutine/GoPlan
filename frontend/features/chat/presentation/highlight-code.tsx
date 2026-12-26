import type { ReactElement } from "react";

export type Highlighter = { language: string; highlight: (code: string) => ReactElement | null };

const commonLanguages = new Set(
  `bash sh zsh css graphql gql handlebars hbs html.hbs html.handlebars htmlbars
javascript js jsx mjs cjs json jsonc python py gyp ipython typescript ts tsx mts cts
xml html xhtml rss atom xjb xsd xsl plist wsf svg`.split(/\s+/),
);

export async function loadHighlighter(language: string): Promise<Highlighter> {
  const { default: highlighter } = commonLanguages.has(language.toLowerCase())
    ? await import("./common-highlighter")
    : await import("highlight.js");

  return {
    language,
    highlight(code: string) {
      try {
        const html = highlighter.highlight(code, { language }).value;
        return <code className={`language-${language} hljs`} dangerouslySetInnerHTML={{ __html: html }} />;
      } catch {
        return null;
      }
    },
  };
}
