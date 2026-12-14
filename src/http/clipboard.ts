/**
 * Text to copy: the Copy button, the box for commands and prompts, and the script behind every `data-copy` button.
 * User-triggered copy only. Credentials stay in this page; never stored in browser storage or a URL.
 */
export const COPY_SCRIPT = `document.addEventListener("click", function (event) {
  var button = event.target.closest && event.target.closest("button[data-copy]");
  if (!button) return;
  var label = button.querySelector("span") || button;
  var original = button.getAttribute("data-copy-label") || label.textContent;
  button.setAttribute("data-copy-label", original);
  var status = document.getElementById("copy-status");
  function done(ok) {
    label.textContent = ok ? "Copied" : "Copy manually";
    button.classList.toggle("done", ok);
    if (status) status.textContent = ok ? "Copied to clipboard." : "Select the text and copy it manually.";
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(function () {
      label.textContent = original;
      button.classList.remove("done");
      if (status) status.textContent = "";
    }, 2000);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(button.getAttribute("data-copy")).then(function () { done(true); }, function () { done(false); });
  } else { done(false); }
});`;

/** COPY_SCRIPT's SHA-256, for the Content-Security-Policy of pages whose only script it is (test/clipboard.test.ts). */
export const COPY_SCRIPT_HASH = "sha256-w3Db8NrdH1fQtiuQMEmh+q1hPz+E++2k1/Zy4mR4qLs=";

/** The end of such a page: where a screen reader hears that the text was copied, and the script. */
export const COPY_FOOT = `<p id="copy-status" class="sr-only" role="status"></p><script>${COPY_SCRIPT}</script>`;

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const COPY_ICONS =
  '<svg class="i-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
  '<svg class="i-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

/** A Copy button. `label` says what it copies, for screen readers. `icon` leaves out the word, for use inside a sentence. */
export const copyButton = (value: string, label: string, opts: { icon?: boolean } = {}): string =>
  `<button type="button" class="copy" data-copy="${esc(value)}" aria-label="${esc(label)}"${opts.icon ? ` title="Copy"` : ""}>${COPY_ICONS}<span${opts.icon ? ` class="sr-only"` : ""}>Copy</span></button>`;

/** An address, which may wrap after "//", a slash or a dot, but keeps "/mcp" and names like workers.dev in one piece. */
export function showAddress(url: string): string {
  const [, scheme, host, path] = /^(https?:\/\/)([^/]*)(.*)$/.exec(url) ?? [];
  if (!scheme) return esc(url);
  return `${scheme}<wbr>${esc(host!).replace(/\.(?=[^.]+\.)/g, ".<wbr>")}${esc(path!).replace(/\/(?=[^/]{4})/g, "/<wbr>")}`;
}

/** Text that wraps between words and inside an address, never inside a flag or a file name. */
const softWrap = (text: string): string =>
  text
    .split(" ")
    .map((word) => (/^https?:/.test(word) ? `<span class="addr">${showAddress(word)}</span>` : word.includes("-") ? `<span class="whole">${esc(word)}</span>` : esc(word)))
    .join(" ");

/** Terminal commands, one per line. CSS puts a "$" before each, so a wrapped command still reads as one. */
const commands = (text: string): string =>
  text
    .split("\n")
    .map((line, i, all) => `<span class="ln">${softWrap(line)}${i < all.length - 1 ? "\n" : ""}</span>`)
    .join("");

/**
 * Commands for a terminal, or a prompt for an assistant, as a code block with a Copy button. `bar` gives it a title
 * bar; without one, the button sits at the end of the first line.
 */
export function snippet(kind: "terminal" | "prompt", text: string, copyLabel: string, opts: { bar?: boolean } = {}): string {
  const pre = `<pre><code>${kind === "terminal" ? commands(text) : softWrap(text)}</code></pre>`;
  const copy = copyButton(text, copyLabel);
  return opts.bar
    ? `<div class="snippet"><div class="snippet-bar"><span>${kind === "terminal" ? "Terminal" : "Prompt"}</span>${copy}</div>${pre}</div>`
    : `<div class="snippet line">${copy}${pre}</div>`;
}

/** Everything a member needs to sign in, as the text a Copy button gives. */
export const signInDetails = (publicUrl: string, handle: string, code: string): string =>
  `Threadpacket\nServer: ${publicUrl}/mcp\nUsername: ${handle}\nAccess code: ${code}\nSetup: ${publicUrl}/connect`;
