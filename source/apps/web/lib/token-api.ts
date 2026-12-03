import { apiRead } from "./api-client";
import type { TokenApiRow } from "@repo/contracts";
export type { TokenApiRow, TokenApiList } from "@repo/contracts";
import type { TokenRowView } from "@/app/(app)/account/tokens/tokens";
/** Status and masking come from the API; the screens format the instants. */
export function tokenPresentation(row: TokenApiRow): TokenRowView {
  return { id: row.id, name: row.name, masked: row.masked, scopes: row.scopes, status: row.status,
    createdAt: row.createdAt, lastUsedAt: row.lastUsedAt, expiresAt: row.expiresAt, revokedAt: row.revokedAt, revoked: row.revokedAt !== null };
}

export async function readRevokedTokenName(
  scope: "account" | "admin",
  id: string | string[] | undefined,
): Promise<string | undefined> {
  if (typeof id !== "string" || !id || id === "." || id === "..") return undefined;
  try {
    const row = await apiRead<TokenApiRow>(`/api/ui/v1/${scope}/tokens/${encodeURIComponent(id)}`);
    if (row.id === id && row.status === "revoked" && typeof row.name === "string") return row.name;
  } catch {
    // An optional result notice must not interrupt the scoped list.
  }
}
