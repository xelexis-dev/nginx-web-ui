import type { components } from "@repo/contracts";

export type PasskeyList = components["schemas"]["PasskeyList"];
export type PasskeyDetail = components["schemas"]["PasskeyDetail"];
export type PasskeyRow = components["schemas"]["PasskeyRow"];
export type PasskeyRowView = PasskeyRow & { address: string };
export type PasskeyListView = Omit<PasskeyList, "passkeys"> & {
  passkeys: PasskeyRowView[];
  currentAddress: string | null;
};

/** Instants stay ISO strings; the screens format them with `<Time>`. */
export function passkeyRowView(row: PasskeyRow): PasskeyRowView {
  return { ...row, address: new URL(row.origin).host };
}
export function passkeyListView(data: PasskeyList): PasskeyListView {
  return {
    ...data,
    passkeys: data.passkeys.map(passkeyRowView),
    currentAddress: data.currentOrigin
      ? new URL(data.currentOrigin).host
      : null,
  };
}
