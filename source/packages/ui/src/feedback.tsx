"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import { Button, IconButton } from "./button";
import { Icon, type IconName } from "./icon";
import type { Tone } from "./tone";
import { InfoTip } from "./info-tip";
import styles from "./feedback.module.css";

/** A message in the page (DESIGN.md "alert"): tinted by tone, with a tone icon and a full border. */
export interface BannerProps {
  style?: CSSProperties;
  id?: string;
  "data-wide"?: boolean | "";
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** Raw tool output (e.g. nginx -t): newlines kept, scrolls when long. */
  output?: string;
  /** Error defaults to "alert"; other tones to polite "status". */
  role?: "status" | "alert";
  onDismiss?: () => void;
  dismissLabel?: string;
  /** Decorative tone icon by default; false hides it. */
  icon?: IconName | false;
}

/** Raw output below a message: a tab stop only while it scrolls (DESIGN.md §4). */
function BannerOutput({ output }: { output: string }) {
  const ref = useRef<HTMLPreElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () =>
      setOverflowing(
        element.scrollWidth > element.clientWidth ||
          element.scrollHeight > element.clientHeight,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [output]);
  return (
    <pre ref={ref} className={styles.bannerOutput} tabIndex={overflowing ? 0 : undefined}>
      {output}
    </pre>
  );
}

export function Banner({
  style,
  id,
  "data-wide": wide,
  tone,
  title,
  children,
  action,
  output,
  role = tone === "error" ? "alert" : "status",
  onDismiss,
  dismissLabel = "알림 닫기",
  icon = tone === "success"
    ? "circleCheck"
    : tone === "error"
      ? "circleAlert"
      : tone === "info" || tone === "neutral"
        ? "info"
        : "alert",
}: BannerProps) {
  return (
    <div
      id={id}
      style={style}
      className={styles.banner}
      data-tone={tone}
      data-wide={wide === true || wide === "" ? "" : undefined}
      data-inline={!children && !output ? "" : undefined}
      role={role}
    >
      {icon !== false ? (
        <span className={styles.bannerIcon}>
          <Icon name={icon} size={16} />
        </span>
      ) : null}
      <div className={styles.bannerBody}>
        {tone === "info" && !children ? (
          <div className={styles.bannerText}>{title}</div>
        ) : (
          <p className={styles.bannerTitle}>{title}</p>
        )}
        {children ? <div className={styles.bannerText}>{children}</div> : null}
        {output ? <BannerOutput output={output} /> : null}
        {action ? <div className={styles.bannerAction}>{action}</div> : null}
      </div>
      {onDismiss ? (
        <IconButton
          label={dismissLabel}
          variant="ghost"
          className={styles.dismiss}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </IconButton>
      ) : null}
    </div>
  );
}

/** Generated configuration or other raw text, with an optional copy button (DESIGN.md "config"). */
export interface CodePaneProps {
  info?: ReactNode;
  title: ReactNode;
  /** A short label after the title, outside the heading (e.g. the time zone of the rows). */
  tag?: ReactNode;
  description?: ReactNode;
  code?: string;
  /** Custom code rows, e.g. a unified diff. */
  body?: ReactNode;
  /** Limits the text body to 24 lines (16 on narrow screens). */
  bounded?: boolean;
  /** Replaces the code, e.g. when the preview could not be rendered. */
  error?: ReactNode;
  /** Optional header controls alongside the copy button. */
  actions?: ReactNode;
  /** Copy button label; false for none. Default "복사". */
  copyLabel?: string | false;
  /** Beside other content at ≥1024px: stays in view while the page scrolls. */
  sticky?: boolean;
  variant?: "code" | "secret";
  headingLevel?: 2 | 3 | 4;
}

export function CodePane({
  info,
  title,
  tag,
  description,
  code,
  body,
  bounded = false,
  error,
  actions,
  copyLabel = "복사",
  sticky = false,
  variant = "code",
  headingLevel = 2,
}: CodePaneProps) {
  const titleId = useId();
  const codeRef = useRef<HTMLPreElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const element = codeRef.current;
    if (!element) return;
    const measure = () =>
      setOverflowing(
        element.scrollWidth > element.clientWidth ||
          element.scrollHeight > element.clientHeight,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [code, bounded, error, variant]);
  const Heading = `h${headingLevel}` as const;
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle" || (variant === "secret" && copied === "failed")) return;
    const t = window.setTimeout(() => setCopied("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [copied, variant]);
  const lines = code?.split("\n");
  const canCopy = copyLabel !== false && code !== undefined && !error;
  const answer = copied === "done" ? "복사됨" : copied === "failed" ? "복사할 수 없음" : "";
  const copyButton = canCopy ? (
    <Button
      variant={variant === "secret" && actions ? "ghost" : "secondary"}
      size="sm"
      onClick={() => {
        if (variant === "secret") setCopied("idle");
        const done = navigator.clipboard?.writeText(code!);
        if (!done) setCopied("failed");
        else
          done.then(
            () => setCopied("done"),
            () => setCopied("failed"),
          );
      }}
    >
      {copied === "done" ? <Icon name="check" /> : <Icon name="copy" />}
      {answer || copyLabel}
    </Button>
  ) : null;
  return (
    <section
      className={styles.pane}
      data-sticky={sticky ? "" : undefined}
      data-variant={variant}
    >
      <div className={styles.paneHeader}>
        <div className={styles.paneHeading}>
          <div className={styles.paneTitleRow}>
            <Heading className={styles.paneTitle} id={bounded ? titleId : undefined}>{title}</Heading>
            {tag}
            {info ? (
              <InfoTip
                label={typeof title === "string" ? `${title} 설명` : "설명"}
              >
                {info}
              </InfoTip>
            ) : null}
          </div>
          {description ? (
            <div className={styles.paneDescription}>{description}</div>
          ) : null}
        </div>
        {actions ? <div className={styles.paneActions}>
          {variant === "secret" ? <>{copyButton}{actions}</> : <>{actions}{copyButton}</>}
        </div> : copyButton}
        {/* Always mounted, empty at rest: a new name of the button alone is not announced everywhere.
            A secret that cannot be copied has its own alert below. */}
        {canCopy ? (
          <span className={styles.srOnly} role="status">
            {variant === "secret" && copied === "failed" ? "" : answer}
          </span>
        ) : null}
      </div>
      {error ? (
        <p className={styles.paneError} role="alert">
          {error}
        </p>
      ) : body ?? (
        <pre
          ref={codeRef}
          className={styles.code}
          data-bounded={bounded ? "" : undefined}
          role={bounded ? "region" : undefined}
          aria-labelledby={bounded ? titleId : undefined}
          tabIndex={overflowing ? 0 : undefined}
        >
          {lines?.map((line, index) => (
            <span className={styles.codeLine} key={index}>
              {variant !== "secret" ? (
                <span className={styles.lineNumber} aria-hidden="true">
                  {index + 1}
                </span>
              ) : null}
              <span>
                {line}
                {index < lines.length - 1 ? "\n" : null}
              </span>
            </span>
          ))}
        </pre>
      )}
      {variant === "secret" && copied === "failed" ? (
        <p className={styles.paneError} role="alert">
          복사할 수 없습니다 — 위 값을 직접 선택해 복사하세요.
        </p>
      ) : null}
    </section>
  );
}
