import { FormStack } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { PageHeader } from "@repo/ui";
import { readPageApi } from "@/lib/api-page";
import type { SecurityView } from "@/lib/admin-api";
import { SecurityForm } from "./security-form";
import { ConnectedGateways } from "./connected-gateways";

// Admin-only 2FA enforcement policy. requireRole gates the route server-side
// (defense in depth alongside the sidebar hiding it and the action's own guard).
export const runtime = "nodejs";

export const metadata = { title: "보안" };

export default async function SecurityPage() {
  const { policy, gateways } = await readPageApi<SecurityView>(
    "/api/ui/v1/admin/security",
  );

  return (
    <section className={layout.page}>
      <PageHeader
        title="보안"
      />
      <FormStack>
        <SecurityForm
          requireAdmin={policy.require2faAdmin}
          requireUser={policy.require2faUser}
          requireOauth={policy.require2faOauth}
        />
      </FormStack>
      <ConnectedGateways rows={gateways} />
    </section>
  );
}
