import type {
  NightshiftModel,
  NightshiftModelVersion,
  NightshiftSandbox,
} from "@t3tools/contracts";

import { inlineData, quote } from "./fixRequest.ts";

// Trailing sentence ends and list separators, so joining never doubles them.
const trimEnd = (text: string) => text.trim().replace(/[\s.;]+$/, "");

/**
 * The exact prompt a generation sends: `<base>. Changes: <1>; <2>. Art direction: <text>`.
 * The server and the inspector compose it the same way, so what is shown is what is sent.
 */
export function composeModelPrompt(
  base: string,
  changes: ReadonlyArray<string>,
  artDirection: string,
) {
  const listed = changes.map(trimEnd).filter((change) => change.length > 0);
  const art = artDirection.trim();
  return [
    trimEnd(base),
    ...(listed.length === 0 ? [] : [`Changes: ${listed.join("; ")}`]),
    ...(art.length === 0 ? [] : [`Art direction: ${art}`]),
  ].join(". ");
}

type PlaceIdentity = {
  readonly studioId: string;
  readonly name: string;
  readonly file?: string | undefined;
  readonly placeId?: string | undefined;
};

const norm = (value: string | undefined) => {
  const trimmed = value?.trim().toLowerCase();
  // Studio reports place id 0 for a place that was never published.
  return trimmed === undefined || trimmed === "" || trimmed === "0" ? undefined : trimmed;
};
const same = (a: string | undefined, b: string | undefined) =>
  norm(a) !== undefined && norm(a) === norm(b);

/**
 * Whether two places could be the same, ignoring case: the same session, place id, file or name.
 * Deliberately broad, so the sandbox can never be the game.
 */
export const isSamePlace = (a: PlaceIdentity, b: PlaceIdentity) =>
  a.studioId === b.studioId ||
  same(a.placeId, b.placeId) ||
  same(a.file, b.file) ||
  same(a.name, b.name);

/**
 * Whether a scene, sandbox or session is the bound place, ignoring case: by place id when both
 * have one, else by file when both have one, else by the same session with the same name.
 */
export const isBoundPlace = (
  a: Omit<PlaceIdentity, "studioId"> & { readonly studioId?: string | undefined },
  b: PlaceIdentity,
) => {
  if (norm(a.placeId) !== undefined && norm(b.placeId) !== undefined) {
    return norm(a.placeId) === norm(b.placeId);
  }
  if (norm(a.file) !== undefined && norm(b.file) !== undefined)
    return norm(a.file) === norm(b.file);
  return a.studioId === b.studioId && a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
};

/** The absolute paths of a version's pictures on the server's machine. */
export const modelViewPaths = (
  folder: string,
  version: Pick<NightshiftModelVersion, "modelId" | "version" | "views">,
) => {
  const separator = folder.includes("\\") ? "\\" : "/";
  return version.views.map((view) =>
    [folder, version.modelId, "versions", String(version.version), "views", view.file].join(
      separator,
    ),
  );
};

/** The request "Ask an agent to change it" puts in the composer, unsent: data quoted, rules last. */
export function composeModelAgentRequest(input: {
  readonly model: NightshiftModel;
  readonly version: NightshiftModelVersion;
  readonly sandbox: NightshiftSandbox | null;
  readonly viewPaths: ReadonlyArray<string>;
  readonly change: string;
}) {
  const { model, version } = input;
  const history = [
    `1. Base prompt: ${quote(version.basePrompt, 1000)}`,
    ...version.changes.map((change, i) => `${i + 2}. Change: ${quote(change, 300)}`),
    ...(version.textureText === undefined
      ? []
      : [`Texture: ${quote(version.textureText, 300)} (texture only)`]),
  ];
  const change = inlineData(input.change, 1000);
  return [
    `Change the generated model ${quote(model.name)} (Nightshift model ${quote(model.id)}, version ${version.version}, ${model.kind}).`,
    "",
    "What it is now",
    version.instancePath === undefined
      ? "- Instance path: Studio did not report one; find the model in the sandbox's Workspace."
      : `- Instance path in the sandbox place: ${quote(version.instancePath, 1024)}`,
    input.sandbox
      ? `- Sandbox place: ${quote(input.sandbox.name)}${input.sandbox.placeId === undefined ? "" : ` (place ${quote(input.sandbox.placeId)})`}`
      : "- Sandbox place: none is marked; ask the owner to mark one in the Nightshift Studio tab.",
    `- Exact prompt last sent: ${quote(version.prompt, 2000)}`,
    "- Prompt history:",
    ...history.map((line) => `  ${line}`),
    ...(input.viewPaths.length === 0
      ? ["- Pictures: none"]
      : ["- Pictures:", ...input.viewPaths.map((path) => `  - ${quote(path, 1024)}`)]),
    "",
    "Request",
    change.length === 0 ? "- Describe the change you would make, then wait." : `- ${change}`,
    "",
    "Rules",
    "- Work only in the sandbox place. Never change, save or publish the game place.",
    "- Do not save the sandbox place; the owner saves it in Studio.",
    "- When done, report the instance path of the changed model.",
  ].join("\n");
}
