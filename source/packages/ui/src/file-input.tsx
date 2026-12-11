import type { ComponentProps } from "react";
import { buttonClassName } from "./button";
import { Icon } from "./icon";
import styles from "./file-input.module.css";

/**
 * Loads one local file into a value the caller keeps, such as a TextArea (DESIGN.md C3): a secondary
 * sm button 「파일에서 불러오기」 over a visually hidden `<input type="file">`. The native input stays the
 * control, so Tab reaches it, Enter or Space opens the OS picker, and `accept` filters as the browser
 * defines. The button draws the focus ring while the input has focus.
 *
 * No file name and no remove: the caller's field holds the value and is where it is cleared. When a
 * page has two loaders, give each its own `aria-label` (「인증서 파일에서 불러오기」).
 *
 * It selects; it does not upload. There is no `name`: the file is never part of a form submit (the
 * API refuses file parts, apps/api/src/http_policy.rs). The consumer reads the chosen file in
 * `onChange` (`event.currentTarget.files?.[0]`); after that the input is emptied, so choosing the same
 * file again loads it again. One file at a time (no `multiple`). `className` places the button. The
 * ref reaches the input (a prop in React 19).
 */
export type FileInputProps = Omit<ComponentProps<"input">, "type" | "value" | "defaultValue" | "name" | "multiple" | "children">;

export function FileInput({ className, onChange, ...rest }: FileInputProps) {
  return (
    <label className={buttonClassName({ variant: "secondary", size: "sm", className: [styles.loader, className].filter(Boolean).join(" ") })}>
      {/* `rest` first: a caller cannot turn this into another kind of input. */}
      <input
        {...rest}
        type="file"
        className={styles.input}
        onChange={(event) => {
          onChange?.(event);
          event.currentTarget.value = "";
        }}
      />
      <Icon name="upload" />
      파일에서 불러오기
    </label>
  );
}
