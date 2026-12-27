// The frame around a product story: the @repo/ui AppShell with the app's real navigation
// (apps/web nav-links), real HeaderActions/ProfileMenu/NotificationBellView and fixture target and state.
// It stands in for OperationsShell's session/API adapter; the controls and page are real components.
//
// Nothing here saves or navigates the app: links open the matching product story or say the screen is
// not in the preview (preview-nav.tsx), and 「설정 적용」 says what the app would do instead.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Decorator } from "@storybook/react-vite";
import {
  AppShell,
  Banner,
  ContextBar,
  SectionNav,
  StatusBadge,
  type AppShellNavGroup,
} from "@repo/ui";
import type { Role } from "@repo/contracts";
import { PendingBanner } from "@/components/pending-changes-badge";
import { HeaderActions } from "@/components/operations/header-actions";
import shellStyles from "@/components/operations/operations-shell.module.css";
import { AccountTabs } from "@/components/operations/account-tabs";
import { ShellRole } from "@/components/operations/shell-role";
import { ProfileMenu } from "@/components/profile-menu";
import { APP_SEMVER, FULL_SHA, SHA_LABEL } from "@/lib/version";
import type { NotificationItem } from "@/components/notifications/notification-bell-view";
import { PreviewNotifications } from "./preview-notifications";
import { activeHref, NAV_CATEGORIES, ADMIN_CATEGORIES, type NavCategory } from "@/app/(app)/nav-links";
import Link from "./adapters/next-link";
import { nodeNavCategories } from "@/app/(node)/nodes/[id]/node-nav";
import { PreviewNavContext, type PreviewRole } from "./preview-nav";

function shellNav(categories: NavCategory[], role: Role): AppShellNavGroup[] {
  return categories.map<AppShellNavGroup>((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || role === "admin").map((item) => ({
      ...item,
      match: item.href === "/" || item.href === "/admin" ? "exact" : "prefix",
    })),
  })).filter((group) => group.items.length > 0);
}

const APPLY_NOTICE =
  "미리보기에서는 설정을 적용하지 않습니다. 앱에서는 미적용 변경과 nginx -t 결과를 보여 주는 창이 열립니다.";

export interface ProductFrameProps {
  path: string;
  label: string;
  /** editor/admin: apply is shown; viewer: it is not, as in the app. */
  role: Role;
  storyId: string;
  viewport: string | undefined;
  pendingCount?: number;
  nodeName?: string;
  available?: boolean;
  pendingHasBaseline?: boolean;
  notificationItems?: NotificationItem[];
  unreadCount?: number;
  children: ReactNode;
}

export function ProductFrame({
  path,
  label,
  role,
  storyId,
  viewport,
  pendingCount = 2,
  nodeName = "미리보기 노드",
  available = true,
  pendingHasBaseline = true,
  notificationItems,
  unreadCount = 0,
  children,
}: ProductFrameProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  useEffect(() => setBannerDismissed(false), [path]);
  const admin = path === "/admin" || path.startsWith("/admin/");
  const nodeId = /^\/nodes\/(?!new(?:\/|$))([^/]+)/.exec(path)?.[1];
  const configPath = nodeId ? path.slice(`/nodes/${nodeId}`.length) : path;
  const configuration = ["/reverse-proxy", "/stream", "/certificates"].some(
    (base) => configPath === base || configPath.startsWith(`${base}/`),
  );
  const currentHref = activeHref(path, NAV_CATEGORIES);
  const previewRole: PreviewRole = role;
  const nav = useMemo(
    () => ({ storyId, role: previewRole, viewport, notify: setNotice }),
    [storyId, previewRole, viewport],
  );
  return (
    <PreviewNavContext.Provider value={nav}>
      <AppShell
        nav={shellNav(admin ? ADMIN_CATEGORIES : NAV_CATEGORIES, role)}
        navLead={admin ? { href: "/", label: "관리자 패널 나가기", icon: "arrowLeft" } : undefined}
        currentPath={path}
        renderLink={({ href, className, children: text, onClick, ...rest }) => (
          <Link
            href={href}
            className={className}
            aria-current={rest["aria-current"]}
            title={rest.title}
            onClick={onClick}
          >
            {text}
          </Link>
        )}
        version={APP_SEMVER}
        banner={
          available && pendingCount > 0 && configuration && !bannerDismissed ? (
            <div className={shellStyles.pendingBand}>
              <div className={shellStyles.shellColumn}>
                <PendingBanner
                  count={pendingCount}
                  hasBaseline={pendingHasBaseline}
                  onReview={() => setNotice(APPLY_NOTICE)}
                  onDismiss={() => setBannerDismissed(true)}
                />
              </div>
            </div>
          ) : undefined
        }
        topbarContext={
          <div className={shellStyles.crumbs}>
            <nav aria-label="경로">
              <ol>
                {nodeId ? (
                  <>
                    <li>운영</li>
                    <li>노드</li>
                    <li title={nodeName}>{nodeName}</li>
                  </>
                ) : (
                  <li>
                    {admin
                      ? <Link href="/admin">관리자 패널</Link>
                      : (NAV_CATEGORIES.find((g) =>
                          g.items.some((i) => i.href === currentHref),
                        )?.label ?? "구성")}
                  </li>
                )}
                <li aria-current="page" title={label}>
                  {label}
                </li>
              </ol>
            </nav>
          </div>
        }
        topbarActions={
          <HeaderActions
            canApply={!admin && available && role !== "viewer"}
            showPending={!admin}
            pendingCount={pendingCount}
            available={available}
            pendingHasBaseline={pendingHasBaseline}
            profile={
              <ProfileMenu
                email={`${role}@example.test`}
                role={role}
                adminConsole={admin}
                version={APP_SEMVER}
                sha={SHA_LABEL}
                fullSha={FULL_SHA}
              />
            }
            onApply={() => setNotice(APPLY_NOTICE)}
            notifications={
              admin ? null : (
                <PreviewNotifications
                  key={unreadCount}
                  items={notificationItems}
                  unreadCount={unreadCount}
                />
              )
            }
          />
        }
        contentHeader={
          nodeId ? (
            <>
              <ContextBar
                name={nodeName}
                offline={!available}
                status={
                  <StatusBadge
                    tone={available ? "success" : "error"}
                    size="sm"
                  >
                    {available ? "응답함" : "응답 없음"}
                  </StatusBadge>
                }
                renderLink={(props) => <Link {...props} />}
              />
              <div className={shellStyles.shellColumn}>
                <SectionNav
                  items={nodeNavCategories(nodeId, role).flatMap((g) => g.items)}
                  currentPath={path}
                  variant="tabs"
                  label="노드 메뉴"
                  renderLink={(props) => <Link {...props} />}
                />
              </div>
            </>
          ) : path === "/account" || path.startsWith("/account/") ? (
            <AccountTabs currentPath={path} hasProviders />
          ) : undefined
        }
      >
        {notice ? (
          <Banner
            tone="info"
            title="미리보기"
            onDismiss={() => setNotice(null)}
          >
            {notice}
          </Banner>
        ) : null}
        <ShellRole.Provider value={role}>{children}</ShellRole.Provider>
      </AppShell>
    </PreviewNavContext.Provider>
  );
}

/** A story decorator: the frame for `path`, with the role worked out from the story's args. */
export function productFrame(
  frame: (args: Record<string, unknown>) => {
    path: string;
    label: string;
    role: Role;
    available?: boolean;
  },
): Decorator {
  return (Story, context) => {
    const { path, label, role, available } = frame(context.args);
    const viewport = (
      context.globals.viewport as { value?: string } | undefined
    )?.value;
    return (
      <ProductFrame
        path={path}
        label={label}
        role={role}
        storyId={context.id}
        viewport={viewport}
        available={available}
      >
        <Story />
      </ProductFrame>
    );
  };
}

/** Viewports for the product stories: `globals: { viewport: { value: "p390" } }`. */
export const productViewports = {
  p390: {
    name: "Mobile 390",
    styles: { width: "390px", height: "844px" },
    type: "mobile",
  },
  p1440: {
    name: "Desktop 1440",
    styles: { width: "1440px", height: "900px" },
    type: "desktop",
  },
} as const;

/**
 * A story decorator for the sign-in screens, which have no app shell: the same link handling as
 * ProductFrame (a link to a screen with a story opens it, keeping theme and viewport; any other link
 * says so here), with the notice shown above the screen.
 */
export function authFrame(): Decorator {
  return (Story, context) => {
    const viewport = (
      context.globals.viewport as { value?: string } | undefined
    )?.value;
    return (
      <AuthFrameNav storyId={context.id} viewport={viewport}>
        <Story />
      </AuthFrameNav>
    );
  };
}

function AuthFrameNav({
  storyId,
  viewport,
  children,
}: {
  storyId: string;
  viewport: string | undefined;
  children: ReactNode;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const nav = useMemo(
    () => ({ storyId, role: "editor" as const, viewport, notify: setNotice }),
    [storyId, viewport],
  );
  return (
    <PreviewNavContext.Provider value={nav}>
      {notice ? (
        <div
          style={{
            position: "fixed",
            insetInline: "var(--sp-4)",
            top: "var(--sp-4)",
            zIndex: 10,
          }}
        >
          <Banner
            tone="info"
            title="미리보기"
            onDismiss={() => setNotice(null)}
          >
            {notice}
          </Banner>
        </div>
      ) : null}
      {children}
    </PreviewNavContext.Provider>
  );
}
