import type { ChangeEvent, ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button, IconButton, TextLink, Checkbox, FileInput, Icon, SearchField, TextArea, buttonClassName, linkClassName } from "@repo/ui";

describe("action semantics", () => {
  it("keeps native form attributes and caller classes", () => {
    const html = renderToStaticMarkup(<Button type="submit" form="settings" name="action" value="save" disabled className="caller">저장 중…</Button>);
    for (const attr of ['type="submit"', 'form="settings"', 'name="action"', 'value="save"', 'disabled=""', 'caller', '저장 중…']) expect(html).toContain(attr);
    expect(renderToStaticMarkup(<Button>저장</Button>)).not.toContain('type=');
  });

  it("defaults row icons to ghost and utility icons to secondary", () => {
    for (const [size, variant] of [["sm", "ghost"], ["md", "secondary"]] as const) {
      const html = renderToStaticMarkup(<IconButton label="새로고침" size={size}>↻</IconButton>);
      expect(html).toContain('aria-label="새로고침"');
      expect(html).toContain('type="button"');
      for (const cls of buttonClassName({ size, variant }).split(" ")) expect(html).toContain(cls);
    }
  });

  it("keeps explicit icon variants, native disabled and expanded state", () => {
    const html = renderToStaticMarkup(<IconButton size="sm" variant="danger" label="삭제" disabled aria-expanded className="caller">×</IconButton>);
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('caller');
    for (const cls of buttonClassName({ size: "sm", variant: "danger" }).split(" ")) expect(html).toContain(cls);
  });
});

it("preserves native navigation attributes and custom classes for both link forms", () => {
  const html = renderToStaticMarkup(<TextLink href="/history#latest" target="_blank" rel="noreferrer" variant="back" className="caller">적용 이력</TextLink>);
  for (const value of ['href="/history#latest"', 'target="_blank"', 'rel="noreferrer"', 'caller', '적용 이력']) expect(html).toContain(value);
  for (const cls of linkClassName({ variant: "back" }).split(" ")) expect(html).toContain(cls);
});


it("marks only primary actions and keeps all four sizes on buttons and links", () => {
  for (const size of ["xs", "sm", "md", "lg"] as const) {
    const html = renderToStaticMarkup(<Button size={size}>저장</Button>);
    expect(html).toContain("nwui-btn-primary");
    for (const cls of buttonClassName({ size }).split(" ")) expect(html).toContain(cls);
  }
  for (const variant of ["secondary", "ghost", "danger", "dangerQuiet", "dangerOutline"] as const) {
    expect(renderToStaticMarkup(<Button variant={variant}>실행</Button>)).not.toContain("nwui-btn-primary");
  }
  const html = renderToStaticMarkup(<Button aria-busy disabled><Icon name="loaderCircle" />저장 중…</Button>);
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('disabled=""');
  expect(html).toContain('aria-hidden="true"');
});

it("keeps native checkbox/file attributes and raw textarea wrapping", () => {
  const html = renderToStaticMarkup(<Checkbox label="확인" name="confirmed" value="yes" defaultChecked required description="저장 전 확인" />);
  const input = html.match(/<input[^>]*>/)![0];
  for (const attr of ['type="checkbox"', 'name="confirmed"', 'value="yes"', 'checked=""', 'required=""', 'aria-describedby=']) expect(input).toContain(attr);
  expect(input).not.toContain("aria-hidden");
  expect(renderToStaticMarkup(<FileInput accept=".pem" disabled aria-label="파일" />)).toContain('type="file"');
  expect(renderToStaticMarkup(<TextArea mono name="config" defaultValue="server {}" />)).toContain('wrap="off"');
});

it("offers a named clear button while a search holds text, and keeps the focus in the box", () => {
  type Part = ReactElement<{ children?: Part[]; label?: string; onClick?: () => void; ref?: { current: unknown } }>;
  const onChange = vi.fn();
  let parts: Part[] = [];
  function Probe({ value }: { value: string }) {
    const box = SearchField({ label: "서버 검색", value, onChange }) as Part;
    parts = box.props.children!;
    return box;
  }

  expect(renderToStaticMarkup(<Probe value="" />)).not.toContain("<button");
  const html = renderToStaticMarkup(<Probe value="example" />);
  expect(html).toMatch(/<button[^>]*aria-label="검색어 지우기"/);
  expect(html.match(/<button[^>]*>/)![0]).toContain('type="button"');

  const focus = vi.fn();
  parts.find((part) => part?.type === "input")!.props.ref!.current = { focus };
  parts.find((part) => part?.type === IconButton)!.props.onClick!();
  expect(onChange).toHaveBeenCalledExactlyOnceWith("");
  expect(focus).toHaveBeenCalledOnce();
});

it("marks button-styled links as controls without caller attributes", () => {
  for (const variant of ["primary", "secondary", "ghost", "danger", "dangerQuiet", "dangerOutline"] as const) {
    expect(buttonClassName({ variant, size: "sm" }).split(" ")).toContain("nwui-btn");
  }
  const html = renderToStaticMarkup(<a href="/history" className={buttonClassName({ variant: "secondary", size: "sm" })}>보기</a>);
  expect(html).toContain('href="/history"');
  expect(html).not.toContain("data-size");
});

it("stacks idle and pending labels once pending is passed, and only then", () => {
  expect(renderToStaticMarkup(<Button>저장</Button>)).toMatch(/^<button[^>]*>저장<\/button>$/);
  const idle = renderToStaticMarkup(<Button pending={false} pendingLabel="저장 중…">저장</Button>);
  expect(idle).not.toContain("disabled");
  expect(idle).not.toContain("aria-busy");
  expect(idle).toMatch(/<span class="[^"]*stack[^"]*"><span[^>]*>저장<\/span><span[^>]*><svg[^]*?<\/svg>저장 중…<\/span><\/span>/);
  const busy = renderToStaticMarkup(<Button pending pendingLabel="저장 중…">저장</Button>);
  expect(busy).toMatch(/^<button disabled="" aria-busy="true"/);
  expect(busy).toContain('data-pending="true"');
  // Without a pending label the spinner sits in front of the same children.
  expect(renderToStaticMarkup(<Button pending>삭제</Button>)).toMatch(/<svg[^]*?<\/svg>삭제<\/span>/);
  // A disabled reason survives an idle pending prop.
  expect(renderToStaticMarkup(<Button pending={false} disabled>저장</Button>)).toContain('disabled=""');
});

it("draws the file loader as a secondary sm button and empties the input after onChange (C-32)", () => {
  const html = renderToStaticMarkup(<FileInput accept=".pem" aria-label="인증서 파일에서 불러오기" />);
  expect(html).toMatch(/^<label class="[^"]*nwui-btn[^"]*">/);
  expect(html).toContain('aria-label="인증서 파일에서 불러오기"');
  expect(html).toMatch(/<\/svg>파일에서 불러오기<\/label>$/);
  expect(html).not.toContain("name=");
  const seen: string[] = [];
  const label = FileInput({ onChange: (event) => { seen.push(event.currentTarget.value); } });
  const input = (label.props.children as ReactElement<ComponentProps<"input">>[])[0]!;
  const target = { value: "C:\\fakepath\\a.pem" };
  input.props.onChange!({ currentTarget: target } as unknown as ChangeEvent<HTMLInputElement>);
  expect(seen).toEqual(["C:\\fakepath\\a.pem"]);
  expect(target.value).toBe("");
});
