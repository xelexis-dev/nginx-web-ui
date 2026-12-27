"use client";

import { usePathname } from "next/navigation";
import { Banner } from "@repo/ui";
import { useResultNotice, type ResultNotice as Notice } from "@/lib/result-notice";

function sentence(notice: Notice): string {
  switch (notice.kind) {
    case "server-converted":
      return `저장했습니다 — 이 서버를 경로별 형식으로 전환했습니다. ${notice.unchanged ? "nginx 설정은 같습니다. " : ""}「설정 적용」으로 nginx에 반영하세요.`;
    case "user-approved":
      return `${notice.name} 사용자를 ${notice.role} 역할로 승인했습니다.`;
    case "user-rejected":
      return `${notice.name} 사용자를 거절했습니다. 「사용자」 목록에 「비활성」으로 남습니다.`;
    case "user-already-handled":
      return "다른 관리자가 이미 처리한 사용자입니다. 「사용자」 목록에서 상태를 확인하세요.";
  }
}

/** The result of the command that led to this page, directly under its PageHeader. */
export function ResultNotice() {
  const notice = useResultNotice(usePathname());
  if (!notice) return null;
  return <Banner tone={notice.kind === "user-already-handled" ? "info" : "success"} role="status" title={sentence(notice)} />;
}
