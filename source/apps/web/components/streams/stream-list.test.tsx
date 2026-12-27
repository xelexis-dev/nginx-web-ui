import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StreamList, toStreamRows } from "./stream-list";

const stream = { id: "st-1", listen: 5432, protocol: "tcp" as const, proxyPass: "database:5432", enabled: true };

describe.each(["/stream", "/nodes/node-1/stream"])("StreamList %s", (basePath) => {
  it("keeps creation and detail links without a second apply control", () => {
    const html = renderToStaticMarkup(<StreamList basePath={basePath} data={{
      canWrite: true,
      items: toStreamRows([stream], null),
    }} />);
    expect(html).toContain(`href="${basePath}/new"`);
    expect(html).toContain(`href="${basePath}/st-1"`);
    expect(html).toContain("database:5432");
    expect(html).not.toContain("설정 적용");
    expect(html).not.toContain("<form");
    // Korean heads, status right after the port; protocol shown in capitals.
    expect([...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])).toEqual(["포트", "상태", "프로토콜", "대상"]);
    expect(html).toMatch(/data-label="프로토콜"[^>]*>TCP</);
  });
  it("encodes a stream ID as one path segment", () => {
    const html = renderToStaticMarkup(<StreamList basePath={basePath} data={{
      canWrite: false,
      items: toStreamRows([{ ...stream, id: "stream/a?b#c%" }], null),
    }} />);
    expect(html).toContain(`href="${basePath}/stream%2Fa%3Fb%23c%25"`);
  });

  it("explains skipped streams, marks waiting rows and counts enabled switches", () => {
    const items = toStreamRows([
      stream,
      { ...stream, id: "pending", listen: 1883 },
      { ...stream, id: "off", listen: 3306, enabled: false },
    ], {
      servers: [], upstreams: [], hasChanges: true,
      streams: [
        { key: "st-1", label: "5432/TCP", status: "skipped", reason: "대상을 찾을 수 없습니다", changes: [] },
        { key: "pending", label: "1883/TCP", status: "changed", changes: [] },
        { key: "off", label: "3306/TCP", status: "skipped", changes: [] },
      ],
    });
    const html = renderToStaticMarkup(<StreamList basePath={basePath} data={{ canWrite: true, items }} />);
    const [skipped, pending, off] = [...html.matchAll(/<tr[^>]*>.*?<\/tr>/g)].slice(1).map(([row]) => row);
    expect(html).toContain("<dt>활성</dt><dd>2</dd>");
    expect(skipped).toContain(">확인 필요<");
    expect(skipped).toMatch(/role="tooltip" hidden=""[^>]*>적용 제외: 대상을 찾을 수 없습니다</);
    expect(skipped).not.toContain("미적용");
    expect(pending).toContain('data-state="pending"');
    expect(pending).toContain(">미적용<");
    expect(pending).toContain(">활성<");
    expect(off).toContain(">비활성<");
    expect(off).not.toContain('role="tooltip"');
  });

  it("keeps the empty state read-only for viewers", () => {
    const html = renderToStaticMarkup(<StreamList basePath={basePath} data={{ canWrite: false, items: [] }} />);
    expect(html).toContain("등록된 Stream이 없습니다");
    expect(html).not.toContain(`${basePath}/new`);
    expect(html).not.toContain("설정 적용");
  });
});
