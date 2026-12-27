import type { RestoreHold } from "./restore-hold-actions";

/** What every reader of the certificate gets. The id and the names stay with the admin's list. */
export type HoldView = Pick<RestoreHold, "kind" | "mode" | "step">;

export function holdKind(hold: HoldView) {
  if (hold.step === "cleanup") return "정리";
  if (hold.kind === "manual_dns") return hold.step === "awaiting-dns" ? "발급" : "수동 DNS 주문";
  if (hold.mode === "renew") return "갱신";
  if (hold.mode === "initial") return "발급";
  return "발급·갱신";
}

export function holdStep(hold: HoldView) {
  switch (hold.step) {
    case "awaiting-dns": return "DNS TXT 확인 대기(수동 DNS)";
    // Only a manual DNS first issue is held with this step: its TXT was submitted and the CA was checking it.
    case "issuing": return "TXT 확인·검증 중";
    case "queued": return "실행 대기";
    case "active": return hold.kind === "dns_auto" ? "Cloudflare TXT 전파 확인 중" : "처리 중";
    case "cleanup": return hold.kind === "dns_auto" ? "Cloudflare TXT 지우기 대기" : "정리 대기";
    case "verifying": return "TXT 확인·검증 중";
    // Also a renewal that was held while verifying, before that step had a name of its own.
    case "issued": return hold.kind === "manual_dns" ? "TXT 대기(작업은 끝남)" : "발급 완료";
    default: return "단계 확인 필요";
  }
}

/** The mark of a held certificate in a list, in the words of its detail page. */
export const heldLabels = { first: "보류 · 복원 후 확인", renew: "갱신 보류", cleanup: "정리 보류" } as const;
