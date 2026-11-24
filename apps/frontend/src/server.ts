import {
  createStartHandler,
  defaultRenderHandler,
  defineHandlerCallback,
} from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { transformHtmlTemplate } from "@unhead/react/server";
import type { RouterContext } from "./router";

// Every page signs or pays somewhere (wallet sign-in, offer approval), so no
// other site may frame it: a framed approval page invites clickjacking. Only
// `frame-ancestors` is set; a full script CSP would need nonces for the
// framework's inline hydration data. TLS (HSTS) belongs to the reverse proxy.
const PAGE_SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), geolocation=(), usb=(), interest-cohort=()",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
};

// Renders each page whole, then writes the tags its components declared with
// unhead (title, description, icon, font preloads) into the document head.
const renderWithHead = defineHandlerCallback(async (ctx) => {
  const result = await defaultRenderHandler(ctx);
  const response = result instanceof Response ? result : result.response;
  if (!response.headers.get("content-type")?.startsWith("text/html")) return result;
  const { head } = ctx.router.options.context as RouterContext;
  const page = await response.text();
  // The page is read whole; release whatever the render kept for streaming.
  if (!(result instanceof Response) && result.serverSsrCleanup === "stream") result.dispose();
  const html = await transformHtmlTemplate(
    head as Parameters<typeof transformHtmlTemplate>[0],
    page,
  );
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  for (const [name, value] of Object.entries(PAGE_SECURITY_HEADERS))
    if (!headers.has(name)) headers.set(name, value);
  return new Response(html, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

export default createServerEntry({ fetch: createStartHandler(renderWithHead) });
