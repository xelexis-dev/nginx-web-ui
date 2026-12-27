import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const state = vi.hoisted(() => ({
  reads: [] as { kind: string; path: string; query?: unknown }[],
  probes: [] as { kind: string; path: string; query?: unknown }[],
  value: undefined as unknown,
  failure: false,
}));
const session = vi.hoisted(() => ({
  user: {
    id: "u1",
    role: "admin",
    email: "admin@example.test",
    requires2fa: false,
    totpEnabled: true,
    verificationRequired: false,
  },
}));
vi.mock("./api-client", async (original) => ({
  ...(await original<typeof import("./api-client")>()),
  readSession: async () => session,
  readView: async (route: string, query?: unknown) => {
    state.reads.push({ kind: "view", path: route, query });
    if (state.failure) throw new Error("failed read");
    return route.endsWith("/layout")
      ? { node: { name: "서울 운영 노드" } }
      : state.value;
  },
  apiRead: async (route: string) => {
    state.reads.push({ kind: "api", path: route });
    if (state.failure) throw new Error("failed read");
    return state.value;
  },
}));
vi.mock("./api-page", () => ({
  readPageView: async (route: string, query?: unknown) => {
    state.probes.push({ kind: "view", path: route, query });
    throw new Error("page-read-probe");
  },
  readRefusableView: async (route: string) => {
    state.probes.push({ kind: "view", path: route });
    throw new Error("page-read-probe");
  },
  readPageApi: async (route: string) => {
    state.probes.push({ kind: "api", path: route });
    throw new Error("page-read-probe");
  },
  // The same GET as `readPageApi`, with the revision taken from its response header.
  readPageWebhookEdit: async (route: string) => {
    state.probes.push({ kind: "api", path: route });
    throw new Error("page-read-probe");
  },
}));
vi.mock("./admin-api", async (original) => ({
  ...(await original<typeof import("./admin-api")>()),
  readAdminSession: async () => session,
}));
import { ShellRole } from "@/components/operations/shell-role";
import { breadcrumbMetadata, breadcrumbRoutes, renderBreadcrumbs } from "./breadcrumbs";

beforeEach(() => {
  state.reads = [];
  state.probes = [];
  state.value = undefined;
  state.failure = false;
});
const roots = [
  { dir: "(app)", prefix: "" },
  { dir: "admin", prefix: "/admin" },
  { dir: "(node)/nodes/[id]", prefix: "/nodes/[id]" },
];
async function pages(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith("@")) continue;
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await pages(target)));
    else if (entry.name === "page.tsx") found.push(target);
  }
  return found;
}
it("mirrors every real page in every shell, without slot catch-alls or extra pages", async () => {
  const patterns: string[] = [];
  for (const root of roots) {
    const dir = path.resolve(import.meta.dirname, "../app", root.dir);
    const real = (await pages(dir))
      .map((file) => path.relative(dir, file))
      .sort();
    const slot = path.join(dir, "@crumbs");
    const parallel = (await pages(slot))
      .map((file) => path.relative(slot, file))
      .sort();
    expect(parallel).toEqual(real);
    expect(parallel.some((file) => file.includes("..."))).toBe(false);
    expect(await readFile(path.join(dir, "default.tsx"), "utf8")).toContain(
      "notFound()",
    );
    expect(await readFile(path.join(slot, "default.tsx"), "utf8")).toContain(
      "return null",
    );
    for (const file of real) {
      const suffix =
        path.dirname(file) === "."
          ? ""
          : "/" + path.dirname(file).split(path.sep).join("/");
      patterns.push(root.prefix + suffix || "/");
    }
  }
  expect(Object.keys(breadcrumbRoutes).sort()).toEqual(patterns.sort());
  expect(patterns).toHaveLength(106);
});

const modules = import.meta.glob("../app/**/page.tsx");
const params = {
  id: "item-1",
  sid: "server-1",
  cid: "cert-1",
  upstreamId: "upstream-1",
  streamId: "stream-1",
  action: "download",
  logId: "log-1",
};
const query = {
  uncovered: "a.test",
  added: "1",
  tracking: "keep-only-if-page-reads-it",
};
const named = Object.entries(breadcrumbRoutes).filter(
  ([, route]) => "source" in route,
);
it.each(named)(
  "uses an existing page read for %s (no endpoint added for its crumb)",
  async (pattern, route) => {
    const root = pattern.startsWith("/nodes/[id]")
      ? "(node)"
      : pattern.startsWith("/admin")
        ? ""
        : "(app)";
    const pageFile = `../app/${root ? root + "/" : ""}${pattern === "/" ? "" : pattern.slice(1) + "/"}page.tsx`;
    const load = modules[pageFile];
    expect(load, pageFile).toBeDefined();
    const module = (await load!()) as {
      default: (props: unknown) => Promise<unknown>;
    };
    await module
      .default({
        params: Promise.resolve(params),
        searchParams: Promise.resolve(query),
      })
      .catch(() => undefined);
    const expected = ("source" in route ? route.source : "").replace(
      /\[([^\]]+)\]/g,
      (_, key: string) =>
        encodeURIComponent(params[key as keyof typeof params]),
    );
    const read = state.probes.find((probe) => probe.path === expected);
    expect(read, JSON.stringify(state.probes)).toBeDefined();
    expect(read?.kind).toBe(expected.startsWith("/api/") ? "api" : "view");
    expect(read?.query ?? {}).toEqual(
      "query" in route && route.query ? query : {},
    );
  },
);

// Next hands params to a page and to its crumbs still encoded.
const encodedParams = Object.fromEntries(
  Object.entries(params).map(([key, value]) => [
    key,
    key === "id" ? value : encodeURIComponent(`${value}/가 %2F`),
  ]),
);
const nodeResources = named.filter(([pattern]) => pattern.startsWith("/nodes/[id]/"));
it("knows every node page that shows one resource", () => {
  expect(nodeResources).toHaveLength(11);
});
it.each(nodeResources)(
  "keeps the encoded resource ID of %s as it is in the page read, the crumb read and the link",
  async (pattern, route) => {
    const fill = (path: string) =>
      path.replace(/\[([^\]]+)\]/g, (_, key: string) => encodedParams[key]!);
    const expected = fill("source" in route ? route.source : "");
    const module = (await modules[`../app/(node)${pattern}/page.tsx`]!()) as {
      default: (props: unknown) => Promise<unknown>;
    };
    const props = { params: Promise.resolve(encodedParams), searchParams: Promise.resolve({}) };
    await module.default(props).catch(() => undefined);
    expect(state.probes.map((probe) => probe.path)).toContain(expected);
    state.reads = [];
    state.value = {
      ok: true,
      data: {
        server: { serverName: "node.test" },
        upstream: { name: "backend" },
        stream: { listen: 5432, protocol: "tcp" },
        certificate: { alias: "운영 인증서" },
        iso: "2026-11-11T09:00:00Z",
        log: { action: "node:pair" },
      },
    };
    const html = renderToStaticMarkup(await renderBreadcrumbs(pattern as keyof typeof breadcrumbRoutes, props));
    expect(state.reads.map((read) => read.path)).toContain(expected);
    if (/\/(?:edit|replace)$/.test(pattern))
      expect(html).toContain(`href="${fill(pattern.replace(/\/(?:edit|replace)$/, ""))}"`);
  },
);

it.each([
  [
    "/reverse-proxy/[id]",
    { server: { serverName: "api.example.test other.test" } },
    "api.example.test",
  ],
  [
    "/reverse-proxy/upstreams/[id]/edit",
    { upstream: { name: "backend" } },
    "backend",
  ],
  ["/stream/[id]", { stream: { listen: 5432, protocol: "udp" } }, "5432/UDP"],
  [
    "/certificates/[id]",
    { data: { alias: "운영 인증서", domains: { primary: "api.test" } } },
    "운영 인증서",
  ],
  [
    "/certificates/[id]/edit",
    { certificate: { alias: "", domains: ["api.test"] } },
    "api.test",
  ],
  ["/audit/[id]", { log: { action: "설정 적용" } }, "설정 적용"],
  ["/admin/oauth/[id]", { name: "회사 OIDC" }, "회사 OIDC"],
  [
    "/admin/notifications/mail/[id]",
    { label: "", address: "ops@example.test" },
    "ops@example.test",
  ],
  [
    "/admin/notifications/webhooks/[id]/edit",
    { name: "운영 알림" },
    "운영 알림",
  ],
  [
    "/admin/users/[id]",
    { email: "member@example.test" },
    "member@example.test",
  ],
  ["/admin/users/[id]", { displayName: " 김하늘 ", email: "sky@example.com" }, "김하늘"],
  ["/admin/users/[id]", { id: "u1", displayName: null, email: null }, "(이름 없음)"],
  ["/account/tokens/[id]", { name: "자동화" }, "자동화"],
  ["/account/passkeys/[id]/edit", { passkey: { name: "노트북" } }, "노트북"],
] as const)(
  "renders the page's visible resource name for %s",
  async (pattern, value, name) => {
    state.value = value;
    const html = renderToStaticMarkup(
      await renderBreadcrumbs(pattern, { params: Promise.resolve(params) }),
    );
    expect(html).toContain('aria-label="경로"');
    expect(html).toContain(name);
    expect(html).toContain(`title="${name}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain(pattern.endsWith("/edit") ? "수정" : "상세");
    expect(state.reads).toHaveLength(1);
  },
);
it.each([
  ["/history/[id]", { snapshot: { label: "배포 전" }, iso: "2026-11-11T09:00:00Z" }],
  ["/history/[id]", { snapshot: { label: "apply @ 2026-11-11T09:00:01.250Z" }, iso: "2026-11-11T09:00:00Z" }],
  ["/history/[id]", { snapshot: { label: null }, iso: "2026-11-11T09:00:00Z" }],
  ["/admin/backups/[id]", { createdAt: "2026-11-11T09:00:00Z" }],
] as const)("names %s by its time without a zone label", async (pattern, value) => {
  state.value = value;
  const html = renderToStaticMarkup(
    await renderBreadcrumbs(pattern, { params: Promise.resolve(params) }),
  );
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toMatch(/<time[^>]*>2026-11-11 18:00:00<\/time>/);
  expect(html).not.toContain("배포 전");
  expect(html).not.toContain("apply @");
  expect(state.reads).toHaveLength(1);
});
it("reuses node layout metadata and the node page's nested response without a second name endpoint", async () => {
  state.value = {
    ok: true,
    data: { server: { server: { serverName: "node.test extra.test" } } },
  };
  const html = renderToStaticMarkup(
    await renderBreadcrumbs("/nodes/[id]/reverse-proxy/[sid]/edit", {
      params: Promise.resolve(params),
    }),
  );
  expect(html).toContain("서울 운영 노드");
  expect(html).toContain("node.test");
  expect(state.reads.map((r) => r.path)).toEqual([
    "/nodes/item-1/layout",
    "/nodes/item-1/reverse-proxy/server-1/edit",
  ]);
});
it.each([
  [
    "/certificates/[id]/replace",
    { data: { alias: "운영 인증서", domains: { primary: "api.test" } } },
    '<a title="운영 인증서" href="/certificates/item-1">',
  ],
  [
    "/nodes/[id]/certificates/[cid]/replace",
    { ok: true, data: { certificate: { certificate: { alias: "", domains: ["node.test"] } } } },
    '<a title="node.test" href="/nodes/item-1/certificates/cert-1">',
  ],
] as const)("names the certificate between 인증서 and 교체 at %s", async (pattern, value, link) => {
  state.value = value;
  const html = renderToStaticMarkup(
    await renderBreadcrumbs(pattern, { params: Promise.resolve(params) }),
  );
  expect(html).toContain(link);
  expect(html).toMatch(/<span aria-current="page"[^>]*>교체<\/span>/);
  expect(html).not.toContain("상세");
});
it("reads certificate query parameters only where the page itself sends them", async () => {
  state.value = { data: { alias: "인증서" } };
  await renderBreadcrumbs("/certificates/[id]", {
    params: Promise.resolve(params),
    searchParams: Promise.resolve(query),
  });
  expect(state.reads[0]?.query).toEqual(query);
  state.reads = [];
  state.value = { server: { serverName: "api.test" } };
  await renderBreadcrumbs("/reverse-proxy/[id]", {
    params: Promise.resolve(params),
    searchParams: Promise.resolve(query),
  });
  expect(state.reads[0]?.query).toBeUndefined();
});
it("failed reads leave only group/item crumbs and never redirect or expose an unknown object", async () => {
  state.failure = true;
  const html = renderToStaticMarkup(
    await renderBreadcrumbs("/reverse-proxy/[id]/edit", {
      params: Promise.resolve(params),
    }),
  );
  expect(html).toContain("구성");
  expect(html).toContain("리버스 프록시");
  expect(html).not.toContain("수정");
  const userCrumbs = renderToStaticMarkup(
    await renderBreadcrumbs("/admin/users/[id]", { params: Promise.resolve(params) }),
  );
  expect(userCrumbs).not.toContain("(이름 없음)");
  state.failure = false;
  state.value = { name: { secret: "must-never-print" } };
  expect(
    renderToStaticMarkup(
      await renderBreadcrumbs("/admin/tokens/[id]", {
        params: Promise.resolve(params),
      }),
    ),
  ).not.toContain("must-never-print");
});

it("renders the separate password page breadcrumb without any data read", async () => {
  const html = renderToStaticMarkup(
    await renderBreadcrumbs("/account/password"),
  );
  expect(html).toContain('href="/account"');
  expect(html).toContain('aria-current="page"');
  expect(html).toContain("비밀번호 변경");
  expect(state.reads).toEqual([]);
});

it.each([
  ["/nodes/new", "연결"],
  ["/account/passkeys/new", "등록"],
] as const)("ends the trail of %s with the verb of its title", async (pattern, action) => {
  const html = renderToStaticMarkup(await renderBreadcrumbs(pattern));
  expect(html).toContain(`aria-current="page" title="${action}">${action}</span>`);
  expect(html).not.toContain("새로 만들기");
});

it("names the new backup key page 「새 키」 like its title, without an API read", async () => {
  const html = renderToStaticMarkup(await renderBreadcrumbs("/admin/backups/keys/new"));
  expect(html).toContain('aria-current="page" title="새 키">새 키</span>');
  expect(html).not.toContain("새 키 만들기");
  expect(state.reads).toEqual([]);
});

it.each([
  ["/admin/backups/keys/[id]", null],
  ["/admin/backups/keys/[id]/export", "내보내기"],
  ["/admin/backups/keys/[id]/retire", "폐기"],
] as const)("uses the visible backup key ID for %s without an API read", async (pattern, action) => {
  const id = "3894a104-689c-4388-875d-17b13d8206ed";
  const html = renderToStaticMarkup(
    await renderBreadcrumbs(pattern, { params: Promise.resolve({ id }) }),
  );
  if (action) {
    expect(html).toContain(`<a title="${id}" href="/admin/backups/keys/${id}">${id}</a>`);
    expect(html).toContain(`aria-current="page" title="${action}">${action}</span>`);
  } else {
    expect(html).toContain(`aria-current="page" title="${id}">${id}</span>`);
  }
  expect(state.reads).toEqual([]);
});

it.each([
  ["/admin", "대시보드"],
  ["/admin/users", "사용자"],
  ["/admin/backups/keys/new", "백업"],
] as const)("starts the %s breadcrumbs at the admin dashboard", async (path, label) => {
  const html = renderToStaticMarkup(await renderBreadcrumbs(path));
  expect(html).toContain('href="/admin">관리자 패널</a>');
  expect(html).toContain(label);
  expect(html).not.toContain('title="설정"');
});

it.each(["editor", "viewer"] as const)("writes the trail of a refused admin page as text for %s", async (role) => {
  const inShell = async (pattern: keyof typeof breadcrumbRoutes, value: typeof role | "admin") => renderToStaticMarkup(
    <ShellRole.Provider value={value}>{await renderBreadcrumbs(pattern, { params: Promise.resolve(params) })}</ShellRole.Provider>,
  );
  // The API refuses the name to this role as well.
  state.failure = true;
  for (const pattern of ["/admin/users", "/admin/users/new", "/admin/users/[id]/edit", "/admin/backups/keys/[id]/export"] as const) {
    const html = await inShell(pattern, role);
    expect(html).toContain('<span title="관리자 패널">관리자 패널</span>');
    expect(html).not.toContain("<a");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(await inShell(pattern, "admin")).toContain('href="/admin">관리자 패널</a>');
  }
  // A list of the gateway opens for every role, so its link stays above a refused form.
  expect(await inShell("/reverse-proxy/new", role)).toContain('href="/reverse-proxy"');
});

it("uses the same authorized record and node reads as the breadcrumb slot", async () => {
  const pattern = "/nodes/[id]/reverse-proxy/[sid]";
  const props = { params: Promise.resolve({ id: "edge", sid: "server" }) };
  state.value = { ok: true, data: { server: { serverName: "app.example.com extra.example.com" } } };
  await renderBreadcrumbs(pattern, props);
  const crumbReads = state.reads.splice(0);
  await expect(breadcrumbMetadata(pattern, "리버스 프록시", props))
    .resolves.toEqual({ title: "app.example.com · 서울 운영 노드" });
  expect(state.reads).toEqual(crumbReads);
});

it("uses the general screen name when the node response does not grant record access", async () => {
  const props = { params: Promise.resolve({ id: "edge", sid: "server" }) };
  state.value = { ok: false, data: { server: { serverName: "private.example.com" } } };
  await expect(breadcrumbMetadata("/nodes/[id]/reverse-proxy/[sid]", "리버스 프록시", props))
    .resolves.toEqual({ title: "리버스 프록시 · 서울 운영 노드" });

  state.failure = true;
  await expect(breadcrumbMetadata("/nodes/[id]/reverse-proxy/[sid]", "리버스 프록시", props))
    .resolves.toEqual({ title: "리버스 프록시" });
});
