import { AuthFrame } from "./auth-frame";
import { SetupForm } from "@/app/setup/setup-form";

/** Also rendered in Storybook; availability and first-run guards remain in the route. */
export function SetupScreen() {
  return <AuthFrame title="최초 관리자 설정"><SetupForm /></AuthFrame>;
}
