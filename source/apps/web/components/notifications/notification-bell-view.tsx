"use client";

import { useEffect, useRef, useState } from "react";
import { EmptyState, Icon, StatusDot, IconButton } from "@repo/ui";
import { Time } from "@/components/time/time";
import type { NotificationSeverity } from "@/lib/notification-presentation";
import styles from "./notification-bell.module.css";

export interface NotificationItem {
  id: string;
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string | null;
  link: string | null;
  createdAt: string;
}

/** The bell and its panel; data fetching belongs to NotificationBell. */
export function NotificationBellView({
  items,
  unread,
  onOpen,
  onNavigate,
}: {
  items: NotificationItem[];
  unread: number;
  onOpen: () => void;
  onNavigate: (href: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node))
        setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) onOpen();
  }

  return (
    <div
      className={styles.wrap}
      ref={rootRef}
      onBlur={(e) => {
        // A null relatedTarget (a press on the panel's own text, another window) is left to the press.
        const next = e.relatedTarget;
        if (next && !e.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <IconButton
        ref={triggerRef}
        variant="ghost"
        size="sm"
        type="button"
        className={styles.trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        label={unread > 0 ? `알림 ${unread}건` : "알림"}
        data-unread={unread > 0 ? "" : undefined}
        onClick={toggle}
      >
        <Icon name="bell" size={16} />
        {unread > 0 ? (
          <span aria-hidden="true">{unread > 99 ? "99+" : unread}</span>
        ) : null}
      </IconButton>
      {open ? (
        <div className={styles.menu} role="dialog" aria-label="알림">
          {items.length === 0 ? (
            <EmptyState description="알림이 없습니다." />
          ) : (
            <ul className={styles.list}>
              {items.map((n) => {
                const inner = (
                  <>
                    <StatusDot tone={n.severity} className={styles.dotPosition} />
                    <div className={styles.itemContent}>
                      <p className={styles.itemTitle}>{n.title}</p>
                      {n.body ? (
                        <p className={styles.itemBody}>{n.body}</p>
                      ) : null}
                      <p className={styles.itemAt}>
                        <Time value={n.createdAt} />
                      </p>
                    </div>
                  </>
                );
                return (
                  <li key={n.id}>
                    {n.link ? (
                      <a
                        href={n.link}
                        className={styles.item}
                        onClick={(e) => {
                          e.preventDefault();
                          setOpen(false);
                          onNavigate(n.link!);
                        }}
                      >
                        {inner}
                      </a>
                    ) : (
                      <div className={styles.item}>{inner}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
