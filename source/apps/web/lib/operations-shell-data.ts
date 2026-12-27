import type { ActionRef, ConfigDiff, NodeStatus, Role, ServerListView } from "@repo/contracts";
import { readView } from "./api-client";
import type { NodeFailure } from "./node-result";
import { readLocalCertificateNames, readNodeCertificateNames } from "@/components/reverse-proxy/certificate-read";
import { diffNames, readConfigDiff } from "./config-diff";
import { can } from "./permissions";

export type OperationsShellData = {
  available: true;
  nodeVersion?: string | null;
  serverTotal: number;
  serverActive: number;
  pendingCount: number;
  pendingHasBaseline: boolean;
  pendingDiff: ConfigDiff;
  pendingNames?: Record<string, string>;
  canApply: boolean;
  applyAction: ActionRef;
} | {
  available: false;
  /** The node answered this read and refused it. Absent when it gave no answer or the reason has no word. */
  refused?: NodeStatus;
};

/** The words of the node list for a refusal, as `NodeResult::status` in nodes/client.rs stores them. */
const REFUSED: Partial<Record<NodeFailure["kind"], NodeStatus>> = {
  unauthorized: "unauthorized",
  version_mismatch: "version_mismatch",
  too_old: "version_mismatch",
  node_error: "error",
};

type RemoteList = { ok: false; nodeError?: { failure: NodeFailure } } | {
  ok: true;
  effectiveRole: Role;
  node?: { lastVersion?: string | null };
  data: {
    servers: { servers: { enabled: boolean }[] };
    upstreams?: { upstreams?: { id: string; name: string }[] };
    pending: { count: number; hasBaseline?: boolean; diff: ConfigDiff };
  };
};

/** Optional shell information. Never query /status (which runs nginx -t), and
 * never fall back to local data when a node is unavailable. router.refresh after
 * a mutation re-renders the layout and delivers a new snapshot to the shell. */
export async function readOperationsShellData(nodeId?: string): Promise<OperationsShellData> {
  try {
    const basePath = nodeId ? `/nodes/${nodeId}/reverse-proxy` : "/reverse-proxy";
    if (nodeId) {
      const view = await readView<RemoteList>(basePath);
      if (!view.ok) {
        const refused = view.nodeError && REFUSED[view.nodeError.failure.kind];
        return refused ? { available: false, refused } : { available: false };
      }
      const data = await snapshot(view.data.servers.servers, view.data.pending,
        can(view.effectiveRole, "nginx:reload"),
        { id: "node.applyNodeConfig", args: [nodeId, basePath] },
        view.data.upstreams?.upstreams, () => readNodeCertificateNames(nodeId));
      return data.available ? { ...data, nodeVersion: view.node?.lastVersion ?? null } : data;
    }
    const view = await readView<ServerListView>(basePath);
    return await snapshot(view.servers, view.pending, view.canApply,
      { id: "apply.applyConfig", args: [] }, view.upstreams, readLocalCertificateNames);
  } catch {
    // The authenticated layout's existing session guard owns redirects. Failure
    // of this secondary read must not hide the page or imply zero/healthy state.
    return { available: false };
  }
}

async function snapshot(
  servers: { enabled: boolean }[],
  pending: { count: number; hasBaseline?: boolean; diff: ConfigDiff },
  canApply: boolean,
  applyAction: ActionRef,
  upstreams: Parameters<typeof diffNames>[1],
  readCertificates: Parameters<typeof diffNames>[2],
): Promise<OperationsShellData> {
  if (!Array.isArray(servers) || servers.some(server => typeof server.enabled !== "boolean") ||
      !Number.isSafeInteger(pending.count) || pending.count < 0) return { available: false };
  const pendingDiff = readConfigDiff(pending.diff);
  return {
    available: true,
    serverTotal: servers.length,
    serverActive: servers.filter(server => server.enabled).length,
    pendingCount: pending.count,
    pendingHasBaseline: pending.hasBaseline === true,
    pendingDiff,
    pendingNames: await diffNames(pendingDiff, upstreams, readCertificates),
    canApply,
    applyAction,
  };
}
