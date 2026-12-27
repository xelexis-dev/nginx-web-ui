import type { ComponentProps } from "react";
import { NodeErrorCard } from "@/components/node-error";
import layout from "@/components/page-layout.module.css";
// Real category-card server form; actions are local previews and never save product data.
import { newLocationInput, toCertificateOptions } from "@/components/reverse-proxy/server-form-vm";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader } from "@repo/ui";
import { expect, userEvent, within } from "storybook/test";
import {
  ToastProvider,
  ToastViewport,
} from "@/components/notifications/toast-provider";
import { ServerForm } from "@/components/reverse-proxy/server-form";
import { CERTIFICATES, FORM_VALUES, UPSTREAMS } from "./fixtures";
import { ProductFrame, productViewports } from "./frame";

const meta = {
  id: "product-operations-server-form",
  title: "Product/Operations/서버 수정",
  component: ServerForm,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    (Story) => (
      <ToastProvider>
        <ToastViewport />
        <Story />
      </ToastProvider>
    ),
    (Story, context) => {
      const args = context.args;
      const root =
        args.target?.kind === "node"
          ? `/nodes/${args.target.id}/reverse-proxy`
          : "/reverse-proxy";
      return (
        <ProductFrame
          path={args.defaultValues ? `${root}/srv-api/edit` : `${root}/new`}
          label={args.defaultValues ? "서버 수정" : "새 서버"}
          role={context.parameters.offline ? "viewer" : "editor"}
          storyId={context.id}
          viewport={undefined}
          available={!context.parameters.offline}
          nodeName={args.nodeName}
        >
          <Story />
        </ProductFrame>
      );
    },
  ],
  // Composed as the routes compose it (app/(app)/reverse-proxy/[id]/edit and /new): header, then the form.
  render: (args) => (
    <section className={layout.page}>
      <PageHeader
        title={args.defaultValues ? "서버 수정" : "새 서버"}
        description={args.defaultValues?.serverName.split(/\s+/)[0]}
        info={
          args.defaultValues ? undefined : "새 리버스 프록시 서버를 등록합니다."
        }
      />
      <ServerForm {...args} />
    </section>
  ),
  args: {
    action: { id: "reverse-proxy.updateServer", args: [] },
    upstreams: UPSTREAMS,
    certificates: CERTIFICATES,
    runtimeDns: { available: true, reason: null },
    defaultValues: FORM_VALUES,
    cancelHref: "/reverse-proxy/srv-api",
  },
} satisfies Meta<typeof ServerForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Edit: Story = { name: "기존 단일 대상 · 저장 시 자동 전환" };
export const New: Story = {
  name: "새 서버",
  args: { defaultValues: undefined, cancelHref: "/reverse-proxy", action: { id: "reverse-proxy.createServer", args: [] } },
};
export const ValidationErrors: Story = {
  name: "입력 오류(저장을 눌러 보기)",
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: {
        serverName: "도메인 형식이 아닙니다.",
        listen: "3001은 관리 화면이 쓰는 포트라 사용할 수 없습니다.",
        certificateId: "인증서가 이 도메인을 포함하지 않습니다.",
      },
    }),
  },
};
export const Mobile: Story = {
  name: "서버 수정 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};

export const Routes: Story = {
  name: "여러 경로 · 재시도 켜기",
  args: {
    defaultValues: {
      ...FORM_VALUES,
      locations: [
        {
          ...newLocationInput(),
          upstreamId: "up-api",
          retryOtherInstances: true,
        },
        {
          ...newLocationInput("/assets/"),
          mode: "direct",
          proxyPass: "http://assets.example.test:3000",
          resolveAtRuntime: true,
        },
      ],
    },
  },
};
export const RouteValidationErrors: Story = {
  name: "경로 오류 · 입력 유지",
  args: {
    defaultValues: {
      ...FORM_VALUES,
      locations: [
        { ...newLocationInput(), upstreamId: "up-api" },
        {
          ...newLocationInput("/assets/"),
          mode: "direct",
          proxyPass: "http://assets.example.test:3000",
        },
      ],
    },
    action: async () => ({
      ok: false,
      fieldErrors: {
        "locations.1.proxyPass": "두 번째 경로의 대상 주소를 확인하세요.",
      },
    }),
  },
};

const NODE_TARGET = {
  kind: "node",
  id: "node-a",
  name: "서울 운영 노드",
} as const;
export const NodeEdit: Story = {
  args: {
    target: NODE_TARGET,
    nodeName: NODE_TARGET.name,
    cancelHref: "/nodes/node-a/reverse-proxy/srv-api",
    action: { id: "node.updateNodeServer", args: ["node-a"] },
  },
};
export const NodeNew: Story = {
  args: {
    ...NodeEdit.args,
    defaultValues: undefined,
    cancelHref: "/nodes/node-a/reverse-proxy",
    action: { id: "node.createNodeServer", args: ["node-a"] },
  },
};
const offlineRender = (args: ComponentProps<typeof ServerForm>) => (
  <section className={layout.page}>
    <PageHeader title={args.defaultValues ? "서버 수정" : "새 서버"} />
    <NodeErrorCard
      nodeId="node-a"
      retryHref={
        args.defaultValues
          ? "/nodes/node-a/reverse-proxy/srv-api/edit"
          : "/nodes/node-a/reverse-proxy/new"
      }
      listHref="/nodes/node-a/reverse-proxy"
      failure={{ kind: "unreachable", message: "노드에 연결할 수 없습니다." }}
    />
  </section>
);
export const NodeEditOffline: Story = {
  ...NodeEdit,
  parameters: { offline: true },
  render: offlineRender,
};
export const NodeNewOffline: Story = {
  ...NodeNew,
  parameters: { offline: true },
  render: offlineRender,
};
export const MobileRailParity: Story = {
  ...NodeEdit,
  args: {
    ...NodeEdit.args,
    action: async () => ({
      ok: false,
      error: "저장하지 못했습니다.",
      fieldErrors: { serverName: "도메인 형식이 아닙니다." },
    }),
  },
};

export const MobileRailGeneralError: Story = {
  ...NodeEdit,
  args: {
    ...NodeEdit.args,
    action: async () => ({ ok: false, error: "저장하지 못했습니다." }),
  },
};

// The gateway asked the node first and got no usable answer, so the save was never sent.
const unsent = (kind: "unreachable" | "node_error", message: string): Story => ({
  ...NodeEdit,
  args: {
    ...NodeEdit.args,
    action: async () => ({
      ok: false,
      error: message,
      nodeError: {
        failure: { kind, message },
        outcome: "not_sent",
        nodeId: "node-a",
        retryHref: "/nodes/node-a/reverse-proxy/srv-api/edit",
        listHref: "/nodes/node-a/reverse-proxy",
      },
    }),
  },
});
export const NodeUnsentUnreachable: Story = {
  ...unsent("unreachable", "노드에 연결할 수 없습니다. 주소와 인증서 신뢰 설정을 확인하세요."),
  name: "노드에 보내지 않은 저장 · 연결 실패(저장을 눌러 보기)",
};
export const NodeUnsentOtherServer: Story = {
  ...unsent("node_error", "노드의 버전 또는 식별 정보를 확인할 수 없습니다."),
  name: "노드에 보내지 않은 저장 · 다른 서버가 응답(저장을 눌러 보기)",
};

// The save was sent and no answer came back: the line above 「저장」 says the same as the notice at the top.
export const NodeSaveUnknown: Story = {
  ...NodeEdit,
  name: "저장 결과를 모를 때 · 노드(저장을 눌러 보기)",
  args: {
    ...NodeEdit.args,
    action: async () => ({
      ok: false,
      nodeError: {
        failure: { kind: "unreachable", message: "노드에 연결할 수 없습니다. 주소와 인증서 신뢰 설정을 확인하세요." },
        nodeId: "node-a",
        retryHref: "/nodes/node-a/reverse-proxy/srv-api/edit",
        listHref: "/nodes/node-a/reverse-proxy",
      },
    }),
  },
};
export const SaveTimedOut: Story = {
  name: "저장 결과를 모를 때 · 30초 안에 답이 없음(저장을 눌러 보기)",
  args: {
    action: async () => ({
      ok: false,
      error: "정해진 시간 안에 응답이 없어 요청을 중단했습니다. 잠시 후 다시 시도하세요. 이미 처리됐을 수 있으니 목록에서 결과를 먼저 확인하세요.",
      timedOut: true,
    }),
  },
};

// Shared local/node and pre-2.0 payload cases for the layout migration qualification.
export const LegacyNode: Story = {
  ...NodeEdit,
  args: { ...NodeEdit.args, legacyNode: true, nodeVersionFamily: "1.19" },
};

export const AccessValidation: Story = {
  args: {
    defaultValues: {
      ...FORM_VALUES,
      realIp: {
        preset: "custom",
        trustedRanges: ["203.0.113.0/24"],
        header: "X-Forwarded-For",
        recursive: false,
      },
    },
    action: async () => ({
      ok: false,
      fieldErrors: { realIp: "신뢰 대역을 확인하세요." },
    }),
  },
};
export const CacheValidation: Story = {
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: { cache: "캐시 설정을 확인하세요." },
    }),
  },
};
export const GzipValidation: Story = {
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: { gzip: "최소 응답 크기를 확인하세요." },
    }),
  },
};
export const DirectiveValidation: Story = {
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: { serverDirectives: "허용된 디렉티브인지 확인하세요." },
    }),
  },
};
export const TlsValidation: Story = {
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: { tlsOptions: "TLS 설정을 확인하세요." },
    }),
  },
};
export const PendingSave: Story = {
  args: {
    action: async () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ ok: false, error: "저장하지 못했습니다." }),
          1500,
        ),
      ),
  },
};
export const IpValidation: Story = {
  args: {
    defaultValues: {
      ...FORM_VALUES,
      ipAccess: { mode: "whitelist", entries: ["203.0.113.0/24"] },
    },
    action: async () => ({
      ok: false,
      fieldErrors: { ipAccess: "IP 규칙을 확인하세요." },
    }),
  },
};
/** An uploaded certificate whose validity has not started says so in the open list. */
export const CertificateNotYetValid: Story = {
  name: "인증서 선택 · 유효 기간 전",
  args: {
    certificates: [
      ...CERTIFICATES,
      ...toCertificateOptions([{
        id: "cert-early", domains: ["early.example.test"], staging: false, status: "issued", source: "manual",
        issuedAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), expiresAt: new Date(Date.now() + 368 * 86_400_000).toISOString(),
      }]),
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvasElement.querySelector<HTMLElement>("#server-certificate")!);
    await expect(canvas.getByRole("option", { name: /early\.example\.test.*유효 기간 전/ })).toBeVisible();
  },
};
export const TlsPortValidation: Story = {
  args: {
    action: async () => ({
      ok: false,
      fieldErrors: { tlsPort: "HTTPS 포트를 확인하세요." },
    }),
  },
};
export const RoutePathValidation: Story = {
  args: {
    ...RouteValidationErrors.args,
    action: async () => ({
      ok: false,
      fieldErrors: { "locations.1.path": "두 번째 경로를 확인하세요." },
    }),
  },
};
export const LocationsValidation: Story = {
  args: {
    ...Routes.args,
    action: async () => ({
      ok: false,
      fieldErrors: { locations: "경로 설정을 확인하세요." },
    }),
  },
};
