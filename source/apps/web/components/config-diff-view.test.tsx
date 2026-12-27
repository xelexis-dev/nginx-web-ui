import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ConfigDiffView } from "./config-diff-view";
import styles from "./config-diff-view.module.css";
import type { ConfigDiff } from "@/lib/config-diff";

// The one boolean state of an item: all settings shown or not.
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

const diff: ConfigDiff = {
  hasChanges: true,
  servers: [
    { key: "a", label: "added.test", status: "added", changes: [] },
    { key: "r", label: "removed.test", status: "removed", changes: [] },
    {
      key: "c",
      label: "changed.test",
      status: "changed",
      changes: [{ field: "주소", before: "<old>", after: "<new>" }],
    },
    {
      key: "s",
      label: "skipped.test",
      status: "skipped",
      changes: [],
      reason: "예약된 포트입니다.",
    },
  ],
  streams: [],
  upstreams: [],
};
it.each(["inline", "panel"] as const)(
  "%s keeps markers, escaped values and skipped reasons",
  (variant) => {
    const html = renderToStaticMarkup(
      <ConfigDiffView diff={diff} variant={variant} />,
    );
    expect(html).toContain('data-variant="' + variant + '"');
    for (const marker of ["+", "−", "~", "◆"]) expect(html).toContain(marker);
    expect(html).toContain("&lt;old&gt;");
    expect(html).toContain("&lt;new&gt;");
    expect(html).not.toContain("<old>");
    expect(html).toContain("적용에서 제외됨");
    expect(html).toContain("예약된 포트입니다.");
  },
);
it("tells a deletion as 「삭제」 even when an earlier apply had refused the item", () => {
  const html = renderToStaticMarkup(
    <ConfigDiffView
      canEdit
      diff={{ ...diff, servers: [{ key: "r", label: "removed.test:80", status: "removed", changes: [], reason: "포트가 겹칩니다." }] }}
    />,
  );
  expect(html).toContain('data-kind="removed"');
  expect(html).toContain("삭제 · listen 80");
  for (const text of ["적용에서 제외됨", "포트가 겹칩니다.", "이 항목은 지금 동작하지 않습니다.", "설정 수정"])
    expect(html).not.toContain(text);
});
it("defaults to the inline review presentation", () => {
  expect(renderToStaticMarkup(<ConfigDiffView diff={diff} />)).toContain(
    'data-variant="inline"',
  );
});
it("renders setting/before/after columns, missing sides and edit routes only for writers", () => {
  const changed: ConfigDiff = {
    ...diff,
    servers: [
      {
        key: "s",
        label: "name:80",
        status: "changed",
        reason: "kept previous",
        changes: [
          {
            field: "config",
            before: { redirectHttp: false },
            after: { redirectHttp: true, tlsPort: 443 },
          },
        ],
      },
    ],
  };
  const html = renderToStaticMarkup(
    <ConfigDiffView
      diff={changed}
      canEdit
      target={{ kind: "node", id: "n", name: "Node" }}
    />,
  );
  for (const label of [
    "설정",
    "이전",
    "이후",
    "없음",
    "전체 설정 보기",
  ])
    expect(html).toContain(label);
  expect(html).toContain('href="/nodes/n/reverse-proxy/s/edit"');
  expect(html).toContain('aria-expanded="false"');
  expect(renderToStaticMarkup(<ConfigDiffView diff={changed} />)).not.toContain(
    "설정 수정",
  );
  expect(
    renderToStaticMarkup(<ConfigDiffView diff={changed} canEdit disabled />),
  ).not.toContain('href="/reverse-proxy');
  expect(html).not.toMatch(/>\s*→\s*</);
});

it("prefers Upstream names from the diff and keeps titled IDs for missing certificates", () => {
  const html = renderToStaticMarkup(
    <ConfigDiffView
      diff={{
        hasChanges: true,
        streams: [],
        upstreams: [{ key: "pool", label: "diff-pool", status: "changed", changes: [] }],
        servers: [{
          key: "s1",
          label: "api.test",
          status: "changed",
          changes: [
            { field: "upstreamId", before: null, after: "pool" },
            { field: "certificateId", before: "592827ea-deleted", after: "new-cert" },
          ],
        }],
      }}
      names={{ pool: "looked-up-pool", "new-cert": "와일드카드 (*.example.com)" }}
    />,
  );
  expect(html).not.toContain("looked-up-pool");
  expect(html).toMatch(/title="pool"[^>]*>diff-pool</);
  expect(html).toMatch(/title="592827ea-deleted"[^>]*>ID 592827ea</);
  expect(html).toMatch(/title="new-cert"[^>]*>와일드카드 \(\*\.example\.com\)</);
});

it.each([[false, "전체 설정 보기"], [true, "전체 설정 접기"]])("gives the arrow of all settings the same box closed and open: %s", (expanded, word) => {
  hooks.states = [expanded];
  const html = renderToStaticMarkup(<ConfigDiffView diff={{ ...diff, servers: [{
    key: "s", label: "name:80", status: "changed",
    changes: [{ field: "config", before: { redirectHttp: false }, after: { redirectHttp: true } }],
  }] }} />);
  const button = html.match(/<button[^>]*aria-expanded[^>]*>.*?<\/button>/)?.[0] ?? "";
  expect(button).toContain(word);
  expect(button).toContain(`<span class="${styles.chevron}${expanded ? ` ${styles.rotated}` : ""}">`);
});

// The class names above say nothing about the rules: Vitest does not read a CSS module.
it("keeps the arrow of all settings in a box of its own size, and only turns it when open", () => {
  const css = readFileSync(resolve(import.meta.dirname, "config-diff-view.module.css"), "utf8");
  const rule = (name: string) => css.match(new RegExp(`^\\.${name} \\{([^}]*)\\}`, "m"))?.[1]?.trim();
  expect(rule("chevron")).toBe("display: inline-flex;");
  expect(rule("rotated")).toBe("transform: rotate(180deg);");
});
