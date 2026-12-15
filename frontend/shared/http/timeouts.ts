/**
 * Browser timeout for uploads and downloads of large files (photos, covers,
 * ZIPs, memory videos). The shared BFF client keeps its 10 s default, which a
 * 10 MiB transfer on mobile data can easily exceed.
 */
export const LONG_TRANSFER_TIMEOUT_MS = 120_000;
