import type { ReactNode } from "react";

import { SidebarLogo } from "@/features/shell/presentation/sidebar-logo";

export function AuthPage({ title, children, footer }: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="global-workspace grid min-h-dvh items-start justify-items-center px-4 py-8 sm:pt-[clamp(3rem,12dvh,8rem)]">
      <div className="w-full max-w-md min-w-0 wrap-anywhere [&_button]:min-h-11">
        <SidebarLogo isCollapsed={false} className="px-0" />
        <h1 className="mt-6 mb-6 text-[1.75rem] leading-snug font-semibold tracking-tight sm:text-[2rem]">
          {title}
        </h1>
        {children}
        {footer && (
          <div className="mt-6 flex flex-wrap items-center gap-x-2 border-t pt-3 text-sm text-muted-foreground [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4">
            {footer}
          </div>
        )}
      </div>
    </main>
  );
}
