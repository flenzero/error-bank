declare const __APP_BUILD_ID__: string | undefined;

/**
 * This build's id, set by vite.config.ts. The browser bundle and the worker
 * of one deploy share it, so a page left open since an earlier deploy can
 * tell it is out of date. Empty when the code was not built by Vite (tests).
 */
export const APP_BUILD_ID: string = typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "";
