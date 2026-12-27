import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CommonView } from "../form-views/common-view";
import { emptyDirectiveState } from "@repo/presentation/nginx/directive-state";

it("identifies legacy server gzip instead of showing it as off", () => {
  const html = renderToStaticMarkup(<CommonView legacyGzip onCacheChange={() => {}} onGzipChange={() => {}} serverDirectives={emptyDirectiveState()} onServerDirectivesChange={()=>{}} locations={[]} onRoute={()=>{}} />);
  const control = html;
  expect(control).toContain("고급 설정 사용");
});

it("names a path's own limits like the rest of the form, in the order read, send, connect", () => {
  const directives = { ...emptyDirectiveState(), bodySize: "20m", timeouts: { connect: "5s", send: "60s", read: "120s" } };
  const html = renderToStaticMarkup(<CommonView legacyGzip={false} onCacheChange={() => {}} onGzipChange={() => {}} serverDirectives={emptyDirectiveState()} onServerDirectivesChange={()=>{}}
    locations={[{ path: "/api/", mode: "direct", upstreamId: "", proxyPass: "http://app.test", directives }]} onRoute={()=>{}} />);
  expect(html).toContain("/api/: 본문 20m · 읽기 120s · 전송 60s · 연결 5s");
});
