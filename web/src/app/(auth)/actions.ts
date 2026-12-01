"use server";

import { redirect } from "next/navigation";

import type { FormState } from "@/components/forms";
import { ApiError, authApi } from "@/lib/api";
import { setSession } from "@/lib/session";

const str = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

/** Only same-site paths, so ?next= can't send people to another website. */
function safeNext(next: string) {
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

function failure(e: unknown, values?: Record<string, string>): FormState {
  if (e instanceof ApiError) {
    if (e.status === 429) return { error: "Too many attempts. Wait a few minutes and try again.", values };
    if (e.status === 0) return { error: "We can't reach Lanewise right now. Try again shortly.", values };
    return { error: e.message, values };
  }
  throw e;
}

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  try {
    const result = await authApi.login(email, String(form.get("password") ?? ""));
    if ("mfa_required" in result) {
      // Password accepted; ask for the authenticator code next (same page, step two).
      return { values: { email, mfa_token: result.mfa_token } };
    }
    await setSession(result);
  } catch (e) {
    return failure(e, { email });
  }
  redirect(safeNext(str(form, "next")));
}

/** Local demo: one-click sign-in to a seeded account (the API refuses it outside local). */
export async function demoLoginAction(_: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  try {
    const result = await authApi.demoLogin(email);
    if ("mfa_required" in result) return { values: { email, mfa_token: result.mfa_token } };
    await setSession(result);
  } catch (e) {
    return failure(e);
  }
  redirect(safeNext(str(form, "next")));
}

export async function verifyCodeAction(_: FormState, form: FormData): Promise<FormState> {
  const mfaToken = str(form, "mfa_token");
  const email = str(form, "email");
  try {
    await setSession(await authApi.loginVerify(mfaToken, str(form, "code")));
  } catch (e) {
    if (e instanceof ApiError && e.message.includes("expired")) {
      return { error: e.message, values: { email } }; // back to the password step
    }
    return failure(e, { email, mfa_token: mfaToken });
  }
  redirect(safeNext(str(form, "next")));
}

export async function signupAction(_: FormState, form: FormData): Promise<FormState> {
  const values = { name: str(form, "name"), email: str(form, "email"), company_name: str(form, "company_name") };
  try {
    await setSession(await authApi.signup({ ...values, password: String(form.get("password") ?? "") }));
  } catch (e) {
    return failure(e, values);
  }
  redirect("/?welcome=1");
}

export async function forgotAction(_: FormState, form: FormData): Promise<FormState> {
  const email = str(form, "email");
  try {
    await authApi.forgot(email);
  } catch (e) {
    return failure(e, { email });
  }
  return { ok: true, values: { email } };
}

export async function resetAction(_: FormState, form: FormData): Promise<FormState> {
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords don't match." };
  try {
    await authApi.reset(str(form, "token"), password);
  } catch (e) {
    return failure(e);
  }
  redirect("/login?reset=1");
}

export async function acceptInviteAction(_: FormState, form: FormData): Promise<FormState> {
  const name = str(form, "name");
  const code = str(form, "code");
  try {
    await setSession(
      await authApi.acceptInvite(str(form, "token"), String(form.get("password") ?? ""), name || undefined, code || undefined),
    );
  } catch (e) {
    if (e instanceof ApiError && e.code === "mfa_required") {
      return { values: { name, needs_code: "1" } }; // account has two-factor: ask for a code
    }
    return failure(e, { name, ...(code ? { needs_code: "1" } : {}) });
  }
  redirect("/?joined=1");
}
