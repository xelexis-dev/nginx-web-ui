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
// The first two cases call the form outside React, where its useRef has no renderer.
vi.mock("@/lib/use-form-error-focus", async (original) => ({
  ...(await original<typeof import("@/lib/use-form-error-focus")>()),
  useFormErrorFocus: () => () => undefined,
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
    expect(card[0]).not.toMatch(unpair);
});

it.each([
  [" HTTP://node.example.test:8080/prefix", "평문 http입니다. https로 바꾸려면 연결을 해제하고 새 주소로 다시 연결하세요."],
  ["https://node.example.test/prefix", "주소를 바꾸려면 연결을 해제하고 새 주소로 다시 연결하세요."],
])("keeps the address read-only and submitted, with the appropriate hint for %s", (baseUrl, hint) => {
  const html = renderToStaticMarkup(
    <NodeEditForm id="n1" defaults={{ name: "Node", baseUrl, allowInsecureTls: true }} />,
  );
  const address = html.match(/<input(?=[^>]* name="baseUrl")[^>]*>/)?.[0];
  expect(address).toContain('readOnly=""');
  expect(address).toContain(`value="${baseUrl}"`);
  expect(address).not.toContain("disabled");
  expect(html).toContain(hint);
  expect(html).toMatch(/<input(?![^>]*(?:readOnly|disabled))[^>]* name="name"[^>]*>/);
  expect(html).toMatch(/<input(?![^>]*(?:readOnly|disabled))[^>]* name="allowInsecureTls"[^>]*>/);
});
