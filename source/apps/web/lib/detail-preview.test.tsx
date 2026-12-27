import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ read: vi.fn(), shell: vi.fn() }));
vi.mock("@/lib/api-page", () => ({ readPageView: mocks.read }));
vi.mock("@/lib/operations-shell-data", () => ({ readOperationsShellData: mocks.shell }));
vi.mock("@repo/presentation/nginx", () => { throw new Error("nginx runtime must stay in API"); });
vi.mock("@repo/db", () => { throw new Error("DB runtime must stay in API"); });
import ServerPage from "@/app/(app)/reverse-proxy/[id]/page";
import StreamPage from "@/app/(app)/stream/[id]/page";
import TemplatesPage from "@/app/(app)/reverse-proxy/templates/page";
import { ServerDetail } from "@/components/reverse-proxy/server-detail";
import { StreamDetail } from "@/components/streams/stream-detail";
import { configPreview } from "./config-preview";
const UNREAD = "적용 상태를 읽지 못했습니다";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.shell.mockReset().mockResolvedValue({ available: false });
});
it("template gallery reads API previews and respects API write permission",async()=>{
  const previews=Object.fromEntries(["nexus","nexus-docker","nexus-combined","gitlab","gitlab-registry"].map(id=>[id,{config:`# api template ${id}`,error:null}]));
  mocks.read.mockResolvedValue({canWrite:false,previews});const html=renderToStaticMarkup(await TemplatesPage());
  expect(mocks.read).toHaveBeenLastCalledWith("/reverse-proxy/templates");expect(html).toContain("# api template nexus</span>");expect(html).not.toContain("# api template nexus-combined");expect(html).toContain("GitLab Container Registry");expect(html).not.toContain("이 템플릿으로 생성");
});
it("local detail pages display API-rendered previews including target certificate paths", async () => {
  mocks.read.mockResolvedValueOnce({server:{id:"s",serverName:"example.test",listen:80,enabled:true,config:{},upstreamId:null,certificateId:null},upstreams:[],certificates:[],canWrite:false,selfProxyNotice:false,preview:{config:"ssl_certificate /api-instance/certs/c/fullchain.pem;",error:null}});
  const server=renderToStaticMarkup(await ServerPage({params:Promise.resolve({id:"s"})}));
  expect(server).toContain("/api-instance/certs/c/fullchain.pem");expect(mocks.read).toHaveBeenLastCalledWith("/reverse-proxy/s");
  mocks.read.mockResolvedValueOnce({stream:{id:"l",listen:9000,protocol:"tcp",proxyPass:"127.0.0.1:99",enabled:false},canWrite:false,preview:{config:"# rendered by Rust\nserver { listen 9000; }",error:null}});
  const stream=renderToStaticMarkup(await StreamPage({params:Promise.resolve({id:"l"})}));
  expect(stream).toContain("# rendered by Rust");expect(stream).toContain("비활성");expect(mocks.read).toHaveBeenLastCalledWith("/stream/l");
});
it.each([
  { kind: "servers", enabled: true },
  { kind: "streams", enabled: true },
  { kind: "servers", enabled: false },
  { kind: "streams", enabled: false },
])("only shows the skipped notice for an enabled $kind record ($enabled)", async ({ kind, enabled }) => {
  const diff = { servers: [], streams: [], upstreams: [], hasChanges: true, [kind]: [
    { key: "record", label: "record", status: "skipped", reason: "nginx -t: 대상 없음", changes: [] },
  ] };
  mocks.shell.mockResolvedValue({ available: true, pendingDiff: diff });
  mocks.read.mockResolvedValue({
    server: { id: "record", serverName: "example.test", listen: 80, enabled, config: {}, upstreamId: null, certificateId: null },
    stream: { id: "record", listen: 5432, protocol: "tcp", proxyPass: "database.test:5432", enabled },
    upstreams: [], certificates: [], canWrite: false,
    unresolvedTargets: [{ host: "database.test", port: 5432, where: "proxy_pass" }],
  });
  const page = kind === "servers" ? ServerPage : StreamPage;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ id: "record" }) }));
  expect(mocks.shell).toHaveBeenCalledExactlyOnceWith();
  expect(html).not.toContain("미적용");
  expect(html).not.toContain("적용 제외:");
  expect(html).not.toContain(UNREAD);
  if (enabled) {
    expect(html).toContain(">확인 필요<");
    expect(html).toContain("이 항목은 지금 동작하지 않습니다.<br/>nginx -t: 대상 없음");
    expect(html.indexOf("적용에서 제외됨")).toBeLessThan(html.indexOf("지금 주소를 찾지 못한 대상 이름"));
  } else {
    expect(html).toContain(">비활성<");
    expect(html).not.toContain("적용에서 제외됨");
    expect(html).not.toContain("이 항목은 지금 동작하지 않습니다.");
  }
});

it.each([
  { status: "issued", expiresAt: "2000-01-01T00:00:00Z", label: "확인 필요", title: "인증서 만료됨", redundant: null, facts: 0 },
  { status: "issued", source: "manual", issuedAt: "2999-01-01T00:00:00Z", expiresAt: "2999-04-01T00:00:00Z", label: "주의", title: "인증서 유효 기간 전", redundant: null, facts: 0 },
  { status: "issued", applyRetry: "renew", expiresAt: "2999-04-01T00:00:00Z", label: "주의", title: "인증서 갱신 적용 재시도 중", redundant: null, facts: 0 },
  { status: "issued", applyRetry: "replace", expiresAt: "2999-04-01T00:00:00Z", label: "주의", title: "인증서 교체 적용 재시도 중", redundant: null, facts: 0 },
  { status: "issuing", expiresAt: null, label: "주의", title: "인증서가 아직 발급되지 않았습니다", redundant: "인증서 발급 중", bracket: "발급 대기", tone: "warning", facts: 2 },
  { status: "awaiting-dns", expiresAt: null, label: "주의", title: "인증서가 아직 발급되지 않았습니다", redundant: "DNS TXT 대기", bracket: "발급 대기", tone: "warning", facts: 2 },
  { status: "issuing", held: "first", expiresAt: null, label: "주의", title: "인증서가 아직 발급되지 않았습니다", redundant: "인증서 발급 보류", bracket: "발급 보류", tone: "warning", facts: 2 },
  { status: "awaiting-dns", held: "first", expiresAt: null, label: "주의", title: "인증서가 아직 발급되지 않았습니다", redundant: "인증서 발급 보류", bracket: "발급 보류", tone: "warning", facts: 2 },
  { status: "failed", held: "first", expiresAt: null, label: "확인 필요", title: "인증서 발급 실패", redundant: "인증서 발급 보류", bracket: "발급 실패", tone: "error", facts: 2 },
  { status: "failed", expiresAt: null, label: "확인 필요", title: "인증서 발급 실패", redundant: "인증서가 아직 발급되지 않았습니다", bracket: "발급 실패", tone: "error", facts: 2 },
  { status: null, expiresAt: null, label: "확인 필요", title: "연결된 인증서가 삭제됐습니다", redundant: "인증서 삭제됨", tone: "error", facts: 0 },
])("keeps one certificate notice with status $status when the changes cannot be read", async ({ status, source = "acme", issuedAt = null, held = null, applyRetry = null, expiresAt, label, title, redundant, bracket, tone, facts }) => {
  mocks.read.mockResolvedValue({
    server: { id: "s", serverName: "example.test", listen: 443, enabled: true, config: {}, upstreamId: null, certificateId: "c" },
    certificates: status ? [{ id: "c", status, source, issuedAt, held, applyRetry, expiresAt, domains: ["example.test"], tlsReady: true, staging: false }] : [],
    upstreams: [], canWrite: false,
  });
  const html = renderToStaticMarkup(await ServerPage({ params: Promise.resolve({ id: "s" }) }));
  expect(html).toContain(`>${label}<`);
  expect(html).toContain(title);
  if (redundant) expect(html).not.toContain(`>${redundant}<`);
  // The notice and the 「TLS」 line say the same.
  expect(html.split(`(${bracket} — HTTP로 동작 중)`).length - 1).toBe(facts);
  expect(html).not.toContain("발급 대기/실패");
  if (tone) expect(html).toMatch(new RegExp(`data-tone="${tone}"[^>]*>(?:(?!data-tone=)[\\s\\S])*${title}`));
  expect(html).not.toContain("적용에서 제외됨");
  expect(html).not.toContain(UNREAD);
});

it.each([
  { kind: "server", page: ServerPage },
  { kind: "stream", page: StreamPage },
])("tells once, under the title, that the apply state of an active $kind could not be read", async ({ page }) => {
  const render = async (enabled: boolean) => {
    mocks.read.mockResolvedValue({
      server: { id: "record", serverName: "example.test", listen: 80, enabled, config: {}, upstreamId: null, certificateId: null },
      stream: { id: "record", listen: 5432, protocol: "tcp", proxyPass: "database.test:5432", enabled },
      upstreams: [], certificates: [], canWrite: false,
      unresolvedTargets: [{ host: "database.test", port: 5432, where: "proxy_pass" }],
    });
    return renderToStaticMarkup(await page({ params: Promise.resolve({ id: "record" }) }));
  };
  const unread = await render(true);
  expect(unread).toContain(">확인 불가<");
  expect(unread).not.toContain(">활성<");
  expect(unread).not.toContain("적용에서 제외됨");
  expect(unread.split(UNREAD)).toHaveLength(2);
  expect(unread).toMatch(new RegExp(`data-tone="neutral"[^>]*role="status"[^>]*>(?:(?!data-tone=)[\\s\\S])*${UNREAD}`));
  expect(unread.indexOf(UNREAD)).toBeGreaterThan(unread.indexOf("</header>"));
  expect(unread.indexOf(UNREAD)).toBeLessThan(unread.indexOf("지금 주소를 찾지 못한 대상 이름"));

  const off = await render(false);
  expect(off).toContain(">비활성<");
  expect(off).not.toContain(UNREAD);

  mocks.shell.mockResolvedValue({ available: true, pendingDiff: { servers: [], streams: [], upstreams: [], hasChanges: false } });
  const read = await render(true);
  expect(read).toContain(">활성<");
  expect(read).not.toContain(UNREAD);
});

it("remote detail uses the remote preview and old nodes get an explicit unavailable message", () => {
  const html=renderToStaticMarkup(<ServerDetail basePath="/nodes/n/reverse-proxy" configOrigin="remote-node" write={null} data={{id:"s",serverName:"example.test",listen:80,enabled:true,config:{},upstreamId:null,certificateId:null,upstreams:[],cert:null,selfProxyNotice:false,preview:{config:"ssl_certificate /remote/cert.pem;",error:null}}}/>);
  expect(html).toContain("/remote/cert.pem");expect(html).not.toContain("노드의 현재 값과 인증서 경로");expect(html).not.toContain("게이트웨이의 설정");
  const unavailable=renderToStaticMarkup(<StreamDetail basePath="/nodes/n/stream" canWrite={false} toggleAction={{id:"node.toggleNodeStream",args:["n"]}} deleteAction={{id:"node.deleteNodeStream",args:["n"]}} data={{id:"l",listen:9000,protocol:"tcp",proxyPass:"127.0.0.1:99",enabled:true}}/>);
  expect(unavailable).toContain("이 노드는 설정 미리보기를 제공하지 않습니다");
  expect(() => configPreview({config:42,error:null})).toThrow("Invalid configuration preview");
});

const hint = "이름 확인 없이 만든 미리보기입니다. 실제 적용에서는 이 경로의 결과가 다를 수 있습니다.";
const paths = ["/api", "/long-" + "x".repeat(300)];
it("passes optional unresolved paths and drops malformed advisory data without mutating input", () => {
  const base = { config: "# preview", error: null };
  expect(configPreview(base)).toEqual(base);
  expect(configPreview({ ...base, unresolvedPaths: paths })).toEqual({ ...base, unresolvedPaths: paths });
  expect(configPreview({ ...base, unresolvedPaths: [] })).toEqual({ ...base, unresolvedPaths: [] });
  for (const value of [null, "bad", {}, [""], ["/ok", 1], [false]]) {
    const input = { ...base, unresolvedPaths: value };
    expect(configPreview(input)).toEqual(base);
    expect(input.unresolvedPaths).toBe(value);
    expect(configPreview({ config: null, error: "preview failed", unresolvedPaths: value })).toEqual({ config: null, error: "preview failed" });
  }
  expect(() => configPreview({ config: 42, error: null, unresolvedPaths: paths })).toThrow("Invalid configuration preview");
});
it.each(["server", "templates"])("shows every unresolved path beside %s preview, absent and empty stay quiet", async (kind) => {
  for (const unresolvedPaths of [paths, undefined, []]) {
    const preview = { config: "# authoritative API preview", error: null, unresolvedPaths };
    let html: string;
    if (kind === "server") html = renderToStaticMarkup(<ServerDetail basePath="/reverse-proxy" configOrigin="this-instance" write={null} data={{id:"s",serverName:"example.test",listen:80,enabled:true,config:{},upstreamId:null,certificateId:null,upstreams:[],cert:null,selfProxyNotice:false,preview}} />);
    else { mocks.read.mockResolvedValue({ canWrite: false, previews: { nexus: preview } }); html = renderToStaticMarkup(await TemplatesPage()); }
    expect(html).toContain("# authoritative API preview");
    if (unresolvedPaths?.length) {
      for (const path of paths) expect(html).toContain(path);
      expect(html).toMatch(/<ul\b[^>]*>[\s\S]*<li\b[^>]*><code>\/api<\/code>/);
      expect(html).not.toContain('role="listitem"');
      expect(html).not.toMatch(/<p\b[^>]*>(?:(?!<\/p>).)*<ul\b/s);
    }
    else for (const path of paths) expect(html).not.toContain(`<code>${path}</code>`);
    expect(html.includes(hint)).toBe(Boolean(unresolvedPaths?.length));
  }
});

it("shows the stream preview without treating the stream advisory as a path", () => {
  for (const unresolvedPaths of [["stream"], undefined, []]) {
    const html = renderToStaticMarkup(<StreamDetail basePath="/stream" canWrite={false} toggleAction={{id:"stream.toggleStream",args:[]}} deleteAction={{id:"stream.deleteStream",args:[]}} data={{id:"s",listen:9000,protocol:"tcp",proxyPass:"app.test:99",enabled:true,preview:{config:"# stream preview",error:null,unresolvedPaths}}} />);
    expect(html).toContain("# stream preview");
    expect(html).not.toContain('role="listitem"');
    expect(html).not.toContain("이름 확인 없이 만든 미리보기입니다");
    expect(html).not.toContain("<code>stream</code>");
  }
});
