// Renames the product at build time: English renders from source (gt hashes it at build or run
// time), so the default locale stays correct and upstream strings stay untouched for rebases.
// Only strings, templates, JSX text and comments hold a space, so identifiers, import paths and
// URLs (which encode the space) never match.
const PRODUCT_NAME = /\bT3 Code\b/g;
const KEEP_MARKER = "nightshift-brand-keep";
// Attribution and legal text must keep naming T3 Code.
const ATTRIBUTION = /unofficial|\bfork\b|affiliated|T3 Tools|trademark|licen[cs]e|based on/i;
const IN_SCOPE =
  /[\\/](?:apps[\\/](?:web|desktop)|packages[\\/](?:client-runtime|shared))[\\/]src[\\/]/;
const OUT_OF_SCOPE = /[\\/]nightshift[\\/]|\.test\.[cm]?tsx?$/;
const SOURCE_FILE = /\.[cm]?tsx?$/;

const isMarkerLine = (line: string | undefined) =>
  line !== undefined && /^\s*(?:\/\/|\/\*|\{\/\*)/.test(line) && line.includes(KEEP_MARKER);

/** Replaces `T3 Code` with `Nightshift`, except on attribution lines and lines marked to keep. */
export function rewriteProductName(code: string): string {
  const lines = code.split("\n");
  return lines
    .map((line, index) =>
      !line.includes("T3 Code") ||
      line.includes(KEEP_MARKER) ||
      isMarkerLine(lines[index - 1]) ||
      ATTRIBUTION.test(line)
        ? line
        : line.replace(PRODUCT_NAME, "Nightshift"),
    )
    .join("\n");
}

/** Vite and Rolldown plugin applying `rewriteProductName` to the client source trees. */
export function nightshiftBrandTransform() {
  return {
    name: "nightshift:brand-transform",
    enforce: "pre" as const,
    // Vitest runs in `test` mode: tests keep asserting upstream's English.
    apply: (_config: unknown, env: { readonly mode: string }) => env.mode !== "test",
    transform(code: string, id: string) {
      const path = id.split("?", 1)[0]!;
      if (!SOURCE_FILE.test(path) || !IN_SCOPE.test(path) || OUT_OF_SCOPE.test(path)) return null;
      if (!code.includes("T3 Code")) return null;
      const next = rewriteProductName(code);
      // Replacements stay on their line, so the incoming sourcemap still holds.
      return next === code ? null : { code: next, map: null };
    },
  };
}
