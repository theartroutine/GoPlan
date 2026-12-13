import { listenForInstall } from "@/features/shell/application/app-install";

// The one-shot browser offer can arrive before hydration or a visit to Settings.
listenForInstall();
