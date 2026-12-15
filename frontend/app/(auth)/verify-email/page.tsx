import Link from "next/link";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { VerifyEmailConfirmForm } from "@/features/auth/presentation/verify-email-confirm-form";
import { VerifyEmailContent } from "@/features/auth/presentation/verify-email-content";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;

  // The emailed link carries a token. Confirming it replaces any session in
  // this browser, so it does not wait for the signed-out guard.
  if (typeof token === "string" && token) {
    return (
      <AuthPage title="Verify your email" footer={<Link href="/login">Back to sign in</Link>}>
        <VerifyEmailConfirmForm token={token} />
      </AuthPage>
    );
  }

  return (
    <PublicAuthGuard>
      <AuthPage
        title="Check your inbox"
        footer={<Link href="/login">Back to sign in</Link>}
      >
        <VerifyEmailContent />
      </AuthPage>
    </PublicAuthGuard>
  );
}
