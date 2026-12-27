import { PageHeader } from "@repo/ui";
import { NodeErrorCard } from "@/components/node-error";
import layout from "@/components/page-layout.module.css";
// Product: the real apps/web server detail (components/reverse-proxy/server-detail.tsx).
import { expect, within } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ServerDetail } from "@/components/reverse-proxy/server-detail";
import { announceResult, clearResult } from "@/lib/result-notice";
import { StoryPathContext } from "./adapters/next-navigation";
import { SERVER_DETAIL, PREVIEW_UNRESOLVED_PATHS } from "./fixtures";
import { ProductFrame, productViewports } from "./frame";

const WRITE = {
  editHref: "/reverse-proxy/srv-api/edit",
  toggleAction: { id: "reverse-proxy.toggleServer", args: [] },
  deleteAction: { id: "reverse-proxy.deleteServer", args: [] },
};

const meta = {
  id: "product-operations-server-detail",
  title: "Product/Operations/서버 상세",
  component: ServerDetail,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={`${String(context.args.basePath)}/srv-api`}
        label="api.example.test"
        role={context.args.write ? "editor" : "viewer"}
        storyId={context.id}
        viewport={undefined}
        available={!context.parameters.offline}
        nodeName="서울 운영 노드"
      >
        <Story />
      </ProductFrame>
    ),
  ],
  args: {
    basePath: "/reverse-proxy",
    data: SERVER_DETAIL,
    write: WRITE,
    configOrigin: "this-instance",
    // null: the pending changes were read and this server was applied. Undefined shows 「확인 불가」 with its reason (WP-3B).
    skippedReason: null,
    runtimeDns: { available: true, reason: null },
  },
} satisfies Meta<typeof ServerDetail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: "서버 상세" };
// No save stands behind a story, so it announces the result itself.
const converted = (unchanged: boolean, sentence: string): Story => ({
  decorators: [
    (Story) => <StoryPathContext.Provider value="/reverse-proxy/srv-api"><Story /></StoryPathContext.Provider>,
  ],
  beforeEach: () => {
    announceResult("/reverse-proxy/srv-api", { kind: "server-converted", unchanged });
    return clearResult;
  },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).findByText(sentence),
    ).resolves.toBeVisible();
  },
});
export const Converted: Story = {
  name: "단일 대상 전환 · 저장한 뒤",
  ...converted(true, "저장했습니다 — 이 서버를 경로별 형식으로 전환했습니다. nginx 설정은 같습니다. 「설정 적용」으로 nginx에 반영하세요."),
};
export const ConvertedWithChanges: Story = {
  name: "단일 대상 전환 · 다른 내용과 함께 저장한 뒤",
  ...converted(false, "저장했습니다 — 이 서버를 경로별 형식으로 전환했습니다. 「설정 적용」으로 nginx에 반영하세요."),
};
export const Viewer: Story = { name: "보기 전용", args: { write: null } };
export const CertificateDeleted: Story = {
  name: "인증서가 삭제됨",
  args: {
    data: {
      ...SERVER_DETAIL,
      cert: null,
      tls: { label: "인증서 삭제됨", tone: "error", problem: "인증서 삭제됨", unknown: false },
    },
  },
};
export const CertificateHeld: Story = {
  name: "인증서 발급 보류",
  args: {
    data: {
      ...SERVER_DETAIL,
      cert: { ...SERVER_DETAIL.cert!, issued: false, held: true, tlsReady: false },
      tls: { label: "발급 보류", tone: "warning", problem: "인증서 발급 보류", unknown: false },
    },
  },
};
export const NodePreviewError: Story = {
  name: "노드 · 미리보기 없음",
  args: {
    basePath: "/nodes/node-a/reverse-proxy",
    configOrigin: "remote-node",
    data: { ...SERVER_DETAIL, preview: undefined },
  },
};
export const Mobile: Story = {
  name: "서버 상세 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};

export const UnresolvedPreview: Story = {
  name: "이름 확인 없는 미리보기",
  args: {
    data: {
      ...SERVER_DETAIL,
      preview: {
        ...SERVER_DETAIL.preview!,
        unresolvedPaths: PREVIEW_UNRESOLVED_PATHS,
      },
    },
  },
};

export const Node: Story = {
  args: {
    basePath: "/nodes/node-a/reverse-proxy",
    configOrigin: "remote-node",
    write: {
      editHref: "/nodes/node-a/reverse-proxy/srv-api/edit",
      toggleAction: { id: "node.toggleNodeServer", args: ["node-a"] },
      deleteAction: { id: "node.deleteNodeServer", args: ["node-a"] },
    },
  },
};
export const NodeOffline: Story = {
  ...Node,
  parameters: { offline: true },
  args: { ...Node.args, write: null },
  render: (args) => (
    <section className={layout.page}>
      <PageHeader title="리버스 프록시" />
      <NodeErrorCard
        nodeId="node-a"
        retryHref={`${args.basePath}/srv-api`}
        listHref={args.basePath}
        failure={{ kind: "unreachable", message: "노드에 연결할 수 없습니다." }}
      />
    </section>
  ),
};
