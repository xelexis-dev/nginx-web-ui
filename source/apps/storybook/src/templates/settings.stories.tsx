import { TemplatePreview } from "./preview";
// Template: a settings page (Storybook only). The contract an editable settings screen follows, built
// from @repo/ui alone: header, then one Card per group that is saved on its own. A choice is a Switch
// that names what it turns on; the save stands in the foot of the card and its result inside it.
import {
  Banner,
  Button,
  Card,
  CardFoot,
  FormStack,
  PageHeader,
  Switch,
} from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { productFrame, productViewports } from "../product/frame";
import styles from "./templates.module.css";

function SettingsTemplate({ saved }: { saved: boolean }) {
  const [admin, setAdmin] = useState(true);
  const [user, setUser] = useState(false);
  const [oauth, setOauth] = useState(true);
  return (
    <TemplatePreview className={styles.page}>
      <PageHeader
        title="보안"
      />
      <form
        className={styles.stack}
        onSubmit={(event) => event.preventDefault()}
      >
        <FormStack>
          <Card
            id="template-settings"
            title="2단계 인증 강제"
            description="저장하면 정책이 바뀐 사용자는 바로 로그아웃됩니다. 내 계정도 해당하면 로그인 화면으로 이동합니다."
            footer={
              <CardFoot>
                <Button type="submit" variant="secondary">
                  정책 저장
                </Button>
              </CardFoot>
            }
          >
            {(
              [
                ["관리자 계정", admin, setAdmin],
                ["일반 계정", user, setUser],
                ["OAuth 로그인", oauth, setOauth],
              ] as const
            ).map(([target, checked, set]) => (
              <div key={target} data-span="4">
                <Switch
                  checked={checked}
                  onCheckedChange={set}
                  label={`${target} 2단계 인증 강제`}
                  visibleLabel={target}
                />
              </div>
            ))}
            {saved ? (
              <Banner
                tone="success"
                title="정책이 저장되었습니다."
                role="status"
              />
            ) : null}
          </Card>
        </FormStack>
      </form>
    </TemplatePreview>
  );
}

const meta = {
  id: "templates-settings",
  title: "Templates/설정",
  component: SettingsTemplate,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    productFrame(() => ({
      path: "/admin/security",
      label: "보안",
      role: "admin",
    })),
  ],
  args: { saved: false },
} satisfies Meta<typeof SettingsTemplate>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: "설정" };
export const Saved: Story = { name: "저장함", args: { saved: true } };
export const Narrow: Story = {
  name: "설정 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};

export const Dark: Story = { globals: { theme: "dark" } };
