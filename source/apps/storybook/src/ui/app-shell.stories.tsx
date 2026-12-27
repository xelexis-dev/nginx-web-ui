import {
  AppShell,
  Button,
  PageHeader,
  Surface,
  type AppShellNavGroup,
  type AppShellProps,
} from "@repo/ui";
import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { MINIMAL_VIEWPORTS } from "storybook/viewport";
import { productViewports } from "../product/frame";
import { NAV_CATEGORIES } from "@/app/(app)/nav-links";
import { HeaderActions } from "@/components/operations/header-actions";
import { ProfileMenu } from "@/components/profile-menu";
import pageLayout from "@/components/page-layout.module.css";
import { APP_SEMVER, FULL_SHA, SHA_LABEL } from "@/lib/version";
const nav: AppShellNavGroup[] = NAV_CATEGORIES.map((group) => ({
  ...group,
  items: group.items.map((item) => ({
    ...item,
    icon: item.icon,
    match: item.href === "/" ? "exact" : "prefix",
  })),
}));
function Interactive(props: AppShellProps) {
  const [path, setPath] = useState(props.currentPath);
  useEffect(() => setPath(props.currentPath), [props.currentPath]);
  const label =
    path === "/"
      ? "개요"
      : (nav.flatMap((g) => g.items).find((i) => i.href === path)?.label ??
        "리버스 프록시");
  return (
    <AppShell
      {...props}
      currentPath={path}
      renderLink={({ onClick, ...link }) => (
        <a
          {...link}
          onClick={(event) => {
            event.preventDefault();
            setPath(link.href);
            onClick?.();
          }}
        />
      )}
    >
      <div className={pageLayout.page}>
        <PageHeader title={label} description="공통 내비게이션과 대상 표시" />
        {props.children}
      </div>
    </AppShell>
  );
}
const meta = {
  title: "UI/AppShell",
  component: AppShell,
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        ...MINIMAL_VIEWPORTS,
        ...productViewports,
        p900: { name: "900", styles: { width: "900px", height: "844px" } },
        p1024: { name: "1024", styles: { width: "1024px", height: "844px" } },
        p1280: { name: "1280", styles: { width: "1280px", height: "844px" } },
      },
    },
  },
  args: {
    nav,
    currentPath: "/",
    topbarContext: <span>로컬 서버</span>,
    topbarActions: (
      <HeaderActions
        canApply
        pendingCount={2}
        onApply={() => {}}
        profile={
          <ProfileMenu
            email="admin@example.test"
            role="admin"
            version={APP_SEMVER}
            sha={SHA_LABEL}
            fullSha={FULL_SHA}
          />
        }
      />
    ),
    version: APP_SEMVER,
    children: (
      <Surface title="운영 화면">
        <p>페이지는 가운데 1200px 안에서 폭을 채웁니다.</p>
        <Button>본문 동작</Button>
      </Surface>
    ),
  },
  render: (args) => <Interactive {...args} />,
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const SidebarScroll: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
const collapseKey = "nwui-nav-collapsed";
const expand = "메뉴 펼치기";
const collapse = "메뉴 접기";

function OverlayFixture(props: AppShellProps) {
  const [path, setPath] = useState("/");
  const [presses, setPresses] = useState(0);
  return (
    <Interactive {...props} currentPath={path}>
      <Button onClick={() => setPresses((count) => count + 1)}>본문 동작 {presses}</Button>
      <Button onClick={() => setPath("/certificates")}>경로 변경</Button>
    </Interactive>
  );
}

const playOverlay: NonNullable<Story["play"]> = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  const doc = canvasElement.ownerDocument;
  const root = doc.documentElement;
  const sidebar = canvas.getByRole("complementary");
  const menu = within(sidebar);
  const toggle = await menu.findByRole("button", { name: expand });
  const main = canvas.getByRole("main");
  const pageAction = canvas.getByRole("button", { name: "본문 동작 0" });
  const label = menu.getByText("설정");
  const link = menu.getByRole("link", { name: "리버스 프록시" });
  const stored = localStorage.getItem(collapseKey);
  const rootCollapsed = root.dataset.navCollapsed;
  const overflow = [root.style.overflow, doc.body.style.overflow];
  const assertClosed = () => expect(toggle).toHaveAttribute("aria-expanded", "false");
  const openOverlay = () => userEvent.click(toggle);

  root.dataset.navCollapsed = "true";
  try {
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-controls", sidebar.id);
    await assertClosed();
    await expect(sidebar.getBoundingClientRect().width).toBe(56);
    const pageLeft = main.getBoundingClientRect().left;
    await openOverlay();
    await expect(toggle).toHaveAccessibleName(collapse);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveFocus();
    await expect(sidebar.getBoundingClientRect().width).toBe(216);
    await expect(main.getBoundingClientRect().left).toBe(pageLeft);
    await expect(label.getBoundingClientRect().width).toBeGreaterThan(1);
    await expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
    await expect(canvas.queryByRole("dialog")).toBeNull();
    await expect(main.parentElement).not.toHaveAttribute("inert");
    await expect([root.style.overflow, doc.body.style.overflow]).toEqual(overflow);

    await userEvent.click(toggle);
    await assertClosed();

    await openOverlay();
    link.focus();
    link.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    await userEvent.keyboard("{Escape}");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    await assertClosed();
    await expect(toggle).toHaveFocus();

    await openOverlay();
    // Press a non-focusable part of the menu, then move focus directly into the page.
    await userEvent.click(label);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    pageAction.focus();
    await waitFor(assertClosed);
    await expect(pageAction).toHaveFocus();

    await openOverlay();
    await userEvent.tab();
    await assertClosed();
    await expect(sidebar.contains(doc.activeElement)).toBe(false);

    await openOverlay();
    const user = userEvent.setup();
    await user.pointer({ target: pageAction, keys: "[MouseLeft>]" });
    await assertClosed();
    await user.pointer({ keys: "[/MouseLeft]" });
    await expect(pageAction).toHaveAccessibleName("본문 동작 1");

    await openOverlay();
    await userEvent.click(link);
    await assertClosed();
    await expect(link).toHaveFocus();

    await openOverlay();
    // Change routes without a pointer press or focus change.
    canvas.getByRole("button", { name: "경로 변경" }).click();
    await waitFor(assertClosed);
    await expect(localStorage.getItem(collapseKey)).toBe(stored);
    await expect(root.dataset.navCollapsed).toBe("true");
  } finally {
    if (rootCollapsed === undefined) delete root.dataset.navCollapsed;
    else root.dataset.navCollapsed = rootCollapsed;
  }
};

export const Overlay1024Light: Story = {
  globals: { theme: "light", viewport: { value: "p1024", isRotated: false } },
  render: (args) => <OverlayFixture {...args} />,
  play: playOverlay,
};
export const Overlay1024Dark: Story = {
  ...Overlay1024Light,
  globals: { ...Overlay1024Light.globals, theme: "dark" },
};
export const Overlay900Light: Story = {
  ...Overlay1024Light,
  globals: { theme: "light", viewport: { value: "p900", isRotated: false } },
};
export const Overlay900Dark: Story = {
  ...Overlay900Light,
  globals: { ...Overlay900Light.globals, theme: "dark" },
};

export const OverlayViewportAndHistory: Story = {
  parameters: { docs: { disable: true } },
  play: async ({ canvasElement }) => {
    // A child preview isolates real viewport changes, history traversal and reload.
    const doc = canvasElement.ownerDocument;
    const frame = doc.createElement("iframe");
    frame.title = "AppShell viewport fixture";
    frame.style.cssText = "position:fixed;left:-10000px;width:1280px;height:844px;border:0";
    const url = new URL("iframe.html", doc.URL);
    url.searchParams.set("id", "ui-appshell--default");
    url.searchParams.set("viewMode", "story");
    frame.src = url.href;
    const stored = localStorage.getItem(collapseKey);
    doc.body.append(frame);
    try {
      const child = frame.contentWindow!;
      const sidebar = () => within(frame.contentDocument!.body).getByRole("complementary");
      const foot = () => within(sidebar()).getByRole("button", { name: /메뉴 (접기|펼치기)/ });
      const overlay = () => frame.contentDocument!.querySelector("[data-nav-overlay]");
      const open = () => waitFor(() => expect(overlay()).toHaveAttribute("data-nav-overlay", "open"));
      const closed = () => waitFor(() => expect(overlay()).toHaveAttribute("data-nav-overlay", "closed"));
      await waitFor(() => expect(sidebar().getBoundingClientRect().width).toBe(stored === "true" ? 56 : 216));
      const button = foot();

      frame.style.width = "1024px";
      // Read layout and click in the same turn, before the media change listener runs.
      const railWidth = sidebar().getBoundingClientRect().width;
      button.focus();
      button.click();
      await expect(railWidth).toBe(56);
      await open();
      await expect(localStorage.getItem(collapseKey)).toBe(stored);

      frame.style.width = "390px";
      await closed();
      const mobile = within(frame.contentDocument!.body).getByRole("button", { name: "메뉴 열기" });
      await expect(mobile).toHaveAttribute("aria-expanded", "false");
      await expect(mobile).toHaveFocus();

      frame.style.width = "1024px";
      const restored = await within(frame.contentDocument!.body).findByRole("button", { name: expand });
      restored.focus();
      restored.click();
      await open();
      frame.style.width = "1280px";
      await closed();
      await expect(restored).toHaveFocus();

      frame.style.width = "1024px";
      restored.click();
      await open();
      child.history.pushState(null, "", "#app-shell-history");
      child.history.back();
      await closed();
      await expect(restored).toHaveFocus();

      restored.click();
      await open();
      const loaded = new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
      });
      child.location.reload();
      await loaded;
      await waitFor(() => expect(foot()).toHaveAccessibleName(expand));
      await closed();
      await expect(localStorage.getItem(collapseKey)).toBe(stored);
    } finally {
      frame.remove();
      if (stored === null) localStorage.removeItem(collapseKey);
      else localStorage.setItem(collapseKey, stored);
    }
  },
};

export const Desktop1280: Story = {
  globals: { viewport: { value: "p1280", isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const main = canvas.getByRole("main");
    const stored = localStorage.getItem(collapseKey);
    const root = canvasElement.ownerDocument.documentElement;
    const previous = root.dataset.navCollapsed;
    const toggle = canvas.getByRole("button", { name: /메뉴 (접기|펼치기)/ });
    const wasExpanded = toggle.getAttribute("aria-expanded") === "true";
    try {
      await expect(main.getBoundingClientRect().left).toBe(wasExpanded ? 216 : 56);
      await userEvent.click(toggle);
      await expect(toggle).toHaveAttribute("aria-expanded", String(!wasExpanded));
      await expect(localStorage.getItem(collapseKey)).toBe(String(wasExpanded));
      await expect(main.getBoundingClientRect().left).toBe(wasExpanded ? 56 : 216);
    } finally {
      if ((toggle.getAttribute("aria-expanded") === "true") !== wasExpanded) {
        await userEvent.click(toggle);
      }
      if (stored === null) localStorage.removeItem(collapseKey);
      else localStorage.setItem(collapseKey, stored);
      if (previous === undefined) delete root.dataset.navCollapsed;
      else root.dataset.navCollapsed = previous;
    }
  },
};
/** The focused skip link lies above the menu (자1). */
export const SkipLink: Story = {
  globals: { viewport: { value: "p1280", isRotated: false } },
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const skip = within(canvasElement).getByRole("link", { name: "본문으로 건너뛰기" });
    skip.focus();
    const { left, top, width, height } = skip.getBoundingClientRect();
    await expect(doc.elementFromPoint(left + 1, top + height / 2)).toBe(skip);
    await expect(doc.elementFromPoint(left + width / 2, top + height / 2)).toBe(skip);
  },
};
export const Mobile390: Story = {
  globals: { viewport: { value: "p390", isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole("button", { name: "메뉴 열기" });
    const main = canvas.getByRole("main");
    await userEvent.click(toggle);
    const drawer = canvas.getByRole("dialog");
    await expect(drawer).toHaveAttribute("aria-modal", "true");
    await expect(main.parentElement).toHaveAttribute("inert");
    await expect(canvasElement.ownerDocument.body.style.overflow).toBe("hidden");
    await userEvent.click(within(drawer).getByRole("link", { name: "리버스 프록시" }));
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(main).toHaveFocus();
  },
};
export const LongTarget: Story = {
  args: {
    topbarContext: (
      <span
        style={{
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title="productiongatewaywithoutwordbreaks"
      >
        productiongatewaywithoutwordbreaks
      </span>
    ),
  },
};
