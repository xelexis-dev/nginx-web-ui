import {
  ChoiceCard,
  ChoiceCards,
  type ChoiceCardLinkProps,
} from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";

const meta = {
  title: "UI/ChoiceCard",
  component: ChoiceCard,
  parameters: {
    docs: {
      subtitle: "다음 화면을 고르는 카드 링크",
      description: {
        component: [
          "`ChoiceCard`는 카드 전체가 하나의 링크다: 아이콘 칸, 제목, 한 줄 설명, 오른쪽 화살표. 링크 이름은 제목이고 한 줄은 설명으로 읽힌다.",
          "",
          "- `ChoiceCards`가 같은 폭의 열로 늘어놓고 768 이하에서는 한 열로 쌓는다.",
          "- 라우터 링크(웹은 `next/link`)는 `renderLink`로 넘긴다. 받은 속성을 모두 링크에 전한다.",
        ].join("\n"),
      },
    },
  },
  args: {
    href: "/reverse-proxy/templates",
    icon: "logs",
    title: "템플릿 선택",
    description: "Nexus, GitLab 등 5개",
  },
} satisfies Meta<typeof ChoiceCard>;
export default meta;
type Story = StoryObj<typeof meta>;

function Choice() {
  const [opened, setOpened] = useState("");
  // Records the destination instead of navigating the preview frame.
  const link = ({ href, ...props }: ChoiceCardLinkProps) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        setOpened(href);
      }}
    />
  );
  return (
    <div data-opened={opened}>
      <ChoiceCards>
        <ChoiceCard
          href="/reverse-proxy/templates"
          icon="logs"
          title="템플릿 선택"
          description="Nexus, GitLab 등 5개"
          renderLink={link}
        />
        <ChoiceCard
          href="/reverse-proxy/new"
          icon="pencil"
          title="직접 입력"
          description="빈 폼에서 시작"
          renderLink={link}
        />
      </ChoiceCards>
    </div>
  );
}

/** 새 서버를 어떻게 시작할지 고르는 두 카드. */
export const Default: Story = {
  name: "두 카드",
  render: () => <Choice />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const template = canvas.getByRole("link", { name: "템플릿 선택" });
    const blank = canvas.getByRole("link", { name: "직접 입력" });
    await expect(template).toHaveAccessibleDescription("Nexus, GitLab 등 5개");
    await expect(blank).toHaveAccessibleDescription("빈 폼에서 시작");
    await expect(template).toHaveAttribute("href", "/reverse-proxy/templates");
    await expect(blank).toHaveAttribute("href", "/reverse-proxy/new");
    await userEvent.tab();
    await expect(template).toHaveFocus();
    await userEvent.tab();
    await expect(blank).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const root = canvasElement.querySelector("[data-opened]");
    await waitFor(() =>
      expect(root).toHaveAttribute("data-opened", "/reverse-proxy/new"),
    );
  },
};
