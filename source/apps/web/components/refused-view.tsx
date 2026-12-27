"use client";

import { usePathname } from "next/navigation";
import { inAdminPanel, recordList } from "@/lib/record-list";
import { NodeErrorCard } from "./node-error";
import layout from "./page-layout.module.css";

/**
 * A page this role may not open, drawn in its place: the card the node pages use for the same case.
 * The way out is the list the page belongs to; a refused admin page has none that would open.
 */
export function RefusedView() {
  const pathname = usePathname();
  return (
    <section className={layout.page}>
      <NodeErrorCard
        failure={{ kind: "forbidden", message: "" }}
        nodeId=""
        retryHref={pathname}
        listHref={(inAdminPanel(pathname) ? undefined : recordList(pathname)?.href) ?? "/"}
      />
    </section>
  );
}
