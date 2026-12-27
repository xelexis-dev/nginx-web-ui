// Actual product error components, not copied markup. Root-layout/API fallback HTML is
// intentionally verified separately: it must work even when the app CSS/JS cannot load.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Banner } from "@repo/ui";
import { ErrorView } from "@/components/error-view";
import { NotFoundView } from "@/components/not-found-view";
import { NodeErrorCard } from "@/components/node-error";
import layout from "@/components/page-layout.module.css";
import { RefusedView } from "@/components/refused-view";
import { StoryPathContext } from "./adapters/next-navigation";
import { productFrame, productViewports } from "./frame";

function ErrorPreview({ kind }: { kind: "error" | "not-found" | "refused" | "stale" | "node" }) {
  const [retried, setRetried] = useState(false);
  if (kind === "refused") return <StoryPathContext.Provider value="/reverse-proxy/new"><RefusedView /></StoryPathContext.Provider>;
  return <section className={layout.page}>
    {retried ? <Banner tone="info" title="다시 시도 미리보기입니다. 서버 요청은 보내지 않았습니다." role="status" /> : null}
    {kind === "error" ? <ErrorView digest="preview-error-id" onRetry={() => setRetried(true)} homeHref="/" /> : null}
    {kind === "not-found" ? <NotFoundView title="찾는 항목이 없습니다" actions={[
      { href: "/", label: "개요로 가기", primary: true },
      { href: "/certificates", label: "인증서" },
    ]} /> : null}
    {kind === "stale" ? <ErrorView staleDeployment homeHref="/" /> : null}
    {kind === "node" ? <NodeErrorCard nodeId="preview-node" retryHref="/nodes/preview-node" listHref="/nodes" failure={{ kind: "unreachable", message: "노드에 연결할 수 없습니다." }} /> : null}
  </section>;
}
const meta = {
  id: "product-errors", title: "Product/오류 화면", component: ErrorPreview, tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [productFrame(() => ({ path: "/", label: "오류 화면", role: "editor" }))], args: { kind: "error" },
} satisfies Meta<typeof ErrorPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Error: Story = { name: "화면 조회 실패" };
export const NotFound: Story = { name: "찾을 수 없음", args: { kind: "not-found" } };
export const Refused: Story = { name: "권한 없음", args: { kind: "refused" } };
export const Stale: Story = { name: "이전 버전 탭", args: { kind: "stale" } };
export const Node: Story = { name: "노드 연결 실패", args: { kind: "node" } };
