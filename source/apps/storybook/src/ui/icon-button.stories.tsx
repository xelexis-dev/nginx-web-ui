import { Icon, IconButton, NamedIconButton } from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, waitFor, within } from "storybook/test";

const meta = {
  title: "UI/IconButton",
  component: IconButton,
  args: { label: "알림", children: <Icon name="notifications" />, onClick: fn() },
  parameters: { docs: { description: { component: "공통 Button을 확장한 정사각형 버튼입니다. label은 필수 접근성 이름입니다. md는 32px, sm은 28px, lg는 40px, xs는 24px이며, 색상·hover·눌림·포커스·비활성은 Button과 같습니다. 기본 variant는 md에서 secondary, sm에서 ghost이며 type은 button입니다. 유틸리티 동작은 32px secondary, 행 동작은 28px ghost를 사용하며, 키보드 포커스 링은 유지합니다." } } },
  argTypes: {
    variant: { control: "inline-radio", options: ["primary", "secondary", "danger", "ghost", "dangerQuiet"] },
    size: { control: "inline-radio", options: ["md", "sm", "lg", "xs"] },
    children: { control: false },
  },
} satisfies Meta<typeof IconButton>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Small: Story = { args: { size: "sm" } };
export const Disabled: Story = { args: { disabled: true } };
export const Ghost: Story = { args: { variant: "ghost", label: "메뉴 닫기", children: <Icon name="close" /> } };

export const Header: Story = { name: "헤더 아이콘", args: { size: "md", variant: "secondary" } };
export const HeaderOpen: Story = { name: "헤더 아이콘 · 열림", args: { size: "md", variant: "secondary", "aria-expanded": true, "aria-haspopup": "menu" }, parameters: { docs: { description: { story: "메뉴가 열린 트리거의 외형 예시입니다. 실제 메뉴 동작은 Product/Header에서 확인합니다." } } } };
export const Pressed: Story = { name: "토글 · 켜짐", args: { variant: "ghost", label: "자동 새로고침", children: <Icon name="refresh" />, "aria-pressed": true }, parameters: { docs: { description: { story: "켜진 토글은 aria-pressed로 알리고, 메뉴가 열린 트리거와 같은 누른 면을 유지합니다." } } } };

function IconStates() {
  return <main style={{ maxWidth: 1200, marginInline: "auto" }}>
    <h1>아이콘 버튼 상태</h1>
    {["default", "hover", "focus", "disabled"].map((state) => <section key={state} data-action-state={state}>
      <h2>{({ default: "기본", hover: "마우스 올림", focus: "키보드 포커스", disabled: "비활성" })[state]}</h2>
      <div style={{ display: "flex", gap: 24, padding: 8 }}>
        <IconButton label="유틸리티 설정 새로고침" ref={(el) => { if (el) el.dataset.refAttached = "true"; }} data-size="md" disabled={state === "disabled"}><Icon name="refresh" /></IconButton>
        <IconButton label="긴 이름의 리버스 프록시 서버 설정을 편집합니다" data-size="sm" size="sm" disabled={state === "disabled"}><Icon name="settings" /></IconButton>
      </div>
    </section>)}
  </main>;
}
export const StatesLight: Story = { render: () => <IconStates />, globals: { theme: "light" } };
export const StatesDark: Story = { render: () => <IconStates />, globals: { theme: "dark" } };

export const ExtraSmall: Story = { args: { size: "xs", label: "추가", children: <Icon name="plus" size={14} /> } };

export const ShownNameLight: Story = {
  globals: { theme: "light" },
  render: () => (
    <>
      <NamedIconButton size="sm" variant="secondary" label="김하늘 승인" shownName="승인">
        <Icon name="check" />
      </NamedIconButton>
      <NamedIconButton disabled size="sm" variant="secondary" label="김하늘 거절" shownName="거절">
        <Icon name="close" />
      </NamedIconButton>
    </>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const button = canvas.getByRole("button", { name: "김하늘 승인" });

    await userEvent.tab();
    await expect(button).toHaveFocus();
    await expect(canvas.getByText("승인")).toHaveAttribute("aria-hidden", "true");
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByText("승인")).not.toBeInTheDocument();
    await expect(button).toHaveFocus();
    button.blur();

    fireEvent.pointerOver(button, { pointerType: "mouse" });
    await expect(canvas.queryByText("승인")).not.toBeInTheDocument();
    await expect(await canvas.findByText("승인")).toHaveAttribute("aria-hidden", "true");
    await expect(button).toHaveAccessibleName("김하늘 승인");
    await userEvent.click(button);
    await waitFor(() => expect(canvas.queryByText("승인")).not.toBeInTheDocument());
    button.blur();
    fireEvent.pointerOut(button, { pointerType: "mouse" });

    fireEvent.pointerOver(button, { pointerType: "touch" });
    const disabled = canvas.getByRole("button", { name: "김하늘 거절" });
    fireEvent.pointerOver(disabled.parentElement!, { pointerType: "mouse" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(canvas.queryByText("승인")).not.toBeInTheDocument();
    await expect(canvas.queryByText("거절")).not.toBeInTheDocument();
  },
};
export const ShownNameDark: Story = { ...ShownNameLight, globals: { theme: "dark" } };
