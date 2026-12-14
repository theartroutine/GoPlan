import Link from "next/link";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { VerifyEmailContent } from "@/features/auth/presentation/verify-email-content";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";

export default function VerifyEmailPage() {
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
