"use client";

import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Banner, Button, Card, Field, FormBar, FormStack, PageHeader, TextInput, buttonClassName } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { BACKUPS, backupRequest, failure } from "../backup-api";

export function BackupCreate() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ error: string }>();
  const focusError = useFormErrorFocus(error, {
    target: (form) => form.parentElement?.querySelector<HTMLElement>(':scope > [role="alert"]'),
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    if (!pending) focusError(event);
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    const label = String(new FormData(event.currentTarget).get("label") ?? "");
    try {
      const { id } = await backupRequest<{ id: string }>("", { label });
      router.replace(`${BACKUPS}?request=${id}`);
    } catch (error) {
      setError({ error: failure(error).message });
      setPending(false);
    }
  }
  return <section className={layout.page}>
    <PageHeader title="지금 백업" />
    {error && <Banner tone="error" title={error.error} />}
    <form onSubmit={submit}>
      <FormStack>
        <Card title="백업 정보" id="backup-create">
          <Field label="이름" htmlFor="backup-label" optional><TextInput name="label" maxLength={80} /></Field>
        </Card>
        <FormBar>
          <Link className={buttonClassName({ variant: "secondary" })} href={BACKUPS}>취소</Link>
          <Button type="submit" pending={pending} pendingLabel="요청 중…">지금 백업</Button>
        </FormBar>
      </FormStack>
    </form>
  </section>;
}
