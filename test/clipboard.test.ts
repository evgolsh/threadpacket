import { describe, expect, it } from "vitest";
import { COPY_SCRIPT, COPY_SCRIPT_HASH, showAddress, snippet } from "../src/http/clipboard";

describe("code blocks with a Copy button", () => {
  it("COPY_SCRIPT_HASH is the script's own SHA-256, so a browser runs it on the pages that allow only that script", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(COPY_SCRIPT));
    expect(COPY_SCRIPT_HASH).toBe(`sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`);
  });

  it("the button copies exactly the text that is shown, without the $ that marks a command", () => {
    const text = "cd a && npm i\nnpm run b -- --for=<name> https://example.com/some/long-address";
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const kind of ["terminal", "prompt"] as const) {
      const html = snippet(kind, text, "Copy it");
      expect(html).toContain(`data-copy="${escaped}" aria-label="Copy it"`);
      const shown = html.slice(html.indexOf("<pre>"), html.indexOf("</pre>")).replace(/<[^>]+>/g, "");
      expect(shown).toBe(escaped);
    }
  });

  it("a long address wraps at a slash or a dot, and keeps /mcp, github.com and workers.dev in one piece", () => {
    const pieces = (url: string) => showAddress(url).split("<wbr>");
    expect(pieces("https://threadpacket.com/mcp")).toEqual(["https://", "threadpacket.com/mcp"]);
    expect(pieces("https://threadpacket.acme.workers.dev/mcp")).toEqual(["https://", "threadpacket.", "acme.", "workers.dev/mcp"]);
    expect(pieces("https://github.com/evgolsh/threadpacket")).toEqual(["https://", "github.com/", "evgolsh/", "threadpacket"]);
    expect(showAddress("not an <address>")).toBe("not an &lt;address&gt;");
  });
});
