import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { NightshiftDesignReference } from "@t3tools/contracts";

const MAX_SECTIONS = 2000;

export const designSha256 = (markdown: string) => bytesToHex(sha256(utf8ToBytes(markdown)));

/** GitHub-style: lower case, punctuation dropped, spaces to hyphens. */
const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

/**
 * The ATX headings of a Markdown document, outside fenced code, with de-duplicated anchors. The
 * document is only read for its headings; nothing in it is followed.
 */
export function designSections(markdown: string): NightshiftDesignReference["sections"] {
  const sections: Array<NightshiftDesignReference["sections"][number]> = [];
  const used = new Map<string, number>();
  let fence: string | null = null;
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const title = heading[2]!.slice(0, 256);
    const base = slug(title) || "section";
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    sections.push({
      anchor: (count === 0 ? base : `${base}-${count}`).slice(0, 256),
      title,
      level: heading[1]!.length,
      line: index + 1,
    });
    if (sections.length === MAX_SECTIONS) break;
  }
  return sections;
}

export const designRef = (referenceId: string, anchor: string) => `design:${referenceId}#${anchor}`;

/**
 * Where a rule's `design:<id>#<anchor>` points: the stored version, its section, and whether a
 * newer import of a document with the same name exists.
 */
export function resolveDesignRef(
  ref: string | undefined,
  references: ReadonlyArray<NightshiftDesignReference>,
) {
  const match = ref === undefined ? null : /^design:([0-9a-f]{12})#(.+)$/.exec(ref);
  if (!match) return null;
  const reference = references.find((candidate) => candidate.id === match[1]);
  if (!reference) return { missing: true as const, referenceId: match[1]!, anchor: match[2]! };
  const newest = references
    .filter((candidate) => candidate.name === reference.name)
    .reduce((a, b) => (b.importedAt > a.importedAt ? b : a));
  return {
    missing: false as const,
    reference,
    section: reference.sections.find((section) => section.anchor === match[2]) ?? null,
    isNewest: newest.id === reference.id,
  };
}
