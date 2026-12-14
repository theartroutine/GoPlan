import Link from "next/link";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { LoginForm } from "@/features/auth/presentation/login-form";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";

export default function LoginPage() {
  return (
    <PublicAuthGuard>
      <AuthPage
        title="Sign in to GoPlan"
        footer={<>New to GoPlan? <Link href="/register">Create an account</Link></>}
      >
        <LoginForm />
      </AuthPage>
    </PublicAuthGuard>
  );
}
