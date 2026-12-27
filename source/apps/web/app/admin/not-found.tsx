import { MissingItem } from "@/components/missing-item";

const title = "찾는 항목이 없습니다";
export const metadata = { title: { absolute: `${title} · nginx-web-ui` } };

/**
 * 관리자 패널 안에서 `notFound()` 가 던져졌을 때 — 메일 수신처·webhook 수신처처럼
 * id 로 여는 화면에서 그 항목이 없을 때다. 관리자 셸(전용 사이드바) 안에서 뜬다.
 */
export default function AdminNotFound() {
  return <MissingItem title={title} />;
}
