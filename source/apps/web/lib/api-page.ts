import { notFound, redirect } from "next/navigation";
import { ApiRequestError, apiRead, readView, readWebhookEdit } from "./api-client";

/** Page navigation only; authorization and data ownership stay in the API. */
export async function readPageView<T>(path: string, query: Record<string, string | string[] | undefined> = {}): Promise<T> {
  return pageResult(() => readView<T>(path, query));
}

/**
 * For a page that some roles may not open: the refusal is an answer (null), and the page draws `RefusedView`
 * at the address that was opened. Everywhere else a refusal leads away, so a page that forgets this fails safe.
 */
export async function readRefusableView<T>(path: string): Promise<T | null> {
  return pageResult(() => readView<T>(path).catch((error: unknown) => {
    if (error instanceof ApiRequestError && error.status === 403 && error.code !== "two_factor_required") return null;
    throw error;
  }));
}

/** For a layout: a missing record is an answer (null), since `notFound()` from a layout loses the frame it would draw. */
export async function readLayoutView<T>(path: string): Promise<T | null> {
  return pageResult(() => readView<T>(path).catch((error: unknown) => {
    if (error instanceof ApiRequestError && error.status === 404) return null;
    throw error;
  }));
}

export async function readPageApi<T>(path: string): Promise<T> {
  return pageResult(() => apiRead<T>(path));
}

export async function readPageWebhookEdit<T>(path: string) {
  return pageResult(() => readWebhookEdit<T>(path));
}

async function pageResult<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiRequestError) {
      if (error.status === 401) redirect("/login");
      if (error.status === 403 && error.code === "two_factor_required") redirect("/account/2fa");
      if (error.status === 403) redirect("/login");
      if (error.status === 404) notFound();
    }
    throw error;
  }
}
