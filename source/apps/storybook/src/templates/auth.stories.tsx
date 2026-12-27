import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Field, Icon, TextInput } from "@repo/ui";
import { AuthFrame } from "@/components/auth/auth-frame";
import auth from "@/components/auth/auth-screen.module.css";

const ERROR_ID = "template-auth-error";

/** The product's own frame around a sample form: mark, title, form, then the other way to sign in. */
function AuthTemplate({
  setup = false,
  failed = false,
}: {
  setup?: boolean;
  failed?: boolean;
}) {
  return (
    <AuthFrame title={setup ? "최초 관리자 설정" : "로그인"}>
      <div className={auth.stack}>
        <form
          className={auth.form}
          // As in the product: the first setup is told all blanks at once, the sign-in keeps the browser's own check.
          noValidate={setup}
          onSubmit={(event) => event.preventDefault()}
        >
          <Field
            label={setup ? "관리자 이메일" : "이메일"}
            htmlFor="template-email"
            required
            describedBy={failed ? ERROR_ID : undefined}
          >
            <TextInput
              type="email"
              autoComplete={setup ? "username" : "email"}
              placeholder={setup ? undefined : "name@example.com"}
              required
              aria-invalid={failed || undefined}
            />
          </Field>
          <Field
            label="비밀번호"
            htmlFor="template-password"
            hint={setup ? "8자 이상, 영문·숫자 포함" : undefined}
            required
            describedBy={failed ? ERROR_ID : undefined}
          >
            <TextInput
              type="password"
              autoComplete={setup ? "new-password" : "current-password"}
              required
              aria-invalid={failed || undefined}
            />
          </Field>
          {setup ? (
            <Field label="비밀번호 확인" htmlFor="template-confirm" required>
              <TextInput type="password" autoComplete="new-password" required />
            </Field>
          ) : null}
          {failed ? (
            <p className={auth.error} id={ERROR_ID} role="alert">
              이메일 또는 비밀번호가 올바르지 않습니다.
            </p>
          ) : null}
          <Button type="submit" className={auth.submit}>
            {setup ? (
              "관리자 계정 만들기"
            ) : (
              <>
                <span>로그인</span>
                <Icon name="logIn" />
              </>
            )}
          </Button>
        </form>
        {!setup ? (
          <>
            <div className={auth.divider}>
              <span>또는</span>
            </div>
            <div className={auth.passkey}>
              <Button variant="secondary" className={auth.passkeyButton}>
                <Icon name="tokens" />
                패스키로 로그인
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </AuthFrame>
  );
}
const meta = {
  id: "templates-auth",
  title: "Templates/인증",
  component: AuthTemplate,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AuthTemplate>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Setup: Story = { name: "최초 설정", args: { setup: true } };
export const Failed: Story = { name: "로그인 실패", args: { failed: true } };
export const Dark: Story = { globals: { theme: "dark" } };
