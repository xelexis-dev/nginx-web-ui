// The approved errors of the automatic backup (nwui-97, point 4): real form, safe fixtures, no request.
import { expect, userEvent, within } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { BackupSettings } from "@/app/admin/backups/settings/settings-form";
import { productFrame, productViewports } from "./frame";

const settings = {
  enabled: true, stale: false, timeZone: "Asia/Seoul", location: "/var/lib/nginx-web-ui/backups", freeBytes: 2 ** 36,
  localTime: "03:30", keepScheduled: 7, restoreScheduleConfirmationRequired: false,
  lastResult: null, lastSuccessAt: null, nextRunAt: null, retryAt: null,
};
const meta = {
  id: "product-backup-settings",
  title: "Product/자동 백업 설정",
  component: BackupSettings,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame(() => ({ path: "/admin/backups/settings", label: "자동 백업 설정", role: "admin" }))],
  args: { settings, options: { password: true, authenticator: true, passkey: false } },
} satisfies Meta<typeof BackupSettings>;
export default meta;
type Story = StoryObj<typeof meta>;

async function type(root: HTMLElement, label: string, value: string) {
  const input = within(root).getByLabelText(new RegExp(label));
  await userEvent.clear(input);
  await userEvent.type(input, value);
  await userEvent.tab();
}

export const Default: Story = { name: "기본" };
export const WrongKeep: Story = {
  name: "보관 수만 틀림",
  play: async ({ canvasElement }) => {
    await type(canvasElement, "보관할 예약 백업", "100");
    await expect(within(canvasElement).getByText("3–90 사이의 정수로 입력하세요.")).toBeVisible();
    await expect(within(canvasElement).getByText("「보관할 예약 백업」을 고치세요.")).toBeVisible();
    await expect(within(canvasElement).getByRole("button", { name: "저장" })).toBeDisabled();
  },
};
export const WrongTimeAndKeep: Story = {
  name: "시각과 보관 수가 틀림",
  play: async ({ canvasElement }) => {
    await type(canvasElement, "실행 시각", "3:30");
    await type(canvasElement, "보관할 예약 백업", "100");
    await expect(within(canvasElement).getByText("오류 2")).toBeVisible();
    await expect(within(canvasElement).getByText("「실행 시각」과 「보관할 예약 백업」을 고치세요.")).toBeVisible();
  },
};
