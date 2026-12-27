"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton, type IconButtonProps } from "./button";
import { placeFloating, viewportSize } from "./floating";
import styles from "./info-tip.module.css";

export function NamedIconButton({ shownName, ...props }: IconButtonProps & { shownName: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 16, top: 16 });
  const shown = open && !props.disabled;

  function close() {
    clearTimeout(timer.current);
    setOpen(false);
  }
  function hover(next: boolean) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), 400);
  }

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!shown) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [shown]);
  useLayoutEffect(() => {
    if (!shown) return;
    function place() {
      if (!root.current || !bubble.current) return;
      const { width, height } = bubble.current.getBoundingClientRect();
      setPosition(placeFloating(root.current.getBoundingClientRect(), { width, height }, viewportSize(), {
        side: "below",
        align: "start",
        gap: 8,
      }));
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [shown, shownName]);

  return (
    <span
      ref={root}
      className={styles.root}
      data-floating-open={shown ? "" : undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && !props.disabled) hover(true);
      }}
      onPointerLeave={() => hover(false)}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) {
          clearTimeout(timer.current);
          setOpen(true);
        }
      }}
      onBlur={close}
      onClick={close}
    >
      <IconButton {...props} />
      {shown ? (
        <span ref={bubble} aria-hidden="true" className={styles.bubble} style={{ position: "fixed", ...position }}>
          {shownName}
        </span>
      ) : null}
    </span>
  );
}
