import type { Meta, StoryObj } from "@storybook/react-vite";
import type { HistoryDetailView } from "@/lib/overview-views";
import { HistoryList } from "@/components/history/history-list";
import { HistoryDetail } from "@/components/history/history-detail";
import { AuditList } from "@/components/audit/audit-list";
import { AuditDetail } from "@/components/audit/audit-detail";
import { ProductFrame } from "./frame";

const iso = "2026-11-11T09:00:00Z";
const rows = [0, 1, 2].map((i) => ({
  id: `snapshot-${i}`,
  iso,
  label: i === 2 ? null : `운영 설정 ${3 - i}`,
  actorEmail: i === 1 ? null : "admin@example.test",
  upstreamCount: 2,
  serverCount: 4,
  streamCount: 1,
}));
const detail: HistoryDetailView = {
  snapshot: {
    id: "snapshot-0",
    label: "운영 설정 3",
    actorEmail: "admin@example.test",
    actorId: "admin",
    data: { upstreams: [], servers: [], streams: [] },
    createdAt: iso,
  },
  iso,
  upstreams: [],
  servers: [],
  streams: [],
  canRollback: true,
  isFirst: false,
  diff: {
    hasChanges: true,
    upstreams: [],
    streams: [],
    servers: [
      {
        key: "server-a",
        label: "api.example.test",
        status: "changed",
        changes: [
          {
            field: "config",
            before: { proxyPass: "http://old.test" },
            after: { proxyPass: "http://new.test" },
          },
        ],
      },
    ],
  },
};
// Names, targets and actors as the API writes them: a server is its ID, an apply and a sign-in have no target.
const serverId = "5b0f6a52-7c1e-4d0b-9f2a-1c2d3e4f5a6b";
const auditRows = [
  { action: "nginx:apply", target: null, actorEmail: "admin@example.test", actorLabel: null },
  { action: "reverseproxy:update", target: serverId, actorEmail: null, actorLabel: "운영 게이트웨이" },
  { action: "login", target: null, actorEmail: "admin@example.test", actorLabel: null },
];
type Props = {
  mode: "history" | "history-detail" | "audit" | "audit-detail";
  node: boolean;
  viewer: boolean;
  empty: boolean;
  first: boolean;
  unchanged: boolean;
  page: number;
  filter: string;
  missing: boolean;
};
function base(args: Props) {
  return `${args.node ? "/nodes/wp3e-node" : ""}/${args.mode.startsWith("history") ? "history" : "audit"}`;
}
function Pages(args: Props) {
  const basePath = base(args);
  if (args.mode === "history")
    return (
      <HistoryList
        basePath={basePath}
        data={{ items: args.empty ? [] : rows, showDetails: !args.node }}
      />
    );
  if (args.mode === "history-detail")
    return (
      <HistoryDetail
        data={{
          ...detail,
          canRollback: !args.viewer,
          isFirst: args.first,
          diff: args.unchanged
            ? { hasChanges: false, upstreams: [], servers: [], streams: [] }
            : detail.diff,
        }}
      />
    );
  if (args.mode === "audit-detail")
    return (
      <AuditDetail
        basePath={basePath}
        data={{
          action: args.missing ? "login" : "reverseproxy:toggle",
          at: "2026-11-11T09:00:00Z",
          actorEmail: args.missing ? null : "admin@example.test",
          actorLabel: args.missing ? "operator@example.test" : null,
          target: args.missing ? null : serverId,
          ip: args.missing ? null : "192.0.2.10",
          beforeJson: args.missing ? null : '{\n  "enabled": false\n}',
          afterJson: args.missing ? null : '{\n  "enabled": true\n}',
        }}
      />
    );
  return (
    <AuditList
      basePath={basePath}
      data={{
        items: args.empty
          ? []
          : auditRows.map((row, i) => ({
              id: `audit-${i}`,
              at: "2026-11-11T09:00:00Z",
              // A filtered list holds that action alone.
              ...(auditRows.find((item) => item.action === args.filter) ?? row),
            })),
        total: 123,
        page: args.page,
        totalPages: 3,
        actions: ["login", "nginx:apply", "reverseproxy:update"],
        actionFilter: args.filter,
      }}
    />
  );
}
const meta = {
  id: "product-wp3e",
  title: "Product/WP-3E",
  component: Pages,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={`${base(context.args as Props)}${context.args.mode.endsWith("detail") ? "/snapshot-0" : ""}`}
        label={
          context.args.mode.startsWith("history") ? "적용 이력" : "감사 로그"
        }
        role={context.args.viewer ? "viewer" : "admin"}
        storyId={context.id}
        viewport={undefined}
        nodeName="서울 운영 노드"
      >
        <Story />
      </ProductFrame>
    ),
  ],
  args: {
    mode: "history",
    node: false,
    viewer: false,
    empty: false,
    first: false,
    unchanged: false,
    page: 2,
    filter: "nginx:apply",
    missing: false,
  },
} satisfies Meta<typeof Pages>;
export default meta;
type Story = StoryObj<typeof meta>;
export const History: Story = {};
export const HistoryEmpty: Story = { args: { empty: true } };
export const NodeHistory: Story = { args: { node: true } };
export const NodeHistoryViewer: Story = { args: { node: true, viewer: true } };
export const NodeHistoryEmpty: Story = { args: { node: true, empty: true } };
export const HistoryDetailPage: Story = { args: { mode: "history-detail" } };
export const HistoryDetailViewer: Story = {
  args: { mode: "history-detail", viewer: true },
};
export const HistoryFirst: Story = {
  args: { mode: "history-detail", first: true },
};
export const HistoryUnchanged: Story = {
  args: { mode: "history-detail", unchanged: true },
};
export const Audit: Story = { args: { mode: "audit" } };
export const AuditFirst: Story = {
  args: { mode: "audit", page: 1, filter: "" },
};
export const AuditLast: Story = { args: { mode: "audit", page: 3 } };
export const AuditEmpty: Story = { args: { mode: "audit", empty: true } };
export const AuditEmptyUnfiltered: Story = {
  args: { mode: "audit", empty: true, filter: "" },
};
export const NodeAudit: Story = { args: { mode: "audit", node: true } };
export const NodeAuditViewer: Story = {
  args: { mode: "audit", node: true, viewer: true },
};
export const AuditDetailPage: Story = { args: { mode: "audit-detail" } };
export const NodeAuditDetail: Story = {
  args: { mode: "audit-detail", node: true },
};
export const AuditDetailMissing: Story = {
  args: { mode: "audit-detail", missing: true },
};
