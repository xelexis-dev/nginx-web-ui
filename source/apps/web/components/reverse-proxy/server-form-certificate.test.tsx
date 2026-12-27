import { expect, it, vi } from "vitest";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { ToastProvider } from "@/components/notifications/toast-provider";
import type { ReactNode } from "react";
const renderToStaticMarkup=(node:ReactNode)=>renderMarkup(<ToastProvider>{node}</ToastProvider>);

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useActionState: (_action: unknown, initial: unknown) => [initial, () => undefined, false],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./recent-clients", () => ({
  RecentClientsPanel: ({ path }: { path: string }) => <span data-recent-clients-path={path} />,
}));
import { ServerForm } from "./server-form";

it.each([
  ["foo.example.test", false],
  ["FOO.EXAMPLE.TEST.", false],
  ["example.test", true],
  ["foo.bar.example.test", true],
] as const)("the shared local/remote form warns for uncovered host %s: %s", (serverName, warning) => {
  const html = renderToStaticMarkup(<ServerForm
    action={{ id: "reverse-proxy.createServer", args: [] }}
    upstreams={[]} certificates={[{ id: "cert", label: "Wildcard", staging: false, domains: ["*.example.test."] }]}
    defaultValues={{ serverName, listen: 80, upstreamId: "", proxyPass: "http://backend:8080", certificateId: "cert" }} cancelHref="/reverse-proxy"
  />);
  expect(html.includes("경고: server_name 중 인증서 도메인에 없는 이름이 있습니다")).toBe(warning);
});

it("keeps expiry after the staging marker in the selected certificate", () => {
  const html = renderToStaticMarkup(
    <ServerForm
      action={{ id: "reverse-proxy.createServer", args: [] }}
      upstreams={[]}
      certificates={[{ id: "cert", label: "a.test", staging: true, domains: ["a.test"], note: "만료됨" }]}
      defaultValues={{ serverName: "a.test", listen: 80, upstreamId: "", proxyPass: "http://backend", certificateId: "cert" }}
      cancelHref="/reverse-proxy"
    />,
  );
  expect(html).toContain("a.test [STAGING] · 만료됨");
  expect(html).toContain('name="certificateId" value="cert"');
});

it.each([
  [undefined, false, false], ["2.0.99", true, false], ["2.1.0", true, true], ["2.1.3", false, false],
] as const)("HTTP/2 node %s certificate %s: enabled control %s", (nodeVersion, certificate, enabled) => {
  const html=renderToStaticMarkup(<ServerForm action={{id:"node.createNodeServer",args:["n"]}} target={{kind:"node",id:"n",name:"node"}} nodeVersion={nodeVersion} upstreams={[]} certificates={[]} cancelHref="/nodes/n/reverse-proxy" defaultValues={{serverName:"a.test",listen:80,upstreamId:"",proxyPass:"http://127.0.0.1:9000",certificateId:certificate ? "cert" : null,tlsOptions:{http2:true}}} />);
  const control=html.match(/<button\b[^>]*role="switch"[^>]*aria-label="HTTP\/2"[^>]*>/)?.[0];
  expect(control).toBeDefined();
  expect(control!.includes('disabled=""')).toBe(!enabled);
  expect(control).toContain(`aria-checked="${certificate}"`);
  if (nodeVersion?.startsWith("2.1") && !certificate) expect(html).toContain("HTTP/2를 사용하려면 인증서를 선택하세요.");
  // The summary uses the words of the detail page. 「사용 안 함」 of the HTTPS row means that no certificate is chosen.
  expect(html).toContain(`<dt>HTTP/2</dt><dd><button type="button">${certificate ? "켜짐" : "꺼짐"}</button></dd>`);
  expect(html.includes('<dt>HTTPS</dt><dd><button type="button">사용 안 함</button></dd>')).toBe(!certificate);
  if (certificate) expect(html).toContain('&quot;http2&quot;:true');
  else expect(html).not.toContain('name="tlsOptions"');
  if (!nodeVersion) expect(html).toContain(">2.1 이상에서 쓸 수 있습니다.</p>");
  if (nodeVersion?.startsWith("2.0")) expect(html).toContain(`>2.1 이상에서 쓸 수 있습니다. 이 노드는 ${nodeVersion}입니다.</p>`);
});
it.each(["unknown", "2.1"])("does not name a node version that cannot be read: %j", (nodeVersion) => {
  const html=renderToStaticMarkup(<ServerForm action={{id:"node.createNodeServer",args:["n"]}} target={{kind:"node",id:"n",name:"node"}} nodeVersion={nodeVersion} upstreams={[]} certificates={[]} cancelHref="/nodes/n/reverse-proxy" defaultValues={{serverName:"a.test",listen:80,upstreamId:"",proxyPass:"http://127.0.0.1:9000",certificateId:"cert"}} />);
  expect(html).toContain(">2.1 이상에서 쓸 수 있습니다.</p>");
  expect(html).not.toContain(`이 노드는 ${nodeVersion}`);
  expect(html.match(/<button\b[^>]*role="switch"[^>]*aria-label="HTTP\/2"[^>]*>/)?.[0]).toContain('disabled=""');
});
it("new local servers and templates start with HTTP/2 off", () => {
  const html=renderToStaticMarkup(<ServerForm action={{id:"reverse-proxy.createServer",args:[]}} upstreams={[]} certificates={[]} cancelHref="/reverse-proxy" />);
  expect(html).not.toContain('name="tlsOptions"');
  expect(html).toMatch(/role="switch" aria-checked="false" aria-label="HTTP\/2"/);
});

it.each([
  ["/reverse-proxy", "server:1", "server:1"],
  ["/nodes/n/reverse-proxy", "server:한/1%", "server%3A%ED%95%9C%2F1%25"],
])("uses the appropriate recent-clients ID segment for %s", (basePath, id, segment) => {
  const target = basePath.startsWith("/nodes/") ? { kind: "node", id: "n", name: "node" } as const : undefined;
  const html = renderToStaticMarkup(<ServerForm
    action={{ id: "reverse-proxy.updateServer", args: [] }}
    target={target}
    upstreams={[]}
    certificates={[]}
    cancelHref={basePath}
    defaultValues={{
      id, serverName: "a.test", listen: 80, upstreamId: "", proxyPass: "http://backend",
      ipAccess: { mode: "blacklist", entries: ["192.0.2.1"] },
    }}
  />);
  expect(html).toContain(`data-recent-clients-path="${basePath}/${segment}/recent-clients"`);
});
