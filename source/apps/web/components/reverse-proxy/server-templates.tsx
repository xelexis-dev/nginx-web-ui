import type { ReactNode } from "react";
import layout from "@/components/page-layout.module.css";
import Link from "next/link";
import {
  Surface,
  Icon,
  StatusBadge,
  CodePane,
  PageHeader,
  buttonClassName,
} from "@repo/ui";
import { configPreview, type ConfigPreview } from "@/lib/config-preview";
import styles from "@/app/(app)/reverse-proxy/reverse-proxy.module.css";

export function ServerTemplates({
  items,
  canWrite,
  navigation,
}: {
  items: {
    id: string;
    name: string;
    tags: string[];
    preview?: ConfigPreview;
  }[];
  canWrite: boolean;
  navigation?: ReactNode;
}) {
  return (
    <section className={layout.page}>
      <PageHeader
        title="서버 템플릿"
        actions={
          canWrite ? (
            <Link
              href="/reverse-proxy/new"
              className={buttonClassName({ variant: "secondary" })}
            >
              빈 폼으로 생성
            </Link>
          ) : undefined
        }
      />

      {navigation}
      <div className={layout.cards}>
        {items.map((t) => {
          const { config, error, unresolvedPaths } = configPreview(t.preview);
          return (
            <Surface key={t.id} title={<>{t.name}</>} as="div">
              <div className={styles.templateTags}>
                {t.tags.map((tag) => (
                  <StatusBadge
                    key={tag}
                    tone="neutral"
                    variant="outline"
                    size="sm"
                    dot={false}
                  >
                    {tag}
                  </StatusBadge>
                ))}
              </div>
              <details className={styles.templatePreview}>
                <summary className={styles.templatePreviewSummary}>
                  생성될 nginx 설정 미리보기
                  <span className={styles.templateChevron}><Icon name="chevronDown" size={14} /></span>
                </summary>
                {unresolvedPaths?.length ? (
                  <div role="status" className={styles.previewHint}>
                    <ul className={styles.opsTargets}>
                      {unresolvedPaths.map((path, index) => (
                        <li className={styles.opsTarget} key={index}>
                          <code>{path}</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <CodePane
                  title={t.name}
                  code={config ?? undefined}
                  error={error ?? undefined}
                />
              </details>
              {canWrite ? (
                <Link
                  href={`/reverse-proxy/new?template=${t.id}`}
                  className={buttonClassName({ variant: "secondary" })}
                >
                  이 템플릿으로 생성
                </Link>
              ) : null}
            </Surface>
          );
        })}
      </div>
    </section>
  );
}
