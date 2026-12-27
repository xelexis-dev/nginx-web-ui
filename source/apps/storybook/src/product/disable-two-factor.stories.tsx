import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader } from "@repo/ui";
import { TwoFactorDisable } from "@/app/(app)/account/2fa/two-factor-forms";
import layout from "@/components/page-layout.module.css";
import { productFrame, productViewports } from "./frame";
const meta = {
  id: "product-account-2fa-disable",
  title: "Product/Account/2FA Disable",
  component: TwoFactorDisable,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame(() => ({ path: "/account/2fa/disable", label: "2단계 인증 해제", role: "editor" }))],
  render: () => <section className={layout.page}>
    <PageHeader title="2단계 인증 해제" />
    <TwoFactorDisable />
  </section>,
} satisfies Meta<typeof TwoFactorDisable>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = { name: "2FA 해제" };
export const Mobile: Story = { name: "2FA 해제 · 390", globals: { viewport: { value: "p390", isRotated: false } } };
