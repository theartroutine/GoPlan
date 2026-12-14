import Link from "next/link";
import { Suspense } from "react";

import { AuthPage } from "@/features/auth/presentation/auth-page";
import { ResetPasswordContent } from "./content";

export default function ResetPasswordPage() {
  return (
    <AuthPage title="Reset your password" footer={<Link href="/login">Back to sign in</Link>}>
      <Suspense fallback={<p role="status">Opening reset link…</p>}>
        <ResetPasswordContent />
      </Suspense>
    </AuthPage>
  );
}
