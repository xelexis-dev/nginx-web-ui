import { PageHeader, ContextBar, StatusBadge } from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
const meta = {
  title: "UI/ContextBar",
  component: ContextBar,
  parameters: { layout: "fullscreen" },
  // As shipped: a full-width band above the page column; the row lines up with the content.
  render: (args) => (
    <>
      <ContextBar {...args} />
      <div style={{ maxWidth: "calc(var(--size-content) + 2 * var(--page-x))", marginInline: "auto", paddingInline: "var(--page-x)" }}>
        <PageHeader title="개요" />
      </div>
    </>
  ),
  args: {
    name: "서울 운영 노드",
    facts: "v2.3.1",
    status: <StatusBadge tone="success" size="sm">응답함</StatusBadge>,
  },
} satisfies Meta<typeof ContextBar>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Online: Story = {};
export const OnlineDark: Story = { globals: { theme: "dark" } };
export const Offline: Story = {
  args: {
    offline: true,
    facts: undefined,
    status: <StatusBadge tone="error" size="sm">응답 없음</StatusBadge>,
  },
};
export const OfflineDark: Story = { ...Offline, globals: { theme: "dark" } };
/** The node answered and refused: the word of the node list, in the look of a node that cannot be read. */
export const Refused: Story = {
  args: {
    offline: true,
    facts: undefined,
    status: <StatusBadge tone="error" size="sm">연결 끊김</StatusBadge>,
  },
};
export const RefusedDark: Story = { ...Refused, globals: { theme: "dark" } };
export const VersionMismatch: Story = {
  args: {
    offline: true,
    facts: undefined,
    status: <StatusBadge tone="warning" size="sm">버전 불일치</StatusBadge>,
  },
};
export const VersionMismatchDark: Story = { ...VersionMismatch, globals: { theme: "dark" } };
export const Long: Story = {
  args: {
    name: "productiongatewaywithoutwordbreaks-서울-데이터센터-장애대응-원격노드",
  },
};
export const LongDark: Story = { ...Long, globals: { theme: "dark" } };
