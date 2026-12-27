import { expect, userEvent, within } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { StreamList, toStreamRows, type StreamListVM } from "@/components/streams/stream-list";
import { OMITTED_STREAM_REASON } from "./fixtures";
import { productFrame, productViewports } from "./frame";

const data: StreamListVM = {
  canWrite: true,
  items: toStreamRows([
    { id: "st-db", listen: 5432, protocol: "tcp", proxyPass: "database:5432", enabled: true },
    { id: "st-dns", listen: 5353, protocol: "udp", proxyPass: "resolver:53", enabled: false },
  ], null),
};

// The real local/node list has no apply control. Its shell owns the single apply entry point.
const meta = {
  id: "product-stream-list",
  title: "Product/Streams/List",
  component: StreamList,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame(args => ({ path: "/stream", label: "Stream", role: (args.data as StreamListVM).canWrite ? "editor" : "viewer" }))],
  args: { data, basePath: "/stream", reservedPorts: { process: [3000, 3001], http: [80], streamTcp: [5432] } },
} satisfies Meta<typeof StreamList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: "Stream 목록" };
export const Empty: Story = { name: "빈 목록", args: { data: { ...data, items: [] } } };
export const Viewer: Story = { name: "보기 전용", args: { data: { ...data, canWrite: false } } };
export const Mobile: Story = { name: "Stream 목록 · 390", globals: { viewport: { value: "p390", isRotated: false } } };

export const StatusDetails: Story = {
  name: "Stream 상태 설명",
  args: { data: { canWrite: true, items: toStreamRows([
    { id: "a", listen: 15432, protocol: "tcp", proxyPass: "db.example.com:5432", enabled: true },
    { id: "b", listen: 1883, protocol: "tcp", proxyPass: "192.0.2.20:1883", enabled: true },
    { id: "c", listen: 5353, protocol: "udp", proxyPass: "192.0.2.53:53", enabled: true },
    { id: "d", listen: 3306, protocol: "tcp", proxyPass: "192.0.2.21:3306", enabled: false },
  ], {
    servers: [], upstreams: [], hasChanges: true,
    streams: [
      { key: "a", label: "15432/TCP", status: "skipped", reason: OMITTED_STREAM_REASON, changes: [] },
      { key: "b", label: "1883/TCP", status: "changed", changes: [] },
    ],
  }) } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const button = canvas.getByRole("button", { name: "확인 필요" });
    await userEvent.click(button);
    await expect(button.parentElement).toHaveAttribute("data-floating-open");
    await expect(canvas.getByRole("tooltip")).toHaveTextContent(OMITTED_STREAM_REASON);
    await userEvent.keyboard("{Escape}");
    await expect(button.parentElement).not.toHaveAttribute("data-floating-open");
    await userEvent.click(button);
  },
};
export const StatusDetailsClosed: Story = { name: "상태 설명 닫힘", args: StatusDetails.args };
export const StatusDetailsMobile: Story = {
  ...StatusDetails, name: "Stream 상태 설명 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};
