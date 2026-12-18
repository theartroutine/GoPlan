import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map(([, name, value]) => [name, value]));
}

function luminance(hex: string): number {
  const digits = hex.length === 4 ? hex.slice(1).replace(/./g, "$&$&") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(digits.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

function sources(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(path.join(root, file)).isDirectory()) return sources(file);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [file] : [];
  });
}

describe("semantic color tokens", () => {
  const css = read("app/trip-shell.css");
  const light = block(css, "body:has(.trip-shell, .global-workspace)");
  const dark = { ...light, ...block(css, ".dark body:has(.trip-shell, .global-workspace)") };

  it.each([["light", light], ["dark", dark]])("keeps text roles at 4.5:1 on %s surfaces", (_, theme) => {
    for (const role of ["foreground", "muted-foreground", "signal", "success", "warning", "destructive"]) {
      expect(theme[role], `--${role}`).toMatch(/^#/);
      for (const surface of ["background", "card"]) {
        expect(contrast(theme[role], theme[surface]), `${role} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the accent and success hex pairs out of components", () => {
    const offenders = ["app", "features", "shared"].flatMap(sources)
      .filter((file) => /#(b43c1e|ff9778|226548|92d7af)\b/i.test(read(file)));
    expect(offenders).toEqual([]);
  });
});

describe("trip page titles", () => {
  it.each([
    "features/trips/presentation/timeline-tab.tsx",
    "features/checklists/presentation/trip-checklist.tsx",
    "features/documents/trip-documents.tsx",
    "features/trips/presentation/members-tab.tsx",
    "features/trips/presentation/overview-polls.tsx",
    "features/trips/presentation/expense-report-page.tsx",
    "features/trips/presentation/trip-tool-page.tsx",
  ])("uses the shared title style in %s", (file) => {
    const titles = [...read(file).matchAll(/<h1 className="([^"]*)"/g)].map(([, className]) => className);
    expect(titles.length).toBeGreaterThan(0);
    for (const className of titles) expect(className.split(" ")).toContain("trip-page-title");
  });

  it("keeps visible layout titles shared and hidden headings hidden", () => {
    const titles = [...read("features/trips/presentation/trip-layout-client.tsx").matchAll(/<h1 className="([^"]*)">([^<]*)</g)]
      .map(([, className, text]) => [text, className]);
    expect(titles).toEqual([
      ["Trip unavailable", "text-2xl font-semibold"],
      ["Chat", "sr-only"],
      ["Photos", "sr-only"],
      ["{tabTitle}", "trip-page-title"],
    ]);
  });

  it("defines a 600 weight title with tone-mark line height", () => {
    const utility = read("app/globals.css").match(/@utility trip-page-title \{([^}]*)\}/)?.[1] ?? "";
    expect(utility).toContain("font-weight: 600;");
    expect(utility).toContain("line-height: var(--leading-snug);");
  });
});
