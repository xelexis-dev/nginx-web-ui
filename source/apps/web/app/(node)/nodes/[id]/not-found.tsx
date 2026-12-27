import { MissingItem } from "@/components/missing-item";

const title = "찾는 항목이 없습니다";
export const metadata = { title: { absolute: `${title} · nginx-web-ui` } };

/** A node that was removed or never existed. The layout draws the gateway's menu around it. */
export default function NodeNotFound() {
  return <MissingItem title={title} />;
}
