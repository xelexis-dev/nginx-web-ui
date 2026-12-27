import { expect, userEvent, waitFor, within } from "storybook/test";
import type { NodeFormAction } from "@/lib/node-action-state";
import type { Meta, StoryObj } from "@storybook/react-vite";
import Link from "next/link";
import { PageHeader, SectionNav } from "@repo/ui";
import { PROXY_TABS } from "@/app/(app)/nav-links";
import { SERVER_TEMPLATES, templateFacts } from "@/app/(app)/reverse-proxy/server-templates";
import { ServerList } from "@/components/reverse-proxy/server-list";
import { ServerDetail } from "@/components/reverse-proxy/server-detail";
import { ServerTemplates } from "@/components/reverse-proxy/server-templates";
import { UpstreamList } from "@/components/upstreams/upstream-list";
import { UpstreamDetail } from "@/components/upstreams/upstream-detail";
import { UpstreamForm } from "@/components/upstreams/upstream-form";
import { StreamList, toStreamRows } from "@/components/streams/stream-list";
import { StreamDetail } from "@/components/streams/stream-detail";
import { StreamForm } from "@/components/streams/stream-form";
import layout from "@/components/page-layout.module.css";
import { SERVER_LIST_LOCATIONS, SERVER_DETAIL, OMITTED_SERVER_DIAGNOSTIC, OMITTED_STREAM_REASON } from "./fixtures";
import { productFrame, productViewports } from "./frame";

type Props = { kind: "proxy" | "upstream" | "stream" | "templates"; mode: "list" | "detail" | "new" | "edit"; node: boolean; viewer: boolean; empty: boolean; failure: boolean; omitted?: boolean; unread?: boolean; unresolved?: "on" | "off" };
const FAILURE = "이 Upstream을 쓰는 경로가 있습니다: shop.example.com /api/, blog.example.com /. 그 경로의 대상을 먼저 바꾼 뒤 다시 시도하세요.";
const nodeTarget = { kind: "node", id: "node-a", name: "미리보기 노드" } as const;
const runtimeDns = { available: true, reason: null };
const upstream = { id: "api-pool", name: "api_pool", servers: ["api-1.example.test:8080", "api-2.example.test:8080"], version: "1", resolveAtRuntime: true };
const stream = { id: "database", listen: 15432, protocol: "tcp" as const, proxyPass: "database.example.test:5432", enabled: true, version: "2", resolveAtRuntime: true,
  preview: { config: "server {\n    listen 15432;\n    proxy_pass database.example.test:5432;\n}\n", error: null } };
function base({ kind, node }: Props) { return `${node ? "/nodes/node-a" : ""}${kind === "stream" ? "/stream" : kind === "upstream" ? "/reverse-proxy/upstreams" : kind === "templates" ? "/reverse-proxy/templates" : "/reverse-proxy"}`; }
function path(args: Props) { const b = base(args); const id = args.kind === "upstream" ? upstream.id : args.kind === "stream" ? stream.id : SERVER_DETAIL.id; return args.mode === "list" ? b : args.mode === "new" ? `${b}/new` : `${b}/${id}${args.mode === "edit" ? "/edit" : ""}`; }
function ProxyPages(args: Props) {
  const { kind, mode, node, viewer, empty, omitted, unread, unresolved } = args;
  const b = base(args);
  const action = (local: string, remote: string): NodeFormAction => args.failure
    ? async () => node ? { ok: false, nodeError: { nodeId: nodeTarget.id, retryHref: path(args), listHref: b, failure: { kind: "conflict", message: FAILURE } } } : { ok: false, error: FAILURE }
    : { id: node ? `node.${remote}` : local, args: node ? [nodeTarget.id] : [] };
  const navigation = kind !== "stream" ? <SectionNav items={PROXY_TABS.map(item => ({ ...item, href: `${node ? "/nodes/node-a" : ""}${item.href}` }))} currentPath={b} label="프록시 구성" renderLink={link => <Link {...link} />} /> : undefined;
  if (kind === "templates") return <ServerTemplates canWrite={!viewer} items={SERVER_TEMPLATES.map(item => ({ ...item, facts: templateFacts(item), preview: { config: "server {\n    listen 80;\n}\n", error: null } }))} />;
  if (mode === "list") {
    if (kind === "proxy") return <ServerList basePath={b} navigation={navigation} data={{ ...SERVER_LIST_LOCATIONS, items: empty ? [] : SERVER_LIST_LOCATIONS.items }} write={viewer ? null : { newHref: `${b}/new`, toggleAction: action("reverse-proxy.toggleServer", "toggleNodeServer") }} />;
    if (kind === "upstream") return <UpstreamList basePath={b} navigation={navigation} data={{ items: empty ? [] : [upstream], canWrite: !viewer }} />;
    return <StreamList basePath={b} data={{ items: empty ? [] : toStreamRows([stream, { ...stream, id: "dns", listen: 15353, protocol: "udp", enabled: false }], null), canWrite: !viewer }} />;
  }
  if (mode === "detail") {
    if (kind === "proxy") return <ServerDetail basePath={b} skippedReason={unread ? undefined : omitted ? OMITTED_SERVER_DIAGNOSTIC : null}
      data={omitted ? {
        ...SERVER_DETAIL,
        serverName: "shop.example.com", listen: 443,
        cert: SERVER_DETAIL.cert ? { ...SERVER_DETAIL.cert, domains: ["shop.example.com"] } : null,
        unresolvedTargets: [{ host: "app.example.com", port: 443, where: "location /" }],
      } : unresolved ? {
        ...SERVER_DETAIL, enabled: unresolved === "on",
        unresolvedTargets: [{ host: "app.example.com", port: 443, where: "location /" }],
      } : SERVER_DETAIL} runtimeDns={runtimeDns} configOrigin={node ? "remote-node" : "this-instance"} write={viewer ? null : { editHref: `${b}/${SERVER_DETAIL.id}/edit`, toggleAction: action("reverse-proxy.toggleServer", "toggleNodeServer"), deleteAction: action("reverse-proxy.deleteServer", "deleteNodeServer") }} />;
    if (kind === "upstream") return <UpstreamDetail basePath={b} data={upstream} runtimeDns={runtimeDns} canWrite={!viewer} deleteAction={action("upstreams.deleteUpstream", "deleteNodeUpstream")} />;
    return <StreamDetail basePath={b} skippedReason={unread ? undefined : omitted ? OMITTED_STREAM_REASON : null}
      data={omitted ? {
        ...stream, proxyPass: "db.example.com:5432", resolveAtRuntime: false,
        unresolvedTargets: [{ host: "db.example.com", port: 5432, where: "proxy_pass" }],
        preview: { config: stream.preview.config.replace("database.example.test", "db.example.com"), error: null },
      } : unresolved ? {
        ...stream, proxyPass: "db.example.com:5432", resolveAtRuntime: false, enabled: unresolved === "on", uncheckedTargetCount: 1, uncheckedTargetPaths: ["proxy_pass"],
        preview: { config: stream.preview.config.replace("database.example.test", "db.example.com"), error: null },
      } : stream} runtimeDns={runtimeDns} canWrite={!viewer} toggleAction={action("stream.toggleStream", "toggleNodeStream")} deleteAction={action("stream.deleteStream", "deleteNodeStream")} />;
  }
  const edit = mode === "edit";
  const cancel = edit ? `${b}/${kind === "upstream" ? upstream.id : stream.id}` : b;
  return <section className={layout.page}>
    <PageHeader title={kind === "upstream" ? edit ? "Upstream 수정" : "새 Upstream" : edit ? "Stream 수정" : "새 Stream"} description={edit ? kind === "upstream" ? upstream.name : `${stream.listen}/TCP` : undefined} />
    {kind === "upstream" ? <UpstreamForm runtimeDns={runtimeDns} nodeVersionFamily={node ? "2.0" : undefined} target={node ? nodeTarget : undefined} defaultValues={edit ? upstream : undefined} cancelHref={cancel} action={action(`upstreams.${edit ? "update" : "create"}Upstream`, `${edit ? "update" : "create"}NodeUpstream`)} /> : <StreamForm runtimeDns={runtimeDns} nodeVersionFamily={node ? "2.0" : undefined} target={node ? nodeTarget : undefined} defaultValues={edit ? stream : undefined} cancelHref={cancel} action={action(`stream.${edit ? "update" : "create"}Stream`, `${edit ? "update" : "create"}NodeStream`)} reservedListenPorts={node ? undefined : [80, 3000, 3001]} reservedUdpListenPorts={node ? undefined : []} />}
  </section>;
}
const meta = { id: "product-wp3b", title: "Product/WP-3B", component: ProxyPages, tags: ["!autodocs"], parameters: { layout: "fullscreen" },
  decorators: [productFrame(args => ({ path: path(args as Props), label: "구성", role: args.viewer ? "viewer" : "editor", available: !args.unread }))],
  args: { kind: "proxy", mode: "list", node: false, viewer: false, empty: false, failure: false },
} satisfies Meta<typeof ProxyPages>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ProxyList: Story = {};
export const ProxyEmpty: Story = { args: { empty: true } };
export const ProxyDetail: Story = { args: { mode: "detail" } };
export const ProxyDetailOmitted: Story = {
  name: "서버 상세 · 적용에서 제외됨", args: { mode: "detail", omitted: true },
};
export const ProxyDetailOmittedMobile: Story = {
  ...ProxyDetailOmitted, name: "서버 상세 · 적용에서 제외됨 · 390",
  parameters: { viewport: { options: productViewports } },
  globals: { viewport: { value: "p390", isRotated: false } },
};
export const ProxyDetailUnresolved: Story = {
  name: "서버 상세 · 주소를 찾지 못한 이름", args: { mode: "detail", unresolved: "on" },
};
/** A server that is switched off is not applied, so the notice says nothing about an apply. */
export const ProxyDetailUnresolvedOff: Story = {
  name: "서버 상세 · 주소를 찾지 못한 이름 · 꺼 둠", args: { mode: "detail", unresolved: "off" },
};
export const Templates: Story = { args: { kind: "templates" } };
export const UpstreamListPage: Story = { args: { kind: "upstream" } };
export const UpstreamDetailPage: Story = { args: { kind: "upstream", mode: "detail" } };
export const UpstreamNew: Story = { args: { kind: "upstream", mode: "new" } };
export const UpstreamEdit: Story = { args: { kind: "upstream", mode: "edit" } };
export const StreamListPage: Story = { args: { kind: "stream" } };
export const StreamDetailPage: Story = { args: { kind: "stream", mode: "detail" } };
export const StreamDetailOmitted: Story = {
  name: "Stream 상세 · 적용에서 제외됨", args: { kind: "stream", mode: "detail", omitted: true },
};
export const StreamDetailOmittedMobile: Story = {
  ...StreamDetailOmitted, name: "Stream 상세 · 적용에서 제외됨 · 390",
  parameters: { viewport: { options: productViewports } },
  globals: { viewport: { value: "p390", isRotated: false } },
};
export const StreamDetailUncheckedOff: Story = {
  name: "Stream 상세 · 확인하지 않은 이름 · 꺼 둠", args: { kind: "stream", mode: "detail", unresolved: "off" },
};
export const StreamNew: Story = { args: { kind: "stream", mode: "new" } };
export const StreamEdit: Story = { args: { kind: "stream", mode: "edit" } };
export const ProxyViewer: Story = { args: { viewer: true } };
export const ProxyDetailViewer: Story = { args: { viewer: true, mode: "detail" } };
export const UpstreamViewer: Story = { args: { kind: "upstream", viewer: true } };
export const UpstreamDetailViewer: Story = { args: { kind: "upstream", viewer: true, mode: "detail" } };
export const StreamViewer: Story = { args: { kind: "stream", viewer: true } };
export const StreamDetailViewer: Story = { args: { kind: "stream", viewer: true, mode: "detail" } };
export const NodeProxy: Story = { args: { node: true } };
export const NodeProxyDetail: Story = { args: { node: true, mode: "detail" } };
export const NodeUpstream: Story = { args: { node: true, kind: "upstream" } };
export const NodeUpstreamDetail: Story = { args: { node: true, kind: "upstream", mode: "detail" } };
export const NodeUpstreamEdit: Story = { args: { node: true, kind: "upstream", mode: "edit" } };
export const NodeStream: Story = { args: { node: true, kind: "stream" } };
export const NodeStreamDetail: Story = { args: { node: true, kind: "stream", mode: "detail" } };
export const NodeStreamEdit: Story = { args: { node: true, kind: "stream", mode: "edit" } };

async function failDelete({ canvasElement }: { canvasElement: HTMLElement }) {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: "삭제" }));
  const dialog = await canvas.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "삭제" }));
  await waitFor(() => expect(canvas.getByText(FAILURE)).toBeVisible());
}
export const UpstreamFailure: Story = { args: { kind: "upstream", mode: "detail", failure: true }, play: failDelete };
export const NodeUpstreamFailure: Story = { args: { kind: "upstream", mode: "detail", node: true, failure: true }, play: failDelete };
export const StreamFailure: Story = { args: { kind: "stream", mode: "detail", failure: true }, play: failDelete };
export const NodeStreamFailure: Story = { args: { kind: "stream", mode: "detail", node: true, failure: true }, play: failDelete };

/** The record was read, its unapplied changes were not. */
async function readsUnread({ canvasElement }: { canvasElement: HTMLElement }) {
  const canvas = within(canvasElement);
  const reason = await canvas.findByText("적용 상태를 읽지 못했습니다");
  await expect(reason).toBeVisible();
  await expect(reason.closest('[role="status"]')).toHaveAttribute("data-tone", "neutral");
  await expect(canvas.getByText("확인 불가")).toBeVisible();
}
export const ProxyDetailUnread: Story = {
  name: "서버 상세 · 적용 상태를 읽지 못함", args: { mode: "detail", unread: true }, play: readsUnread,
};
export const ProxyDetailUnreadDark: Story = {
  ...ProxyDetailUnread, name: "서버 상세 · 적용 상태를 읽지 못함 · 다크", globals: { theme: "dark" },
};
export const StreamDetailUnread: Story = {
  name: "Stream 상세 · 적용 상태를 읽지 못함", args: { kind: "stream", mode: "detail", unread: true }, play: readsUnread,
};
export const StreamDetailUnreadDark: Story = {
  ...StreamDetailUnread, name: "Stream 상세 · 적용 상태를 읽지 못함 · 다크", globals: { theme: "dark" },
};
export const NodeProxyDetailUnread: Story = {
  name: "노드 · 서버 상세 · 적용 상태를 읽지 못함", args: { node: true, mode: "detail", unread: true }, play: readsUnread,
};
export const NodeStreamDetailUnread: Story = {
  name: "노드 · Stream 상세 · 적용 상태를 읽지 못함", args: { node: true, kind: "stream", mode: "detail", unread: true }, play: readsUnread,
};

export const NodeUpstreamNew: Story = { args: { node: true, kind: "upstream", mode: "new" } };
export const NodeStreamNew: Story = { args: { node: true, kind: "stream", mode: "new" } };
