"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./select.module.css";
import { Icon } from "./icon";
import { placeFloating, viewportSize } from "./floating";
import { focusInPlace } from "./form-bar-footer";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  options: SelectOption[];
  /** Controlled value. Omit for uncontrolled use (defaultValue + name). */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** When set, a hidden input carries the value for native form submission. */
  name?: string;
  placeholder?: string;
  /** Force the search box on/off. Default: auto — shown when options > 5. */
  searchable?: boolean;
  disabled?: boolean;
  size?: "sm" | "md";
  id?: string;
  "aria-label"?: string;
  /** Passed to the trigger, so a Field can connect its hint and error (and mark it invalid). */
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-required"?: boolean | "true" | "false";
}

function canUseTrigger(trigger: HTMLButtonElement | null): trigger is HTMLButtonElement {
  return Boolean(trigger?.isConnected && !trigger.matches(":disabled") && !trigger.closest("[inert]"));
}

function optionId(listId: string, value: string) {
  return `${listId}-${encodeURIComponent(JSON.stringify(value))}`;
}

function revealOption(list: HTMLUListElement, id: string) {
  const option = document.getElementById(id);
  if (!option) return;
  const { top, bottom } = option.getBoundingClientRect();
  const listTop = list.getBoundingClientRect().top + list.clientTop;
  const listBottom = listTop + list.clientHeight;
  if (top < listTop) list.scrollTop += top - listTop;
  else if (bottom > listBottom) list.scrollTop += bottom - listBottom;
}

/**
 * Shared custom dropdown — the app's ONLY select control. A styled trigger +
 * popover list (tokens, Light/Dark) with optional type-ahead search and
 * keyboard support (↑/↓/Enter/Esc). Works controlled (value + onChange) or
 * uncontrolled (defaultValue + name → a hidden input for form submission).
 * Always use this instead of a native <select>. The list is a floating box: at least as wide as the field, on the
 * side with room, and never cut by a scroll box around the field.
 */
export function Select({
  options,
  value,
  defaultValue,
  onChange,
  name,
  placeholder = "선택하세요",
  searchable,
  disabled,
  size = "md",
  id,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-required": ariaRequired,
}: SelectProps) {
  const isControlled = value !== undefined;
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? "");
  const current = isControlled ? value : uncontrolled;

  const [openSearch, setOpenSearch] = useState<boolean | null>(null);
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const [label, setLabel] = useState("");

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  /** Placement for the open list, with its unfiltered content width. */
  const sideRef = useRef<{ at: string; side: "above" | "below"; contentWidth: number; gutter: number } | null>(null);
  const listId = useId();

  const showSearch = searchable ?? options.length > 5;
  const open = openSearch === showSearch && !disabled;
  const listLabel = ariaLabel ?? (label || placeholder);

  const filtered = useMemo(() => {
    if (!showSearch || !query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query, showSearch]);

  const selectedLabel = options.find((o) => o.value === current)?.label;
  const activeIndex = Math.max(0, filtered.findIndex((o) => o.value === activeValue));
  const activeOption = filtered[activeIndex];
  const activeId = activeOption ? optionId(listId, activeOption.value) : undefined;

  const closeList = useCallback((refocus = false) => {
    setOpenSearch(null);
    setQuery("");
    const trigger = triggerRef.current;
    if (refocus && canUseTrigger(trigger)) trigger.focus();
  }, []);

  /** The list goes with its focus, so the field takes it, but the page stays where the reader moved it. */
  const closeOutOfView = useCallback(() => {
    const trigger = triggerRef.current;
    if (canUseTrigger(trigger) && rootRef.current?.contains(document.activeElement)) focusInPlace(trigger);
    closeList();
  }, [closeList]);

  useLayoutEffect(() => {
    if (!open) {
      sideRef.current = null;
      return;
    }
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;
    let frame = 0;
    let placed = "";

    function place() {
      if (!trigger || !popover) return;
      const anchor = trigger.getBoundingClientRect();
      const viewport = viewportSize();
      const now = [anchor.left, anchor.top, anchor.width, anchor.height, viewport.width, viewport.height].join();
      if (now === placed) return;
      placed = now;
      if (!anchor.width || !anchor.height || anchor.bottom <= 0 || anchor.top >= viewport.height
        || anchor.right <= 0 || anchor.left >= viewport.width) {
        closeOutOfView();
        return;
      }

      const gap = 4;
      const inset = 16; // Same viewport edge as placeFloating.
      const above = anchor.top - gap - inset;
      const below = viewport.height - anchor.bottom - gap - inset;
      const room = Math.max(above, below);
      if (room <= 0) {
        closeOutOfView();
        return;
      }

      // While the cap below is off, the taller list may allow less scrolling and lose its position.
      const scrolled = listRef.current?.scrollTop ?? 0;
      popover.style.left = `${anchor.left}px`;
      const maxWidth = Math.max(anchor.width, viewport.width - 2 * inset);
      const previous = sideRef.current;
      const keptWidth = showSearch && query.trim() ? previous?.contentWidth : undefined;
      popover.style.width = "";
      popover.style.maxWidth = `${maxWidth}px`;
      const contentWidth = keptWidth ?? popover.getBoundingClientRect().width;
      popover.style.minWidth = `${anchor.width}px`;
      popover.style.width = `${contentWidth}px`;
      // Measure at the inherited token cap before applying any previous placement constraint.
      popover.style.maxHeight = "";
      // Choose the side again only when the field or the window moves.
      const kept = previous?.at === now ? previous.side : null;
      const height = Math.min(
        popover.getBoundingClientRect().height,
        kept === "above" ? above : kept === "below" ? below : room,
      );
      const { top } = placeFloating(anchor, { width: anchor.width, height }, viewport, {
        side: kept ?? "below", align: "start", gap,
      });
      const side = kept ?? (top > anchor.top ? "below" : "above");
      popover.style.top = `${top}px`;
      popover.style.maxHeight = `min(var(--size-pop-max-h), ${side === "below" ? below : above}px)`;

      // A classic scrollbar uses part of the option's width once the list's height is capped.
      const list = listRef.current;
      const scrollbar = list ? list.offsetWidth - list.clientWidth : 0;
      const gutter = Math.max(scrollbar, keptWidth === undefined ? 0 : previous?.gutter ?? 0);
      sideRef.current = { at: now, side, contentWidth, gutter };
      const width = Math.max(anchor.width, Math.min(maxWidth, contentWidth + gutter));
      const left = width > anchor.width + 0.5
        ? Math.max(inset, Math.min(anchor.left, viewport.width - inset - width))
        : anchor.left;
      popover.style.minWidth = "";
      popover.style.maxWidth = "";
      popover.style.width = `${width}px`;
      popover.style.left = `${left}px`;

      // A fixed box does not always start at the viewport: an ancestor with a transform or layout containment
      // (container-type in some browsers) moves it, and zoom rounds it. Take off what is measured.
      const box = popover.getBoundingClientRect();
      popover.style.left = `${left + (left - box.left)}px`;
      popover.style.width = `${width + (width - box.width)}px`;
      popover.style.top = `${top + (top - box.top)}px`;
      if (list) list.scrollTop = scrolled;
    }

    // Every frame while open, not only on scroll and resize: a notice above the field or a scroll bar that
    // appears moves the field without either event.
    function follow() {
      place();
      frame = requestAnimationFrame(follow);
    }

    follow();
    // The trigger's viewport rectangle alone does not report clipping by a scroll box around it.
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry && (!entry.isIntersecting || entry.intersectionRect.width === 0 || entry.intersectionRect.height === 0)) {
        closeOutOfView();
      }
    });
    visibility.observe(trigger);
    return () => {
      cancelAnimationFrame(frame);
      visibility.disconnect();
    };
  }, [closeOutOfView, filtered, open, query, showSearch]);

  useEffect(() => {
    if (!open) {
      // Options that cross the limit of 5 close the list without its focus. No screen changes them while a list is open.
      if (openSearch !== null) closeList();
      return;
    }

    const trigger = triggerRef.current;
    const list = listRef.current;
    if (!canUseTrigger(trigger) || !list) {
      closeList();
      return;
    }
    const focusOwner = showSearch ? searchRef.current : list;
    focusOwner?.focus({ preventScroll: true });
    const initial = focusOwner?.getAttribute("aria-activedescendant");
    if (initial) revealOption(list, initial);

    function onOutsidePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) closeList();
    }
    const observer = new MutationObserver(() => {
      if (!canUseTrigger(trigger)) closeList();
    });
    for (let element: HTMLElement | null = trigger; element; element = element.parentElement) {
      observer.observe(element, { attributeFilter: ["disabled", "inert"] });
    }
    document.addEventListener("pointerdown", onOutsidePointerDown);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", onOutsidePointerDown);
    };
  }, [closeList, open, openSearch, showSearch]);

  // If the active value disappears, keep the new fallback even if the old option returns.
  useEffect(() => {
    if (open) setActiveValue(activeOption?.value ?? null);
  }, [activeOption, open]);

  function openList() {
    const trigger = triggerRef.current;
    if (!canUseTrigger(trigger)) return;
    setLabel(Array.from(trigger.labels ?? [], (label) => label.textContent?.trim()).filter(Boolean).join(" "));
    setActiveValue(options.find((o) => o.value === current)?.value ?? options[0]?.value ?? null);
    setOpenSearch(showSearch);
  }

  function commit(v: string) {
    if (!canUseTrigger(triggerRef.current)) {
      closeList();
      return;
    }
    if (!isControlled) setUncontrolled(v);
    onChange?.(v);
    closeList(true);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || !canUseTrigger(triggerRef.current)) return;
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
        e.preventDefault();
        // The focused field may be scrolled away; a list opens only at a visible field.
        triggerRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
        openList();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeList(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, Math.min(activeIndex + (e.key === "ArrowDown" ? 1 : -1), filtered.length - 1));
      const option = filtered[next];
      if (option && listRef.current) {
        setActiveValue(option.value);
        revealOption(listRef.current, optionId(listId, option.value));
      }
    } else if (e.key === "Enter" || (e.key === " " && !showSearch)) {
      e.preventDefault();
      if (activeOption) commit(activeOption.value);
    }
  }

  return (
    <div
      className={styles.wrap}
      data-size={size}
      data-floating-open={open ? "" : undefined}
      ref={rootRef}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!open || event.currentTarget.contains(event.relatedTarget)) return;
        // A window that goes to the back keeps its active element: the focus did not leave, so the field takes it.
        if (document.activeElement === event.target) closeOutOfView();
        else closeList();
      }}
    >
      {name ? <input type="hidden" name={name} value={current} /> : null}
      <button
        type="button"
        id={id}
        className={styles.trigger}
        role="combobox"
        tabIndex={open ? -1 : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={ariaRequired}
        disabled={disabled}
        ref={triggerRef}
        onMouseDown={(event) => {
          if (open) event.preventDefault();
        }}
        onClick={() => (open ? closeList(true) : openList())}
      >
        <span className={selectedLabel ? styles.value : styles.placeholder}>
          {selectedLabel ?? placeholder}
        </span>
        <span className={styles.chevron} aria-hidden>
          <Icon name="chevronDown" size={16} />
        </span>
      </button>

      {open ? (
        <div
          className={styles.popover}
          ref={popoverRef}
          onMouseDown={(event) => {
            if (event.target !== searchRef.current) event.preventDefault();
          }}
        >
          {showSearch ? (
            <input
              ref={searchRef}
              className={styles.search}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeId}
              aria-label={`${listLabel} 검색`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveValue(null);
              }}
              placeholder="검색…"
            />
          ) : null}
          <ul
            className={styles.list}
            ref={listRef}
            role="listbox"
            id={listId}
            tabIndex={-1}
            aria-label={listLabel}
            aria-activedescendant={showSearch ? undefined : activeId}
          >
            {filtered.map((o, i) => (
              <li
                key={o.value}
                id={optionId(listId, o.value)}
                role="option"
                aria-selected={o.value === current}
                className={i === activeIndex ? `${styles.option} ${styles.optionActive}` : styles.option}
                onPointerMove={(event) => {
                  if (event.pointerType === "mouse") setActiveValue(o.value);
                }}
                onClick={() => commit(o.value)}
              >
                <span className={styles.optionLabel}>{o.label}</span>
                {o.value === current ? (
                  <span className={styles.check} aria-hidden>
                    <Icon name="check" size={16} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <div role="status" className={filtered.length ? undefined : styles.empty}>
            {filtered.length ? "" : "결과 없음"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
