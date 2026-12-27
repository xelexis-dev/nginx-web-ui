import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const state = vi.hoisted((): { ok: boolean; error?: string; fieldErrors: Record<string, string> } => ({
  fieldErrors: { alias: "별칭 오류" },
  ok: false,
}));
// The new form opens on HTTP-01. With `cloudflare` it stands on DNS-01 with Cloudflare chosen
// (its other empty fields then hold the same word, which no check here reads).
const picked = vi.hoisted(() => ({ cloudflare: false }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useActionState: () => [state, () => undefined, false],
    useState: (initial: unknown) =>
      react.useState(
        picked.cloudflare && initial === "http-01" ? "dns-01" : picked.cloudflare && initial === "" ? "cloudflare" : initial,
      ),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));
import { NodeEditForm } from "@/app/(node)/nodes/[id]/edit/node-edit-form";
import summary from "@/components/form-errors.module.css";
import { StreamForm } from "@/components/streams/stream-form";
import { UpstreamForm } from "@/components/upstreams/upstream-form";
import { CertificateForm } from "./certificate-form";
import { CertificateEditForm } from "./certificate-edit-form";
import { ImportForm } from "./import-form";

it.each([
  <CertificateForm key="new" action={{ id: "certificates.createCertificate", args: [] }} defaultEmail="" cancelHref="/certificates" />,
  <CertificateEditForm key="edit" action={{ id: "certificates.updateCertificate", args: [] }} id="c1" cancelHref="/certificates/c1" hasStoredToken={false}
    defaults={{ alias: "", domains: [], email: "", staging: false, challengeType: "dns-01", dnsProvider: "cloudflare" }} />,
])("lists wrong fields in the order of the screen (%#)", (form) => {
  const before = state.fieldErrors;
  state.fieldErrors = { alias: "별칭 오류", dnsToken: "토큰 오류", domains: "도메인 오류", email: "이메일 오류" };
  // With the token's way chosen, so that its field stands on the screen. Without it the link leads to the choice (다3).
  picked.cloudflare = true;
  const html = renderToStaticMarkup(form);
  picked.cloudflare = false;
  state.fieldErrors = before;
  expect([...html.matchAll(/href="#(cert-[\w-]+)"/g)].map(([, id]) => id))
    .toEqual(["cert-dns-token", "cert-alias", "cert-domains", "cert-email"]);
});
it.each([
  ["new certificate", <CertificateForm key="new" action={{ id: "certificates.createCertificate", args: [] }} defaultEmail="" cancelHref="/certificates" />],
  ["certificate settings", <CertificateEditForm key="edit" action={{ id: "certificates.updateCertificate", args: [] }} id="c1" cancelHref="/certificates/c1" hasStoredToken={false}
    defaults={{ alias: "", domains: [], email: "", staging: false, challengeType: "http-01", dnsProvider: "cloudflare" }} />],
  ["certificate files", <ImportForm key="import" action={{ id: "certificates.importCertificate", args: [] }} cancelHref="/certificates" />],
  ["Stream", <StreamForm key="stream" action={{ id: "stream.createStream", args: [] }} cancelHref="/stream" />],
  ["Upstream", <UpstreamForm key="upstream" action={{ id: "upstreams.createUpstream", args: [] }} cancelHref="/reverse-proxy/upstreams" />],
  ["node connection", <NodeEditForm key="node" id="n1" defaults={{ name: "서울 노드", baseUrl: "https://node.example.test", allowInsecureTls: false }} />],
])("lists a wrong field in the red of the other forms: %s (M4-1)", (_name, form) => {
  const before = { ...state };
  Object.assign(state, { error: "입력값이 올바르지 않습니다.", fieldErrors: { alias: "목록의 오류" } });
  try {
    const links = [...renderToStaticMarkup(form).matchAll(/<a class="([^"]*)" href="#[\w-]+">목록의 오류<\/a>/g)];
    expect(links.map(([, className]) => className)).toEqual([summary.errorLink]);
  } finally {
    Object.assign(state, { error: undefined }, before);
  }
});
for (const node of [false, true])
  describe(node ? "node certificate forms" : "local certificate forms", () => {
    const target = node
      ? { kind: "node" as const, id: "n1", name: "운영 노드" }
      : { kind: "local" as const };
    const cancelHref = node ? "/nodes/n1/certificates" : "/certificates";
    const action = {
      id: node
        ? "node.createNodeCertificate"
        : "certificates.createCertificate",
      args: node ? ["n1"] : [],
    };
    it.each(["create", "edit"])(
      "%s preserves the labelled card, field error, native fields and submit/cancel footer",
      (kind) => {
        const html = renderToStaticMarkup(
          kind === "create" ? (
            <CertificateForm
              info="발급 설정을 바꿉니다."
              target={target}
              action={action}
              defaultEmail="owner@example.test"
              cancelHref={cancelHref}
            />
          ) : (
            <CertificateEditForm
              info="발급 설정을 바꿉니다."
              target={target}
              action={{
                ...action,
                id: node
                  ? "node.updateNodeCertificate"
                  : "certificates.updateCertificate",
              }}
              id="c1"
              cancelHref={cancelHref}
              hasStoredToken
              defaults={{
                alias: "운영 인증서",
                domains: ["api.example.test"],
                email: "owner@example.test",
                staging: false,
                challengeType: "dns-01",
                dnsProvider: "cloudflare",
              }}
            />
          ),
        );
        expect(html.match(/<footer\b/g)).toHaveLength(1);
        // A-20: 「(선택)」 comes from the optional prop, 「한 줄에 하나」 is help text, placeholders hold the value only.
        expect(html).toMatch(/for="cert-alias">별칭<span class="[^"]*optional[^"]*">\(선택\)<\/span><\/label>/);
        expect(html).toMatch(/for="cert-domains">도메인<\/label>/);
        expect(html).toContain(">한 줄에 하나</");
        expect(html).toContain('placeholder="운영 API"');
        expect(html).not.toContain("예: ");
        expect(html).toContain(
          'aria-labelledby="certificate-verification-heading"',
        );
        expect(html).not.toContain('aria-describedby="cert-challenge-hint"');
        // 가4: 「발급 대상」 is a field of the card 「인증서」 beside the email in both forms, no card of its own.
        expect(html).not.toContain("certificate-target");
        expect(html.match(/<section\b/g)).toHaveLength(2);
        expect(html.indexOf('id="cert-staging"')).toBeGreaterThan(html.indexOf('id="cert-email"'));
        expect(html).toContain("DNS-01 (TXT)");
        expect(html).toContain('data-tone="info"');
        expect(html.indexOf("발급 설정을 바꿉니다.")).toBeLessThan(
          html.indexOf('<section id="certificate-settings"'),
        );
        expect(html).toContain(
          'aria-labelledby="certificate-settings-heading"',
        );
        expect(html).toContain('data-error=""');
        expect(html).toContain("별칭 오류");
        expect(html).toContain('role="alert"');
        expect(html).toContain('href="#cert-alias"');
        expect(html.match(/<button[^>]*type="submit"/g)).toHaveLength(1);
        expect(html).toContain('href="' + cancelHref + '"');
        expect(html).toContain('name="email"');
        expect(html).toContain('name="staging" value="false"');
        expect(html).toContain(
          'name="challengeType" value="' +
            (kind === "create" ? "http-01" : "dns-01") +
            '"',
        );
        if (kind === "edit") {
          expect(html).toContain('name="id" value="c1"');
          expect(html.match(/name="dnsToken"/g)).toHaveLength(1);
          expect(html).not.toContain("__keep__");
          expect(html).toContain(">저장된 토큰이 있습니다. 바꿀 때만 입력하세요. 필요한 권한: Zone:DNS:Edit, Zone:Zone:Read<");
          expect(/<input[^>]*id="cert-dns-token"[^>]*>/.exec(html)?.[0]).not.toContain("placeholder");
        }
        if (node) expect(html).toContain("저장 대상: 운영 노드");
      },
    );
  });

/** Either form with DNS-01 and Cloudflare chosen, so that the token field is there. */
function tokenForm(kind: string) {
  const props = { action: { id: "certificates.createCertificate", args: [] }, cancelHref: "/certificates" };
  picked.cloudflare = true;
  try {
    return renderToStaticMarkup(
      kind === "create" ? (
        <CertificateForm {...props} defaultEmail="owner@example.test" />
      ) : (
        <CertificateEditForm
          {...props}
          id="c1"
          hasStoredToken
          defaults={{
            alias: "운영 인증서",
            domains: ["api.example.test"],
            email: "owner@example.test",
            staging: false,
            challengeType: "dns-01",
            dnsProvider: "cloudflare",
          }}
        />
      ),
    );
  } finally {
    picked.cloudflare = false;
  }
}

it.each(["create", "edit"])("%s: the rights of the token stand below its field, not inside it (가4)", (kind) => {
  const html = tokenForm(kind);
  expect(html).toMatch(/id="cert-dns-token-hint"[^>]*>(?:<p>)?[^<]*필요한 권한: Zone:DNS:Edit, Zone:Zone:Read</);
  expect(html).not.toContain("권한 토큰");
});

it.each(["create", "edit"])("%s: a missing or refused token is marked at its field and told once above (다3)", (kind) => {
  const message = "Cloudflare API 토큰을 입력하세요.";
  const before = { ...state };
  Object.assign(state, { error: message, fieldErrors: { dnsToken: message } });
  try {
    const html = tokenForm(kind);
    expect(html).toMatch(/<input[^>]*id="cert-dns-token"[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<a[^>]*href="#cert-dns-token"[^>]*>Cloudflare API 토큰을 입력하세요\.<\/a>/);
    expect(html).toMatch(/<section id="certificate-verification"[^>]*data-error=""/);
    // Once as the link, once at the field, not a third time as the title of the notice.
    expect(html.split(message)).toHaveLength(3);
    // An answer that names no field stays the title, and no field is marked.
    Object.assign(state, { error: "Cloudflare 토큰 확인 실패 — HTTP 503", fieldErrors: {} });
    const general = tokenForm(kind);
    expect(general).toContain("Cloudflare 토큰 확인 실패 — HTTP 503");
    expect(general).not.toContain('aria-invalid="true"');
  } finally {
    Object.assign(state, { error: undefined }, before);
  }
});

it.each([
  ["create", "http-01"],
  ["edit", "http-01"],
  ["edit", "dns-01"],
] as const)("%s, %s: a refused token links to the choice of the way when its field is gone (다3)", (kind, challengeType) => {
  const message = "Cloudflare API 토큰을 입력하세요.";
  const before = { ...state };
  Object.assign(state, { error: message, fieldErrors: { alias: "별칭 오류", dnsToken: message } });
  try {
    const props = { action: { id: "certificates.createCertificate", args: [] }, cancelHref: "/certificates" };
    const html = renderToStaticMarkup(
      kind === "create" ? (
        <CertificateForm {...props} defaultEmail="" />
      ) : (
        <CertificateEditForm
          {...props}
          id="c1"
          hasStoredToken
          defaults={{ alias: "", domains: [], email: "", staging: false, challengeType, dnsProvider: "" }}
        />
      ),
    );
    expect(html).not.toContain('id="cert-dns-token"');
    // Still the first link, as the card of the way stands above the other fields.
    expect([...html.matchAll(/href="#(cert-[\w-]+)"/g)].map(([, id]) => id)).toEqual(["cert-challenge", "cert-alias"]);
    // The link focuses the pressed button inside the target.
    expect(html).toMatch(/<fieldset id="cert-challenge"(?:(?!<\/fieldset>).)*<button[^>]*aria-pressed="true"/);
  } finally {
    Object.assign(state, { error: undefined }, before);
  }
});

describe.each(["create", "edit"] as const)("%s: a refused way of the check (M1-13)", (kind) => {
  const errors = { alias: "별칭 오류", challengeType: "검증 방식 오류", dnsProvider: "자동 등록 오류" };
  function refused(fieldErrors: Record<string, string>, challengeType: "http-01" | "dns-01", hasStoredToken = false) {
    const before = { ...state };
    Object.assign(state, { error: "입력값이 올바르지 않습니다.", fieldErrors });
    picked.cloudflare = kind === "create" && challengeType === "dns-01";
    try {
      const props = { action: { id: "certificates.createCertificate", args: [] }, cancelHref: "/certificates" };
      return renderToStaticMarkup(
        kind === "create" ? (
          <CertificateForm {...props} defaultEmail="" />
        ) : (
          <CertificateEditForm
            {...props}
            id="c1"
            hasStoredToken={hasStoredToken}
            defaults={{ alias: "", domains: [], email: "", staging: false, challengeType, dnsProvider: "cloudflare" }}
          />
        ),
      );
    } finally {
      picked.cloudflare = false;
      Object.assign(state, { error: undefined }, before);
    }
  }
  const links = (html: string) => [...html.matchAll(/href="#(cert-[\w-]+)"/g)].map(([, id]) => id);
  const group = (html: string, id: string) => html.match(new RegExp(`<fieldset id="${id}"(?:(?!</fieldset>).)*`))?.[0] ?? "";

  it("says the reason below each choice and links to it", () => {
    const html = refused(errors, "dns-01");
    expect(links(html)).toEqual(["cert-challenge", "cert-dns-provider", "cert-alias"]);
    const way = group(html, "cert-challenge");
    expect(way).toMatch(/^[^>]*aria-describedby="cert-challenge-error"/);
    expect(way).toMatch(/<\/button>.*<p id="cert-challenge-error"[^>]*>.*검증 방식 오류<\/p>$/);
    const provider = group(html, "cert-dns-provider");
    expect(provider).toMatch(/^[^>]*aria-describedby="[^"]*cert-dns-provider-error"/);
    expect(provider).toMatch(/<\/button>.*id="cert-dns-provider-error"[^>]*>.*자동 등록 오류<\/p>$/);
  });

  it("leads to the way of the check while the second choice is not shown", () => {
    const html = refused({ dnsProvider: "자동 등록 오류" }, "http-01");
    expect(html).not.toContain('id="cert-dns-provider"');
    expect(links(html)).toEqual(["cert-challenge"]);
    expect(html).not.toContain('id="cert-challenge-error"');
  });

  it("adds nothing at the choices when another field is refused", () => {
    const html = refused({ alias: "별칭 오류" }, "dns-01");
    expect(html).not.toContain("cert-challenge-error");
    expect(html).not.toContain("cert-dns-provider-error");
  });

  if (kind === "edit")
    it("keeps the warning about the stored token beside the reason", () => {
      const way = group(refused({ challengeType: "검증 방식 오류" }, "http-01", true), "cert-challenge");
      expect(way).toMatch(/^[^>]*aria-describedby="cert-token-loss cert-challenge-error"/);
      expect(way.indexOf('id="cert-token-loss"')).toBeGreaterThan(0);
      expect(way.indexOf('id="cert-challenge-error"')).toBeGreaterThan(way.indexOf('id="cert-token-loss"'));
    });
});
