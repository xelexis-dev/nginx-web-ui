import { expect, it, vi } from "vitest";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { ToastProvider } from "@/components/notifications/toast-provider";
import type { ComponentProps, ReactNode, SetStateAction } from "react";
import type { ButtonProps } from "@repo/ui";
const renderToStaticMarkup = (node: ReactNode) =>
  renderMarkup(<ToastProvider>{node}</ToastProvider>);
import type { NodeActionState } from "@/lib/node-action-state";
import type { SummaryItem } from "./summary-rail";

// Category cards retain one draft; submit always uses canonical per-route targets.
const mocks = vi.hoisted(() => ({
  state: { ok: false } as NodeActionState,
  pending: false,
  /** Set only while a test drives the summary dialog; `open` then outlives a render. */
  sheet: undefined as { open: boolean } | undefined,
  openSheet: undefined as ButtonProps["onClick"],
  closeSheet: undefined as ButtonProps["onClick"],
  /** What the form hands to the rail, and the refs of the last render: no browser fills them here. */
  errors: [] as SummaryItem[],
  refs: [] as { current: unknown }[],
}));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useActionState: () => [mocks.state, () => undefined, mocks.pending],
    useRef(initial: unknown) {
      const ref = react.useRef(initial);
      mocks.refs.push(ref);
      return ref;
    },
    useState(initial: unknown) {
      const sheet = initial === false ? mocks.sheet : undefined;
      const own = react.useState(sheet ? sheet.open : initial);
      if (!sheet) return own;
      return [own[0], (next: SetStateAction<boolean>) => {
        sheet.open = typeof next === "function" ? next(sheet.open) : next;
      }];
    },
  };
});
vi.mock("@repo/ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("@repo/ui")>();
  return {
    ...ui,
    Button(props: ButtonProps) {
      if (props["aria-haspopup"] === "dialog") mocks.openSheet = props.onClick;
      if (props["aria-label"] === "요약 닫기") mocks.closeSheet = props.onClick;
      return <ui.Button {...props} />;
    },
  };
});
vi.mock("./summary-rail", async (importOriginal) => {
  const rail = await importOriginal<typeof import("./summary-rail")>();
  return {
    ...rail,
    SummaryRail(props: ComponentProps<typeof rail.SummaryRail>) {
      mocks.errors = props.errors;
      return <rail.SummaryRail {...props} />;
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { IdentityStrip } from "./form-views/identity-strip";
import { ServerForm } from "./server-form";
import { SummaryRail } from "./summary-rail";
import { locationError, routeNumber } from "./form-views/routes-view";
import { newLocationInput } from "./server-form-vm";

const render = () =>
  renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.createServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      cancelHref="/reverse-proxy"
    />,
  );

it("keeps all category cards mounted inside one per-route form", () => {
  mocks.state = { ok: false };
  const html = render();
  expect((html.match(/role="tab"/g) ?? []).length).toBe(0);
  expect((html.match(/role="tabpanel"/g) ?? []).length).toBe(0);
  for (const id of [
    "identity",
    "https",
    "access",
    "routes-card",
    "cache",
    "gzip",
    "common",
  ])
    expect(html).toContain(`id="server-form-${id}"`);
  expect(html).toContain('name="targetMode" value="locations"');
  expect(html).not.toContain('name="proxyPass"');
  expect(html).toContain('name="serverName"');
  expect(html).toContain('id="ip-mode"');
  // On a narrow screen the summary opens in a dialog: its button says so and tells whether it is open.
  expect(html.match(/<button[^>]*>한눈에 보기<\/button>/)?.[0]).toMatch(
    /aria-haspopup="dialog" aria-expanded="false"/,
  );
});
it("tells at the button 「한눈에 보기」 when the summary is open and when it is closed again", () => {
  mocks.sheet = { open: false };
  try {
    const expanded = () =>
      renderMarkup(
        <SummaryRail items={[]} errors={[]} pending={false} cancelHref="/reverse-proxy" submitLabel="저장" />,
      ).match(/aria-haspopup="dialog" aria-expanded="(true|false)"/)?.[1];
    expect(expanded()).toBe("false");
    mocks.openSheet!({} as never);
    expect(expanded()).toBe("true");
    mocks.closeSheet!({} as never);
    expect(expanded()).toBe("false");
  } finally {
    mocks.sheet = undefined;
  }
});
it("announces all field failures in the summary and each owning view", () => {
  mocks.state = {
    ok: false,
    fieldErrors: {
      listen: "예약된 포트입니다.",
      serverName: "도메인을 입력하세요.",
      certificateId: "인증서가 없습니다.",
      realIp: "범위가 비었습니다.",
    },
  };
  const html = render();
  expect(html).toContain("입력 오류 4개");
  for (const message of Object.values(mocks.state.fieldErrors!))
    expect(html).toContain(message);
});
it("leads to the section when the field of an error is gone", () => {
  // Refused for its HTTPS port; then the certificate was taken out, and the port with it.
  mocks.state = { ok: false, fieldErrors: { tlsPort: "포트 오류" } };
  mocks.refs = [];
  const html = render();
  expect(html).not.toContain('id="server-tls-port"');
  expect(html).toContain('id="server-form-https"');

  const section = { matches: () => true, parentElement: null, scrollIntoView: vi.fn(), focus: vi.fn() };
  const form = { querySelector: (selector: string) => (selector === "#server-form-https" ? section : null) };
  for (const ref of mocks.refs) ref.current = form;
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  try {
    mocks.errors.find((item) => item.value === "포트 오류")!.onJump();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(section.focus).toHaveBeenCalledOnce();
});
// A node that is not updated yet still answers with the old word.
it.each(["location", "경로"])(
  "names the path once on the selected card and in the summary for 「%s 1」",
  (word) => {
    mocks.state = {
      ok: false,
      fieldErrors: {
        locations: `${word} 1 (/): Invalid proxy_pass target: "broken"`,
      },
    };
    const html = render();
    // Rail, sheet and the field itself.
    expect(
      html.match(/경로 1 \(\/\): Invalid proxy_pass target:/g)?.length,
    ).toBe(3);
    expect(html).not.toContain("location 1 (");
    expect(html).not.toContain("경로 1 · / —");
  },
);
it("reads a path number only at the start of a message", () => {
  expect(routeNumber("경로 1 (/): Upstream을 선택하세요.")).toBe(1);
  expect(routeNumber("location 12 (/b): upstream을 선택하세요.")).toBe(12);
  expect(routeNumber("경로를 최소 1개 추가하세요.")).toBeUndefined();
  expect(routeNumber("이 서버의 경로 1 을 확인하세요.")).toBeUndefined();
  expect(locationError({ locations: "경로 12 (/b): 대상" }, 0)).toBeUndefined();
  expect(locationError({ locations: "경로 12 (/b): 대상" }, 11)).toBe("경로 12 (/b): 대상");
  expect(locationError({ locations: "location 2 (/b): 대상" }, 1)).toBe("경로 2 (/b): 대상");
});
it("lists wrong fields in the order of the page, routes by number and path first", () => {
  // The API answers in alphabetical order.
  mocks.state = {
    ok: false,
    fieldErrors: Object.fromEntries([
      "cache", "certificateId", "gzip", "http2", "ipAccess", "listen",
      "locations.10.path", "locations.2.path", "locations.2.proxyPass",
      "realIp", "serverDirectives", "serverName", "tlsPort",
    ].map((name) => [name, `[${name}]`])),
  };
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.updateServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      cancelHref="/reverse-proxy/s1"
      defaultValues={{
        id: "s1", serverName: "a.test", listen: 80, upstreamId: null, proxyPass: null,
        locations: Array.from({ length: 11 }, (_, index) => ({ ...newLocationInput(), path: `/${index}`, mode: "direct" as const })),
      }}
    />,
  );
  const list = html.slice(html.indexOf("입력 오류 13개"));
  const names = [...list.matchAll(/\[([\w.]+)\]/g)].map(([, name]) => name).slice(0, 13);
  expect(names).toEqual([
    "serverName", "listen", "certificateId", "tlsPort", "http2", "ipAccess", "realIp",
    "locations.2.path", "locations.2.proxyPass", "locations.10.path",
    "cache", "gzip", "serverDirectives",
  ]);
});
it("leaves the label out of the summary when the message already names the field", () => {
  mocks.state = {
    ok: false,
    fieldErrors: {
      serverName: "server_name을 입력하세요.",
      locations: "경로를 최소 1개 추가하세요.",
      listen: "3001은 관리 화면이 쓰는 포트라 사용할 수 없습니다.",
    },
  };
  const html = render();
  const summary = html.slice(html.indexOf("입력 오류 3개"));
  expect(summary).toContain("<button type=\"button\">server_name을 입력하세요.</button>");
  expect(summary).toContain("<button type=\"button\">경로를 최소 1개 추가하세요.</button>");
  expect(summary).toMatch(/listen \(포트\) — (?:<!-- -->)?3001은 관리 화면이 쓰는 포트라/);
});

import { toServerFormValues } from "./server-form-vm";
function posted(html: string, name: string) {
  const raw = new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(html)?.[1];
  return raw
    ? JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&"))
    : undefined;
}
it.each([
  undefined,
  [],
  [
    { name: "proxy_read_timeout", args: ["300s"] },
    { name: "proxy_set_header", args: ["Host", "$host"] },
  ],
])(
  "carries the actual legacy directive shape through the UI: %j",
  (directives) => {
    mocks.state = { ok: false };
    const config =
      directives === undefined
        ? { proxyPass: "http://127.0.0.1:3000" }
        : {
            proxyPass: "http://127.0.0.1:3000",
            locationDirectives: directives,
          };
    const values = toServerFormValues(
      {
        id: "s",
        version: "v1",
        serverName: "app.example.com",
        listen: 80,
        enabled: true,
        upstreamId: null,
        certificateId: null,
        config,
      },
      [],
    );
    const html = renderToStaticMarkup(
      <ServerForm
        action={{ id: "reverse-proxy.updateServer", args: [] }}
        upstreams={[]}
        certificates={[]}
        defaultValues={values}
        cancelHref="/reverse-proxy/s"
      />,
    );
    expect(posted(html, "locations")[0].directives).toEqual(directives ?? null);
    expect(posted(html, "serverDirectives")).toBeNull();
    expect(html).toContain("저장하면 이 서버가 경로별 형식으로 바뀝니다");
    if (directives === undefined)
      expect(html).toContain("기존 기본값 (디렉티브 없음)");
  },
);
it("shows a dangling ID in both the route and summary without posting a stale ID", () => {
  mocks.state = { ok: false };
  const values = toServerFormValues(
    {
      id: "s",
      serverName: "app.example.com",
      listen: 80,
      enabled: true,
      upstreamId: null,
      certificateId: null,
      config: { locations: [{ path: "/", upstreamId: "gone" }] },
    },
    [],
  );
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.updateServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      defaultValues={values}
      cancelHref="/reverse-proxy/s"
    />,
  );
  expect(
    html.match(/연결된 Upstream을 찾을 수 없습니다/g)?.length,
  ).toBeGreaterThanOrEqual(3);
  expect(posted(html, "locations")[0].upstreamId).toBe("");
  expect(html).not.toContain('value="gone"');
});

it("shows the node's save target in the summary", () => {
  mocks.state = { ok: false };
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "node.createNodeServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      nodeName="node-seoul"
      target={{ kind: "node", id: "n", name: "admin" }}
      cancelHref="/nodes/n/reverse-proxy"
    />,
  );
  expect(html).toContain("저장 대상: admin");
  expect(html).toContain("node-seoul");
});

import { directivesToState } from "@repo/presentation/nginx/directive-state";
it("closed directive rows show current values and header names without header values", () => {
  mocks.state = { ok: false };
  const directives = directivesToState([
    {
      name: "proxy_set_header",
      args: ["Authorization", "request-token-secret"],
    },
    { name: "add_header", args: ["X-Auth", "response-token-secret"] },
    { name: "proxy_read_timeout", args: ["73s"] },
    { name: "rewrite", args: ["^/old/(.*)$", "/new/$1", "last"] },
    { name: "return", args: ["204"] },
  ]);
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.updateServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      defaultValues={{
        serverName: "app.example.com",
        listen: 80,
        upstreamId: null,
        proxyPass: null,
        locations: [
          {
            path: "/",
            mode: "direct",
            upstreamId: "",
            proxyPass: "http://127.0.0.1:3000",
            directives,
          },
        ],
      }}
      cancelHref="/reverse-proxy/s"
    />,
  );
  const closed = [...html.matchAll(/<summary>(.*?)<\/summary>/gs)]
    .map((match) => match[1])
    .join(" ");
  for (const shown of [
    "Authorization",
    "X-Auth",
    "73s",
    "^/old/(.*)$",
    "1줄",
    "return",
  ])
    expect(closed).toContain(shown);
  expect(closed).not.toContain("request-token-secret");
  expect(closed).not.toContain("response-token-secret");
});

it.each(["local", "node"])(
  "keeps a general %s save failure visible in rail, bar and sheet",
  (kind) => {
    const message =
      "다른 사용자가 이 설정을 변경했습니다. 입력 내용을 복사한 뒤 다시 여세요.";
    mocks.state =
      kind === "local"
        ? { ok: false, error: message }
        : {
            ok: false,
            nodeError: {
              failure: { kind: "conflict", message },
              nodeId: "node-a",
              retryHref: "/nodes/node-a/reverse-proxy/s/edit",
              listHref: "/nodes/node-a/reverse-proxy",
            },
          };
    const html = render();
    expect(html).toContain(message);
    expect(html).toContain('aria-label="저장 오류"');
    expect(html.match(/저장하지 못했습니다/g)?.length).toBe(3);
    expect(html.match(/오류 확인/g)?.length).toBe(3);
  },
);

it("names the reason beside the fields when the save never left the gateway", () => {
  const message = "노드에 연결할 수 없습니다. 주소와 인증서 신뢰 설정을 확인하세요.";
  mocks.state = {
    ok: false,
    error: message,
    nodeError: {
      failure: { kind: "unreachable", message },
      outcome: "not_sent",
      nodeId: "node-a",
      retryHref: "/nodes/node-a/reverse-proxy/s/edit",
      listHref: "/nodes/node-a/reverse-proxy",
    },
  };
  const html = render();
  expect(html).toContain('aria-label="저장 오류"');
  expect(html).toContain("저장하지 않았습니다");
  expect(html).toContain(message);
  expect(html).not.toContain("저장 결과를 확인할 수 없습니다");
  expect(html.match(/저장하지 못했습니다\./g)?.length).toBe(3);
});

it.each([
  ["a node that cannot be reached", { nodeError: { failure: { kind: "unreachable", message: "노드에 연결할 수 없습니다." } } }],
  ["an answer of a node that cannot be used", { nodeError: { failure: { kind: "node_error", message: "노드가 예상과 다른 응답을 보냈습니다." } } }],
  ["no answer in time", { error: "정해진 시간 안에 응답이 없어 요청을 중단했습니다.", timedOut: true }],
] as const)("says above 「저장」 too that the result is not known: %s", (_, failed) => {
  mocks.state = {
    ok: false,
    ...("nodeError" in failed
      ? { nodeError: { ...failed.nodeError, nodeId: "node-a", retryHref: "/nodes/node-a/reverse-proxy/s/edit", listHref: "/nodes/node-a/reverse-proxy" } }
      : failed),
  };
  const html = render();
  expect(html.match(/<span>저장 결과를 확인할 수 없습니다\.<\/span>/g)?.length).toBe(3);
  expect(html.match(/오류 확인/g)?.length).toBe(3);
  expect(html).not.toContain("저장하지 못했습니다");
  expect(html).not.toContain("저장하지 않았습니다");
});

it("keeps validation failures routed to fields without a competing general-error jump", () => {
  mocks.state = {
    ok: false,
    error: "입력값이 올바르지 않습니다.",
    fieldErrors: { locations: "경로 1 (/): 대상이 없습니다." },
  };
  const html = render();
  expect(html).toContain("입력 오류 1개");
  expect(html).not.toContain("저장하지 못했습니다");
  expect(html).not.toContain('aria-label="저장 오류"');
  expect(html).not.toContain("입력값이 올바르지 않습니다.");
});

it("locks editable controls and custom menus during submission", () => {
  mocks.state = { ok: false };
  mocks.pending = true;
  try {
    const html = render();
    const fieldset = html.match(/<fieldset[^>]*>/)?.[0];
    expect(fieldset).toContain('disabled=""');
    expect(fieldset).toContain('inert=""');
    expect(html.match(/<form[^>]*>/)?.[0]).toContain('aria-busy="true"');
  } finally {
    mocks.pending = false;
  }
});

it.each([
  [0, 0],
  [3600, 3600],
  [Number.NaN, 63072000],
])(
  "serializes HSTS max-age %s as %s without changing the TLS payload shape",
  (maxAge, expected) => {
    mocks.state = { ok: false };
    const html = renderToStaticMarkup(
      <ServerForm
        action={{ id: "reverse-proxy.createServer", args: [] }}
        upstreams={[]}
        certificates={[]}
        cancelHref="/reverse-proxy"
        defaultValues={{
          serverName: "hsts.example.test",
          listen: 80,
          upstreamId: null,
          proxyPass: "http://192.0.2.1",
          certificateId: "cert-a",
          tlsOptions: {
            hsts: {
              enabled: true,
              maxAge,
              includeSubDomains: false,
              preload: false,
            },
          },
        }}
      />,
    );
    const value = html.match(/name="tlsOptions" value="([^"]*)"/)?.[1];
    expect(value).toBeDefined();
    expect(JSON.parse(value!.replaceAll("&quot;", '"'))).toEqual({
      http2: false,
      hsts: {
        enabled: true,
        maxAge: expected,
        includeSubDomains: false,
        preload: false,
      },
      preferServerCiphers: false,
    });
  },
);

it("keeps every location draft mounted while blocks may collapse independently", () => {
  mocks.state = { ok: false };
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.updateServer", args: [] }}
      upstreams={[]}
      certificates={[]}
      cancelHref="/reverse-proxy/s"
      defaultValues={{
        serverName: "blocks.example.test",
        listen: 80,
        upstreamId: null,
        proxyPass: null,
        locations: ["/", "/assets/"].map((path) => ({
          path,
          mode: "direct",
          upstreamId: "",
          proxyPass: "http://app.test:9000",
          directives: directivesToState([]),
        })),
      }}
    />,
  );
  for (const index of [0, 1])
    expect(html).toContain(`id="route-proxy-${index}"`);
  expect(html.match(/<div id="route-block-0-body"[^>]*>/)?.[0]).not.toContain(
    "hidden",
  );
  expect(html.match(/<div id="route-block-1-body"[^>]*>/)?.[0]).toContain(
    'hidden=""',
  );
  expect(html).toContain('aria-label="경로 1 아래로 이동"');
  expect(html).toContain('aria-label="경로 2 위로 이동"');
  expect(
    posted(html, "locations").map((route: { path: string }) => route.path),
  ).toEqual(["/", "/assets/"]);
});

it("uses visible field labels in the rail and puts sheet errors before summary facts", () => {
  mocks.state = { ok: false, fieldErrors: { listen: "예약된 포트입니다.", certificateId: "인증서를 확인하세요." } };
  const html = render();
  expect(html).toContain("listen (포트) — 예약된 포트입니다.");
  expect(html).not.toContain("인증서 — ");
  expect(html).toContain("인증서를 확인하세요.");
  expect(html).not.toContain("certificateId —");
  const sheet = html.slice(html.indexOf("<dialog"));
  expect(sheet).toMatch(/입력 오류 2개[\s\S]*<dt>저장 위치<\/dt>/);
});

it("sums up the listeners under the server name without a particle after the port", () => {
  const strip = (props: { https: boolean; redirectHttp: boolean }) =>
    renderToStaticMarkup(
      <IdentityStrip serverName="app.test" onServerNameChange={() => {}} listen="80" onListenChange={() => {}}
        tlsPort="443" certificate="app.test" onTls={() => {}} uncovered={0} {...props} />,
    );
  expect(strip({ https: false, redirectHttp: false })).toContain("<span>HTTP :80 수신</span>");
  expect(strip({ https: true, redirectHttp: true })).toContain("<span>HTTPS :443 · app.test · HTTP :80 리다이렉트</span>");
  expect(strip({ https: true, redirectHttp: false })).toContain("<span>HTTPS :443 · app.test · HTTP :80 사용 안 함</span>");
});
