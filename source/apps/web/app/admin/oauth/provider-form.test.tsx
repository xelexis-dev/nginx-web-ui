import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ProviderDetailView } from "./provider-detail";
import { ProviderForm } from "./provider-form";

const mock = vi.hoisted(() => ({ secret: "", rejected: false }));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useActionState: () => [mock.rejected ? { ok: false, error: "저장 실패" } : { ok: false }, vi.fn(), false],
    useState: (initial: unknown) => react.useState(initial === "" ? mock.secret : initial),
  };
});

it.each([
  ["edit", "", false, "hidden", "__keep__"],
  ["edit", "new-secret", false, "password", "new-secret"],
  ["edit", "", true, "hidden", "__keep__"],
  ["edit", "new-secret", true, "password", "new-secret"],
  ["create", "", false, "password", ""],
] as const)("submits one secret for %s with value %j and rejected=%s", (mode, secret, rejected, type, value) => {
  mock.secret = secret;
  mock.rejected = rejected;
  const html = renderToStaticMarkup(<ProviderForm mode={mode} />);
  const inputs = html.match(/<input[^>]*\bname="clientSecret"[^>]*>/g) ?? [];
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toContain(`type="${type}"`);
  expect(inputs[0]).toContain(`value="${value}"`);
  expect(html.includes("저장된 비밀키가 있습니다. 바꿀 때만 입력하세요.")).toBe(mode === "edit");
  expect(html.includes("저장 실패")).toBe(rejected);
});

it.each([
  ["company-sso", "https://nginx.example.test", "https://nginx.example.test/api/auth/callback/company-sso"],
  [" company-sso ", "https://nginx.example.test//", "https://nginx.example.test/api/auth/callback/company-sso"],
  ["company-sso", null, "/api/auth/callback/company-sso"],
  ["", "https://nginx.example.test", undefined],
  ["Company SSO", "https://nginx.example.test", undefined],
  ["credentials", "https://nginx.example.test", undefined],
  ["credentials-sso", "https://nginx.example.test", "https://nginx.example.test/api/auth/callback/credentials-sso"],
])("shows the callback address of a new provider for the ID %j and the app address %j", (id, appUrl, address) => {
  mock.secret = "";
  mock.rejected = false;
  const defaults = { id, name: "", issuer: "", clientId: "", scope: "openid", enabled: true, sortOrder: 0 };
  const html = renderToStaticMarkup(<ProviderForm mode="create" defaults={defaults} appUrl={appUrl} />);
  expect(html.includes("공급자 쪽에 등록할 콜백 주소")).toBe(address !== undefined);
  if (address) expect(html).toContain(`<span>${address}</span>`);
});

it("keeps the displayed provider ID read-only and submits it once", () => {
  mock.secret = "";
  mock.rejected = false;
  const defaults = { id: "sso", name: "SSO", issuer: "", clientId: "", scope: "openid", enabled: true, sortOrder: 0 };
  const html = renderToStaticMarkup(<ProviderForm mode="edit" defaults={defaults} />);
  const displayedId = html.match(/<input[^>]*\bid="provider-id"[^>]*>/)?.[0];
  expect(displayedId).toContain('readOnly=""');
  expect(displayedId).toContain('value="sso"');
  expect(displayedId).not.toMatch(/\s(?:disabled|name)=/);
  const submittedIds = html.match(/<input[^>]*\bname="id"[^>]*>/g) ?? [];
  expect(submittedIds).toHaveLength(1);
  expect(submittedIds[0]).toContain('type="hidden"');
  expect(submittedIds[0]).toContain('value="sso"');
});

it("shows the address of the API when editing, not one built from the ID", () => {
  mock.secret = "";
  mock.rejected = false;
  const defaults = { id: "sso", name: "SSO", issuer: "https://id.example.test", clientId: "client", scope: "openid", enabled: true, sortOrder: 0 };
  const view = (callbackUrl?: string) => renderToStaticMarkup(
    <ProviderForm mode="edit" defaults={defaults} callbackUrl={callbackUrl} appUrl="https://other.example.test" />,
  );
  const html = view("https://nginx.example.test/api/auth/callback/sso");
  expect(html).toContain("<span>https://nginx.example.test/api/auth/callback/sso</span>");
  expect(html).not.toContain("other.example.test");
  expect(view()).not.toContain("공급자 쪽에 등록할 콜백 주소");
});

it("asks for the app address, with a link to its screen, only when the callback is a bare path", () => {
  const provider = { id: "sso", name: "SSO", issuer: "https://id.example.test", clientId: "client", scope: "openid", enabled: true, sortOrder: 0, linkedUsers: 0 };
  const view = (callbackUrl: string) => renderToStaticMarkup(<ProviderDetailView provider={{ ...provider, callbackUrl }} deleteForm={null} />);
  expect(view("/api/auth/callback/sso")).toMatch(
    /앱 주소가 없어 경로만 보입니다\. 「<a[^>]*href="\/admin\/settings\/general"[^>]*>사이트 설정 › 일반<\/a>」에서 앱 주소를 입력하세요\./,
  );
  expect(view("https://nginx.example.test/api/auth/callback/sso")).not.toContain("앱 주소");
});
