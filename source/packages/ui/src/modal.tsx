"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./button";
import { Icon } from "./icon";
import styles from "./modal.module.css";

export const modalTargetClassName = styles.target;

/**
 * 공통 모달. 네이티브 `<dialog>` + `showModal()`을 쓰므로 포커스 트랩, Esc 닫기,
 * 배경 inert를 브라우저가 제공한다(직접 구현하지 않는다). 닫힘 경로를 하나로
 * 모으려고 닫기 버튼/배경 클릭도 `dialog.close()`를 호출하고, `close` 이벤트만
 * `onClose`로 올린다.
 */
export interface ModalProps {
  open: boolean;
  /** Mount outside a table cell or another ancestor that styles the dialog. */
  portal?: boolean;
  size?: "default" | "review";
  dismissible?: boolean;
  onClose: () => void;
  title: string;
  /** Optional semantic warning for risky or destructive actions; informational dialogs omit it. */
  icon?: "warning" | "danger";
  description?: ReactNode;
  /** Controls fixed beneath the review title and description. */
  headerEnd?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}

const subscribe = () => () => {};
const getDocumentBody = () => document.body;
const noPortal = () => null;

export function Modal({
  open,
  portal = false,
  size = "default",
  dismissible = true,
  onClose,
  title,
  icon,
  description,
  headerEnd,
  children,
  footer,
}: ModalProps) {
  const portalTarget = useSyncExternalStore(subscribe, portal ? getDocumentBody : noPortal, noPortal);
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    const measure = () => {
      setOverflowing(body.scrollHeight > body.clientHeight);
      const fixedHeight =
        (body.previousElementSibling?.getBoundingClientRect().height ?? 0) +
        (body.nextElementSibling?.getBoundingClientRect().height ?? 0);
      ref.current?.style.setProperty(
        "--dialog-fixed-height",
        `${fixedHeight}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (body.previousElementSibling)
      observer.observe(body.previousElementSibling);
    if (body.nextElementSibling) observer.observe(body.nextElementSibling);
    for (const child of body.children) observer.observe(child);
    return () => observer.disconnect();
  }, [open, children, portalTarget]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open, portalTarget]);

  const dialog = (
    <dialog
      ref={ref}
      className={styles.dialog}
      data-size={size}
      data-toast-reserve={size === "review" ? "" : undefined}
      onCancel={(event) => {
        if (event.target === event.currentTarget && !dismissible)
          event.preventDefault();
      }}
      aria-labelledby={titleId}
      aria-describedby={description ? titleId + "-description" : undefined}
      onClose={(event) => {
        // React propagates close events from nested dialogs. Only this dialog's
        // close changes its own open state (e.g. Apply → pending changes).
        if (event.target === event.currentTarget) onClose();
      }}
      // 패널 밖(스크림) 클릭은 target이 dialog 자신이 된다 — 내용 클릭과 구분된다.
      onClick={(e) => {
        if (!dismissible || e.target !== ref.current) return;
        const bounds = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < bounds.left ||
          e.clientX > bounds.right ||
          e.clientY < bounds.top ||
          e.clientY > bounds.bottom
        )
          ref.current?.close();
      }}
    >
      <div className={styles.header}>
        {icon ? (
          <span className={styles.icon} data-tone={icon}>
            <Icon name="alert" size={20} />
          </span>
        ) : null}
        <div className={styles.heading}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {description ? (
            <div id={titleId + "-description"} className={styles.description}>
              {description}
            </div>
          ) : null}
        </div>
        <IconButton
          label="닫기"
          disabled={!dismissible}
          variant="ghost"
          className={styles.close}
          onClick={() => ref.current?.close()}
        >
          <Icon name="close" />
        </IconButton>
        {headerEnd ? <div className={styles.headerEnd}>{headerEnd}</div> : null}
      </div>
      <div
        ref={bodyRef}
        className={styles.body}
        tabIndex={overflowing ? 0 : undefined}
      >
        {children}
      </div>
      {footer ? <div className={styles.footer}>{footer}</div> : null}
    </dialog>
  );
  return portal ? portalTarget && createPortal(dialog, portalTarget) : dialog;
}
