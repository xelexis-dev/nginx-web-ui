import Link from "next/link";
import type { ReactNode } from "react";
import { Time } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import {
  Surface,
  Facts,
  StatusBadge,
  PageHeader,
  Icon,
  linkClassName,
} from "@repo/ui";
import { eventLabel } from "@repo/presentation/webhook";
import type { MailRecipientRow } from "./form-types";
import styles from "../notifications.module.css";

export function RecipientDetailView({
  recipient,
  events,
  detailActions,
}: {
  recipient: MailRecipientRow;
  events: string[];
  detailActions: ReactNode;
}) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>{recipient.label || recipient.address}</>}
        status={
          <StatusBadge
            tone={recipient.enabled ? "success" : "neutral"}
            size="sm"
          >
            {recipient.enabled ? "사용" : "사용 안 함"}
          </StatusBadge>
        }
        description={<>{recipient.label ? recipient.address : "메일 수신처"}</>}
        eyebrow={
          <Link
            href="/admin/notifications/mail"
            className={linkClassName({ variant: "back" })}
          >
            <Icon name="arrowLeft" size={14} />
            메일 수신처 목록
          </Link>
        }
        actions={detailActions}
      />

      <Surface title={<>설정</>} as="section">
        <Facts
          columns={2}
          items={[
            // The title is the label, or the address when there is none: drop the fact it repeats.
            recipient.label
              ? { term: <>수신 주소</>, value: <>{recipient.address}</> }
              : { term: <>표시 이름</>, value: <>—</> },
            {
              term: <>받을 사건</>,
              value: (
                <>
                  <span className={styles.chips}>
                    {events.length === 0
                      ? "없음"
                      : events.map((event) => (
                          <StatusBadge
                            tone={"neutral"}
                            size="sm"
                            dot={false}
                            key={event}
                          >
                            {eventLabel(event)}
                          </StatusBadge>
                        ))}
                  </span>
                </>
              ),
            },
            {
              term: <>마지막 알림</>,
              value: (
                <>
                  {recipient.lastAttemptAt ? (
                    <>
                      {recipient.lastError ? (
                        <StatusBadge tone={"error"} size="sm">
                          실패
                        </StatusBadge>
                      ) : (
                        <span>성공</span>
                      )}{" "}
                      · <Time value={recipient.lastAttemptAt} />
                      {recipient.lastError ? (
                        <div className={styles.mono}>{recipient.lastError}</div>
                      ) : null}
                    </>
                  ) : (
                    "—"
                  )}
                </>
              ),
            },
            {
              term: <>마지막 성공</>,
              value: (
                <>
                  {recipient.lastSuccessAt
                    ? <Time value={recipient.lastSuccessAt} />
                    : "—"}
                </>
              ),
            },
          ]}
        />
      </Surface>
    </section>
  );
}
