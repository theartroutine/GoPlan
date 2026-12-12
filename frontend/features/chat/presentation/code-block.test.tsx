import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AiMessageContent } from "@/features/chat/presentation/ai-message-content";
import { CodeBlock } from "@/features/chat/presentation/code-block";
import { highlightLanguages } from "@/features/chat/presentation/highlight-languages";

const loadHighlighter = vi.hoisted(() => vi.fn());

vi.mock("highlight.js", async (importOriginal) => {
  loadHighlighter();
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
    expect(loadHighlighter).not.toHaveBeenCalled();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<img>")).toBeInTheDocument();

    rerender(<CodeBlock language="js" code="const old = 1" />);
    expect(container.querySelector("code")?.textContent).toBe("const old = 1");
    expect(container.querySelector("code span")).toBeNull();
    rerender(<CodeBlock language="Py" code={'print("<em>")'} />);
    await waitFor(() => expect(container.querySelector(".hljs-built_in")).toHaveTextContent("print"));
    expect(container.querySelector("code")?.textContent).toBe('print("<em>")');
    expect(container.querySelector("em")).toBeNull();
    expect(loadHighlighter).toHaveBeenCalledTimes(1);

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

  it("keeps escaped text when the chunk cannot load", async () => {
    const fail = vi.fn(() => {
      throw new Error("Offline");
    });
    vi.doMock("highlight.js", fail);
    try {
      const { container } = render(<CodeBlock language="js" code="<img>" />);
      await vi.dynamicImportSettled();
      expect(fail).toHaveBeenCalledOnce();
      expect(container.querySelector("code")?.innerHTML).toBe("&lt;img&gt;");
    } finally {
      vi.doUnmock("highlight.js");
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
