"use client";

import type { ReactNode } from "react";
import { Button } from "./button";
import { Modal, modalTargetClassName } from "./modal";

export interface ConfirmDialogProps {
  open: boolean;
  portal?: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  target?: ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  onConfirm: () => void;
  /** The caller owns the command, pending state and result. */
  pending?: boolean;
}

export function ConfirmDialog({
  open,
  portal,
  onClose,
  title,
  description,
  target,
  confirmLabel,
  pendingLabel = "처리 중...",
  onConfirm,
  pending = false,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      portal={portal}
      dismissible={!pending}
      onClose={onClose}
      title={title}
      icon="danger"
      description={description}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={(event) => event.currentTarget.closest("dialog")?.close()}
          >
            취소
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={onConfirm}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      {target ? (
        <div className={modalTargetClassName}>
          <span>대상</span>
          <strong>{target}</strong>
        </div>
      ) : null}
    </Modal>
  );
}
