import { expect, it } from "vitest";
import { userName, userTarget } from "./user-name";

it.each([
  [" 김하늘 ", " sky@example.com ", "김하늘", "김하늘 (sky@example.com)"],
  ["  ", "sky@example.com", "sky@example.com", "sky@example.com"],
  [null, "  ", "(이름 없음)", "(이름 없음) (u1)"],
  ["김하늘", undefined, "김하늘", "김하늘 (u1)"],
])("names users with display name %j and email %j", (displayName, email, title, target) => {
  const user = { id: "u1", displayName, email };
  expect(userName(user)).toBe(title);
  expect(userTarget(user)).toBe(target);
});
