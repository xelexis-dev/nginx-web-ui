import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoleBadge } from "@/components/role-badge";
import { UserList } from "./users/user-list";
import { ProviderListView } from "./oauth/provider-list";
import { AdminUserResultNotice } from "./users/admin-two-factor";
import { UserDetailView } from "./users/user-detail";
import { SecurityForm } from "./security/security-form";
import { RecipientListView } from "./notifications/mail/recipient-list";
import { WebhookListView } from "./notifications/webhooks/webhook-list";
import { PendingListView } from "./pending/pending-list";
import { SecretsHealthView } from "./secrets/secrets-health";

vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));

it("opts entity tables into comfortable stacked rows without adding user actions", () => {
  const html = renderToStaticMarkup(
    <UserList
      selfUserId="self"
      items={[
        {
          id: "self",
          email: "owner@example.test",
          displayName: null,
          role: "admin",
          enabled: true,
          approved: true,
          methods: "비밀번호",
          createdAt: "2026-11-16",
          lastSeenAt: null,
        },
      ]}
    />,
  );
  expect(html).toContain('data-density="comfortable"');
  expect(html).toContain('data-narrow="stacked"');
  expect(html).toMatch(/data-layout="strip".*?<dt>사용자<\/dt><dd class="[^"]+">1<\/dd>.*?<dt>활성<\/dt><dd class="[^"]+">1<\/dd>/);
  expect(html.split("<tbody>")[1]!.match(/data-label="[^"]+"/g)).toEqual(
    ["로그인 방식", "역할", "상태", "마지막 접속", "생성일"].map((label) => `data-label="${label}"`),
  );
  expect(html).toMatch(/>상태<\/th><th[^>]*>마지막 접속(<span[^>]*>[^<]*<\/span>)?<\/th><th[^>]*>생성일(<span[^>]*>[^<]*<\/span>)?<\/th>/);
  expect(html).not.toContain("마지막 admin 삭제/강등");
  expect(html).toContain('href="/admin/users/self"');
  expect(html.split("<tbody>")[1]).not.toContain("<button");
  const providers = renderToStaticMarkup(
    <ProviderListView providers={[]} toggleForm={() => null} />,
  );
  expect(providers).toContain('data-density="comfortable"');
  expect(providers).toContain('data-narrow="stacked"');
});

it("keeps every empty admin list inside a spanning table row", () => {
  for (const view of [
    <UserList items={[]} selfUserId="self" />,
    <ProviderListView providers={[]} toggleForm={() => null} />,
    <RecipientListView recipients={[]} mailer={{ ok: true }} />,
    <WebhookListView targets={[]} />,
    <PendingListView
      pending={[]}
      approvalForm={() => null}
      rejectionForm={() => null}
    />,
    <SecretsHealthView rows={[]} broken={[]} plaintext={[]} />,
  ]) {
    const html = renderToStaticMarkup(view);
    expect(html).toMatch(
      /<tbody><tr[^>]*><td[^>]*colSpan="[456]"[^>]*><div[^>]*><p/,
    );
    expect(html).not.toContain("emptyCell");
  }
});

it("links directly to backups from the key protection section", () => {
  const html = renderToStaticMarkup(<SecretsHealthView rows={[]} broken={[]} plaintext={[]} />);
  expect(html).toMatch(/>열쇠를 지키는 법<\/h2>.*?<div[^>]*><a(?=[^>]*class=)[^>]*href="\/admin\/backups"[^>]*>백업<\/a>/);
});

it("renders status outside the user heading and preserves sensitive-data boundaries", () => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{
        id: "u",
        email: "owner@example.test",
        role: "admin",
        enabled: true,
        approved: true,
        hasPassword: true,
        totpEnabled: false,
        createdAt: "2026-11-16T00:00:00Z",
        lastSeenAt: null,
      }}
      isSelf={false}
      detailActions={null}
    />,
  );
  expect(html).toMatch(
    /<h1[^>]*>owner@example.test<\/h1><span[^>]*data-tone="success"/,
  );
});

it("renders policy rows semantically with unchanged names and independent secondary submit", () => {
  const html = renderToStaticMarkup(
    <SecurityForm requireAdmin requireUser={false} requireOauth={false} />,
  );
  expect(html).not.toContain("OAuth 로 로그인한 사용자에게도 이 앱의 2단계 인증을 요구합니다.</");
  expect(html).not.toContain("역할과 무관한 별개 축입니다");
  expect(html.match(/<li\b/g)).toHaveLength(3);
  expect(html).not.toContain("data-wide");
  for (const [name, value] of [
    ["require2faAdmin", "true"],
    ["require2faUser", "false"],
    ["require2faOauth", "false"],
  ]) {
    expect(html).toContain(`name="${name}" value="${value}"`);
  }
  expect(html.match(/type="submit"/g)).toHaveLength(1);
  expect(html).not.toContain("nwui-btn-primary");
});

it("labels every stacked provider value and control without reordering columns", () => {
  const html = renderToStaticMarkup(
    <ProviderListView
      providers={[
        {
          id: "oidc",
          name: "회사 로그인",
          issuer: "https://identity.example.test",
          clientId: "nwui",
          scope: "openid",
          enabled: true,
          sortOrder: 0,
          linkedUsers: 2,
        },
      ]}
      toggleForm={() => <button type="button">사용 안 함</button>}
    />,
  );
  const cells = html.split("<tbody>")[1]!.match(/<td\b[^>]*>/g)!;
  expect(cells).toHaveLength(5);
  expect(cells[0]).toContain('data-cell="primary"');
  expect(
    cells.slice(1).map((cell) => cell.match(/data-label="([^"]+)"/)?.[1]),
  ).toEqual(["로그인 서버 주소", "연동된 사용자", "상태", "작업"]);
});

it("places one redirect notice between the header and detail sections", () => {
  const html = renderToStaticMarkup(
    <UserDetailView
      user={{
        id: "u",
        email: "owner@example.test",
        role: "admin",
        enabled: true,
        approved: true,
        hasPassword: true,
        totpEnabled: false,
        createdAt: "2026-11-16T00:00:00Z",
        lastSeenAt: null,
      }}
      isSelf={false}
      detailActions={null}
      result={<AdminUserResultNotice message="redirect result" />}
    />,
  );
  expect(html.match(/data-tone="success"[^>]*role="status"/g)).toHaveLength(1);
  expect(html.indexOf("redirect result")).toBeGreaterThan(
    html.indexOf("</header>"),
  );
  expect(html.indexOf("redirect result")).toBeLessThan(html.indexOf("<dl"));
});

it.each(["admin", "editor", "viewer"] as const)("uses the shared neutral tag for %s", role => {
  const html = renderToStaticMarkup(<RoleBadge role={role} />);
  expect(html).toContain('data-tone="neutral"');
  expect(html).toContain('data-tag=""');
  expect(html).not.toMatch(new RegExp(`class="[^"]*${role}`));
  expect(html).toContain(`>${role}</span>`);
});

it.each([
  ["2026-11-30T07:14:00Z", "2026-11-30 16:14"],
  ["2025-03-12T10:32:00Z", "2025-03-12 19:32"],
  [null, "기록 없음"],
])("shows the same access time in the list and detail (%s)", (lastSeenAt, shown) => {
  const user = {
    id: "u", email: "admin@example.test", displayName: null, role: "admin" as const,
    approved: true, enabled: true, hasPassword: true, totpEnabled: false,
    lastSeenAt, methods: "비밀번호", createdAt: "2024-02-16T00:00:00Z",
  };
  // The test runs with TZ=Asia/Seoul: the column head carries UTC+9 once, the detail value carries its own.
  const list = renderToStaticMarkup(<UserList items={[user]} selfUserId="u" />);
  expect(list).toMatch(new RegExp(`data-label="마지막 접속">(<time[^>]*>)?${shown}`));
  expect(list).toMatch(/data-label="생성일"><time[^>]*>2024-02-16 09:00</);
  expect(list).toMatch(/>생성일<span[^>]*> UTC\+9<\/span><\/th>/);
  const detail = renderToStaticMarkup(<UserDetailView user={user} isSelf detailActions={null} />);
  expect(detail).toMatch(new RegExp(`>마지막 접속</dt><dd[^>]*class="[^"]+">(<time[^>]*>)?${shown}`));
});
