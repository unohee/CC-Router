import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import type { Express, Request, Response } from "express";

/** Where the rebuilt dashboard is served while it reaches parity with the legacy page. */
export const WEB_APP_PATH = "/cc-router/next";
/** The bundle's base (web/vite.config.ts `base`); index.html references every asset under it. */
export const WEB_ASSETS_PATH = "/cc-router/ui";

/**
 * The bundle loads only its own files: no inline script or style, no other origin.
 * Svelte and bits-ui write dynamic styles through the CSSOM (`element.style`),
 * which `style-src` does not govern, so `'unsafe-inline'` is not needed.
 */
export const WEB_APP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const HARDENING = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
} as const;

/** dist/web next to dist/proxy when built; the built bundle when this runs from src/ under tsx. */
export function defaultWebRoot(): string {
  const candidates = [
    fileURLToPath(new URL("../web/", import.meta.url)),
    fileURLToPath(new URL("../../dist/web/", import.meta.url)),
  ];
  return candidates.find(dir => existsSync(`${dir}index.html`)) ?? candidates[0];
}

export function mountWebApp(app: Express, root: string = defaultWebRoot()): void {
  const indexPath = `${root.replace(/\/?$/, "/")}index.html`;
  app.use(WEB_ASSETS_PATH, express.static(root, {
    index: false,
    setHeaders(res, path) {
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("cache-control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache");
    },
  }));
  app.use(WEB_ASSETS_PATH, (_req: Request, res: Response) => {
    res.status(404).set({ "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...HARDENING }).send("not found\n");
  });
  app.get(WEB_APP_PATH, (_req: Request, res: Response) => {
    if (!existsSync(indexPath)) {
      res.status(503).set({ "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...HARDENING })
        .send("The dashboard bundle is not built (npm run build).\n");
      return;
    }
    res.set({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": WEB_APP_CSP,
      "cache-control": "no-store",
      ...HARDENING,
    });
    res.send(readFileSync(indexPath, "utf8"));
  });
}
