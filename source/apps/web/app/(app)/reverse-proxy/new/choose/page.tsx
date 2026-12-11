import layout from "@/components/page-layout.module.css";
import {
  ChoiceCard,
  ChoiceCards,
  Icon,
  PageHeader,
  linkClassName,
} from "@repo/ui";
import Link from "next/link";
import { readPageView } from "@/lib/api-page";
import { SERVER_TEMPLATES } from "../../server-templates";

export const runtime = "nodejs";

/** Gateway 「새 서버」: start from a template or from the blank form. */
export default async function ChooseNewServerPage() {
  // Same view and permission check as the form it leads to.
  await readPageView("/reverse-proxy/new");
  return (
    <section className={layout.page}>
      <PageHeader
        eyebrow={
          <Link
            href="/reverse-proxy"
            className={linkClassName({ variant: "back" })}
          >
            <Icon name="arrowLeft" size={14} />
            리버스 프록시
          </Link>
        }
        title="새 서버"
      />
      <ChoiceCards>
        <ChoiceCard
          href="/reverse-proxy/templates"
          icon="logs"
          title="템플릿 선택"
          description={`Nexus, GitLab 등 ${SERVER_TEMPLATES.length}개`}
          renderLink={(link) => <Link {...link} />}
        />
        <ChoiceCard
          href="/reverse-proxy/new"
          icon="pencil"
          title="직접 입력"
          description="빈 폼에서 시작"
          renderLink={(link) => <Link {...link} />}
        />
      </ChoiceCards>
    </section>
  );
}
