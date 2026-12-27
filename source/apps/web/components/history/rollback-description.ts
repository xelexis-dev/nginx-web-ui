/**
 * Only a count of zero that was read with the page leaves the warning out. The
 * layout's count is not used: a layout stays while its pages change, so its zero can
 * be older than a change saved in another tab. An unknown count keeps the warning.
 */
export function rollbackDescription(pendingCount?: number | null): string {
  const description = "현재 설정을 이 스냅샷으로 덮어씁니다.";
  return pendingCount === 0 ? description : `${description} 마지막으로 적용에 성공한 뒤 저장한 변경은 사라집니다.`;
}
