import { authApi } from "@/lib/api";

import { LoginForm, type DemoAccounts } from "./LoginForm";

export const metadata = { title: "Sign in" };

const notices: Record<string, string> = {
  ended: "Your session ended. Sign in again to continue.",
  signed_out: "You've signed out.",
  reset: "Password updated. Sign in with your new password.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const notice = Object.keys(notices).find((k) => sp[k]);
  // Local demo: one button per seeded role. The API answers 404 where demo sign-in is off.
  let demo: DemoAccounts | null = null;
  try {
    demo = await authApi.demoAccounts();
  } catch {
    demo = null;
  }
  return (
    <LoginForm
      next={sp.next ?? "/"}
      notice={notice ? notices[notice] : undefined}
      showDemoHint={process.env.NODE_ENV !== "production"}
      demo={demo?.accounts.length ? demo : null}
    />
  );
}
