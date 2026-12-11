import { expect, it, vi } from "vitest";
import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
} from "react";
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [{ ok: false }, () => undefined, false],
  useState: (initial: unknown) => [initial, () => undefined],
}));
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => () => undefined,
}));
import { NodeEditForm } from "./node-edit-form";
function render() {
  const element = NodeEditForm({
    id: "n1",
    defaults: {
      name: "Node",
      baseUrl: "https://node.example.test",
      allowInsecureTls: true,
    },
  });
  const form = Children.toArray(element.props.children).find(
    (child) => isValidElement(child) && child.type === "form",
  );
  if (!isValidElement(form)) throw new Error("missing settings form");
  return form as ReactElement<ComponentProps<"form">>;
}
it("prevents the native reset and removes the handler when the ref is cleaned up", () => {
  const ref = render().props.ref;
  if (typeof ref !== "function") throw new Error("missing form callback ref");
  const form = { onreset: null } as HTMLFormElement;
  const cleanup = ref(form);
  const event = new Event("reset", { cancelable: true });
  form.onreset!.call(form, event);
  expect(event.defaultPrevented).toBe(true);
  expect(cleanup).toBeTypeOf("function");
  if (typeof cleanup === "function") cleanup();
  expect(form.onreset).toBeNull();
});
it("keeps the same callback across renders so action commits do not detach the handler", () => {
  expect(render().props.ref).toBe(render().props.ref);
});

import { renderToStaticMarkup } from "react-dom/server";
it("associates the one save button with the settings form, with one card and no token fields (C-16)", () => {
  const html = renderToStaticMarkup(
    <NodeEditForm
      id="n1"
      defaults={{
        name: "Node",
        baseUrl: "https://node.example.test",
        allowInsecureTls: true,
      }}
    />,
  );
  expect(html).toContain('id="node-edit-form"');
  expect(html).toContain('form="node-edit-form"');
  expect(html).toContain("<footer");
  expect(html).not.toContain('name="tokenRole"');
  expect(html).not.toContain('name="gatewayName"');
  expect(html).not.toContain('name="token"');
  expect(html.match(/data-card/g)).toHaveLength(1);
  expect(html).not.toContain("토큰 등급");
  expect(html).not.toContain("이 게이트웨이의 이름");
});

import { NodeEditView } from "./node-edit-view";
it("puts the one unpair button in the page title row, outside the settings form, with no unpair card", () => {
  const html = renderToStaticMarkup(
    <NodeEditView
      node={{
        id: "n1",
        name: "Node",
        baseUrl: "https://node.example.test",
        allowInsecureTls: false,
        tokenRole: "admin",
        gatewayName: null,
      } as Parameters<typeof NodeEditView>[0]["node"]}
    />,
  );
  const unpair = /<button[^>]*type="submit"[^>]*><span[^>]*><span[^>]*>연결 해제<\/span>/g;
  expect(html.match(unpair)).toHaveLength(1);
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  expect(header).toContain("<h1");
  expect(header).toMatch(unpair);
  const settings = html.slice(html.indexOf('<form id="node-edit-form"'));
  expect(settings.slice(1, settings.indexOf("</form>"))).not.toContain("<form");
  expect(html).not.toContain('id="node-unpair"');
  for (const card of html.matchAll(/<section[^>]*data-card[^>]*>.*?<\/section>/g))
    expect(card[0]).not.toContain("연결 해제");
});

it("warns about plain http with the same condition and wording as /nodes/new", () => {
  const html = (baseUrl: string) => renderToStaticMarkup(
    <NodeEditForm id="n1" defaults={{ name: "Node", baseUrl, allowInsecureTls: false }} />,
  );
  const warning = "평문 http입니다. 신뢰할 수 있는 경로가 아니면 https를 쓰세요.";
  expect(html(" HTTP://node.example.test:8080")).toContain(warning);
  expect(html("http://node.example.test")).not.toContain("http:// 또는 https://를 포함하세요.");
  const secure = html("https://node.example.test");
  expect(secure).not.toContain(warning);
  expect(secure).toContain("http:// 또는 https://를 포함하세요.");
});
