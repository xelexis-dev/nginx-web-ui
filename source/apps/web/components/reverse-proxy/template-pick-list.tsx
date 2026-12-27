"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, CodePane, Facts, Icon, Modal, buttonClassName } from "@repo/ui";
import type { ConfigPreview } from "@/lib/config-preview";
import type { TemplateFact } from "@/app/(app)/reverse-proxy/server-templates";
import shared from "@/app/(app)/reverse-proxy/reverse-proxy.module.css";
import styles from "./template-pick-list.module.css";

export interface TemplatePick {
  id: string;
  name: string;
  summary: string;
  facts: TemplateFact[];
  preview: ConfigPreview;
}

const NARROW = "(max-width: 768px)";

function Lines({ lines }: { lines: string[] }) {
  return lines.length === 1 ? (
    <>{lines[0]}</>
  ) : (
    <span className={styles.lines}>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

function PreviewBody({ t }: { t: TemplatePick }) {
  const { config, error, unresolvedPaths } = t.preview;
  return (
    <>
      <Facts items={t.facts.map((f) => ({ term: f.term, value: <Lines lines={f.lines} />, mono: true }))} />
      {unresolvedPaths?.length ? (
        <div role="status" className={shared.previewHint}>
          이름 확인 없이 만든 미리보기입니다. 실제 적용에서는 이 경로의 결과가 다를 수 있습니다.
          <ul className={shared.opsTargets}>
            {unresolvedPaths.map((path, index) => (
              <li className={shared.opsTarget} key={index}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <CodePane title="생성될 nginx 설정" code={config ?? undefined} error={error ?? undefined} />
    </>
  );
}

/** Rows select a template: wide screens show it beside the list, narrow screens open it in a dialog. */
export function TemplatePickList({ items, canWrite }: { items: TemplatePick[]; canWrite: boolean }) {
  const [selectedId, setSelectedId] = useState(items[0]?.id);
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const changed = () => {
      setNarrow(query.matches);
      // Growing past 768 closes the dialog; the template stays selected in the pane.
      if (!query.matches) setOpen(false);
    };
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  const selected = items.find((t) => t.id === selectedId);
  const create = (t: TemplatePick) =>
    canWrite ? (
      <Link href={`/reverse-proxy/new?template=${t.id}`} className={buttonClassName({ variant: "primary" })}>
        이 템플릿으로 생성
      </Link>
    ) : null;
  return (
    <div className={styles.layout}>
      <ul className={styles.list} aria-label="템플릿">
        {items.map((t) => (
          <li key={t.id} className={styles.item}>
            <button
              type="button"
              className={styles.row}
              aria-current={!narrow && t.id === selectedId ? "true" : undefined}
              onClick={(event) => {
                setSelectedId(t.id);
                if (window.matchMedia(NARROW).matches) {
                  opener.current = event.currentTarget;
                  setOpen(true);
                }
              }}
            >
              <span className={styles.names}>
                <span className={styles.name}>{t.name}</span>
                <span className={styles.summary}>{t.summary}</span>
              </span>
              <span className={styles.meta}>
                <Lines lines={t.facts[0]?.lines ?? []} />
              </span>
              <span className={styles.chevron}>
                <Icon name="chevronRight" size={16} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {selected ? (
        <section className={styles.pane} aria-label="미리보기">
          <div className={styles.head}>
            <div className={styles.heading}>
              <h2 className={styles.title}>{selected.name}</h2>
              <p className={styles.line}>{selected.summary}</p>
            </div>
            {create(selected)}
          </div>
          <PreviewBody t={selected} />
        </section>
      ) : null}
      {selected ? (
        <Modal
          open={open}
          size="review"
          title={selected.name}
          description={selected.summary}
          onClose={() => {
            setOpen(false);
            opener.current?.focus();
          }}
          footer={
            open ? (
              <>
                <Button variant="secondary" onClick={() => setOpen(false)}>
                  닫기
                </Button>
                {create(selected)}
              </>
            ) : undefined
          }
        >
          {open ? <PreviewBody t={selected} /> : null}
        </Modal>
      ) : null}
    </div>
  );
}
