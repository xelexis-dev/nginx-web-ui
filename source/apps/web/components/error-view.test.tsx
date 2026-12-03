import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ErrorView } from "./error-view";

it("refers to an error ID only when it displays one", () => {
  const serverError = renderToStaticMarkup(<ErrorView digest="fixture-error-id" />);
  expect(serverError).toContain("아래 오류 ID");
  expect(serverError).toContain("fixture-error-id");

  const clientError = renderToStaticMarkup(<ErrorView />);
  expect(clientError).toContain("관리자에게 문의하세요");
  expect(clientError).not.toContain("오류 ID");
});
