import { Button, Field, Select, type SelectOption } from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { useArgs } from "storybook/preview-api";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

const protocols: SelectOption[] = [
  { value: "tcp", label: "TCP" },
  { value: "udp", label: "UDP" },
];
// More than five options: the search box appears automatically.
const roles: SelectOption[] = [
  "admin",
  "editor",
  "viewer",
  "auditor",
  "operator",
  "guest",
  "service",
].map((value) => ({ value, label: value }));

const meta = {
  title: "UI/Select",
  component: Select,
  decorators: [
    (Story) => (
      <main
        style={{ maxWidth: 1200, margin: "0 auto", width: "100%", minWidth: 0 }}
      >
        <h1>선택 목록</h1>
        <Story />
      </main>
    ),
  ],
  parameters: {
    docs: {
      subtitle: "정해진 목록에서 하나를 고르는 드롭다운",
      description: {
        component: [
          "앱의 **유일한 드롭다운**이다. 네이티브 `<select>` 대신 항상 이것을 쓴다. 값은 반드시 `options` 중 하나다(목록에 없는 값을 받아야 하면 `Combobox`).",
          "",
          "- **폼 제출:** `name`을 주면 숨은 입력이 값을 싣는다(비제어형, `defaultValue`로 초기값).",
          "- **제어형:** `value` + `onChange`. 부모가 값을 가진다.",
          "- **검색:** 옵션이 5개보다 많으면 목록 위에 검색창이 자동으로 나온다(`searchable`로 강제). 이름으로 거르고, 없으면 「결과 없음」.",
          "- **키보드:** 닫힌 상태에서 Enter·Space·↓로 열고, ↑/↓로 이동, Enter로 선택, Esc로 닫는다. Tab으로 나가거나 바깥을 누르면 닫힌다.",
          "- 라벨이 화면에 없으면 `aria-label`로 이름을 준다.",
        ].join("\n"),
      },
    },
  },
  args: { options: protocols, "aria-label": "프로토콜", onChange: fn() },
  argTypes: {
    options: {
      description: "고를 수 있는 값과 표시 이름",
      table: { type: { summary: "{ value: string; label: string }[]" } },
    },
    // `value` makes Select controlled; only the Controlled story wires it (below).
    value: {
      control: false,
      description: "제어형 값. 주면 부모가 값을 가진다(`onChange` 필요)",
    },
    // Read once on mount: editing it afterwards would change nothing on screen.
    defaultValue: {
      control: false,
      description: "비제어형 초기값. 처음 그릴 때 한 번만 읽는다",
    },
    onChange: { description: "선택이 바뀌면 새 값으로 호출" },
    name: { description: "주면 같은 이름의 숨은 입력이 값을 폼에 싣는다" },
    placeholder: {
      description: "아무것도 고르지 않았을 때 문구",
      table: { defaultValue: { summary: '"선택하세요"' } },
    },
    searchable: {
      description:
        "검색창 표시를 강제한다. 생략하면 옵션이 5개보다 많을 때만 보인다",
    },
    disabled: { description: "열 수 없게 막는다" },
    id: {
      control: false,
      description: "트리거 버튼의 id(`<label htmlFor>` 연결용)",
    },
    "aria-label": { description: "화면에 라벨이 없을 때 읽어 줄 이름" },
    "aria-invalid": {
      description:
        "오류 상태. `Field`에 `error`가 있으면 자동으로 붙고, 테두리가 `--danger`로 바뀐다(hover·열림에서도 유지)",
    },
  },
} satisfies Meta<typeof Select>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 비제어형: `name`으로 숨은 입력이 값을 폼에 싣는다. 초기값은 `defaultValue`. */
export const Uncontrolled: Story = {
  args: { name: "protocol", defaultValue: "tcp" },
};

/** 아직 고르지 않은 상태. `placeholder` 문구가 보인다. */
export const Placeholder: Story = {};

/** 옵션이 5개보다 많으면 검색창이 나온다. 없는 이름을 입력하면 「결과 없음」. */
export const SearchableWhenLong: Story = {
  args: { options: roles, "aria-label": "역할" },
};

/** 비활성. 값은 보이지만 열리지 않는다. */
export const Disabled: Story = {
  args: { defaultValue: "udp", disabled: true },
};

/** 제어형: 스토리 인자가 값을 가지므로 Controls와 목록이 함께 바뀐다. */
export const Controlled: Story = {
  args: { value: "udp" },
  argTypes: {
    value: { control: "inline-radio", options: protocols.map((o) => o.value) },
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <Select
          {...args}
          onChange={(next) => {
            updateArgs({ value: next });
            args.onChange?.(next);
          }}
        />
        <output>선택: {args.value}</output>
      </div>
    );
  },
};

/** 폼 안에서: 제출하면 숨은 입력의 값이 `FormData`에 실린다. */
export const InForm: Story = {
  args: { name: "protocol", defaultValue: "tcp" },
  render: function Render(args) {
    const [sent, setSent] = useState<string | null>(null);
    return (
      <form
        style={{ display: "grid", gap: 12 }}
        onSubmit={(event) => {
          event.preventDefault();
          setSent(String(new FormData(event.currentTarget).get("protocol")));
        }}
      >
        <Select {...args} />
        <div>
          <Button type="submit">저장</Button>
        </div>
        <output>
          {sent === null ? "아직 제출하지 않음" : `제출된 값: ${sent}`}
        </output>
      </form>
    );
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("combobox", { name: "프로토콜" }));
    await userEvent.click(c.getByRole("option", { name: "UDP" }));
    await userEvent.click(c.getByRole("button", { name: "저장" }));
    await expect(c.getByText("제출된 값: udp")).toBeVisible();
  },
};

/** 오류 상태: `Field`의 `error`가 트리거에 `aria-invalid`와 오류 문구 연결(`aria-describedby`)을 넣는다. 테두리는 hover·열림에서도 `--danger`를 유지하고, 포커스 링은 그대로다. */
export const Invalid: Story = {
  args: { "aria-label": undefined },
  render: (args) => (
    <Field
      label="프로토콜"
      htmlFor="protocol-invalid"
      error="프로토콜을 고르세요."
      required
    >
      <Select {...args} id="protocol-invalid" />
    </Field>
  ),
};

export const Hover: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole("combobox", { name: "프로토콜" }),
    );
  },
};
export const Focus: Story = {
  play: async () => {
    await userEvent.tab();
  },
};
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("combobox", { name: "프로토콜" }),
    );
    await expect(within(canvasElement).getByRole("listbox")).toBeVisible();
  },
};
export const Selected: Story = {
  args: { defaultValue: "tcp" },
  play: Open.play,
};

/** 열린 동안 포커스 선은 테두리 안쪽에 있다. 필드와 목록의 양 끝이 한 줄에 맞는다. 닫힌 필드의 선은 바깥에 그대로 있다. */
export const OpenLineInside: Story = {
  args: { defaultValue: "tcp" },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const field = c.getByRole("combobox", { name: "프로토콜" });
    await userEvent.tab();
    await expect(field).toHaveFocus();
    await expect(getComputedStyle(field).outlineStyle).toBe("solid");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => {
      const style = getComputedStyle(field);
      expect(style.outlineStyle).toBe("none");
      expect(style.boxShadow).toContain("inset");
      const list = c.getByRole("listbox").parentElement!.getBoundingClientRect();
      const box = field.getBoundingClientRect();
      expect(list.left).toBeCloseTo(box.left, 1);
      expect(list.right).toBeCloseTo(box.right, 1);
    });
  },
};
/** 오류가 있는 필드도 열면 같은 안쪽 선이다. */
export const InvalidOpenLineInside: Story = {
  ...Invalid,
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("combobox", { name: /프로토콜/ });
    await userEvent.click(field);
    await waitFor(() => {
      expect(getComputedStyle(field).outlineStyle).toBe("none");
      expect(getComputedStyle(field).boxShadow).toContain("inset");
    });
  },
};
export const Many: Story = {
  ...SearchableWhenLong,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("combobox", { name: "역할" }),
    );
    await expect(
      within(canvasElement).getByRole("combobox", { name: "역할 검색" }),
    ).toBeVisible();
  },
};
export const NoOptions: Story = { args: { options: [] }, play: Open.play };
export const LongKorean: Story = {
  args: {
    defaultValue: "long",
    options: [
      {
        value: "long",
        label: "서비스 운영을 담당하는 관리자와 긴 이름의 유지보수 담당자",
      },
      {
        value: "other",
        label: "읽기 전용으로 모든 운영 상태를 확인하는 담당자",
      },
    ],
  },
  play: Open.play,
};
export const InvalidFocused: Story = {
  ...Invalid,
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    await expect(
      within(canvasElement).getByRole("combobox", { name: /프로토콜/ }),
    ).toHaveFocus();
  },
};
export const KeyboardAndSearch: Story = {
  ...SearchableWhenLong,
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const trigger = c.getByRole("combobox", { name: "역할" });
    await userEvent.tab();
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    const search = c.getByRole("combobox", { name: "역할 검색" });
    await userEvent.type(search, "editor");
    await expect(c.getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    await expect(trigger).toHaveTextContent("editor");
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard(" ");
    const emptySearch = c.getByRole("combobox", { name: "역할 검색" });
    await userEvent.type(emptySearch, "없는역할");
    const status = c.getByRole("status");
    await expect(status).toHaveTextContent("결과 없음");
    await expect(within(c.getByRole("listbox")).queryByRole("status")).toBeNull();
    await userEvent.click(status);
    await expect(emptySearch).toHaveFocus();
    await expect(emptySearch).not.toHaveAttribute("aria-activedescendant");
    await userEvent.keyboard("{Enter}");
    await expect(emptySearch).toHaveFocus();
    await userEvent.click(trigger);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(c.getByRole("combobox", { name: "역할 검색" })).toHaveValue("");
    await userEvent.keyboard("{Escape}");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toHaveFocus();
  },
};

/** Exact 5/6 boundary and overrides remain the existing contract. */
export const FiveOptions: Story = {
  args: { options: roles.slice(0, 5) },
  play: Open.play,
};
export const SixOptions: Story = {
  args: { options: roles.slice(0, 6) },
  play: Open.play,
};
export const SearchForcedOn: Story = {
  args: { options: protocols, searchable: true },
  play: Open.play,
};
export const SearchForcedOff: Story = {
  args: { options: roles, searchable: false },
  play: Open.play,
};

export const FocusAndTabOrder: Story = {
  render: (args) => (
    <>
      <Button type="button">이전 칸</Button>
      <Field label="프로토콜" htmlFor="protocol-tab">
        <Select {...args} aria-label={undefined} defaultValue="tcp" />
      </Field>
      <Select
        {...args}
        aria-label="상세 역할"
        options={Array.from({ length: 60 }, (_, index) => ({ value: `role-${index}`, label: `role-${index}` }))}
      />
      <Button type="button">다음 칸</Button>
    </>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const protocol = c.getByRole("combobox", { name: "프로토콜" });
    const role = c.getByRole("combobox", { name: "상세 역할" });
    await expect(protocol).toHaveTextContent("TCP");
    protocol.focus();
    await userEvent.keyboard("{Enter}");
    const list = c.getByRole("listbox", { name: "프로토콜" });
    const tcp = c.getByRole("option", { name: "TCP", selected: true });
    const udp = c.getByRole("option", { name: "UDP", selected: false });
    await expect(list).toHaveFocus();
    await expect(list).toHaveAttribute("aria-activedescendant", tcp.id);
    await userEvent.keyboard("{ArrowDown}");
    await expect(list).toHaveAttribute("aria-activedescendant", udp.id);
    await expect(tcp).toHaveAttribute("aria-selected", "true");
    await userEvent.tab();
    await expect(role).toHaveFocus();
    await expect(protocol).toHaveAttribute("aria-expanded", "false");
    await expect(protocol).toHaveTextContent("TCP");

    await userEvent.keyboard("{ArrowDown}");
    const roleSearch = c.getByRole("combobox", { name: "상세 역할 검색" });
    await expect(roleSearch).toHaveFocus();
    const roleList = c.getByRole("listbox", { name: "상세 역할" });
    await expect(roleSearch).toHaveAttribute("aria-controls", roleList.id);
    await expect(roleList.scrollHeight).toBeGreaterThan(roleList.clientHeight);
    await expect(roleList).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{ArrowDown}");
    await expect(roleSearch).toHaveAttribute(
      "aria-activedescendant",
      within(roleList).getByRole("option", { name: "role-1" }).id,
    );
    await userEvent.keyboard("{Escape}");
    await expect(role).toHaveFocus();
    await expect(c.queryByRole("listbox")).not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.tab();
    await expect(c.getByRole("button", { name: "다음 칸" })).toHaveFocus();
    await expect(role).toHaveAttribute("aria-expanded", "false");
    await expect(c.queryByRole("listbox")).not.toBeInTheDocument();

    await userEvent.tab({ shift: true });
    await expect(role).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.tab({ shift: true });
    await expect(protocol).toHaveFocus();
    await expect(role).toHaveAttribute("aria-expanded", "false");
    await expect(c.queryByRole("listbox")).not.toBeInTheDocument();
  },
};

/** A list whose options fit shares its field’s left edge and width and opens 4 px away. */
async function expectAtField(canvasElement: HTMLElement, side: "above" | "below") {
  const c = within(canvasElement);
  await waitFor(() => {
    const field = c.getByRole("combobox", { name: "역할" }).getBoundingClientRect();
    const list = c.getByRole("listbox").parentElement!.getBoundingClientRect();
    expect(list.left).toBeCloseTo(field.left, 1);
    expect(list.right).toBeCloseTo(field.right, 1);
    expect(side === "below" ? list.top - field.bottom : field.top - list.bottom).toBeCloseTo(4, 1);
    expect(list.top).toBeGreaterThanOrEqual(0);
    expect(list.bottom).toBeLessThanOrEqual(document.documentElement.clientHeight);
  });
}
/** The last point of the list belongs to the list: nothing cuts it or lies over it. */
async function expectNotCovered(canvasElement: HTMLElement) {
  const list = within(canvasElement).getByRole("listbox").parentElement!;
  const { right, bottom } = list.getBoundingClientRect();
  await expect(list.contains(document.elementFromPoint(right - 8, bottom - 3))).toBe(true);
}
const fewRoles = roles.slice(0, 3);

export const OpensAbove: Story = {
  args: { "aria-label": "역할", options: roles },
  render: (args) => (
    <div style={{ paddingTop: "100vh", paddingBottom: 48 }}>
      <Select {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("combobox", { name: "역할" });
    field.scrollIntoView({ block: "end" });
    await userEvent.click(field);
    await expectAtField(canvasElement, "above");
    await expectNotCovered(canvasElement);
  },
};
/** The shortened list would fit below the field, too. It stays where it was opened. */
export const KeepsSideWhileTyping: Story = {
  args: { "aria-label": "역할", options: roles },
  render: (args) => (
    <div style={{ paddingTop: "100vh" }}>
      <div data-end style={{ paddingBottom: 180 }}>
        <Select {...args} />
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    canvasElement.querySelector("[data-end]")!.scrollIntoView({ block: "end" });
    await userEvent.click(c.getByRole("combobox", { name: "역할" }));
    await expectAtField(canvasElement, "above");
    await userEvent.keyboard("viewer");
    await waitFor(() => expect(c.getAllByRole("option")).toHaveLength(1));
    await expectAtField(canvasElement, "above");
    await userEvent.keyboard("{Backspace>6/}");
    await waitFor(() => expect(c.getAllByRole("option")).toHaveLength(roles.length));
    await expectAtField(canvasElement, "above");
  },
};
export const OverSaveBar: Story = {
  args: { "aria-label": "역할", options: fewRoles },
  render: (args) => (
    <div style={{ height: "150vh" }}>
      <div style={{ height: "calc(50vh - 60px)" }} />
      <Select {...args} />
      <div
        style={{ position: "fixed", inset: "auto 0 0", height: "45vh", zIndex: "var(--z-sticky)", background: "var(--bg-canvas)", borderTop: "var(--bw) solid var(--line)" }}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox", { name: "역할" }));
    await expectNotCovered(canvasElement);
  },
};
export const InScrolledTable: Story = {
  args: { "aria-label": "역할", options: fewRoles, size: "sm" },
  render: (args) => (
    <div data-scroll style={{ overflow: "auto", width: 320, height: 96, border: "var(--bw) solid var(--line)" }}>
      <table style={{ width: 900 }}>
        <tbody>
          <tr>
            <td style={{ width: 500 }}>member@example.com</td>
            <td><div style={{ width: 148 }}><Select {...args} /></div></td>
          </tr>
        </tbody>
      </table>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const scroll = canvasElement.querySelector<HTMLElement>("[data-scroll]")!;
    scroll.scrollLeft = 400;
    await userEvent.click(c.getByRole("combobox", { name: "역할" }));
    await expectAtField(canvasElement, "below");
    await expectNotCovered(canvasElement);
    scroll.scrollLeft = 360;
    await expectAtField(canvasElement, "below");
    scroll.scrollLeft = 0;
    await waitFor(() => expect(c.queryByRole("listbox")).toBeNull());
    // The field has the focus again, and the table stays where it was moved.
    await expect(c.getByRole("combobox", { name: "역할" })).toHaveFocus();
    await expect(scroll.scrollLeft).toBe(0);
  },
};
export const InContainedBox: Story = {
  args: { "aria-label": "역할", options: fewRoles },
  render: (args) => (
    <div style={{ contain: "layout", margin: "24.5px 0 0 40.25px", padding: 12, border: "3px solid var(--line)", width: "61.7%" }}>
      <Select {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox", { name: "역할" }));
    await expectAtField(canvasElement, "below");
  },
};
export const FollowsMovedField: Story = {
  args: { "aria-label": "역할", options: fewRoles },
  render: (args) => (
    <>
      <div data-notice />
      <Select {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox", { name: "역할" }));
    await expectAtField(canvasElement, "below");
    // No scroll and no resize: something above the field becomes higher.
    canvasElement.querySelector<HTMLElement>("[data-notice]")!.style.height = "56px";
    await expectAtField(canvasElement, "below");
  },
};
export const KeepsListScroll: Story = {
  args: {
    "aria-label": "역할",
    options: Array.from({ length: 60 }, (_, index) => ({ value: `role-${index}`, label: `role-${index}` })),
  },
  // The cap is raised, so that in every window the list is cut to the room it has.
  render: (args) => (
    <div style={{ ["--size-pop-max-h" as string]: "2000px" }}>
      <div data-notice />
      <Select {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("combobox", { name: "역할" }));
    await expectAtField(canvasElement, "below");
    const list = c.getByRole("listbox");
    list.scrollTop = 600;
    await expect(list.scrollTop).toBe(600);
    canvasElement.querySelector<HTMLElement>("[data-notice]")!.style.height = "56px";
    await expectAtField(canvasElement, "below");
    await expect(list.scrollTop).toBe(600);
  },
};
/** A window that goes to the back sends the event without moving the active element. The next key opens again. */
export const KeepsFocusBehindOtherWindow: Story = {
  args: { "aria-label": "역할" },
  render: (args) => (
    <>
      <Select {...args} />
      <Select aria-label="검색 역할" options={args.options} searchable />
    </>
  ),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    for (const name of ["역할", "검색 역할"]) {
      const field = c.getByRole("combobox", { name });
      field.focus();
      await userEvent.keyboard("{ArrowDown}");
      const inner = name === "역할" ? c.getByRole("listbox") : c.getByRole("combobox", { name: `${name} 검색` });
      await waitFor(() => expect(inner).toHaveFocus());
      inner.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await waitFor(() => expect(c.queryByRole("listbox")).not.toBeInTheDocument());
      await expect(field).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await waitFor(() => expect(c.getByRole("listbox")).toBeVisible());
      await userEvent.keyboard("{Escape}");
    }
  },
};

export const WidensForLongOption: Story = {
  args: {
    "aria-label": "역할",
    searchable: true,
    defaultValue: "long",
    options: [{ value: "long", label: "backup:restore-confirm-schedule" }, ...fewRoles],
  },
  globals: { viewport: { value: "select390", isRotated: false } },
  parameters: {
    viewport: { options: { select390: { name: "Mobile 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } },
  },
  render: (args) => <div style={{ width: 96, marginLeft: "auto" }}><Select {...args} /></div>,
  play: async ({ canvasElement }) => {
    await canvasElement.ownerDocument.fonts.ready;
    const c = within(canvasElement);
    const field = c.getByRole("combobox", { name: "역할" });
    await userEvent.click(field);
    const popover = c.getByRole("listbox").parentElement!;
    const chosen = c.getByRole("option", { selected: true });
    const label = within(chosen).getByText("backup:restore-confirm-schedule");
    const { left, right, width } = popover.getBoundingClientRect();
    await expect(width).toBeGreaterThan(field.getBoundingClientRect().width);
    await expect(left).toBeGreaterThanOrEqual(16);
    await expect(right).toBeLessThanOrEqual(document.documentElement.clientWidth - 16);
    await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    await userEvent.type(c.getByRole("combobox", { name: "역할 검색" }), "viewer");
    await expect(c.getAllByRole("option")).toHaveLength(1);
    await expect(popover.getBoundingClientRect().width).toBeCloseTo(width, 1);
  },
};
