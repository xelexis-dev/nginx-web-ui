import { PageHeader, SectionNav } from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PROXY_TABS, ADMIN_CATEGORIES } from "@/app/(app)/nav-links";
import { nodeNavCategories } from "@/app/(node)/nodes/[id]/node-nav";
const meta = {
  title: "UI/SectionNav",
  component: SectionNav,
  render: (args) => (
    <div style={{ maxWidth: 1200, marginInline: "auto" }}>
      <PageHeader title="섹션 내비게이션" />
      <SectionNav {...args} />
    </div>
  ),
  args: {
    items: PROXY_TABS,
    currentPath: "/reverse-proxy",
    label: "프록시 구성",
  },
} satisfies Meta<typeof SectionNav>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Tabs: Story = {};
export const TabsDark: Story = { globals: { theme: "dark" } };
export const GroupedTabs: Story = {
  args: {
    groups: ADMIN_CATEGORIES,
    items: undefined,
    currentPath: "/admin/security",
    label: "관리자 설정",
  },
};
export const NodeTabs: Story = {
  args: {
    groups: nodeNavCategories("example", "admin"),
    items: undefined,
    currentPath: "/nodes/example/audit",
    label: "노드 메뉴",
  },
};
/** 좁은 화면(390): 키보드로 고른 탭은 늘 다 보인다. 페이지는 움직이지 않는다. */
export const KeyboardNarrow: Story = {
  ...NodeTabs,
  globals: { viewport: { value: "ui390", isRotated: false } },
  parameters: { viewport: { options: { ui390: { name: "Mobile 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  play: async ({ canvasElement }) => {
    const nav = within(canvasElement).getByRole("navigation", { name: "노드 메뉴" });
    const links = within(nav).getAllByRole("link");
    const scroller = canvasElement.ownerDocument.scrollingElement!;
    const top = scroller.scrollTop;
    const whole = (link: HTMLElement) => {
      const outer = nav.getBoundingClientRect();
      const inner = link.getBoundingClientRect();
      return inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
    };
    links[0]!.focus();
    await userEvent.keyboard("{Home}");
    for (const link of [...links.slice(1), links[0]!]) {
      await userEvent.keyboard("{ArrowRight}");
      await expect(link).toHaveFocus();
      await waitFor(() => expect(whole(link)).toBe(true));
    }
    await expect(scroller.scrollTop).toBe(top);
  },
};
export const Long: Story = {
  args: {
    items: [
      {
        href: "/long",
        label: "productiongatewaywithoutwordbreaks 긴 이름의 구성 메뉴",
      },
    ],
    currentPath: "/long",
  },
};
