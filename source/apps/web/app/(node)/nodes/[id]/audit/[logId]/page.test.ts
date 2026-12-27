import { expect, it, vi } from "vitest";
import NodeAuditDetailPage from "./page";
import { loadNodePage } from "@/lib/node-page";

vi.mock("@/lib/node-page", () => ({
  loadNodePage: vi.fn().mockResolvedValue({ ok: false, render: null }),
}));

it.each([
  // Next hands the segment over still encoded.
  ["entry%3A%ED%95%9C%2F1%25", "entry%3A%ED%95%9C%2F1%25"],
  // Not valid encoding: taken as the ID itself, without an error.
  ["entry%", "entry%25"],
])("supplies audit paths encoded once for the segment %s", async (logId, segment) => {
  await NodeAuditDetailPage({ params: Promise.resolve({ id: "node-1", logId }) });

  expect(loadNodePage).toHaveBeenLastCalledWith(expect.objectContaining({
    path: `/api/v1/audit/${segment}`,
    retryHref: `/nodes/node-1/audit/${segment}`,
  }));
});
