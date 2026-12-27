import { startTransition, useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Button } from "@repo/ui";
import { ApplyDialog } from "@/components/apply-dialog";
import type { ApplyBarResult } from "@/components/apply-bar";
import {
  ToastProvider,
  ToastViewport,
  useToast,
} from "@/components/notifications/toast-provider";
import { productFrame, productViewports } from "./frame";
import type { ConfigDiff } from "@/lib/config-diff";

const longName =
  "edge-cdn.example.test static-assets.example.test media-content-delivery.edge.test";
const added = {
  key: "a",
  label: "app.example.test:80",
  status: "added" as const,
  changes: [],
};
const excluded = {
  key: "x",
  label: "excluded.example.test:3001",
  status: "skipped" as const,
  changes: [],
  reason: "포트 3001은 내부 API가 사용합니다.",
};
const diff: ConfigDiff = {
  hasChanges: true,
  streams: [],
  upstreams: [],
  servers: [
    ...Array.from({ length: 12 }, (_, i) => ({
      ...added,
      key: String(i),
      label: `${i === 11 ? longName : `app-${i}.example.test`}:80`,
    })),
    {
      key: "c1",
      label: "api.example.test:80",
      status: "changed",
      changes: [
        {
          field: "config",
          before: {
            locations: [{ path: "/", proxyPass: "http://old.test" }],
            tlsPort: 443,
            redirectHttp: false,
          },
          after: {
            locations: [
              { path: "/", proxyPass: "http://new.test" },
              { path: "/api", proxyPass: "http://api.test" },
              { path: "/assets", proxyPass: "http://assets.test" },
            ],
            tlsPort: 443,
            redirectHttp: true,
          },
        },
      ],
    },
    {
      key: "c2",
      label: "active.example.test:80",
      status: "changed",
      changes: [{ field: "enabled", before: false, after: true }],
    },
    {
      key: "r",
      label: "legacy.example.test:80",
      status: "removed",
      changes: [],
    },
    excluded,
  ],
};
const namedDiff: ConfigDiff = {
  hasChanges: true,
  streams: [],
  upstreams: [],
  servers: [
    {
      key: "api",
      label: "api.example.com:443",
      status: "changed",
      changes: [
        { field: "upstreamId", before: "old-pool", after: "new-pool" },
        { field: "certificateId", before: "deleted-cert", after: "wildcard-cert" },
      ],
    },
    {
      key: "shop",
      label: "shop.example.com:443",
      status: "changed",
      changes: [{ field: "certificateId", before: "592827ea-old", after: "49a5ce29-new" }],
    },
  ],
};
const reviewNames = {
  "old-pool": "app_pool",
  "new-pool": "app_pool_v2",
  "wildcard-cert": "와일드카드 (*.example.com)",
  "592827ea-old": "shop.example.com",
  "49a5ce29-new": "shop.example.com",
};
const output = Array.from(
  { length: 12 },
  (_, i) => `nginx: [emerg] 검사 출력 ${i + 1}`,
).join("\n");
type State =
  | "Z"
  | "S"
  | "L"
  | "N"
  | "V"
  | "partial-reopened"
  | "toast-list"
  | "three-toasts"
  | "unknown-empty"
  | "unknown"
  | "names";
function SeedToasts({ state }: { state: State }) {
  const { toast } = useToast();
  useEffect(() => {
    if (["partial-reopened", "toast-list", "three-toasts"].includes(state))
      toast({
        key: "prior",
        severity: "warning",
        title: "일부 설정을 적용하지 못했습니다",
        body: "표시된 이유를 확인하세요.",
        persistent: true,
      });
    if (state === "three-toasts")
      for (let i = 0; i < 3; i++)
        toast({
          key: `persistent-${i}`,
          severity: "warning",
          title: `확인할 알림 ${i + 1}`,
          persistent: true,
          output,
        });
  }, [state, toast]);
  return null;
}
function ApplyPreview({
  outcome = "failure",
  state = "L",
}: {
  state?: State;
  outcome?:
    "success" | "failure" | "transport" | "node" | "unauthorized" | "partial";
}) {
  const [open, setOpen] = useState(true);
  const result = (): ApplyBarResult =>
    outcome === "success"
      ? { ok: true, output: "nginx: test is successful" }
      : outcome === "partial"
        ? {
            ok: true,
            output: "nginx: test is successful\n적용에서 제외한 설정 1개",
          }
        : outcome === "failure"
          ? { ok: false, output }
          : outcome === "transport"
            ? { ok: false, error: "요청을 보낼 수 없습니다." }
            : {
                ok: false,
                nodeError: {
                  nodeId: "preview-node",
                  retryHref: "/nodes/preview-node/reverse-proxy",
                  listHref: "/nodes",
                  failure: {
                    kind: outcome === "node" ? "unreachable" : "unauthorized",
                    message: output,
                  },
                },
              };
  const pendingDiff = state === "names" ? namedDiff :
    state === "Z" || state === "unknown-empty"
      ? { ...diff, hasChanges: false, servers: [] }
      : state === "S"
        ? { ...diff, servers: [added] }
        : state === "partial-reopened"
          ? { ...diff, servers: [excluded] }
          : state === "N"
            ? { ...diff, servers: diff.servers.slice(-3) }
            : diff;
  return (
    <ToastProvider>
      <Button onClick={() => setOpen(true)}>설정 적용 검토</Button>
      <ApplyDialog
        open={open}
        onClose={() => setOpen(false)}
        target={
          state === "N"
            ? { kind: "node", id: "preview-node", name: "edge-seoul-02" }
            : { kind: "local" }
        }
        targetLabel={state === "N" ? "edge-seoul-02" : "로컬 서버"}
        canApply={state !== "V"}
        pendingCount={pendingDiff.servers.length}
        pendingHasBaseline={state !== "unknown-empty" && state !== "unknown"}
        pendingDiff={pendingDiff}
        names={state === "names" ? reviewNames : undefined}
        applyAction={async () => {
          await new Promise((resolve) => setTimeout(resolve, 4000));
          return result();
        }}
      />
      <SeedToasts state={state} />
      <ToastViewport />
    </ToastProvider>
  );
}
const nodeFailed = "노드에서 오류가 발생했습니다";
const nodeFailure: ApplyBarResult = {
  ok: false,
  nodeError: {
    nodeId: "preview-node",
    retryHref: "/nodes/preview-node/reverse-proxy",
    listHref: "/nodes",
    failure: { kind: "node_error", message: "fixture" },
  },
};
/** The page is read again within the action, as `router.refresh()` does it. */
function RefreshPreview({ next, result = nodeFailure }: { next: ConfigDiff | null; result?: ApplyBarResult }) {
  const [data, setData] = useState<ConfigDiff | null>(diff);
  return (
    <ToastProvider>
      {data && (
        <ApplyDialog
          open
          onClose={() => {}}
          target={{ kind: "node", id: "preview-node", name: "edge-seoul-02" }}
          targetLabel="edge-seoul-02"
          canApply
          pendingCount={data.servers.length}
          pendingHasBaseline
          pendingDiff={data}
          applyAction={async () => {
            startTransition(() => setData(next));
            return result;
          }}
        />
      )}
      <ToastViewport />
    </ToastProvider>
  );
}
const submitReview = async (body: ReturnType<typeof within>, said = nodeFailed) => {
  await userEvent.click(body.getByRole("button", { name: "edge-seoul-02에 적용" }));
  await waitFor(() => expect(body.getAllByText(said).length).toBeGreaterThan(0));
};
const meta = {
  id: "product-apply-review",
  title: "Product/설정 적용 검토",
  component: ApplyPreview,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    productFrame(() => ({
      path: "/reverse-proxy",
      label: "설정 적용 검토",
      role: "editor",
    })),
  ],
} satisfies Meta<typeof ApplyPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Failure: Story = { args: { outcome: "failure" } };
export const Success: Story = { args: { outcome: "success" } };
export const Transport: Story = { args: { outcome: "transport" } };
export const Node: Story = { args: { outcome: "node", state: "N" } };
export const Unauthorized: Story = { args: { outcome: "unauthorized" } };
export const Empty: Story = { args: { state: "Z" } };
export const Single: Story = { args: { state: "S" } };
export const Viewer: Story = { args: { state: "V" } };
export const PartialReopened: Story = {
  args: { state: "partial-reopened", outcome: "partial" },
};
export const ToastList: Story = { args: { state: "toast-list" } };
export const ThreeToasts: Story = { args: { state: "three-toasts" } };
export const UnknownEmpty: Story = { args: { state: "unknown-empty" } };
export const UnknownBaseline: Story = { args: { state: "unknown" } };
export const ResolvedNames: Story = { args: { state: "names" } };
/** The number changes under an open dialog: the tab and the place in the list stay. */
export const RefreshKeepsPlace: Story = {
  render: () => <RefreshPreview next={{ ...diff, servers: diff.servers.slice(0, -1) }} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole("dialog", { name: "설정 적용" });
    const scroller = dialog.querySelector("[data-target-id]")!.parentElement!;
    scroller.scrollTop = 40;
    const place = scroller.scrollTop;
    await userEvent.click(body.getByRole("tab", { name: /nginx 설정 보기/ }));
    await submitReview(body);
    await waitFor(() => expect(body.getByRole("tab", { name: `변경 목록 ${diff.servers.length - 1}` })).toBeVisible());
    await expect(body.getByRole("tab", { name: /nginx 설정 보기/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(body.getByRole("tab", { name: /변경 목록/ }));
    await expect(scroller.scrollTop).toBe(place);
  },
};
/** The node does not answer the new read, so the shell has no dialog any more: the failure is still said. */
export const RefreshWithoutNode: Story = {
  render: () => <RefreshPreview next={null} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await body.findByRole("dialog", { name: "설정 적용" });
    await submitReview(body);
    await waitFor(() => expect(body.queryByRole("dialog")).toBeNull());
    await expect(body.getAllByText(nodeFailed).length).toBeGreaterThan(0);
  },
};
/** The same after an apply that went well: the success is still said. */
export const RefreshWithoutNodeAfterSuccess: Story = {
  render: () => <RefreshPreview next={null} result={{ ok: true, output: "nginx: test is successful" }} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await body.findByRole("dialog", { name: "설정 적용" });
    await submitReview(body, "nginx -t 통과, reload 완료");
    await waitFor(() => expect(body.queryByRole("dialog")).toBeNull());
    await expect(body.getAllByText("nginx -t 통과, reload 완료").length).toBeGreaterThan(0);
  },
};
