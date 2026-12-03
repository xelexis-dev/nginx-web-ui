import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DISCONNECT_RESULT_SLOT, DisconnectGateway } from "./disconnect-gateway";

vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [{ ok: false, error: "연결을 끊지 못했습니다." }, () => {}, false],
}));
vi.mock("react-dom", async (original) => {
  const actual = await original<typeof import("react-dom")>();
  const React = await import("react");
  return {
    ...actual,
    createPortal: (node: React.ReactNode, target: { id: string }) =>
      React.createElement("portal-into", { "data-target": target.id }, node),
  };
});
afterEach(() => vi.unstubAllGlobals());

it("renders a refused disconnect below the table, not inside the row's action cell", () => {
  vi.stubGlobal("document", {
    getElementById: (id: string) => (id === DISCONNECT_RESULT_SLOT ? { id } : null),
  });
  const html = renderToStaticMarkup(<DisconnectGateway id="g" name="게이트웨이" />);
  expect(html).toMatch(
    /<portal-into data-target="connected-gateways-result"><div[^>]*role="alert"[^>]*>.*연결을 끊지 못했습니다\./,
  );
});

it("still shows the refusal where no result slot exists", () => {
  vi.stubGlobal("document", { getElementById: () => null });
  const html = renderToStaticMarkup(<DisconnectGateway id="g" name="게이트웨이" />);
  expect(html).not.toContain("portal-into");
  expect(html).toContain("연결을 끊지 못했습니다.");
});
