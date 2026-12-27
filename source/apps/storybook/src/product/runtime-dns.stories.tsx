// Real form components, in the existing operator shell. API actions use the Storybook stand-in.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader } from "@repo/ui";
import { seededLocationDirectiveState } from "@repo/presentation/nginx/directive-state";
import { ToastProvider, ToastViewport } from "@/components/notifications/toast-provider";
import { newLocationInput } from "@/components/reverse-proxy/server-form-vm";
import { ServerForm } from "@/components/reverse-proxy/server-form";
import { UpstreamForm } from "@/components/upstreams/upstream-form";
import { StreamForm } from "@/components/streams/stream-form";
import layout from "@/components/page-layout.module.css";
import { productFrame, productViewports } from "./frame";

const target = { kind: "node", id: "preview-node", name: "미리보기 노드" } as const;
const paths = { server: "/reverse-proxy/example", upstream: "/reverse-proxy/upstreams/pool", stream: "/stream/example" } as const;

function RuntimeDnsForm({ kind, availability, enabled, conflict, node }: {
  kind: "server" | "upstream" | "stream";
  availability: "ready" | "unavailable" | "unknown";
  enabled: boolean;
  conflict: boolean;
  node: boolean;
}) {
  const runtimeDns = availability === "unknown" ? undefined : { available: availability === "ready", reason: availability === "ready" ? null : "NWUI_TARGET_DNS_PORT=5354 포트가 내부 웹/API/데이터베이스 또는 기본 nginx 수신 포트와 충돌합니다. 사용하지 않는 DNS 포트를 선택하고 다시 시작하세요." };
  const directives = seededLocationDirectiveState();
  if (conflict) { directives.httpVersion = "1.0"; directives.headers.push({ name: "Connection", value: "keep-alive" }); }
  return <section className={layout.page}>
    <PageHeader title={kind === "server" ? "서버 수정" : kind === "upstream" ? "Upstream 수정" : "Stream 수정"} description={kind === "server" ? "app.example.test" : kind === "upstream" ? "shared-pool" : "15555/TCP"} />
    {kind === "server" ? <ServerForm {...(node ? { target, nodeName: target.name, nodeVersion: "2.0.0", nodeVersionFamily: "2.0" as const } : {})} action={node ? { id: "node.updateNodeServer", args: [target.id] } : { id: "reverse-proxy.updateServer", args: [] }} cancelHref={`${node ? `/nodes/${target.id}` : ""}${paths.server}`} certificates={[]} upstreams={[{ id: "u", name: "shared-pool", resolveAtRuntime: true }]} runtimeDns={runtimeDns} defaultValues={{ id: "example", serverName: "app.example.test", listen: 80, upstreamId: null, proxyPass: null, locations: [{ ...newLocationInput(), mode: "direct", proxyPass: "http://px-web:3001", resolveAtRuntime: enabled, directives }] }} /> : null}
    {kind === "upstream" ? <UpstreamForm action={{ id: "upstreams.updateUpstream", args: [] }} cancelHref={paths.upstream} runtimeDns={runtimeDns} defaultValues={{ id: "pool", name: "shared-pool", servers: ["px-web:3001", "standby:3001"], resolveAtRuntime: enabled }} /> : null}
    {kind === "stream" ? <StreamForm action={{ id: "stream.updateStream", args: [] }} cancelHref={paths.stream} runtimeDns={runtimeDns} defaultValues={{ id: "example", listen: 15555, protocol: "tcp", proxyPass: "px-web:3001", resolveAtRuntime: enabled }} /> : null}
  </section>;
}
const meta = {
  id: "product-runtime-dns", title: "Product/프록시 실행 중에 이름 확인", component: RuntimeDnsForm, tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [(Story) => <ToastProvider><ToastViewport /><Story /></ToastProvider>, productFrame(args => ({ path: `${args.node ? `/nodes/${target.id}` : ""}${paths[args.kind as keyof typeof paths]}/edit`, label: "수정", role: "editor" }))],
  args: { kind: "server", availability: "ready", enabled: true, conflict: false, node: false },
} satisfies Meta<typeof RuntimeDnsForm>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Direct: Story = { name: "직접 대상 · 사용 가능" };
export const UnavailableSaved: Story = { name: "사용 불가 · 기존 선택 유지", args: { availability: "unavailable" } };
export const UnavailableNew: Story = { name: "사용 불가 · 새 활성화 차단", args: { availability: "unavailable", enabled: false } };
// This server always sends the status, and for a 1.19 node the gateway writes its own sentence. It is missing only
// when the one read from the node fails or its answer cannot be used.
export const Unknown: Story = { name: "노드 · 상태 없음 · 새 활성화 차단", args: { node: true, availability: "unknown", enabled: false } };
export const Upstream: Story = { name: "Upstream", args: { kind: "upstream" } };
export const Stream: Story = { name: "Stream", args: { kind: "stream" } };
export const WebSocketConflict: Story = { name: "WebSocket 충돌 · 채우기 버튼으로 확인", args: { conflict: true } };
export const Narrow: Story = { name: "직접 대상 · 390", globals: { viewport: { value: "p390", isRotated: false } } };

export const NodeUnavailable: Story = { name: "노드 · 실행 중에 이름 확인 불가", args: { node: true, availability: "unavailable" } };
export const NodeUnknown: Story = { name: "노드 · 상태 확인할 수 없음", args: { node: true, availability: "unknown" } };
