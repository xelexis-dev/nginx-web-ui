import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { RenderedDiffReady } from "@repo/contracts";
import { RenderedDiffView, type RenderedDiffState } from "./rendered-diff-view";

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
  ["busy", "다시 불러오기"],
  ["unavailable", "비교를 불러오지 못했습니다"],
  ["node_too_old", "2.3 이상에서 볼 수 있습니다"],
] as const)("announces %s", (status, text) => {
  expect(render({ status })).toContain(text);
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
  expect(html).toContain('aria-label="삭제"');
});
