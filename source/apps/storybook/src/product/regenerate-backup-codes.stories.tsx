import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader } from "@repo/ui";
import { RegenerateBackupCodesForm } from "@/app/(app)/account/2fa/regenerate-backup-codes-form";
import layout from "@/components/page-layout.module.css";
import { productFrame, productViewports } from "./frame";

const meta = {
  id: "product-account-2fa-regenerate",
  title: "Product/Account/2FA Regenerate",
  component: RegenerateBackupCodesForm,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame(() => ({ path: "/account/2fa/backup-codes/new", label: "백업 코드 재발급", role: "editor" }))],
  render: args => <section className={layout.page}>
    <PageHeader title="백업 코드 재발급" />
    <RegenerateBackupCodesForm {...args} />
  </section>,
  args: { hasPassword: true },
} satisfies Meta<typeof RegenerateBackupCodesForm>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = { name: "비밀번호로 본인 확인" };
export const OAuthOnly: Story = { name: "OAuth 계정 · 인증 앱 확인", args: { hasPassword: false } };
export const Mobile: Story = { name: "백업 코드 재발급 · 390", globals: { viewport: { value: "p390", isRotated: false } } };
