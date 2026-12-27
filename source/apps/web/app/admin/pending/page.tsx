import { userName } from "@/lib/user-name";
import { readPageApi } from "@/lib/api-page";
import type { PendingUserView } from "@/lib/admin-api";
import { ApiForm, ApiFormGroup, ApiFormIconButton } from "@/components/api-form";
import { Select } from "@repo/ui";
import styles from "../oauth/oauth.module.css";
import pendingStyles from "./pending.module.css";
import { PendingListView } from "./pending-list";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = { title: "승인 대기" };

export default async function PendingUsersPage() {
  const pending = await readPageApi<PendingUserView[]>(
    "/api/ui/v1/admin/pending",
  );

  return (
    <ApiFormGroup>
      <PendingListView
        pending={pending}
        approvalForm={(u) => (
          <ApiForm focusErrors
            action={{ id: "admin.pending.approve", args: [] }}
            id={`approve-${u.id}`}
            className={`${styles.actions} ${pendingStyles.approval}`}
          >
            <input type="hidden" name="id" value={u.id} />
            <Select
              size="sm"
              name="role"
              defaultValue="viewer"
              options={[
                { value: "viewer", label: "viewer" },
                { value: "editor", label: "editor" },
                { value: "admin", label: "admin" },
              ]}
              aria-label="승인할 역할"
            />
          </ApiForm>
        )}
        rejectionForm={(u) => (
          <ApiForm action={{ id: "admin.pending.reject", args: [] }} id={`reject-${u.id}`}>
            <input type="hidden" name="id" value={u.id} />
            <ApiFormIconButton
              size="sm"
              lockedBy={`approve-${u.id}`}
              variant="secondary"
              icon="close"
              label={`${userName(u)} 거절`}
              pendingLabel={`${userName(u)} 거절 중`}
              shownName="거절"
            />
          </ApiForm>
        )}
      />
    </ApiFormGroup>
  );
}
