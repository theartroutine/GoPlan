"use client";

import { useState } from "react";
import { Camera, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AvatarEditDialog } from "@/features/account/presentation/avatar-edit-dialog";
import { useUpdateAvatar } from "@/features/account/application/use-update-avatar";
import { useAuth } from "@/features/auth/application/auth-context";
import { Button } from "@/shared/ui/button";
import { UserAvatar } from "@/shared/ui/user-avatar";

export function AvatarSection() {
  const { user } = useAuth();
  const { remove, uploading, error } = useUpdateAvatar();
  const [editing, setEditing] = useState(false);

  if (!user) return null;

  async function handleRemove() {
    if (!window.confirm("Use default avatar?")) return;
    const ok = await remove();
    if (ok) toast.success("Avatar removed.");
  }

  return (
    <section aria-label="Profile photo">
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="group relative"
          aria-label="Change avatar"
        >
          <UserAvatar user={user} size="xl" />
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
            <Camera className="h-6 w-6 text-white" />
          </span>
        </button>
        <div className="min-w-0 flex-[1_1_12rem] wrap-anywhere">
          <p className="text-[1.375rem] font-semibold leading-snug">{user.display_name}</p>
          {user.identify_tag && (
            <p className="mt-1 text-sm text-muted-foreground">{user.identify_tag}</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              Change photo
            </Button>
            {user.avatar_url && (
              <Button
                size="sm"
                variant="ghost"
                onClick={handleRemove}
                disabled={uploading}
              >
                <Trash2 className="mr-1 h-3 w-3" />
                Remove
              </Button>
            )}
          </div>
          {error && (
            <p className="mt-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>

      <AvatarEditDialog open={editing} onOpenChange={setEditing} />
    </section>
  );
}
