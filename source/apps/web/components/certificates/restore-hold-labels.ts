import type { RestoreHold } from "./restore-hold-actions";

export function holdKind(hold: RestoreHold) {
  if (hold.step === "cleanup") return "정리";
  if (hold.kind === "manual_dns") return hold.step === "awaiting-dns" ? "발급" : "수동 DNS 주문";
  if (hold.mode === "renew") return "갱신";
  if (hold.mode === "initial") return "발급";
  return "발급·갱신";
}

export function holdStep(hold: RestoreHold) {
  switch (hold.step) {
    case "awaiting-dns": return "DNS TXT 확인 대기(수동 DNS)";
    case "queued": return "실행 대기";
    case "active": return hold.kind === "dns_auto" ? "Cloudflare TXT 전파 확인 중" : "처리 중";
    case "cleanup": return hold.kind === "dns_auto" ? "Cloudflare TXT 지우기 대기" : "정리 대기";
    case "issued": return hold.kind === "manual_dns" ? "TXT 대기(작업은 끝남)" : "발급 완료";
    default: return "단계 확인 필요";
  }
}
