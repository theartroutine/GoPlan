import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AiMessageContent } from "@/features/chat/presentation/ai-message-content";
import { CodeBlock } from "@/features/chat/presentation/code-block";
import { highlightLanguages } from "@/features/chat/presentation/highlight-languages";

const loadCommon = vi.hoisted(() => vi.fn());
const loadFull = vi.hoisted(() => vi.fn());

vi.mock("./common-highlighter", async (importOriginal) => {
  loadCommon();
  return importOriginal();
});

vi.mock("highlight.js", async (importOriginal) => {
  loadFull();
  return importOriginal();
});

describe("CodeBlock", () => {
  it("loads the highlighter only for supported fences and uses the latest content", async () => {
    const { container, rerender } = render(
      <AiMessageContent
        content={"Plain **text** and `inline`\n\n```\nraw\n```\n\n```js-unknown\n<img>\n```"}
      />,
    );
    await vi.dynamicImportSettled();
    expect(loadCommon).not.toHaveBeenCalled();
    expect(loadFull).not.toHaveBeenCalled();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<img>")).toBeInTheDocument();

    for (const [language, code] of [["../../javascript", "<img>"], ["__proto__", "<img>"], ["py", ""]]) {
      rerender(<CodeBlock language={language} code={code} />);
      await vi.dynamicImportSettled();
      expect(container.querySelector("code")?.textContent).toBe(code);
      expect(loadCommon).not.toHaveBeenCalled();
      expect(loadFull).not.toHaveBeenCalled();
    }

    rerender(<CodeBlock language="js" code="const old = 1" />);
    expect(container.querySelector("code")?.textContent).toBe("const old = 1");
    expect(container.querySelector("code span")).toBeNull();
    rerender(<CodeBlock language="Py" code={'print("<em>")'} />);
    await waitFor(() => expect(container.querySelector(".hljs-built_in")).toHaveTextContent("print"));
    expect(container.querySelector("code")?.textContent).toBe('print("<em>")');
    expect(container.querySelector("em")).toBeNull();
    expect(loadCommon).toHaveBeenCalledOnce();
    expect(loadFull).not.toHaveBeenCalled();

    rerender(<CodeBlock language="unknown" code="<b>plain</b>" />);
    expect(container.querySelector("code")?.innerHTML).toBe("&lt;b&gt;plain&lt;/b&gt;");
  });

  it("matches the installed grammars and aliases except unstyled plain text", async () => {
    const { default: hljs } = await vi.importActual<typeof import("highlight.js")>("highlight.js");
    const names = hljs.listLanguages()
      .filter((name) => name !== "plaintext")
      .flatMap((name) => [name, ...(hljs.getLanguage(name)?.aliases ?? [])]);
    expect(highlightLanguages).toEqual(new Set(names));
  });

  it("matches full highlighting across aliases, embedded languages and fallback fences", async () => {
    const { default: full } = await vi.importActual<typeof import("highlight.js")>("highlight.js");
    const { container, rerender } = render(<CodeBlock language="" code="" />);
    for (const [language, code] of [
      ["JSONC", '{"n": 42, "tag": "<img>"}'],
      ["Py", 'print(f"Hello {name}")'],
      ["sh", 'echo "$USER"'],
      ["JS", 'const view = html`<style>body { color: red }</style><script>{{title}}</script>`;'],
      ["tsx", 'const el = <b>{name}</b>; const q = gql`query { name }`; const s = css`b { color: red }`;'],
      ["yaml", 'name: <%= user.name %>'],
      ["js", 'const x = "<img>";'],
    ]) {
      rerender(<CodeBlock language={language} code={code} />);
      const expected = document.createElement("code");
      expected.innerHTML = full.highlight(code, { language }).value;
      await waitFor(() => expect(container.querySelector("code")?.innerHTML).toBe(expected.innerHTML));
    }
    expect(loadFull).toHaveBeenCalledOnce();
  });

  it("ignores a late full import after switching to a common language", async () => {
    const { promise: pending, resolve: release } = Promise.withResolvers<void>();
    const load = vi.fn(async () => {
      await pending;
      return vi.importActual("highlight.js");
    });
    vi.doMock("highlight.js", load);
    try {
      const { container, rerender } = render(<CodeBlock language="ruby" code="puts 1" />);
      await waitFor(() => expect(load).toHaveBeenCalledOnce());
      rerender(<CodeBlock language="python" code="print(2)" />);
      await waitFor(() => expect(container.querySelector(".hljs-built_in")).toHaveTextContent("print"));
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
      expect(container.querySelector(".hljs-built_in")).toHaveTextContent("print");
    } finally {
      release();
      vi.doUnmock("highlight.js");
    }
  });

  it.each([
    ["js", "./common-highlighter"],
    ["ruby", "highlight.js"],
  ])("keeps escaped text and Copy when the %s chunk fails", async (language, chunk) => {
    const fail = vi.fn(() => {
      throw new Error("Offline");
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.doMock(chunk, fail);
    try {
      const { container } = render(<CodeBlock language={language} code="<img>" />);
      await vi.dynamicImportSettled();
      expect(fail).toHaveBeenCalledOnce();
      expect(container.querySelector("code")?.innerHTML).toBe("&lt;img&gt;");
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      expect(writeText).toHaveBeenCalledWith("<img>");
      expect(await screen.findByText("Copied")).toBeInTheDocument();
    } finally {
      vi.doUnmock(chunk);
    }
  });

  it("renders the language label", () => {
    render(<CodeBlock language="python" code="print('hello')" />);
    expect(screen.getByText("python")).toBeInTheDocument();
  });

  it("shows 'code' label when language is empty", () => {
    render(<CodeBlock language="" code="something" />);
    expect(screen.getByText("code")).toBeInTheDocument();
  });

  it("renders the code content", () => {
    render(<CodeBlock language="bash" code="npm install" />);
    expect(screen.getByText("npm install")).toBeInTheDocument();
  });

  it("calls clipboard.writeText with the code on Copy click", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<CodeBlock language="bash" code="npm install" />);
    fireEvent.click(screen.getByRole("button", { name: /copy/i }));
    expect(writeText).toHaveBeenCalledWith("npm install");
  });

  it("shows 'Copied' text after clicking copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<CodeBlock language="bash" code="npm install" />);
    fireEvent.click(screen.getByRole("button", { name: /copy/i }));
    expect(await screen.findByText(/copied/i)).toBeInTheDocument();
  });
});
