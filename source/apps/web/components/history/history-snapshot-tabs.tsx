"use client";

import { useId, useRef, useState } from "react";
import { CodePane, EmptyState } from "@repo/ui";
import tabStyles from "@/components/apply-dialog.module.css";
import styles from "@/app/(app)/history/history.module.css";

const tabs = [
  { key: "servers", label: "Servers", empty: "이 스냅샷에는 Server가 없습니다." },
  { key: "upstreams", label: "Upstreams", empty: "이 스냅샷에는 Upstream이 없습니다." },
  { key: "streams", label: "Streams", empty: "이 스냅샷에는 Stream이 없습니다." },
] as const;

export function HistorySnapshotTabs(snapshots: Record<(typeof tabs)[number]["key"], readonly unknown[]>) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  return (
    <div className={styles.jsonSection}>
      <div
        className={tabStyles.tabs}
        role="tablist"
        aria-label="스냅샷 원문"
        onKeyDown={(event) => {
          let next: number;
          switch (event.key) {
            case "Home": next = 0; break;
            case "End": next = tabs.length - 1; break;
            case "ArrowLeft": next = (selected + tabs.length - 1) % tabs.length; break;
            case "ArrowRight": next = (selected + 1) % tabs.length; break;
            default: return;
          }
          event.preventDefault();
          setSelected(next);
          buttons.current[next]?.focus();
        }}
      >
        {tabs.map(({ key, label }, index) => (
          <button
            key={key}
            ref={(button) => { buttons.current[index] = button; }}
            type="button"
            role="tab"
            id={`${id}-${key}`}
            aria-controls={`${id}-${key}-panel`}
            aria-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            onClick={() => setSelected(index)}
          >
            {label} <span>{snapshots[key].length}</span>
          </button>
        ))}
      </div>
      {tabs.map(({ key, empty }, index) => (
        <div
          key={key}
          id={`${id}-${key}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${key}`}
          hidden={selected !== index}
          tabIndex={snapshots[key].length === 0 ? 0 : undefined}
        >
          {selected === index && (snapshots[key].length > 0 ? (
            <CodePane title={key} code={JSON.stringify(snapshots[key], null, 2)} copyLabel={false} bounded />
          ) : (
            <EmptyState description={empty} />
          ))}
        </div>
      ))}
    </div>
  );
}
