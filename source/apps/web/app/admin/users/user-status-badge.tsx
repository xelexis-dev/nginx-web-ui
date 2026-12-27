import { StatusBadge, type StatusBadgeProps } from "@repo/ui";

export function UserStatusBadge({
  user,
  size,
}: {
  user: { enabled: boolean; approved: boolean };
  size?: StatusBadgeProps["size"];
}) {
  if (!user.enabled) return <StatusBadge tone="neutral" size={size}>비활성</StatusBadge>;
  if (!user.approved) return <StatusBadge tone="warning" size={size}>승인 대기</StatusBadge>;
  return <StatusBadge tone="success" size={size}>활성</StatusBadge>;
}
