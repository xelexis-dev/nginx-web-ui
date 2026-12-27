"use client";

import { usePathname } from "next/navigation";
import { inAdminPanel, recordList } from "@/lib/record-list";
import { NotFoundView } from "./not-found-view";
import { useShellAdmin } from "./operations/shell-role";

/**
 * A missing item inside a shell. A not-found file gets no props, so the address says what was missing:
 * beside the way home stands the one list it belonged to. An unknown admin address gets here for every role,
 * and nothing of the panel would open for an editor or a viewer.
 */
export function MissingItem({ title }: { title: string }) {
  const pathname = usePathname();
  const panel = inAdminPanel(pathname);
  const admin = useShellAdmin();
  const list = panel && !admin ? undefined : recordList(pathname);
  return (
    <NotFoundView
      title={title}
      actions={[
        panel && admin
          ? { href: "/admin", label: "대시보드로 가기", primary: true }
          : { href: "/", label: "개요로 가기", primary: true },
        ...(list ? [list] : []),
      ]}
    />
  );
}
