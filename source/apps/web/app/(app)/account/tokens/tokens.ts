import type { TokenScope } from "@repo/contracts";

/**
 * 토큰 화면의 **순수 부분** — 라벨·시각 표기·만료 입력 해석.
 *
 * 화면(`token-list.tsx`·`token-detail.tsx`·`token-form.tsx`)과 서버 액션
 * (`actions.ts`)이 **같은 것을 여기서** 가져간다. 갈라 두면 폼이 보여주는
 * 만료 선택지와 액션이 실제로 계산하는 날짜가 어긋나는데, 그 어긋남은 화면에
 * 보이지 않는다(사용자는 「90일」을 골랐고 DB 에는 다른 값이 들어간다).
 *
 * **서버 전용 모듈을 import 하지 않는다.** `token-form.tsx` 가 "use client" 라
 * 여기 있는 것은 클라이언트 번들에도 실린다 — `@/lib/guard` 나 `getDb` 를 끌어오면
 * 그 순간 빌드가 깨지거나(운이 좋으면) 서버 코드가 브라우저로 간다.
 */

/** scope 옆에 붙는 사람 말. 어휘 자체(`config:read`)는 그대로 보여준다 — 사용자가 API 에 쓸 값이다. */
export const SCOPE_LABELS: Record<TokenScope, string> = {
  "config:read": "설정 읽기",
  "config:write": "설정 변경",
  "nginx:reload": "저장된 전체 변경사항 적용",
  "user:manage": "사용자 관리",
  "node:pair": "노드 연결",
};

/** 목록·상세가 함께 쓰는 상태. 판정은 API 가 한다. */
export type TokenStatus = "active" | "expired" | "revoked";

export const STATUS_LABELS: Record<TokenStatus, string> = {
  active: "유효",
  expired: "만료됨",
  revoked: "해지됨",
};

/**
 * 화면이 받는 한 줄. 시각은 ISO-8601 문자열(없으면 `null`)이고, 화면이 `<Time>` 으로
 * 설치 시간대에 맞춰 그린다. 상태는 이미 판정돼 있다.
 *
 * `revoked` 를 따로 두는 것도 의도다. 「해지 버튼을 그릴까」를 `revokedAt` **문자열**로
 * 되묻게 하면 그 판정이 문구("해지되지 않음")에 걸리고, 문구를 고치는 날 버튼이
 * 사라지거나 되살아난다.
 */
export interface TokenRowView {
  id: string;
  name: string;
  masked: string;
  scopes: string[];
  status: TokenStatus;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

/** 만료 선택지. `never` 는 **막지 않는다** — 경고만 띄운다(스펙 §5). */
export const EXPIRY_PRESETS = [
  { value: "30d", label: "30일" },
  { value: "90d", label: "90일" },
  { value: "1y", label: "1년" },
  { value: "custom", label: "직접 입력" },
  { value: "never", label: "무기한" },
] as const;

export type ExpiryPreset = (typeof EXPIRY_PRESETS)[number]["value"];
