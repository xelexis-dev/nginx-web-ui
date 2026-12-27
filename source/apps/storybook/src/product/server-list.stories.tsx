import { expect, userEvent, waitFor, within } from "storybook/test";
import { StoryPathContext } from "./adapters/next-navigation";
import { OperationsSectionNav } from "@/components/operations/operations-shell";
import { PROXY_TABS } from "@/app/(app)/nav-links";
import { ServerTemplates } from "@/components/reverse-proxy/server-templates";
import { SERVER_TEMPLATES, templateFacts } from "@/app/(app)/reverse-proxy/server-templates";
import { NodeErrorCard } from "@/components/node-error";
import { PageHeader } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
// Product: the real apps/web reverse-proxy list (components/reverse-proxy/server-list.tsx).
// A switch submits to a Storybook stand-in that saves nothing.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ServerList } from "@/components/reverse-proxy/server-list";
import {
  SERVER_LIST,
  SERVER_LIST_CERTS_UNKNOWN,
  SERVER_LIST_LOCATIONS,
  SERVER_LIST_OMITTED,
  OMITTED_SERVER_REASON,
} from "./fixtures";
import { ProductFrame, productViewports } from "./frame";

const WRITE = {
  newHref: "/reverse-proxy/new",
  toggleAction: { id: "reverse-proxy.toggleServer", args: [] },
};

const meta = {
  id: "product-operations-server-list",
  title: "Product/Operations/리버스 프록시 목록",
  component: ServerList,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={String(context.args.basePath)}
        label="리버스 프록시"
        role={context.args.write ? "editor" : "viewer"}
        storyId={context.id}
        viewport={undefined}
        available={!context.parameters.offline}
        nodeName="서울 운영 노드"
      >
        <Story />
      </ProductFrame>
    ),
  ],
  args: {
    navigation: <StoryPathContext.Provider value="/reverse-proxy"><OperationsSectionNav items={PROXY_TABS} label="프록시 구성" /></StoryPathContext.Provider>,
    basePath: "/reverse-proxy",
    data: SERVER_LIST,
    write: WRITE,
  },
} satisfies Meta<typeof ServerList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Editor: Story = { name: "편집 권한" };
export const Viewer: Story = { name: "보기 전용", args: { write: null } };
export const CertificatesUnknown: Story = {
  name: "인증서를 읽지 못함",
  args: { data: SERVER_LIST_CERTS_UNKNOWN },
};
export const Empty: Story = {
  name: "서버 없음",
  args: { data: { ...SERVER_LIST, items: [], pendingCount: 0 } },
};
export const Mobile: Story = {
  name: "편집 권한 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};
export const StatusDetails: Story = {
  name: "서버 상태 설명",
  args: { data: SERVER_LIST_OMITTED },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "확인 필요" }));
    await expect(canvas.getByRole("tooltip")).toHaveTextContent(OMITTED_SERVER_REASON);
  },
};
export const StatusDetailsClosed: Story = { name: "상태 설명 닫힘", args: StatusDetails.args };
export const StatusDetailsMobile: Story = {
  ...StatusDetails, name: "서버 상태 설명 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};
const LONG_STATUS_REASON = '적용 제외: nginx -t: nginx: [emerg] host not found in upstream "app_backend:8080" in /etc/nginx/conf.d/example.conf:12';

export const StatusDetailsKeyboard: Story = {
  ...StatusDetails,
  name: "긴 서버 상태 설명 · 키보드",
  args: {
    data: {
      ...SERVER_LIST_OMITTED,
      items: SERVER_LIST_OMITTED.items.map((row) =>
        row.health.reason === OMITTED_SERVER_REASON
          ? { ...row, health: { ...row.health, reason: LONG_STATUS_REASON } }
          : row,
      ),
    },
  },
  globals: { viewport: { value: "p1440" } },
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const view = doc.defaultView!;
    const canvas = within(canvasElement);
    await expect(view.matchMedia("(min-width: 769px)").matches).toBe(true);

    canvas.getByRole("link", { name: "shop.example.com" }).focus();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "확인 필요" })).toHaveFocus();
    const tip = await canvas.findByRole("tooltip");
    await expect(tip.textContent).toBe(LONG_STATUS_REASON);
    await doc.fonts.ready;

    const box = tip.getBoundingClientRect();
    await expect(tip.scrollWidth).toBeLessThanOrEqual(tip.clientWidth);
    await expect(box.width).toBeLessThanOrEqual(360);
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.top).toBeGreaterThanOrEqual(0);
    await expect(box.right).toBeLessThanOrEqual(view.innerWidth);
    await expect(box.bottom).toBeLessThanOrEqual(view.innerHeight);

    const range = doc.createRange();
    range.selectNodeContents(tip);
    const textBox = range.getBoundingClientRect();
    const style = view.getComputedStyle(tip);
    await expect(textBox.left).toBeGreaterThanOrEqual(box.left + parseFloat(style.paddingLeft));
    await expect(textBox.right).toBeLessThanOrEqual(box.left + tip.clientWidth - parseFloat(style.paddingRight));
    await expect(textBox.top).toBeGreaterThanOrEqual(box.top + parseFloat(style.paddingTop));
    await expect(textBox.bottom).toBeLessThanOrEqual(box.top + tip.clientHeight - parseFloat(style.paddingBottom));
    await expect(new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size).toBeGreaterThan(1);

    await userEvent.keyboard("{Escape}");
    await expect(tip).not.toBeVisible();
  },
};
export const Locations: Story = {
  name: "location별 대상",
  args: { data: SERVER_LIST_LOCATIONS },
};
export const LocationsMobile: Story = {
  name: "location별 대상 · 390",
  args: { data: SERVER_LIST_LOCATIONS },
  globals: { viewport: { value: "p390", isRotated: false } },
};

export const Node: Story = {
  args: {
    basePath: "/nodes/node-a/reverse-proxy",
    navigation: undefined,
    write: {
      newHref: "/nodes/node-a/reverse-proxy/new",
      toggleAction: { id: "node.toggleNodeServer", args: ["node-a"] },
    },
  },
};
export const NodeOffline: Story = {
  ...Node,
  parameters: { offline: true },
  args: { ...Node.args, write: null },
  render: (args) => (
    <section className={layout.page}>
      <PageHeader title="리버스 프록시" />
      <NodeErrorCard
        nodeId="node-a"
        retryHref={args.basePath}
        listHref={args.basePath}
        failure={{ kind: "unreachable", message: "노드에 연결할 수 없습니다." }}
      />
    </section>
  ),
};
// Stand-in for the API-rendered preview: one location block per proxy target.
const storyConfig = (t: (typeof SERVER_TEMPLATES)[number]) =>
  [
    "server {",
    `    listen ${t.defaults.listen};`,
    `    server_name ${t.previewServerName};`,
    ...templateFacts(t)[0]!.lines.flatMap((line) => {
      const [path, target] = line.includes(" → ") ? line.split(" → ") : ["/", line];
      return [`    location ${path} {`, `        proxy_pass ${target};`, "    }"];
    }),
    "}",
  ].join("\n");

const templatesRender = (args: { write?: unknown }) => (
  <ServerTemplates
    canWrite={!!args.write}
    items={SERVER_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      summary: t.summary,
      facts: templateFacts(t),
      preview: { config: storyConfig(t), error: null },
    }))}
  />
);

const templateRows = (canvasElement: HTMLElement) =>
  within(within(canvasElement).getByRole("list", { name: "템플릿" })).getAllByRole("button");

export const Templates: Story = {
  name: "템플릿 선택",
  args: { basePath: "/reverse-proxy/templates" },
  render: templatesRender,
  play: async ({ canvasElement }) => {
    const rows = templateRows(canvasElement);
    const pane = within(within(canvasElement).getByRole("region", { name: "미리보기" }));
    await expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual(["true", null, null, null, null]);
    await expect(pane.getByRole("heading", { level: 2, name: "Nexus Repository" })).toBeVisible();
    await userEvent.click(rows[1]!);
    await expect(rows[1]).toHaveAttribute("aria-current", "true");
    await expect(rows[0]).not.toHaveAttribute("aria-current");
    await expect(pane.getByRole("heading", { level: 2, name: "Nexus Docker 레지스트리" })).toBeVisible();
    rows[2]!.focus();
    await userEvent.keyboard("{Enter}");
    await expect(rows[2]).toHaveAttribute("aria-current", "true");
    await expect(rows[2]).toHaveFocus();
    await expect(pane.getByRole("heading", { level: 2, name: "Nexus 통합" })).toBeVisible();
    await expect(pane.getByRole("link", { name: "이 템플릿으로 생성" })).toHaveAttribute(
      "href",
      "/reverse-proxy/new?template=nexus-combined",
    );
    await expect(within(canvasElement).queryByRole("dialog")).toBeNull();
  },
};

export const TemplatesNarrow: Story = {
  name: "템플릿 선택 · 390",
  args: { basePath: "/reverse-proxy/templates" },
  globals: { viewport: { value: "p390", isRotated: false } },
  render: templatesRender,
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(canvasElement.ownerDocument.defaultView!.matchMedia("(max-width: 768px)").matches).toBe(true);
    const rows = templateRows(canvasElement);
    // The first render matches the server (row 1 current); the width effect then drops it.
    await waitFor(() => expect(rows.some((row) => row.hasAttribute("aria-current"))).toBe(false));
    await userEvent.click(rows[1]!);
    const dialog = await view.findByRole("dialog", { name: "Nexus Docker 레지스트리" });
    await expect(dialog).toHaveAccessibleDescription("별도 도메인");
    await expect(within(dialog).getByText("생성될 nginx 설정")).toBeVisible();
    await expect(within(dialog).getByRole("link", { name: "이 템플릿으로 생성" })).toHaveAttribute(
      "href",
      "/reverse-proxy/new?template=nexus-docker",
    );
    await userEvent.click(within(dialog).getByText("닫기", { selector: "button" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(rows[1]).toHaveFocus());
    rows[3]!.focus();
    await userEvent.keyboard("{Enter}");
    const gitlab = await view.findByRole("dialog", { name: "GitLab" });
    // Header ×. Escape needs a trusted key press (synthetic keys do not close a <dialog>).
    await userEvent.click(within(gitlab).getAllByRole("button", { name: "닫기" })[0]!);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(rows[3]).toHaveFocus());
  },
};

const LONG_REASON_DATA = {
  ...SERVER_LIST,
  items: SERVER_LIST.items.map((row, index) => index === 0 ? {
    ...row,
    health: {
      ...row.health,
      reason: 'nginx: [emerg] cannot load certificate "/var/lib/nginx-web-ui/certificates/example/fullchain.pem": BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen) — ' + "긴 인증서 검사 오류 ".repeat(20),
    },
  } : row),
};

export const LongReason: Story = {
  name: "긴 제외 사유",
  args: { data: LONG_REASON_DATA },
};
export const LongReasonDark: Story = {
  ...LongReason,
  name: "긴 제외 사유 · Dark",
  globals: { theme: "dark" },
};
