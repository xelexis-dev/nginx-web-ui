"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Banner, Button, Card, Field, FormBar, FormStack, PageHeader, TextInput, buttonClassName } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { BACKUPS, backupRequest, failure } from "../backup-api";

export function BackupCreate() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    const label = String(new FormData(event.currentTarget).get("label") ?? "");
    try {
      const { id } = await backupRequest<{ id: string }>("", { label });
      router.replace(`${BACKUPS}?request=${id}`);
    } catch (error) {
      setError(failure(error).message);
      setPending(false);
    }
  }
  return <section className={layout.page}>
    <PageHeader title="지금 백업" description="설정과 데이터를 암호화해 이 서버에 저장합니다." />
    {error && <Banner tone="error" title={error} />}
    <form onSubmit={submit}>
      <FormStack>
        <Card title="백업 정보" id="backup-create">
          <Field label="이름" htmlFor="backup-label" optional><TextInput name="label" maxLength={80} /></Field>
        </Card>
        <FormBar>
          <Link className={buttonClassName({ variant: "secondary" })} href={BACKUPS}>취소</Link>
          <Button type="submit" disabled={pending} aria-busy={pending}>{pending ? "요청 중…" : "지금 백업"}</Button>
        </FormBar>
      </FormStack>
    </form>
  </section>;
}
