const listeners = new Set<() => void>();

export function subscribeToNavigationStart(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function navigationStarted() {
  for (const listener of listeners) listener();
}
