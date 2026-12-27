import { Children, isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ContextBar } from "@repo/ui";
vi.mock("@/lib/api-client", () => ({ readSession: vi.fn(), ApiRequestError: class extends Error {} }));
vi.mock("@/lib/api-page", () => ({ readLayoutView: vi.fn() }));
vi.mock("@/lib/operations-shell-data", () => ({ readOperationsShellData: vi.fn() }));
import { readSession } from "@/lib/api-client";
import { readLayoutView } from "@/lib/api-page";
import { readOperationsShellData } from "@/lib/operations-shell-data";
import { GatewayShell } from "@/components/operations/gateway-shell";
import { OperationsSectionNav, OperationsShell } from "@/components/operations/operations-shell";
import NodeLayout from "./layout";
import NodeNotFound from "./not-found";
beforeEach(() => vi.clearAllMocks());

it.each([["2.1.1", "v2.1.1"], [null, "v2.1.0"], [undefined, "v2.1.0"]] as const)("uses live version %s with the stored version as fallback", async (liveVersion, expected) => {
  const storedVersion = "2.1.0";
  vi.mocked(readSession).mockResolvedValue({ user: { role: "admin", email: "admin@example.test" } } as Awaited<ReturnType<typeof readSession>>);
  vi.mocked(readLayoutView).mockImplementation(async () => ({ node: { name: "Node", lastStatus: "ok", lastVersion: storedVersion } }) as never);
  vi.mocked(readOperationsShellData).mockImplementation(async () => {
    return { available: true, nodeVersion: liveVersion } as Awaited<ReturnType<typeof readOperationsShellData>>;
  });
  const tree = await NodeLayout({ children: null, params: Promise.resolve({ id: "node" }) });
  let version: unknown;
  function visit(children: ReactNode) {
    Children.forEach(children, child => {
      if (!isValidElement<{ children?: ReactNode; contentHeader?: ReactNode; facts?: ReactNode }>(child)) return;
      // C-04: the version is a ContextBar fact, not part of the status badge.
      if (child.type === ContextBar) version = child.props.facts;
      visit(child.props.children); visit(child.props.contentHeader);
    });
  }
  visit(tree);
  expect(version).toBe(expected);
  expect(readOperationsShellData).toHaveBeenCalledExactlyOnceWith("node");
  expect(readLayoutView).toHaveBeenCalledExactlyOnceWith("/nodes/node/layout");
});


it("starts the stored metadata read before a pending unavailable shell read settles", async () => {
  let settle!: (value: Awaited<ReturnType<typeof readOperationsShellData>>) => void;
  vi.mocked(readSession).mockResolvedValue({user: {role: "admin"}} as Awaited<ReturnType<typeof readSession>>);
  vi.mocked(readLayoutView).mockResolvedValue({node: {name: "Node", lastStatus: "unreachable", lastVersion: "2.1.0"}});
  vi.mocked(readOperationsShellData).mockImplementation(() => new Promise(resolve => {settle = resolve;}));
  const pending = NodeLayout({children: null, params: Promise.resolve({id: "stopped"})});
  await vi.waitFor(() => expect(readOperationsShellData).toHaveBeenCalledExactlyOnceWith("stopped"));
  expect(readLayoutView).toHaveBeenCalledExactlyOnceWith("/nodes/stopped/layout");
  settle({available: false});
  await pending;
});

it("calls an unreadable node 「응답 없음」, as the node list does (C-13)", async () => {
  vi.mocked(readSession).mockResolvedValue({user: {role: "admin"}} as Awaited<ReturnType<typeof readSession>>);
  vi.mocked(readLayoutView).mockResolvedValue({node: {name: "Node", lastStatus: "unreachable", lastVersion: "2.1.0"}});
  vi.mocked(readOperationsShellData).mockResolvedValue({available: false} as Awaited<ReturnType<typeof readOperationsShellData>>);
  const tree = await NodeLayout({children: null, params: Promise.resolve({id: "stopped"})});
  let bar: { status?: ReactNode; facts?: ReactNode } | undefined;
  function visit(children: ReactNode) {
    Children.forEach(children, child => {
      if (!isValidElement<{ children?: ReactNode; contentHeader?: ReactNode }>(child)) return;
      if (child.type === ContextBar) bar = child.props as typeof bar;
      visit(child.props.children); visit(child.props.contentHeader);
    });
  }
  visit(tree);
  expect(renderToStaticMarkup(<>{bar?.status}</>)).toMatch(/data-tone="error"[^>]*>.*응답 없음<\/span>$/);
  expect(bar?.facts).toBeUndefined();
});

it.each([
  ["unauthorized", "error", "연결 끊김"], ["version_mismatch", "warning", "버전 불일치"], ["error", "error", "오류"],
] as const)("names a node that answered and refused (%s) as the node list does, from this read and not from the last probe", async (refused, tone, word) => {
  vi.mocked(readSession).mockResolvedValue({user: {role: "admin"}} as Awaited<ReturnType<typeof readSession>>);
  vi.mocked(readLayoutView).mockResolvedValue({node: {name: "Node", lastStatus: "ok", lastVersion: "2.1.0"}});
  vi.mocked(readOperationsShellData).mockResolvedValue({available: false, refused});
  const tree = await NodeLayout({children: null, params: Promise.resolve({id: "refusing"})});
  let bar: { status?: ReactNode; facts?: ReactNode; offline?: boolean } | undefined;
  function visit(children: ReactNode) {
    Children.forEach(children, child => {
      if (!isValidElement<{ children?: ReactNode; contentHeader?: ReactNode }>(child)) return;
      if (child.type === ContextBar) bar = child.props as typeof bar;
      visit(child.props.children); visit(child.props.contentHeader);
    });
  }
  visit(tree);
  const html = renderToStaticMarkup(<>{bar?.status}</>);
  expect(html).toContain(`data-tone="${tone}"`);
  expect(html).toContain(word);
  expect(html).not.toContain("응답 없음");
  // The bar keeps the look of a node that cannot be read.
  expect(bar?.offline).toBe(true);
  expect(bar?.facts).toBeUndefined();
});

it("keeps the gateway's menu and bar around the address of a node that is gone", async () => {
  const session = {user: {role: "viewer", email: "viewer@example.test"}} as Awaited<ReturnType<typeof readSession>>;
  vi.mocked(readSession).mockResolvedValue(session);
  vi.mocked(readLayoutView).mockResolvedValue(null);
  vi.mocked(readOperationsShellData).mockResolvedValue({available: false});
  const page = <NodeNotFound />;
  const tree = await NodeLayout({children: page, crumbs: <nav>노드의 경로</nav>, params: Promise.resolve({id: "gone"})});
  expect(tree.type).toBe(GatewayShell);
  // Without crumbs the shell writes «운영 / 노드» from its own menu.
  expect(tree.props).toEqual({session, children: page});
  // Nothing is asked of a node that does not exist.
  expect(readOperationsShellData).not.toHaveBeenCalled();
  const frame = await GatewayShell(tree.props);
  expect(readOperationsShellData).toHaveBeenCalledExactlyOnceWith();
  let shell: Record<string, unknown> | undefined;
  Children.forEach(frame.props.children, child => { if (isValidElement<Record<string, unknown>>(child) && child.type === OperationsShell) shell = child.props; });
  expect(shell).toMatchObject({role: "viewer", target: {kind: "local"}, crumbs: undefined});
});

it.each([["admin", true], ["editor", false], ["viewer", false]] as const)("shows the tab 「연결 설정」 to an admin only (%s)", async (role, shown) => {
  vi.mocked(readSession).mockResolvedValue({user: {role}} as Awaited<ReturnType<typeof readSession>>);
  vi.mocked(readLayoutView).mockResolvedValue({node: {name: "Node", lastStatus: "ok", lastVersion: "2.1.0"}});
  vi.mocked(readOperationsShellData).mockResolvedValue({available: false});
  const tree = await NodeLayout({children: null, params: Promise.resolve({id: "node"})});
  let items: readonly { label: string }[] = [];
  function visit(children: ReactNode) {
    Children.forEach(children, child => {
      if (!isValidElement<{ children?: ReactNode; contentHeader?: ReactNode; items?: { label: string }[] }>(child)) return;
      if (child.type === OperationsSectionNav) items = child.props.items!;
      visit(child.props.children); visit(child.props.contentHeader);
    });
  }
  visit(tree);
  expect(items.map((item) => item.label)).toContain("노드 요약");
  expect(items.some((item) => item.label === "연결 설정")).toBe(shown);
});
