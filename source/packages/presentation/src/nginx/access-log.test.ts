import { expect, it } from "vitest";
import cases from "./access-log.cases.json";
import { parseAccessSuffix } from "./access-log";

it.each(cases)("$name", ({ line, expected }) => {
  expect(parseAccessSuffix(line)).toEqual(expected);
});
