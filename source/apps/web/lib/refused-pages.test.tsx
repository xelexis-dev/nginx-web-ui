import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  redirect: vi.fn((target: string) => { throw new Error(`redirect:${target}`); }),
  notFound: vi.fn(() => { throw new Error("not-found"); }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}));
vi.mock("./api-client", async (original) => ({
  ...(await original<typeof import("./api-client")>()),
  readView: mocks.read,
}));
import { RefusedView } from "@/components/refused-view";
import { ApiRequestError } from "./api-client";

/** Every page that the API refuses to some role, with the read that is refused. The API checks the role before the record. */
const REFUSABLE: Record<string, string> = {
  "(app)/certificates/[id]/edit": "/certificates/item/edit",
  "(app)/certificates/[id]/replace": "/certificates/item/replace",
  "(app)/certificates/import": "/certificates/import",
  "(app)/certificates/new": "/certificates/new",
  "(app)/nodes/new": "/nodes/new",
  "(app)/reverse-proxy/[id]/edit": "/reverse-proxy/item/edit",
  "(app)/reverse-proxy/new": "/reverse-proxy/new",
  "(app)/reverse-proxy/new/choose": "/reverse-proxy/new",
  "(app)/reverse-proxy/upstreams/[id]/edit": "/reverse-proxy/upstreams/item/edit",
  "(app)/reverse-proxy/upstreams/new": "/reverse-proxy/upstreams/new",
  "(app)/stream/[id]/edit": "/stream/item/edit",
  "(app)/stream/new": "/stream/new",
  "(node)/nodes/[id]/edit": "/nodes/item/edit",
};
/** The API opens the view of these pages to every role (`config:read`). */
const OPEN_TO_EVERY_ROLE = [
  "(app)/audit",
  "(app)/audit/[id]",
  "(app)/certificates",
  "(app)/certificates/[id]",
  "(app)/history",
  "(app)/history/[id]",
  "(app)/logs",
  "(app)/metrics",
  "(app)/nodes",
  "(app)/reverse-proxy",
  "(app)/reverse-proxy/[id]",
  "(app)/reverse-proxy/templates",
  "(app)/reverse-proxy/upstreams",
  "(app)/reverse-proxy/upstreams/[id]",
  "(app)/stream",
  "(app)/stream/[id]",
  "(node)/nodes/[id]",
];

const modules = import.meta.glob("../app/**/page.tsx");
async function open(page: string): Promise<ReactNode> {
  const load = modules[`../app/${page}/page.tsx`];
  expect(load, page).toBeDefined();
  const { default: Page } = (await load!()) as { default: (props: unknown) => Promise<ReactNode> };
  return Page({ params: Promise.resolve({ id: "item" }), searchParams: Promise.resolve({}) });
}
beforeEach(() => vi.clearAllMocks());

it.each(Object.entries(REFUSABLE))("draws the refusal in place of %s, and leads nowhere else", async (page, refused) => {
  mocks.read.mockImplementation(async (view: string) => {
    if (view === refused) throw new ApiRequestError(403, "forbidden", "safe");
    // Only the replace page reads a second view: the certificate itself, which every role may see.
    return { data: { alias: null, domains: { primary: "a.test" } } };
  });
  const tree = await open(page);
  expect(isValidElement(tree) && tree.type).toBe(RefusedView);
  expect(mocks.read).toHaveBeenCalledWith(refused);
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(mocks.notFound).not.toHaveBeenCalled();
});

it.each(Object.keys(REFUSABLE))("still answers a lost session, a missing second factor and a missing record at %s as before", async (page) => {
  for (const [status, code, expected] of [
    [401, "unauthorized", "redirect:/login"],
    [403, "two_factor_required", "redirect:/account/2fa"],
    [404, "not_found", "not-found"],
  ] as const) {
    mocks.read.mockRejectedValue(new ApiRequestError(status, code, "safe"));
    await expect(open(page)).rejects.toThrow(expected);
  }
});

/**
 * A page that reads its view with `readPageView` sends a refused person to 「개요」 without a word. So a new page fails
 * here until somebody has looked at the right its view asks for: read it with `readRefusableView` and add it to the
 * first list, or add it to the second when every role may open it.
 */
it("knows for every page of the gateway and of a node whether its view can be refused", async () => {
  const app = path.resolve(import.meta.dirname, "../app");
  const refusable: string[] = [], plain: string[] = [];
  for (const shell of ["(app)", "(node)"]) {
    for (const file of await readdir(path.join(app, shell), { recursive: true })) {
      if (path.basename(file) !== "page.tsx" || file.split(path.sep).some((part) => part.startsWith("@"))) continue;
      const source = await readFile(path.join(app, shell, file), "utf8");
      const page = [shell, ...path.dirname(file).split(path.sep)].join("/");
      if (/\breadRefusableView\b/.test(source)) refusable.push(page);
      else if (/\breadPageView\b/.test(source)) plain.push(page);
    }
  }
  expect(refusable.sort()).toEqual(Object.keys(REFUSABLE).sort());
  expect(plain.sort()).toEqual([...OPEN_TO_EVERY_ROLE].sort());
});

/** Addresses a page reads with `readPageApi` for some roles only, after it has looked at the role itself. */
const READ_FOR_SOME_ROLES: Record<string, string[]> = {
  "(app)/certificates/[id]": ["/api/ui/v1/certificates/${encodeURIComponent(id)}/restore-holds"],
};

/** What a page reads with `readPageApi`, without the session and the person's own account, which are open to every role. */
function readsToLookAt(source: string): string[] {
  return [...source.matchAll(/\breadPageApi\b(?:<[\s\S]*?>)?\(\s*(?:(["'`])(.*?)\1)?/g)]
    .map((call) => call[2] ?? "an address that is not written in the call")
    .filter((address) => !/^\/api\/ui\/v1\/(?:session|account(?:\/.*)?)$/.test(address));
}

/**
 * `readPageApi` sends a refused person away as well. So a page that reads anything else with it fails here until
 * somebody has looked at the right the address asks for. A view belongs in `readRefusableView` or `readPageView`.
 */
it("knows for every page of the gateway and of a node what it reads outside its view", async () => {
  const app = path.resolve(import.meta.dirname, "../app");
  const found: Record<string, string[]> = {};
  for (const shell of ["(app)", "(node)"]) {
    for (const file of await readdir(path.join(app, shell), { recursive: true })) {
      if (path.basename(file) !== "page.tsx") continue;
      const reads = readsToLookAt(await readFile(path.join(app, shell, file), "utf8"));
      if (reads.length) found[[shell, ...path.dirname(file).split(path.sep)].join("/")] = reads;
    }
  }
  expect(found).toEqual(READ_FOR_SOME_ROLES);

  // Control: a restricted view read this way is seen, also behind a name; the person's own account is not.
  expect(readsToLookAt('await readPageApi<Page<"new">>(\n  "/api/ui/v1/views?path=/nodes/new",\n)')).toEqual(["/api/ui/v1/views?path=/nodes/new"]);
  expect(readsToLookAt("readPageApi(VIEW)")).toEqual(["an address that is not written in the call"]);
  expect(readsToLookAt('readPageApi<A>("/api/ui/v1/account"), readPageApi<B>(`/api/ui/v1/account/tokens/${id}`)')).toEqual([]);
});
