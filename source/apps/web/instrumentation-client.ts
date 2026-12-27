import { navigationStarted } from "./lib/navigation-progress";

export function onRouterTransitionStart() {
  // Next.js 16.5.2 calls this inside startTransition. The API does not guarantee that timing.
  navigationStarted();
}
