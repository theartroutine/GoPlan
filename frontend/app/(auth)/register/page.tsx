import Link from "next/link";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { RegisterForm } from "@/features/auth/presentation/register-form";
import { PublicAuthGuard } from "@/features/auth/presentation/public-auth-guard";

export default function RegisterPage() {
  return (
    <PublicAuthGuard>
      <AuthPage
        title="Create your account"
        footer={<>Already have an account? <Link href="/login">Sign in</Link></>}
      >
        <RegisterForm />
      </AuthPage>
    </PublicAuthGuard>
  );
}
