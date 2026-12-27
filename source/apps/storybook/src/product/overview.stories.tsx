// Product: the real apps/web overview component (components/operations/overview.tsx) with sample
// values of its production view model. The app reads these values from the API (lib/overview-read).
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { OperationsOverview } from "@/components/operations/overview";
import { OVERVIEW, OVERVIEW_DEGRADED, OVERVIEW_VIEWER, OMITTED_SERVER_REASON, SERVER_LIST_OMITTED } from "./fixtures";
import { productFrame, productViewports } from "./frame";

const meta = {
  id: "product-operations-overview",
  title: "Product/Operations/개요",
  component: OperationsOverview,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    productFrame((args) => {
      const { servers } = (args as { vm: typeof OVERVIEW }).vm;
      return { path: "/", label: "개요", role: servers.ok && servers.data.canWrite ? "editor" : "viewer" };
    }),
  ],
} satisfies Meta<typeof OperationsOverview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: "개요", args: { vm: OVERVIEW }, play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await expect(canvasElement.querySelectorAll('dl[data-columns="4"] > div')).toHaveLength(4);
  if (!OVERVIEW.nodes.ok) throw new Error("node fixture missing");
  await expect(canvas.getByText(`연결된 노드 ${OVERVIEW.nodes.data.length}대`)).toBeVisible();
  await expect(canvas.getByRole("link", { name: "노드 관리" })).toHaveAttribute("href", "/nodes");
  for (const node of OVERVIEW.nodes.data) await expect(canvas.queryByText(node.name)).toBeNull();
  await expect(canvasElement.querySelectorAll('a[href^="/nodes/"]')).toHaveLength(0);
} };
/** nginx 수치 없음, 인증서·노드·이벤트 읽기 실패(그 칸에 이유). 나머지는 그대로 보인다. */
/** 보기 전용(viewer): 쓰기·적용 없이 같은 요약. */
export const Viewer: Story = { name: "보기 전용", args: { vm: OVERVIEW_VIEWER } };
export const Degraded: Story = { name: "보조 읽기 실패", args: { vm: OVERVIEW_DEGRADED } };
export const Mobile: Story = { play: Default.play, name: "개요 · 390", args: { vm: OVERVIEW }, globals: { viewport: { value: "p390", isRotated: false } } };

/** 「구성」 카드의 작은 글자는 낱말 가운데에서 끊기지 않는다. */
const wholeWords: Story["play"] = async ({ canvasElement }) => {
  const card = within(within(canvasElement).getByRole("heading", { name: "구성" }).closest("section")!);
  for (const words of [...card.getAllByText("활성 / 전체"), card.getByText("등록된 인증서")]) {
    await expect(words.getBoundingClientRect().height).toBeLessThan(20);
    await expect(words.scrollWidth).toBeLessThanOrEqual(words.parentElement!.clientWidth);
  }
};
const widths = {
  p1024: { name: "1024", styles: { width: "1024px", height: "900px" } },
  p1280: { name: "1280", styles: { width: "1280px", height: "900px" } },
};
export const Config1280: Story = {
  name: "구성 · 1280", args: { vm: OVERVIEW }, play: wholeWords,
  parameters: { viewport: { options: { ...productViewports, ...widths } } },
  globals: { viewport: { value: "p1280", isRotated: false } },
};
export const Config1024: Story = {
  ...Config1280, name: "구성 · 1024",
  globals: { viewport: { value: "p1024", isRotated: false } },
};

export const NodeEvent: Story = {
  name: "노드 이벤트 · 대상 이름 비노출",
  args: { vm: { ...OVERVIEW, events: { ok:true, data:[
    { id:"node-event", at:"2026-10-31T13:00:00Z", action:"node:pair", target:"노드", actor:"operator@example.test" },
  ] } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const event = canvas.getByText("node:pair").parentElement!;
    await expect(event).toHaveTextContent("노드");
    await expect(event).toHaveTextContent("operator@example.test");
    await expect(canvas.queryByText("edge-02")).toBeNull();
  },
};

export const StatusDetails: Story = {
  name: "개요 서버 상태 설명",
  args: { vm: {
    ...OVERVIEW,
    servers: OVERVIEW.servers.ok ? { ok: true, data: {
      ...OVERVIEW.servers.data, rows: SERVER_LIST_OMITTED.items, total: SERVER_LIST_OMITTED.items.length,
      pendingCount: 3, pendingItems: [
        { key: "b", label: "shop.example.com:443", status: "skipped", reason: OMITTED_SERVER_REASON, keepsPrevious: false },
        { key: "k", label: "api.example.com:443", status: "skipped", reason: OMITTED_SERVER_REASON, keepsPrevious: true },
        { key: "e", label: "mail.example.com:443", status: "changed" },
      ],
    } } : OVERVIEW.servers,
  } },
  play: async ({ canvasElement }) => {
    const table = within(within(canvasElement).getByRole("table", { name: "서버 상태" }));
    await userEvent.click(table.getByRole("button", { name: "확인 필요" }));
    await expect(table.getByRole("tooltip")).toHaveTextContent(OMITTED_SERVER_REASON);
    const pending = within(canvasElement).getByRole("heading", { name: "미적용 변경 3건" }).closest("section")!;
    await expect(within(pending).getAllByRole("listitem")).toHaveLength(3);
    const row = (label: string) => within(within(pending).getByText(label).parentElement!);
    const left = row("shop.example.com:443");
    await userEvent.click(left.getByRole("button", { name: "적용에서 제외됨" }));
    await expect(left.getByRole("tooltip")).toHaveTextContent("이 항목은 지금 동작하지 않습니다.");
    await expect(left.getByRole("tooltip")).toHaveTextContent(OMITTED_SERVER_REASON);
    const refused = row("api.example.com:443");
    await userEvent.click(refused.getByRole("button", { name: "적용에서 제외됨" }));
    await expect(refused.getByRole("tooltip")).toHaveTextContent("이전 설정을 유지합니다.");
    await expect(row("mail.example.com:443").queryByRole("button")).toBeNull();
  },
};
export const StatusDetailsClosed: Story = { name: "상태 설명 닫힘", args: StatusDetails.args };
export const StatusDetailsMobile: Story = {
  ...StatusDetails, name: "개요 서버 상태 설명 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};
