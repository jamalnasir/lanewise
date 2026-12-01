import { LoginForm } from "./LoginForm";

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
  return (
    <LoginForm
      next={sp.next ?? "/"}
      notice={notice ? notices[notice] : undefined}
      showDemoHint={process.env.NODE_ENV !== "production"}
    />
  );
}
