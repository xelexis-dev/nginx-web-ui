"use client";

import { useId } from "react";
import { Banner, Field, Switch } from "@repo/ui";
import type { RuntimeDnsStatus } from "@repo/contracts";

function unavailableReason(status?: RuntimeDnsStatus): string {
  return status
    ? status.reason || "「실행 중에 이름 확인」 서비스가 준비되지 않았습니다."
    : "「실행 중에 이름 확인」의 상태를 확인할 수 없습니다.";
}

export function RuntimeDnsOption({ checked, onChange, status, error, id: controlId, label = "실행 중에 이름 확인" }: {
  checked: boolean;
  id?: string;
  onChange: (enabled: boolean) => void;
  status?: RuntimeDnsStatus;
  error?: string;
  label?: string;
}) {
  const fallbackId = useId();
  const id = controlId ?? fallbackId;
  const unavailable = status?.available !== true;
  return (
    <Field label={label} htmlFor={id} wide error={error} hint={unavailable ? unavailableReason(status) : undefined}>
      <Switch checked={checked} onCheckedChange={onChange} label={label} disabled={unavailable && !checked} />
    </Field>
  );
}

export function RuntimeDnsNotice({ status, active }: { status?: RuntimeDnsStatus; active: boolean }) {
  if (!active || status?.available === true) return null;
  return <Banner tone="warning" role="status" title={status ? "「실행 중에 이름 확인」을 사용할 수 없습니다" : "「실행 중에 이름 확인」의 상태를 확인할 수 없습니다"}>{unavailableReason(status)} DNS 서비스와 포트 설정을 확인하세요.</Banner>;
}
