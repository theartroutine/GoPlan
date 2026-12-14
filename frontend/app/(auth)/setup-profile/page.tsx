import { AuthPage } from "@/features/auth/presentation/auth-page";
import { PendingProfileGuard } from "@/features/auth/presentation/pending-profile-guard";
import { SetupProfileForm } from "@/features/auth/presentation/setup-profile-form";
import { VerifiedBanner } from "@/features/auth/presentation/verified-banner";

export default function SetupProfilePage() {
  return (
    <PendingProfileGuard>
      <AuthPage title="Complete your profile">
        <div className="space-y-5">
          <VerifiedBanner />
          <SetupProfileForm />
        </div>
      </AuthPage>
    </PendingProfileGuard>
  );
}
