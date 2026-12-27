import Link from "next/link";
import { SectionNav } from "@repo/ui";
import { PROXY_TABS } from "@/app/(app)/nav-links";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { UpstreamList } from "@/components/upstreams/upstream-list";
import { CertificateList } from "@/components/certificates/certificate-list";
import { expect, within } from "storybook/test";
import { ActionFilter } from "@/components/audit/action-filter";
import { AuditList } from "@/components/audit/audit-list";
import { AccountTokensView } from "@/app/(app)/account/tokens/token-list";
import { productFrame, productViewports } from "./frame";

const pages = {
  upstream: { path: "/reverse-proxy/upstreams", title: "Upstream" },
  certificate: { path: "/certificates", title: "인증서" },
  audit: { path: "/audit", title: "감사 로그" },
  token: { path: "/account/tokens", title: "액세스 토큰" },
} as const;
function ResourceList({ kind }: { kind: keyof typeof pages }) {
  if (kind === "upstream") return <UpstreamList navigation={<SectionNav items={PROXY_TABS} currentPath="/reverse-proxy/upstreams" label="프록시 구성" renderLink={link => <Link {...link} />} />} basePath="/reverse-proxy/upstreams" data={{ canWrite: true, items: [
    { id: "api-pool", name: "api_pool", servers: ["api-1.example.test:8080", "api-2.example.test:8080"] },
    { id: "files", name: "files", servers: ["files.example.test:9100"] },
  ] }} />;
  if (kind === "certificate") return <CertificateList basePath="/certificates" write={{ newHref: "/certificates/new", importHref: "/certificates/import" }} data={{ items: [
    { id: "cert-api", alias: "API 서비스", domains: { primary: "api.example.test", all: "api.example.test", extra: 0 }, status: "issued", source: "acme", staging: false, expiresAt: new Date("2030-01-01T00:00:00Z"), linkedCount: 2 },
    { id: "cert-files", alias: null, domains: { primary: "files.example.test", all: "files.example.test", extra: 0 }, status: "failed", source: "acme", staging: false, expiresAt: null, linkedCount: 1 },
    { id: "cert-assets", alias: null, domains: { primary: "assets.example.test", all: "assets.example.test", extra: 0 }, status: "awaiting-dns", source: "acme", staging: false, expiresAt: null, linkedCount: 0 },
  ] }} />;
  if (kind === "audit") return <AuditList basePath="/audit" data={{ total: 3, page: 1, totalPages: 1, actions: ["login", "nginx:apply", "reverseproxy:update"], actionFilter: "", items: [
    { id: "audit-1", at: "2026-10-02T05:20:00Z", actorEmail: "operator@example.test", actorLabel: null, action: "nginx:apply", target: null },
    { id: "audit-2", at: "2026-10-02T05:18:00Z", actorEmail: "operator@example.test", actorLabel: null, action: "reverseproxy:update", target: "5b0f6a52-7c1e-4d0b-9f2a-1c2d3e4f5a6b" },
    { id: "audit-3", at: "2026-10-02T05:10:00Z", actorEmail: "operator@example.test", actorLabel: null, action: "login", target: null },
  ] }} />;
  return <AccountTokensView rows={[
    { id: "preview-token", name: "지표 수집", masked: "nwui_…demo", scopes: ["metrics:read"], status: "active", createdAt: "2026-10-01T00:00:00Z", lastUsedAt: "2026-10-02T00:00:00Z", expiresAt: "2030-01-01T00:00:00Z", revokedAt: null, revoked: false },
  ]} />;
}
const meta = {
  id: "product-resource-lists", title: "Product/리소스 목록", component: ResourceList, tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame((args) => { const page = pages[args.kind as keyof typeof pages] ?? pages.upstream; return { path: page.path, label: page.title, role: "editor" }; })],
  args: { kind: "upstream" },
} satisfies Meta<typeof ResourceList>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Upstream: Story = { name: "Upstream" };
export const Certificate: Story = { name: "인증서", args: { kind: "certificate" } };
export const Audit: Story = { name: "감사 로그", args: { kind: "audit" } };
export const Token: Story = { name: "계정 · 액세스 토큰", args: { kind: "token" } };
export const NarrowAudit: Story = { name: "감사 로그 · 390", args: { kind: "audit" }, globals: { viewport: { value: "p390", isRotated: false } } };

const longestAction = "backup:restore-confirm-schedule";
export const LongAuditAction: Story = {
  ...NarrowAudit,
  name: "감사 로그 · 긴 액션 필터",
  render: () => <ActionFilter actions={[longestAction]} selected={longestAction} basePath="/audit" />,
  play: async ({ canvasElement }) => {
    await canvasElement.ownerDocument.fonts.ready;
    const field = within(canvasElement).getByRole("combobox", { name: "액션 필터", expanded: false });
    const label = within(field).getByText(longestAction);
    await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  },
};
