import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), shell: vi.fn() }));
vi.mock("@/lib/admin-api", () => ({ readPanelSession: mocks.session }));
vi.mock("@/lib/operations-shell-data", () => ({ readOperationsShellData: mocks.shell }));
import { GatewayShell } from "@/components/operations/gateway-shell";
import { OperationsShell } from "@/components/operations/operations-shell";
import { RefusedView } from "@/components/refused-view";
import AdminLayout from "./layout";

type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, type: unknown): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<Props>(node)) return undefined;
  return node.type === type ? node : find(node.props.children, type);
}
const page = <p>관리자 화면</p>, crumbs = <nav>관리자 패널 / 사용자</nav>;
const signedIn = (role: string) => mocks.session.mockResolvedValue({ user: { role, email: "e@example.test", requires2fa: false, totpEnabled: false, verificationRequired: false } });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.shell.mockResolvedValue({ available: false });
});

it.each(["editor", "viewer"])("draws the refusal in the gateway's shell for %s and never the page", async (role) => {
  signedIn(role);
  const tree = await AdminLayout({ children: page, crumbs });
  const gateway = find(tree, GatewayShell)!;
  expect(gateway.props.crumbs).toBe(crumbs);
  expect(find(tree, RefusedView)).toBeDefined();
  expect(find(tree, "p")).toBeUndefined();

  const shell = find(await GatewayShell(gateway.props as unknown as Parameters<typeof GatewayShell>[0]), OperationsShell)!;
  expect(shell.props).toMatchObject({ role, email: "e@example.test", target: { kind: "local" }, crumbs, data: { available: false } });
  expect(find(shell.props.children, RefusedView)).toBeDefined();
});

it("draws the page in the panel for an admin", async () => {
  signedIn("admin");
  const tree = await AdminLayout({ children: page, crumbs });
  expect(find(tree, GatewayShell)).toBeUndefined();
  expect(find(tree, RefusedView)).toBeUndefined();
  expect(find(tree, "p")).toBe(page);
  expect(find(tree, OperationsShell)!.props).toMatchObject({ role: "admin", notifications: false, crumbs });
  expect(mocks.shell).not.toHaveBeenCalled();
});
