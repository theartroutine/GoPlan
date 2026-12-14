import Link from "next/link";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { ForgotPasswordForm } from "@/features/auth/presentation/forgot-password-form";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";

export default function ForgotPasswordPage() {
  return (
    <PublicAuthGuard>
      <AuthPage
        title="Forgot your password?"
        footer={<Link href="/login">Back to sign in</Link>}
      >
        <ForgotPasswordForm />
      </AuthPage>
    </PublicAuthGuard>
  );
}
