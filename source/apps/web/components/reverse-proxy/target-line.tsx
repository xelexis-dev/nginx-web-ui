"use client";

import { useId, useState } from "react";
import { Button, Icon, Td } from "@repo/ui";
import { shownTargetIndex, type ServerRowVM, type ServerTargetVM } from "./server-vm";
import styles from "./target-line.module.css";

function TargetValue({ target }: { target: ServerTargetVM }) {
  return (
    <>
      {target.path !== null && (
        <span className={styles.path}>
          <span>{target.path}</span>
        </span>
      )}
      {!target.missingUpstream && (
        <span className={styles.target}>
          <span>{target.label}</span>
        </span>
      )}
    </>
  );
}

export function TargetLine({
  row,
  query = "",
  label,
}: {
  row: Pick<ServerRowVM, "targets" | "targetLabel">;
  query?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const shown = shownTargetIndex(row.targets, query);
  const target = row.targets[shown];
  const count = row.targets.length - 1;

  return (
    <Td mono label={label} title={count > 0 || target?.missingUpstream ? undefined : row.targetLabel} className={styles.cell}>
      <div className={styles.content}>
        <div className={styles.line}>
          {target && <TargetValue target={target} />}
          {count > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((previous) => !previous)}
            >
              +{count}<span className={styles.srOnly}> 경로 더 보기</span>
              <Icon name="chevronDown" size={14} />
            </Button>
          )}
        </div>
        {count > 0 && (
          <ul id={listId} className={styles.more} hidden={!open}>
            {open && row.targets.map((item, index) => (
              index !== shown && <li key={index}><TargetValue target={item} /></li>
            ))}
          </ul>
        )}
      </div>
    </Td>
  );
}
