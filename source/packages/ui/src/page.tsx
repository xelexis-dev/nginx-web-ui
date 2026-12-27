import type { ReactNode } from "react";
import { InfoTip } from "./info-tip";
import styles from "./page.module.css";

/** Server-safe page structure: the page header, a titled surface and an empty state (DESIGN.md). */

export interface PageHeaderProps {
  /** Above the title: a back link or a crumb (pass your own <Link>). */
  eyebrow?: ReactNode;
  title: ReactNode;
  status?: ReactNode;
  description?: ReactNode;
  descriptionVariant?: "text" | "meta";
  info?: ReactNode;
  /** Buttons or button-styled links; they wrap under the title on narrow screens. */
  actions?: ReactNode;
}

export function PageHeader({
  eyebrow,
  title,
  status,
  description,
  descriptionVariant = "text",
  info,
  actions,
}: PageHeaderProps) {
  return (
    <header className={styles.pageHeader} data-page-header="">
      <div className={styles.heading}>
        {eyebrow ? <div className={styles.eyebrow}>{eyebrow}</div> : null}
        <div className={styles.titleRow} data-info-only={info && !status ? "" : undefined}>
          {/* Takes the focus of a control that went away with its own action (DESIGN.md §4). */}
          <h1 className={styles.title} tabIndex={-1}>{title}</h1>
          {status}
          {info ? <InfoTip label="페이지 설명">{info}</InfoTip> : null}
        </div>
        {description ? (
          <div className={styles.description} data-layout={descriptionVariant}>
            {description}
          </div>
        ) : null}
      </div>
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </header>
  );
}

export interface SurfaceProps {
  /** Layout-only placement in a parent grid; visual styling remains shared. */
  className?: string;
  id?: string;
  "aria-labelledby"?: string;
  title?: ReactNode;
  tag?: ReactNode;
  description?: ReactNode;
  info?: ReactNode;
  actions?: ReactNode;
  /** Overview-only boxed section; the default remains a hairline section. */
  variant?: "plain" | "boxed";
  /** Marks the first body Surface when a wrapper separates it from PageHeader. */
  firstInPage?: boolean;
  footer?: ReactNode;
  /** Search, filters and counts above the surface body. */
  toolbar?: ReactNode;
  /** No body padding and a rule under the header: for a table or list that runs to the edges. */
  flush?: boolean;
  as?: "section" | "div";
  headingLevel?: 2 | 3;
  children: ReactNode;
}

export function Surface({
  className,
  id,
  "aria-labelledby": labelledBy,
  title,
  tag,
  description,
  info,
  actions,
  toolbar,
  variant = "plain",
  firstInPage = false,
  footer,
  flush = false,
  as: Tag = "section",
  headingLevel = 2,
  children,
}: SurfaceProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const hasHeader = title || description || actions;
  return (
    <Tag
      id={id}
      aria-labelledby={labelledBy}
      className={[styles.surface, className].filter(Boolean).join(" ")}
      data-flush={flush ? "" : undefined}
      data-variant={variant === "boxed" ? "boxed" : undefined}
      data-first-in-page={firstInPage ? "" : undefined}
    >
      {hasHeader ? (
        <div className={styles.surfaceHeader}>
          <div className={styles.surfaceHeading}>
            {title ? (
              <div className={styles.titleRow}>
                <Heading className={styles.surfaceTitle}>{title}</Heading>
                {tag}
                {info ? (
                  <InfoTip
                    label={typeof title === "string" ? `${title} 설명` : "설명"}
                  >
                    {info}
                  </InfoTip>
                ) : null}
              </div>
            ) : null}
            {description ? (
              <p className={styles.surfaceDescription}>{description}</p>
            ) : null}
          </div>
          {actions ? (
            <div className={styles.surfaceActions}>{actions}</div>
          ) : null}
        </div>
      ) : null}
      {toolbar ? <div className={styles.toolbar}>{toolbar}</div> : null}
      <div className={styles.surfaceBody}>{children}</div>
      {footer ? <div className={styles.surfaceFooter}>{footer}</div> : null}
    </Tag>
  );
}

export interface EmptyStateProps {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  align?: "start" | "center";
  /** An already padded panel or review view. */
  compact?: boolean;
}

export function EmptyState({
  title,
  description,
  action,
  align = "center",
  compact = false,
}: EmptyStateProps) {
  return (
    <div className={styles.empty} data-align={align} data-compact={compact ? "" : undefined}>
      {title != null ? <p className={styles.emptyTitle}>{title}</p> : null}
      {description ? <p className={styles.emptyText}>{description}</p> : null}
      {action ? <div className={styles.emptyAction}>{action}</div> : null}
    </div>
  );
}
