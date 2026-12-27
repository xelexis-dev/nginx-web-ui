interface UserName {
  displayName?: string | null;
  email?: string | null;
}

export function userName(user: UserName): string {
  return user.displayName?.trim() || user.email?.trim() || "(이름 없음)";
}

export function userTarget(user: UserName & { id: string }): string {
  const name = userName(user);
  const email = user.email?.trim();
  if (!email) return `${name} (${user.id})`;
  return user.displayName?.trim() ? `${name} (${email})` : email;
}
