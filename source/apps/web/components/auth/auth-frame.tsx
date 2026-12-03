import type { ReactNode } from "react";
import { BrandLogo } from "@repo/ui";
import { APP_SEMVER } from "@/lib/version";
import styles from "./auth-screen.module.css";
import { ThemeToggle } from "@/components/theme-sync";

/** Shared product frame; the pages keep ownership of authentication state and commands. */
export function AuthFrame({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className={styles.screen}>
      <div className={styles.frame}>
        <header className={styles.panelUtility}>
          <ThemeToggle />
        </header>
        <section className={styles.panel} aria-labelledby="auth-title">
          <div className={styles.authContent}>
            <header className={styles.heading}>
              <BrandLogo size="signIn" variant="mark" />
              <h1 id="auth-title">{title}</h1>
            </header>
            {children}
          </div>
        </section>
        <footer className={styles.panelFooter}>
          <span>
            nginx-web-ui <span>v{APP_SEMVER}</span>
          </span>
        </footer>
      </div>
    </main>
  );
}
