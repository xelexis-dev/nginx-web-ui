import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { RenderedDiffReady } from "@repo/contracts";
import { RenderedDiffView, type RenderedDiffState } from "./rendered-diff-view";
import styles from "./rendered-diff-view.module.css";

// Boolean states of one opened file, in order: expanded, overflowing.
const hooks = vi.hoisted(() => ({ states: [] as boolean[], next: 0 }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => typeof initial === "boolean" && hooks.next < hooks.states.length
      ? [hooks.states[hooks.next++], () => {}]
      : actual.useState(initial as never),
  };
});
beforeEach(() => { hooks.states = []; hooks.next = 0; });

const ready: RenderedDiffReady = {
  status: "ready",
  baseline: "applied",
  checkedAt: "2026-11-29T00:00:00Z",
  files: [], namesOnly: [], renderSkipped: [], lastApplySkipped: [],
  deadlineReached: false, workLimitReached: false, remainingEntries: 0,
};

function render(result: RenderedDiffState) {
  return renderToStaticMarkup(<RenderedDiffView result={result} onRetry={vi.fn()} />);
}

it.each([
  ["loading", "nginx 설정을 비교하는 중"],
  ["busy", "다른 비교를 만드는 중입니다. 잠시 뒤 새로고침하세요."],
  ["unavailable", "비교를 불러오지 못했습니다"],
  ["node_too_old", "2.3 이상에서 볼 수 있습니다"],
] as const)("announces %s", (status, text) => {
  const html = render({ status });
  expect(html).toContain(text);
  // The busy sentence names the button too, so the button is looked for by its end tag.
  expect(html.includes("새로고침</button>")).toBe(status === "busy" || status === "unavailable");
});

it("does not claim an unchanged result after a deadline and shows what was limited", () => {
  const html = render({ ...ready, baseline: "uncertain", deadlineReached: true, remainingEntries: 4 });
  expect(html).not.toContain("마지막 적용 결과가 확실하지 않아");
  expect(html).toContain("일부 설정만 비교했습니다");
  expect(html).toContain("항목 4개");
  expect(html).not.toContain("바뀐 nginx 파일이 없습니다");
});

it("shows names-only files and preserves the change kind and disclosure semantics", () => {
  const html = render({ ...ready, baseline: "none", files: [{
    path: "conf.d/server-s.conf", id: "s", resource: "server", label: "app.test", change: "changed",
    beforeBytes: 800, afterBytes: 900, unresolvedPaths: { before: [], after: ["/api"] },
    lastApplySkipped: true, dependentOn: ["pool"], omitted: "comparison",
  }], namesOnly: [{ path: "conf.d/removed.conf", change: "removed" }] });
  expect(html).not.toContain("아직 적용한 적이 없어");
  expect(html).toContain("aria-expanded=\"false\"");
  expect(html).toContain("비교 생략");
  expect(html).toContain("이름 확인에 따라 실제 파일과 다를 수 있음");
  expect(html).toContain("다른 항목 때문에 바뀜: pool");
  expect(html).toContain("conf.d/removed.conf");
  // The sign is hidden from a screen reader, which reads the word instead.
  expect(html).toMatch(/data-kind="removed"><span aria-hidden="true">−<\/span><span class="[^"]*">삭제<\/span>/);
  expect(html).toMatch(/data-kind="changed"><span aria-hidden="true">~<\/span><span class="[^"]*">변경<\/span>/);
});

it("says the line counts of a file in words", () => {
  const html = render({ ...ready, files: [{
    path: "conf.d/server-s.conf", id: "s", resource: "server", label: "app.test", change: "changed",
    beforeBytes: 800, afterBytes: 900, unresolvedPaths: { before: [], after: [] },
    lastApplySkipped: false, dependentOn: [], addedLines: 3, removedLines: 1, hunks: [],
  }] });
  expect(html).toMatch(/<span aria-hidden="true">\+3<\/span><span class="[^"]*">추가 3줄<\/span>/);
  expect(html).toMatch(/<span aria-hidden="true">−1<\/span><span class="[^"]*">삭제 1줄<\/span>/);
  // An aria-label on a span without a role is not read reliably.
  expect(html).not.toMatch(/<span[^>]*aria-label=/);
});

it.each([[false, false], [true, true]])("makes the compared lines a tab stop only while they overflow: %s", (overflowing, stop) => {
  hooks.states = [true, overflowing];
  const html = render({ ...ready, files: [{
    path: "conf.d/server-s.conf", id: "s", resource: "server", label: "app.test", change: "changed",
    beforeBytes: 8, afterBytes: 9, addedLines: 1, removedLines: 0, lastApplySkipped: false, dependentOn: [],
    unresolvedPaths: { before: [], after: [] },
    hunks: [{ oldStart: 0, newStart: 0, lines: [["added", "listen 80;\n"]] }],
  }] });
  const region = html.match(/<div[^>]*role="region"[^>]*>/)?.[0] ?? "";
  expect(region).toContain('aria-label="app.test 줄 단위 비교"');
  expect(region.includes('tabindex="0"')).toBe(stop);
});

it.each([[false, "펼치기"], [true, "접기"]])("gives the arrow of a file the same box closed and open: %s", (expanded, word) => {
  hooks.states = [expanded, false];
  const html = render({ ...ready, files: [{
    path: "conf.d/server-s.conf", id: "s", resource: "server", label: "app.test", change: "changed",
    beforeBytes: 8, afterBytes: 9, addedLines: 1, removedLines: 0, lastApplySkipped: false, dependentOn: [],
    unresolvedPaths: { before: [], after: [] }, hunks: [],
  }] });
  const button = html.match(/<button[^>]*aria-expanded[^>]*>.*?<\/button>/)?.[0] ?? "";
  expect(button).toContain(word);
  expect(button).toContain(`<span class="${styles.chevron}${expanded ? ` ${styles.flipped}` : ""}">`);
});

// The class names above say nothing about the rules: Vitest does not read a CSS module.
it("keeps the arrow of a file in a box of its own size, and only turns it when open", () => {
  const css = readFileSync(resolve(import.meta.dirname, "rendered-diff-view.module.css"), "utf8");
  const rule = (name: string) => css.match(new RegExp(`^\\.${name} \\{([^}]*)\\}`, "m"))?.[1]?.trim();
  expect(rule("chevron")).toBe("display: inline-flex;");
  expect(rule("flipped")).toBe("transform: rotate(180deg);");
});
