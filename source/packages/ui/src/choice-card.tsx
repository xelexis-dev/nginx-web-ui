import { useId, type ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import styles from "./choice-card.module.css";

export interface ChoiceCardLinkProps {
  href: string;
  className: string;
  children: ReactNode;
  "aria-labelledby": string;
  "aria-describedby": string;
}
export interface ChoiceCardProps {
  href: string;
  icon: IconName;
  title: string;
  description: string;
  /** Router adapter; it must pass every prop on to its link. */
  renderLink?: (link: ChoiceCardLinkProps) => ReactNode;
}
/** Equal columns on wide screens, one column at 768 and below. */
export function ChoiceCards({ children }: { children: ReactNode }) {
  return <div className={styles.cards}>{children}</div>;
}
export function ChoiceCard({
  href,
  icon,
  title,
  description,
  renderLink = (props) => <a {...props} />,
}: ChoiceCardProps) {
  const id = useId();
  return renderLink({
    href,
    className: styles.card!,
    // The name is the title alone; the line is the description.
    "aria-labelledby": `${id}-t`,
    "aria-describedby": `${id}-d`,
    children: (
      <>
        <span className={styles.icon}>
          <Icon name={icon} size={20} />
        </span>
        <span className={styles.body}>
          <span id={`${id}-t`} className={styles.title}>
            {title}
          </span>
          <span id={`${id}-d`} className={styles.line}>
            {description}
          </span>
        </span>
        <span className={styles.go}>
          <Icon name="chevronRight" size={16} />
        </span>
      </>
    ),
  });
}
