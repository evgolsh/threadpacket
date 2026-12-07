/** Vite's `?raw` suffix imports a file's text. */
declare module "*?raw" {
  const text: string;
  export default text;
}

/** Vite's `?inline` suffix imports a file as a base64 data URL. */
declare module "*?inline" {
  const dataUrl: string;
  export default dataUrl;
}

/** Vite's import.meta.glob: the matching files, keyed by path. */
interface ImportMeta {
  glob(pattern: string | string[], options?: { eager?: boolean; query?: string; import?: string; exhaustive?: boolean }): Record<string, unknown>;
}
