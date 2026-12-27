import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDialog } from "@repo/ui";
import { beforeEach, expect, it, vi } from "vitest";
import { ProviderForm } from "./provider-form";
import { ProviderListView } from "./provider-list";
import { ProviderToggle, ProviderToggles, ToggleRefusal } from "./provider-toggle";

// Hooks by order of call, so that a submit, the question and the answer can be played without a browser.
// With `contexts` the whole list is played: values of the providers, effects, and the state of each row's own action.
const h = vi.hoisted(() => ({
  live: false, slots: [] as unknown[], cursor: 0, pending: false, submit: vi.fn(),
  contexts: null as Map<unknown, unknown> | null, effects: [] as (() => void)[],
  held: null as (() => void)[] | null, running: Promise.resolve(), transport: vi.fn(),
}));
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/api-transport", async (original) => ({ ...await original<typeof import("@/lib/api-transport")>(), submitApiForm: h.transport }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = (first: () => unknown) => {
    const index = h.cursor++;
    if (!(index in h.slots)) h.slots[index] = first();
    return index;
  };
  const answered = (action: (state: unknown, form: FormData) => Promise<unknown>, first: unknown) => {
    const own = h.slots[slot(() => ({ state: first, pending: false }))] as { state: unknown; pending: boolean };
    return [own.state, (form: FormData) => {
      own.pending = true;
      h.running = action(own.state, form).then((next) => { own.state = next; own.pending = false; });
    }, own.pending];
  };
  return {
    ...react,
    useContext: (context: never) => (h.contexts ? h.contexts.get(context) : h.live ? () => {} : react.useContext(context)),
    useEffect: (run: () => void, deps?: unknown[]) => {
      if (!h.live) return react.useEffect(run, deps);
      if (!h.contexts) return;
      const last = h.slots[slot(() => ({}))] as { deps?: unknown[] };
      if (!last.deps || !deps || deps.some((value, index) => value !== last.deps![index])) h.effects.push(run);
      last.deps = deps;
    },
    useCallback: (callback: unknown) => callback,
    useActionState: (action: never, first: never) => (h.contexts ? answered(action, first) : h.live ? [first, h.submit, h.pending] : react.useActionState(action, first)),
    useRef: (first: unknown) => (h.live ? h.slots[slot(() => ({ current: first }))] : react.useRef(first)),
    useState: (first: unknown) => {
      if (!h.live) return react.useState(first);
      // One setter for the life of the state, as React gives it: an effect may depend on it.
      const own = h.slots[slot(() => {
        const kept = { value: typeof first === "function" ? first() : first, set: (next: unknown) => {
          const set = () => { kept.value = typeof next === "function" ? next(kept.value) : next; };
          if (h.held) h.held.push(set); else set();
        } };
        return kept;
      })] as { value: unknown; set: (next: unknown) => void };
      return [own.value, own.set];
    },
  };
});
beforeEach(() => {
  Object.assign(h, { live: false, slots: [], pending: false, contexts: null, effects: [], held: null, running: Promise.resolve() });
  vi.clearAllMocks();
  h.transport.mockReset();
});

const provider = {
  id: "kc", name: "Keycloak", issuer: "https://idp.example.test", clientId: "c",
  scope: "openid", enabled: true, sortOrder: 0, linkedUsers: 1,
};

it.each([
  [true, "false", "사용 중지"],
  [false, "true", "사용 시작"],
])("sends the state that was asked for (enabled=%s)", (enabled, wanted, label) => {
  const html = renderToStaticMarkup(<ProviderToggle id="kc" name="Keycloak" enabled={enabled} linkedUsers={0} />);
  expect(html).toMatch(/<input[^>]*name="id"[^>]*value="kc"/);
  expect(html).toMatch(new RegExp(`<input[^>]*name="enabled"[^>]*value="${wanted}"`));
  expect(html).toContain(label);
});

it("shows a refusal above the list, not inside the row", () => {
  const html = renderToStaticMarkup(
    <ProviderListView providers={[provider]} refusal={<p>거절</p>} toggleForm={() => null} />,
  );
  expect(html.indexOf("거절")).toBeGreaterThan(-1);
  expect(html.indexOf("거절")).toBeLessThan(html.indexOf("<table"));
});

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
/** One render of `build`, with what the person sees and can do on it. */
function screen(build: () => ReactNode) {
  h.live = true;
  h.cursor = 0;
  const tree = elements(build());
  const dialog = tree.find((node) => node.type === ConfirmDialog)!.props as unknown as Parameters<typeof ConfirmDialog>[0];
  const submit = (badNumber = false) => {
    const event = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      currentTarget: { elements: { namedItem: () => (badNumber ? { validity: { badInput: true } } : null) }, ownerDocument: { activeElement: null }, requestSubmit: () => screen(build).submit() },
    };
    const form = tree.find((node) => node.type === "form")!.props as { ref: { current: unknown }; onSubmit: (event: unknown) => void };
    form.ref.current = event.currentTarget;
    form.onSubmit(event);
    if (!event.defaultPrevented) h.submit();
  };
  return { tree, dialog, submit };
}
const toggle = (props: { enabled: boolean; linkedUsers: number }) => () => ProviderToggle({ id: "kc", name: "Keycloak", ...props });
const edit = (linkedUsers: number, enabled = true) => () =>
  ProviderForm({ mode: "edit", linkedUsers, defaults: { ...provider, enabled } });
/** Presses the switch 「사용」 of the form. */
function press(build: () => ReactNode, checked: boolean) {
  const card = screen(build).tree.find((node) => isValidElement(node.props.actions))!;
  (card.props.actions as ReactElement<{ onCheckedChange: (checked: boolean) => void }>).props.onCheckedChange(checked);
}
const QUESTION = {
  open: true, title: "사용 중지", target: "Keycloak", confirmLabel: "사용 중지",
  description: "연결된 사용자는 바로 로그아웃됩니다. 이 공급자로만 로그인하던 사람은 다시 켤 때까지 로그인할 수 없습니다. 내 계정도 해당하면 로그인 화면으로 이동합니다.",
};

it("portals the list question outside its table cell", () => {
  const build = toggle({ enabled: true, linkedUsers: 2 });
  screen(build).submit();
  expect(screen(build).dialog).toMatchObject({ open: true, portal: true });
});

it.each([
  ["the list", toggle({ enabled: true, linkedUsers: 2 }), false],
  ["the form", edit(2), true],
] as const)("asks in %s before it signs out linked users, and sends once", (_, build, switches) => {
  if (switches) press(build, false);
  screen(build).submit();
  expect(h.submit).not.toHaveBeenCalled();
  expect(screen(build).dialog).toMatchObject(QUESTION);
  screen(build).dialog.onClose();
  expect(screen(build).dialog.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();

  screen(build).submit();
  screen(build).dialog.onConfirm();
  expect(h.submit).toHaveBeenCalledOnce();
  expect(screen(build).dialog.open).toBe(false);
  // The answer counts for one submit only.
  screen(build).submit();
  expect(h.submit).toHaveBeenCalledOnce();
  expect(screen(build).dialog.open).toBe(true);
});

it.each([
  ["nobody is linked (list)", toggle({ enabled: true, linkedUsers: 0 }), null],
  ["it is started (list)", toggle({ enabled: false, linkedUsers: 2 }), null],
  ["nobody is linked (form)", edit(0), false],
  ["「사용」 stays on (form)", edit(2), null],
  ["it was off before (form)", edit(2, false), null],
  ["「사용」 is switched on (form)", edit(2, false), true],
] as const)("does not ask when %s", (_, build, switchTo) => {
  if (switchTo !== null) press(build, switchTo);
  screen(build).submit();
  expect(h.submit).toHaveBeenCalledOnce();
  expect(screen(build).dialog.open).toBe(false);
});

it("sends the edit form's requested off state only after confirmation", async () => {
  h.contexts = new Map();
  h.transport.mockResolvedValueOnce({ result: { ok: false, error: "응답 없음", timedOut: true } });
  const build = edit(2);
  press(build, false);
  const { tree } = screen(build);
  const form = tree.find((node) => node.type === "form")!.props as {
    ref: { current: unknown };
    action: (data: FormData) => void;
  };
  const data = new FormData();
  for (const node of tree) {
    if (node.type === "input") data.set(String(node.props.name), String(node.props.value));
  }

  form.action(data);
  expect(h.transport).not.toHaveBeenCalled();
  expect(screen(build).dialog).toMatchObject(QUESTION);

  form.ref.current = { requestSubmit: () => form.action(data) };
  screen(build).dialog.onConfirm();
  await h.running;
  expect(h.transport).toHaveBeenCalledOnce();
  const [, sent] = h.transport.mock.lastCall as [unknown, FormData];
  expect(sent.get("enabled")).toBe("false");
});

it("names a number the browser cannot read before it asks", () => {
  const build = edit(2);
  press(build, false);
  screen(build).submit(true);
  expect(screen(build).dialog.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
});

it("neither asks nor sends while the last request runs", () => {
  h.pending = true;
  const build = toggle({ enabled: true, linkedUsers: 2 });
  screen(build).submit();
  expect(screen(build).dialog.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
});

/** The list with its rows and the line above it, each part with its own hooks. */
function playList(rows: Parameters<typeof ProviderToggle>[0][]) {
  h.live = true;
  const contexts = h.contexts = new Map<unknown, unknown>();
  const slots: Record<string, unknown[]> = {};
  const part = <T,>(name: string, build: () => T): T => {
    h.slots = slots[name] ??= [];
    h.cursor = 0;
    return build();
  };
  function render(): { refusal: unknown; rows: ReturnType<typeof elements>[] } {
    for (const { type, props } of elements(part("list", () => ProviderToggles({ children: null })))) contexts.set(type, props.value);
    const trees = rows.map((row) => elements(part(row.id, () => ProviderToggle(row))));
    const effects = h.effects.splice(0);
    effects.forEach((run) => run());
    if (effects.length) return render();
    return { refusal: elements(part("refusal", ToggleRefusal))[0]?.props.title, rows: trees };
  }
  function submit(index: number) {
    const tree = render().rows[index]!;
    const form = tree.find((node) => node.type === "form")!.props as { ref: { current: unknown }; onSubmit: (event: unknown) => void; action: (form: FormData) => void };
    const event = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      currentTarget: { requestSubmit: () => submit(index) },
    };
    form.ref.current = event.currentTarget;
    form.onSubmit(event);
    if (event.defaultPrevented) return;
    const data = new FormData();
    for (const node of tree) if (node.type === "input") data.set(String(node.props.name), String(node.props.value));
    // React shows what an action sets only once the action has its answer.
    const held: (() => void)[] = h.held = [];
    form.action(data);
    h.held = null;
    h.running = h.running.then(() => held.forEach((set) => set()));
  }
  return {
    submit,
    refusal: () => render().refusal,
    confirm: (index: number) => (render().rows[index]!.find((node) => node.type === ConfirmDialog)!.props.onConfirm as () => void)(),
  };
}
const REFUSED = { result: { ok: false, error: "거절" } };
const TWO_ROWS = [
  { id: "kc", name: "Keycloak", enabled: true, linkedUsers: 0 },
  { id: "gh", name: "GitHub", enabled: false, linkedUsers: 0 },
];

it.each([
  ["the same row", 0, "kc", "false"],
  ["another row", 1, "gh", "true"],
] as const)("takes the refusal away when the next request starts in %s, and a success does not bring it back", async (_, next, id, enabled) => {
  const list = playList(TWO_ROWS);
  h.transport.mockResolvedValueOnce(REFUSED);
  list.submit(0);
  await h.running;
  expect(list.refusal()).toBe("거절");

  let answer!: (response: unknown) => void;
  h.transport.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  list.submit(next);
  expect(list.refusal()).toBeUndefined();
  // As the API answers a toggle that worked: a target and no `result`.
  answer({ redirectTo: "/admin/oauth" });
  await h.running;
  expect(list.refusal()).toBeUndefined();
  const [ref, form] = h.transport.mock.lastCall as [unknown, FormData];
  expect(ref).toEqual({ id: "admin.oauth.toggle", args: [] });
  expect(Object.fromEntries(form)).toEqual({ id, enabled });
});

it("shows the same refusal again when the second request is refused too", async () => {
  const list = playList(TWO_ROWS);
  for (let time = 0; time < 2; time++) {
    h.transport.mockResolvedValueOnce({ result: { ...REFUSED.result } });
    list.submit(0);
    expect(list.refusal()).toBeUndefined();
    await h.running;
    expect(list.refusal()).toBe("거절");
  }
});

it("keeps the refusal while the question is open: nothing was sent yet", async () => {
  const list = playList([TWO_ROWS[1]!, { ...TWO_ROWS[0]!, linkedUsers: 2 }]);
  h.transport.mockResolvedValueOnce(REFUSED).mockResolvedValueOnce({ redirectTo: "/admin/oauth" });
  list.submit(0);
  await h.running;
  list.submit(1);
  expect(h.transport).toHaveBeenCalledOnce();
  expect(list.refusal()).toBe("거절");
  list.confirm(1);
  expect(list.refusal()).toBeUndefined();
  await h.running;
  expect(h.transport).toHaveBeenCalledTimes(2);
  expect(list.refusal()).toBeUndefined();
});
