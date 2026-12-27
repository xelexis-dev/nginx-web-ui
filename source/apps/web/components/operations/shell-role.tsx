"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Role } from "@repo/contracts";

/** The role of the person in front of the shell, for parts too deep to be handed it. Null outside a shell. */
export const ShellRole = createContext<Role | null>(null);

/** Whether to offer what only an admin may open. It hides a dead end; the API decides. An unknown role is offered it. */
export function useShellAdmin(): boolean {
  const role = useContext(ShellRole);
  return role === null || role === "admin";
}

export function AdminOnly({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  return <>{useShellAdmin() ? children : fallback}</>;
}
