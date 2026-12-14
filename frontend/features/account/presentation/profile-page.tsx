"use client";

import { AvatarSection } from "@/features/account/presentation/avatar-section";
import { PersonalInfoSection } from "@/features/account/presentation/personal-info-section";
import { SecuritySection } from "@/features/account/presentation/security-section";

export function ProfilePage() {
  return (
    <div className="global-workspace mx-auto max-w-3xl space-y-8 px-4 py-6 sm:px-8 sm:py-10 [&_button]:min-h-11 [&_input]:min-h-11 [&_label]:mb-2">
      <AvatarSection />
      <PersonalInfoSection />
      <SecuritySection />
    </div>
  );
}
