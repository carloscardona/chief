// Small display formats shared by the server (Chief's notes) and the screens.

/** "512 B", "34 KB", "2.4 MB", "1.20 GB". */
export const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;
