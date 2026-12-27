import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader, SectionNav } from "@repo/ui";
import { PROXY_TABS } from "@/app/(app)/nav-links";
import { UpstreamList } from "@/components/upstreams/upstream-list";
import { UpstreamDetail } from "@/components/upstreams/upstream-detail";
import { UpstreamForm } from "@/components/upstreams/upstream-form";
import { NodeErrorCard } from "@/components/node-error";
import Link from "./adapters/next-link";
import { ProductFrame } from "./frame";
import { SERVER_DETAIL } from "./fixtures";
import layout from "@/components/page-layout.module.css";

type Mode = "list" | "detail" | "new" | "edit";
interface PreviewProps {
  mode: Mode;
  node: boolean;
  offline: boolean;
}
const target = { kind: "node", id: "node-a", name: "서울 운영 노드" } as const;
const upstream = { ...SERVER_DETAIL.upstreams[0]!, version: "preview-version", resolveAtRuntime: false };
function route({ mode, node }: PreviewProps) {
  const base = `${node ? "/nodes/node-a" : ""}/reverse-proxy/upstreams`;
  return mode === "list"
    ? base
    : mode === "new"
      ? `${base}/new`
      : mode === "edit"
        ? `${base}/${upstream.id}/edit`
        : `${base}/${upstream.id}`;
}
function UpstreamRoute({ mode, node, offline }: PreviewProps) {
  const base = `${node ? "/nodes/node-a" : ""}/reverse-proxy/upstreams`;
  const cancel = mode === "new" ? base : `${base}/${upstream.id}`;
  const title =
    mode === "new"
      ? "새 Upstream"
      : mode === "edit"
        ? "Upstream 수정"
        : "Upstream";
  if (offline)
    return (
      <section className={layout.page}>
        <PageHeader title={title} />
        <NodeErrorCard
          nodeId={target.id}
          retryHref={route({ mode, node, offline })}
          listHref={base}
          failure={{
            kind: "unreachable",
            message: "노드에 연결할 수 없습니다. 주소와 인증서 신뢰 설정을 확인하세요.",
          }}
        />
      </section>
    );
  if (mode === "list")
    return (
      <UpstreamList
        data={{ items: SERVER_DETAIL.upstreams, canWrite: true }}
        basePath={base}
        navigation={
          <SectionNav
            items={node ? PROXY_TABS.map((tab) => ({ ...tab, href: `/nodes/${target.id}${tab.href}` })) : PROXY_TABS}
            currentPath={base}
            label="프록시 구성"
            renderLink={(link) => <Link {...link} />}
          />
        }
      />
    );
  if (mode === "detail")
    return (
      <UpstreamDetail
        data={upstream}
        runtimeDns={{ available: true, reason: null }}
        canWrite
        basePath={base}
        deleteAction={{
          id: node ? "node.deleteNodeUpstream" : "upstreams.deleteUpstream",
          args: node ? [target.id] : [],
        }}
      />
    );
  return (
    <section className={layout.page}>
      <PageHeader
        title={title}
        description={mode === "edit" ? upstream.name : undefined}
      />
      <UpstreamForm
        target={node ? target : undefined}
        nodeVersionFamily={node && mode === "edit" ? "2.0" : undefined}
        runtimeDns={{ available: true, reason: null }}
        defaultValues={mode === "edit" ? upstream : undefined}
        cancelHref={cancel}
        action={{
          id: node
            ? mode === "new"
              ? "node.createNodeUpstream"
              : "node.updateNodeUpstream"
            : mode === "new"
              ? "upstreams.createUpstream"
              : "upstreams.updateUpstream",
          args: node ? [target.id] : [],
        }}
      />
    </section>
  );
}
const meta = {
  id: "product-ui-impl-upstreams",
  title: "Product/Operations/Upstreams",
  component: UpstreamRoute,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={route(context.args)}
        label="Upstream"
        role="editor"
        storyId={context.id}
        viewport={undefined}
        available={!context.args.offline}
        nodeName={target.name}
      >
        <Story />
      </ProductFrame>
    ),
  ],
  args: { mode: "list", node: false, offline: false },
} satisfies Meta<typeof UpstreamRoute>;
export default meta;
type Story = StoryObj<typeof meta>;
export const List: Story = {};
export const Detail: Story = { args: { mode: "detail" } };
export const New: Story = { args: { mode: "new" } };
export const Edit: Story = { args: { mode: "edit" } };
export const NodeList: Story = { args: { mode: "list", node: true } };
export const NodeDetail: Story = { args: { mode: "detail", node: true } };
export const NodeNew: Story = { args: { mode: "new", node: true } };
export const NodeEdit: Story = { args: { mode: "edit", node: true } };
export const NodeListOffline: Story = {
  args: { mode: "list", node: true, offline: true },
};
export const NodeDetailOffline: Story = {
  args: { mode: "detail", node: true, offline: true },
};
export const NodeNewOffline: Story = {
  args: { mode: "new", node: true, offline: true },
};
export const NodeEditOffline: Story = {
  args: { mode: "edit", node: true, offline: true },
};
