import type { ReactNode } from "react";
import Link from "next/link";
import { apiRead, readView } from "./api-client";
import { AdminOnly } from "@/components/operations/shell-role";
import { Time } from "@/components/time/time";
import { formatTime } from "@repo/presentation/time";
import { routeParam } from "./route-param";
import { installationTimeZone } from "./time-zone";
import { userName } from "./user-name";

type Name =
  | "server"
  | "upstream"
  | "stream"
  | "certificate"
  | "history"
  | "audit"
  | "provider"
  | "webhook"
  | "mail"
  | "user"
  | "token"
  | "passkey"
  | "backup";
interface BreadcrumbRoute {
  items: readonly (readonly [string, string | null])[];
  name?: Name;
  source?: string;
  action?: string;
  query?: boolean;
}
export interface BreadcrumbPageProps {
  params?: Promise<Record<string, string>>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}
const BACKUP_CRUMBS = [["관리자 패널", "/admin"], ["백업", "/admin/backups"]] as const;
const KEY_CRUMBS = [...BACKUP_CRUMBS, ["백업 키", "/admin/backups/keys"]] as const;

export const breadcrumbRoutes = {
  "/account/password": {
    items: [
      ["설정", null],
      ["계정", "/account"],
    ],
    action: "비밀번호 변경",
  },
  "/account/2fa/backup-codes/new": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["2단계 인증", "/account/2fa"],
    ],
    action: "백업 코드 재발급",
  },
  "/account/2fa/disable": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["2단계 인증", "/account/2fa"],
    ],
    action: "해제",
  },
  "/account/2fa": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["2단계 인증", "/account/2fa"],
    ],
  },
  "/account": {
    items: [
      ["설정", null],
      ["계정", "/account"],
    ],
  },
  "/account/passkeys": {
    items: [["설정", null], ["계정", "/account"], ["패스키", "/account/passkeys"]],
  },
  "/account/linked-logins": {
    items: [["설정", null], ["계정", "/account"], ["연결된 로그인", "/account/linked-logins"]],
  },
  "/account/linked-logins/new": {
    items: [["설정", null], ["계정", "/account"], ["연결된 로그인", "/account/linked-logins"]],
    action: "새로 만들기",
  },
  "/account/passkeys/[id]/edit": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["패스키", "/account/passkeys"],
    ],
    name: "passkey",
    source: "/api/ui/v1/account/passkeys/[id]",
    action: "수정",
  },
  "/account/passkeys/[id]": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["패스키", "/account/passkeys"],
    ],
    name: "passkey",
    source: "/api/ui/v1/account/passkeys/[id]",
    action: "상세",
  },
  "/account/passkeys/new": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["패스키", "/account/passkeys"],
    ],
    action: "등록",
  },
  "/account/tokens/[id]": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["액세스 토큰", "/account/tokens"],
    ],
    name: "token",
    source: "/api/ui/v1/account/tokens/[id]",
    action: "상세",
  },
  "/account/tokens/new": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["액세스 토큰", "/account/tokens"],
    ],
    action: "새로 만들기",
  },
  "/account/tokens": {
    items: [
      ["설정", null],
      ["계정", "/account"],
      ["액세스 토큰", "/account/tokens"],
    ],
  },
  "/audit/[id]": {
    items: [
      ["운영", null],
      ["감사 로그", "/audit"],
    ],
    name: "audit",
    source: "/audit/[id]",
    action: "상세",
  },
  "/audit": {
    items: [
      ["운영", null],
      ["감사 로그", "/audit"],
    ],
  },
  "/certificates/[id]/edit": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
    name: "certificate",
    source: "/certificates/[id]/edit",
    action: "수정",
  },
  "/certificates/[id]": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
    name: "certificate",
    source: "/certificates/[id]",
    action: "상세",
    query: true,
  },
  "/certificates/[id]/replace": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
    name: "certificate",
    source: "/certificates/[id]",
    action: "교체",
  },
  "/certificates/import": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
    action: "가져오기",
  },
  "/certificates/new": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
    action: "새로 만들기",
  },
  "/certificates": {
    items: [
      ["구성", null],
      ["인증서", "/certificates"],
    ],
  },
  "/history/[id]": {
    items: [
      ["운영", null],
      ["적용 이력", "/history"],
    ],
    name: "history",
    source: "/history/[id]",
    action: "상세",
  },
  "/history": {
    items: [
      ["운영", null],
      ["적용 이력", "/history"],
    ],
  },
  "/logs": {
    items: [
      ["모니터링", null],
      ["로그", "/logs"],
    ],
  },
  "/metrics": {
    items: [
      ["모니터링", null],
      ["접속 지표", "/metrics"],
    ],
  },
  "/nodes/new": {
    items: [
      ["운영", null],
      ["노드", "/nodes"],
    ],
    action: "연결",
  },
  "/nodes": {
    items: [
      ["운영", null],
      ["노드", "/nodes"],
    ],
  },
  "/": {
    items: [
      ["모니터링", null],
      ["개요", "/"],
    ],
  },
  "/reverse-proxy/[id]/edit": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
    ],
    name: "server",
    source: "/reverse-proxy/[id]/edit",
    action: "수정",
  },
  "/reverse-proxy/[id]": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
    ],
    name: "server",
    source: "/reverse-proxy/[id]",
    action: "상세",
  },
  "/reverse-proxy/new": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
    ],
    action: "새로 만들기",
  },
  "/reverse-proxy/new/choose": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
    ],
    action: "새로 만들기",
  },
  "/reverse-proxy": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
    ],
  },
  "/reverse-proxy/templates": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
      ["템플릿 선택", "/reverse-proxy/templates"],
    ],
  },
  "/reverse-proxy/upstreams/[id]/edit": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
      ["Upstream", "/reverse-proxy/upstreams"],
    ],
    name: "upstream",
    source: "/reverse-proxy/upstreams/[id]/edit",
    action: "수정",
  },
  "/reverse-proxy/upstreams/[id]": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
      ["Upstream", "/reverse-proxy/upstreams"],
    ],
    name: "upstream",
    source: "/reverse-proxy/upstreams/[id]",
    action: "상세",
  },
  "/reverse-proxy/upstreams/new": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
      ["Upstream", "/reverse-proxy/upstreams"],
    ],
    action: "새로 만들기",
  },
  "/reverse-proxy/upstreams": {
    items: [
      ["구성", null],
      ["리버스 프록시", "/reverse-proxy"],
      ["Upstream", "/reverse-proxy/upstreams"],
    ],
  },
  "/stream/[id]/edit": {
    items: [
      ["구성", null],
      ["Stream", "/stream"],
    ],
    name: "stream",
    source: "/stream/[id]/edit",
    action: "수정",
  },
  "/stream/[id]": {
    items: [
      ["구성", null],
      ["Stream", "/stream"],
    ],
    name: "stream",
    source: "/stream/[id]",
    action: "상세",
  },
  "/stream/new": {
    items: [
      ["구성", null],
      ["Stream", "/stream"],
    ],
    action: "새로 만들기",
  },
  "/stream": {
    items: [
      ["구성", null],
      ["Stream", "/stream"],
    ],
  },
  "/admin/notifications/mail/[id]/edit": {
    items: [
      ["관리자 패널", "/admin"],
      ["메일", "/admin/notifications/mail"],
    ],
    name: "mail",
    source: "/api/ui/v1/admin/notifications/mail/[id]",
    action: "수정",
  },
  "/admin/notifications/mail/[id]": {
    items: [
      ["관리자 패널", "/admin"],
      ["메일", "/admin/notifications/mail"],
    ],
    name: "mail",
    source: "/api/ui/v1/admin/notifications/mail/[id]",
    action: "상세",
  },
  "/admin/notifications/mail/new": {
    items: [
      ["관리자 패널", "/admin"],
      ["메일", "/admin/notifications/mail"],
    ],
    action: "새로 만들기",
  },
  "/admin/notifications/mail": {
    items: [
      ["관리자 패널", "/admin"],
      ["메일", "/admin/notifications/mail"],
    ],
  },
  "/admin/notifications/webhooks/[id]/edit": {
    items: [
      ["관리자 패널", "/admin"],
      ["Webhook", "/admin/notifications/webhooks"],
    ],
    name: "webhook",
    source: "/api/ui/v1/admin/notifications/webhooks/[id]",
    action: "수정",
  },
  "/admin/notifications/webhooks/[id]": {
    items: [
      ["관리자 패널", "/admin"],
      ["Webhook", "/admin/notifications/webhooks"],
    ],
    name: "webhook",
    source: "/api/ui/v1/admin/notifications/webhooks/[id]",
    action: "상세",
  },
  "/admin/notifications/webhooks/new": {
    items: [
      ["관리자 패널", "/admin"],
      ["Webhook", "/admin/notifications/webhooks"],
    ],
    action: "새로 만들기",
  },
  "/admin/notifications/webhooks": {
    items: [
      ["관리자 패널", "/admin"],
      ["Webhook", "/admin/notifications/webhooks"],
    ],
  },
  "/admin/oauth/[id]/edit": {
    items: [
      ["관리자 패널", "/admin"],
      ["OAuth 로그인", "/admin/oauth"],
    ],
    name: "provider",
    source: "/api/ui/v1/admin/oauth/[id]",
    action: "수정",
  },
  "/admin/oauth/[id]": {
    items: [
      ["관리자 패널", "/admin"],
      ["OAuth 로그인", "/admin/oauth"],
    ],
    name: "provider",
    source: "/api/ui/v1/admin/oauth/[id]",
    action: "상세",
  },
  "/admin/oauth/new": {
    items: [
      ["관리자 패널", "/admin"],
      ["OAuth 로그인", "/admin/oauth"],
    ],
    action: "새로 만들기",
  },
  "/admin/oauth": {
    items: [
      ["관리자 패널", "/admin"],
      ["OAuth 로그인", "/admin/oauth"],
    ],
  },
  "/admin": {
    items: [["관리자 패널", "/admin"]],
    action: "대시보드",
  },
  "/admin/backups": { items: BACKUP_CRUMBS },
  "/admin/backups/new": { items: BACKUP_CRUMBS, action: "지금 백업" },
  "/admin/backups/[id]": { items: BACKUP_CRUMBS, name: "backup", source: "/api/ui/v1/admin/backups/[id]" },
  "/admin/backups/[id]/[action]": {
    items: BACKUP_CRUMBS,
    name: "backup",
    source: "/api/ui/v1/admin/backups/[id]",
  },
  "/admin/backups/settings": { items: BACKUP_CRUMBS, action: "자동 백업 설정" },
  "/admin/backups/restore": { items: BACKUP_CRUMBS, action: "복원 방법" },
  "/admin/backups/keys": { items: KEY_CRUMBS },
  "/admin/backups/keys/new": { items: KEY_CRUMBS, action: "새 키" },
  "/admin/backups/keys/[id]": { items: KEY_CRUMBS },
  "/admin/backups/keys/[id]/export": { items: KEY_CRUMBS, action: "내보내기" },
  "/admin/backups/keys/[id]/retire": { items: KEY_CRUMBS, action: "폐기" },
  "/admin/pending": {
    items: [
      ["관리자 패널", "/admin"],
      ["승인 대기", "/admin/pending"],
    ],
  },
  "/admin/secrets": {
    items: [
      ["관리자 패널", "/admin"],
      ["저장된 비밀값", "/admin/secrets"],
    ],
  },
  "/admin/security": {
    items: [
      ["관리자 패널", "/admin"],
      ["보안", "/admin/security"],
    ],
  },
  "/admin/settings/general": {
    items: [
      ["관리자 패널", "/admin"],
      ["일반", "/admin/settings/general"],
    ],
  },
  "/admin/settings/smtp": {
    items: [
      ["관리자 패널", "/admin"],
      ["SMTP 설정", "/admin/settings/smtp"],
    ],
  },
  "/admin/smtp": {
    items: [
      ["관리자 패널", "/admin"],
      ["SMTP 설정", "/admin/smtp"],
    ],
  },
  "/admin/tokens/[id]": {
    items: [
      ["관리자 패널", "/admin"],
      ["서버 토큰", "/admin/tokens"],
    ],
    name: "token",
    source: "/api/ui/v1/admin/tokens/[id]",
    action: "상세",
  },
  "/admin/tokens/new": {
    items: [
      ["관리자 패널", "/admin"],
      ["서버 토큰", "/admin/tokens"],
    ],
    action: "새로 만들기",
  },
  "/admin/tokens": {
    items: [
      ["관리자 패널", "/admin"],
      ["서버 토큰", "/admin/tokens"],
    ],
  },
  "/admin/users/[id]/edit": {
    items: [
      ["관리자 패널", "/admin"],
      ["사용자", "/admin/users"],
    ],
    name: "user",
    source: "/api/ui/v1/admin/users/[id]",
    action: "수정",
  },
  "/admin/users/[id]": {
    items: [
      ["관리자 패널", "/admin"],
      ["사용자", "/admin/users"],
    ],
    name: "user",
    source: "/api/ui/v1/admin/users/[id]",
    action: "상세",
  },
  "/admin/users/new": {
    items: [
      ["관리자 패널", "/admin"],
      ["사용자", "/admin/users"],
    ],
    action: "새로 만들기",
  },
  "/admin/users": {
    items: [
      ["관리자 패널", "/admin"],
      ["사용자", "/admin/users"],
    ],
  },
  "/nodes/[id]/audit/[logId]": {
    items: [["감사 로그", "/nodes/[id]/audit"]],
    name: "audit",
    source: "/nodes/[id]/audit/[logId]",
    action: "상세",
  },
  "/nodes/[id]/audit": {
    items: [["감사 로그", "/nodes/[id]/audit"]],
  },
  "/nodes/[id]/certificates/[cid]/edit": {
    items: [["인증서", "/nodes/[id]/certificates"]],
    name: "certificate",
    source: "/nodes/[id]/certificates/[cid]/edit",
    action: "수정",
  },
  "/nodes/[id]/certificates/[cid]": {
    items: [["인증서", "/nodes/[id]/certificates"]],
    name: "certificate",
    source: "/nodes/[id]/certificates/[cid]",
    action: "상세",
  },
  "/nodes/[id]/certificates/[cid]/replace": {
    items: [["인증서", "/nodes/[id]/certificates"]],
    name: "certificate",
    source: "/nodes/[id]/certificates/[cid]/replace",
    action: "교체",
  },
  "/nodes/[id]/certificates/import": {
    items: [["인증서", "/nodes/[id]/certificates"]],
    action: "가져오기",
  },
  "/nodes/[id]/certificates/new": {
    items: [["인증서", "/nodes/[id]/certificates"]],
    action: "새로 만들기",
  },
  "/nodes/[id]/certificates": {
    items: [["인증서", "/nodes/[id]/certificates"]],
  },
  "/nodes/[id]/edit": {
    items: [],
    action: "연결 설정",
  },
  "/nodes/[id]/history/[sid]": {
    items: [["적용 이력", "/nodes/[id]/history"]],
    name: "history",
    source: "/nodes/[id]/history/[sid]",
    action: "상세",
  },
  "/nodes/[id]/history": {
    items: [["적용 이력", "/nodes/[id]/history"]],
  },
  "/nodes/[id]/logs": {
    items: [["로그", "/nodes/[id]/logs"]],
  },
  "/nodes/[id]/metrics": {
    items: [["접속 지표", "/nodes/[id]/metrics"]],
  },
  "/nodes/[id]": {
    items: [],
  },
  "/nodes/[id]/reverse-proxy/[sid]/edit": {
    items: [["리버스 프록시", "/nodes/[id]/reverse-proxy"]],
    name: "server",
    source: "/nodes/[id]/reverse-proxy/[sid]/edit",
    action: "수정",
  },
  "/nodes/[id]/reverse-proxy/[sid]": {
    items: [["리버스 프록시", "/nodes/[id]/reverse-proxy"]],
    name: "server",
    source: "/nodes/[id]/reverse-proxy/[sid]",
    action: "상세",
  },
  "/nodes/[id]/reverse-proxy/new": {
    items: [["리버스 프록시", "/nodes/[id]/reverse-proxy"]],
    action: "새로 만들기",
  },
  "/nodes/[id]/reverse-proxy": {
    items: [["리버스 프록시", "/nodes/[id]/reverse-proxy"]],
  },
  "/nodes/[id]/reverse-proxy/upstreams/[upstreamId]/edit": {
    items: [
      ["리버스 프록시", "/nodes/[id]/reverse-proxy"],
      ["Upstream", "/nodes/[id]/reverse-proxy/upstreams"],
    ],
    name: "upstream",
    source: "/nodes/[id]/reverse-proxy/upstreams/[upstreamId]/edit",
    action: "수정",
  },
  "/nodes/[id]/reverse-proxy/upstreams/[upstreamId]": {
    items: [
      ["리버스 프록시", "/nodes/[id]/reverse-proxy"],
      ["Upstream", "/nodes/[id]/reverse-proxy/upstreams"],
    ],
    name: "upstream",
    source: "/nodes/[id]/reverse-proxy/upstreams/[upstreamId]",
    action: "상세",
  },
  "/nodes/[id]/reverse-proxy/upstreams/new": {
    items: [
      ["리버스 프록시", "/nodes/[id]/reverse-proxy"],
      ["Upstream", "/nodes/[id]/reverse-proxy/upstreams"],
    ],
    action: "새로 만들기",
  },
  "/nodes/[id]/reverse-proxy/upstreams": {
    items: [
      ["리버스 프록시", "/nodes/[id]/reverse-proxy"],
      ["Upstream", "/nodes/[id]/reverse-proxy/upstreams"],
    ],
  },
  "/nodes/[id]/stream/[streamId]/edit": {
    items: [["Stream", "/nodes/[id]/stream"]],
    name: "stream",
    source: "/nodes/[id]/stream/[streamId]/edit",
    action: "수정",
  },
  "/nodes/[id]/stream/[streamId]": {
    items: [["Stream", "/nodes/[id]/stream"]],
    name: "stream",
    source: "/nodes/[id]/stream/[streamId]",
    action: "상세",
  },
  "/nodes/[id]/stream/new": {
    items: [["Stream", "/nodes/[id]/stream"]],
    action: "새로 만들기",
  },
  "/nodes/[id]/stream": {
    items: [["Stream", "/nodes/[id]/stream"]],
  },
} as const satisfies Record<string, BreadcrumbRoute>;

/** Read only the fields the page already shows; never stringify an unknown API object. */
function field(value: unknown, path: string): unknown {
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
function nameFrom(kind: Name, value: unknown): string | undefined {
  switch (kind) {
    case "server":
      return text(
        field(value, "server.serverName") ??
          field(value, "server.server.serverName"),
      )
        ?.trim()
        .split(/\s+/)[0];
    case "upstream":
      return text(field(value, "upstream.name"));
    case "stream": {
      const listen = field(value, "stream.listen");
      const protocol = text(field(value, "stream.protocol"));
      return typeof listen === "number" && protocol ? `${listen}/${protocol.toUpperCase()}` : undefined;
    }
    case "certificate":
      return [
        "data.alias",
        "certificate.alias",
        "certificate.certificate.alias",
        "data.domains.primary",
        "certificate.domains.0",
        "certificate.certificate.domains.0",
      ]
        .map((path) => text(field(value, path)))
        .find(Boolean);
    case "history":
    case "backup": {
      // Snapshots and backups are named by their time (DESIGN.md §1.3 «Snapshot names»).
      const iso = text(field(value, kind === "history" ? "iso" : "createdAt"));
      return iso && Number.isFinite(Date.parse(iso)) ? iso : undefined;
    }
    case "audit":
      return text(field(value, "log.action"));
    case "mail":
      return text(field(value, "label")) ?? text(field(value, "address"));
    case "user": {
      const email = field(value, "email");
      const displayName = field(value, "displayName");
      if (email === undefined && displayName === undefined && !text(field(value, "id"))) return;
      return userName({ email: text(email), displayName: text(displayName) });
    }
    case "passkey":
      return text(field(value, "passkey.name"));
    default:
      return text(field(value, "name"));
  }
}
function expand(path: string, params: Record<string, string>): string {
  return path.replace(/\[([^\]]+)\]/g, (_, key: string) =>
    encodeURIComponent(routeParam(params[key] ?? "")),
  );
}

async function readNodeName(id?: string): Promise<string | undefined> {
  if (!id) return;
  try {
    const value = await readView<{ node: { name: string } }>(`/nodes/${id}/layout`);
    return text(value.node.name);
  } catch {
    // The layout owns the error response.
  }
}

async function readResourceName(
  route: BreadcrumbRoute,
  params: Record<string, string>,
  node: boolean,
  props: BreadcrumbPageProps,
): Promise<string | undefined> {
  if (!route.source || !route.name) return;
  try {
    const path = expand(route.source, params);
    const value = path.startsWith("/api/")
      ? await apiRead<unknown>(path)
      : await readView<unknown>(path, route.query ? await props.searchParams : undefined);
    return nameFrom(route.name, node
      ? field(value, "ok") === true ? field(value, "data") : undefined
      : value);
  } catch {
    // The page owns the error response.
  }
}

/** Metadata uses the same request-scoped reads as the breadcrumb slot and page. */
export async function breadcrumbMetadata(
  pattern: keyof typeof breadcrumbRoutes,
  fallback: string,
  props: BreadcrumbPageProps,
) {
  const route: BreadcrumbRoute = breadcrumbRoutes[pattern];
  const params = (await props.params) ?? {};
  const node = pattern.startsWith("/nodes/[id]");
  const nodeName = node ? await readNodeName(params.id) : undefined;
  const name = await readResourceName(route, params, node, props);
  const title = name && (route.name === "history" || route.name === "backup")
    ? formatTime(name, installationTimeZone())
    : name ?? fallback;
  return { title: nodeName ? `${title} · ${nodeName}` : title };
}

/** The slot has no navigation policy: failed reads leave all redirects/errors with the page. */
export async function renderBreadcrumbs(
  pattern: keyof typeof breadcrumbRoutes,
  props: BreadcrumbPageProps = {},
) {
  const route: BreadcrumbRoute = breadcrumbRoutes[pattern];
  const params = (await props.params) ?? {};
  const node = pattern.startsWith("/nodes/[id]");
  const items: { label: ReactNode; href?: string }[] = [];
  if (node) {
    items.push({ label: "운영" }, { label: "노드", href: "/nodes" });
    const name = await readNodeName(params.id);
    if (name) items.push({ label: name, href: `/nodes/${params.id}` });
  }
  items.push(
    ...route.items.map(([label, href]) => ({
      label,
      href: href ? expand(href, params) : undefined,
    })),
  );
  if (pattern.startsWith("/admin/backups/keys/[id]") && params.id) {
    items.push({ label: params.id, href: expand("/admin/backups/keys/[id]", params) });
  }
  const name = await readResourceName(route, params, node, props);
  const resource = name && (route.name === "history" || route.name === "backup")
    ? <Time value={name} label="none" />
    : name;
  if (route.source && route.name) {
    if (resource)
      items.push({
        label: resource,
        href: expand(pattern.replace(/\/(?:edit|replace|\[action\])$/, ""), params),
      });
  }
  if (route.name === "backup" && !resource) {
    items.push({ label: "백업 상세", href: expand("/admin/backups/[id]", params) });
  }
  if (pattern === "/admin/backups/[id]/[action]") {
    items.push({ label: params.action === "delete" ? "삭제" : "내려받기" });
  } else if (route.action && (!route.name || resource || pattern === "/nodes/[id]/history/[sid]")) {
    items.push({ label: route.action });
  }
  return (
    <nav aria-label="경로">
      <ol>
        {items.map((item, index) => {
          const title = typeof item.label === "string" ? item.label : undefined;
          const plain = (
            <span aria-current={index === items.length - 1 ? "page" : undefined} title={title}>
              {item.label}
            </span>
          );
          const link = item.href && index < items.length - 1
            ? <Link href={item.href} title={title}>{item.label}</Link>
            : null;
          return (
            <li key={index}>
              {/* A refused admin page keeps its trail in the gateway's shell, where these links would be refused too. */}
              {link && pattern.startsWith("/admin") ? <AdminOnly fallback={plain}>{link}</AdminOnly> : link ?? plain}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
