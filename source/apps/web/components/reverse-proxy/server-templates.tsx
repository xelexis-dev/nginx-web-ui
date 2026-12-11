import layout from "@/components/page-layout.module.css";
import Link from "next/link";
import { Icon, PageHeader, linkClassName } from "@repo/ui";
import { configPreview, type ConfigPreview } from "@/lib/config-preview";
import type { TemplateFact } from "@/app/(app)/reverse-proxy/server-templates";
import { TemplatePickList } from "./template-pick-list";

export function ServerTemplates({
  items,
  canWrite,
}: {
  items: {
    id: string;
    name: string;
    summary: string;
    facts: TemplateFact[];
    preview?: ConfigPreview;
  }[];
  canWrite: boolean;
}) {
  // A viewer cannot reach the 「새 서버」 choice, so the way back is the list.
  const back = canWrite
    ? { href: "/reverse-proxy/new/choose", label: "새 서버" }
    : { href: "/reverse-proxy", label: "리버스 프록시" };
  return (
    <section className={layout.page}>
      <PageHeader
        eyebrow={
          <Link href={back.href} className={linkClassName({ variant: "back" })}>
            <Icon name="arrowLeft" size={14} />
            {back.label}
          </Link>
        }
        title="템플릿 선택"
      />
      <TemplatePickList
        canWrite={canWrite}
        items={items.map((t) => ({ ...t, preview: configPreview(t.preview) }))}
      />
    </section>
  );
}
