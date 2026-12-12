import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ComposerContextId } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { NIGHTSHIFT_OFFICIAL_SERVICES } from "@t3tools/shared/nightshift/identity";
import { describe, expect, it } from "vite-plus/test";

import { useComposerDraftStore } from "~/composerDraftStore";

import { composerPromptLink } from "./copyPromptLink";

describe.runIf(!NIGHTSHIFT_OFFICIAL_SERVICES)(
  "composerPromptLink in a build with no hosted app",
  () => {
    it("makes no link, so no copy-prompt-link action is offered", () => {
      const target = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-0"));
      useComposerDraftStore.getState().setPrompt(target, "Explain the map");
      const link = composerPromptLink({
        target,
        project: undefined,
        providers: [],
        threadModelSelection: null,
        threadStarted: false,
        withContext: false,
      });
      expect(link).toBeNull();
    });
  },
);

describe.runIf(NIGHTSHIFT_OFFICIAL_SERVICES)("composerPromptLink", () => {
  it("shares a draft's context chips as their labels, as a sent message's link does", () => {
    const target = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
    const image = formatComposerContextReference({
      kind: "image",
      contextId: "image_abc" as ComposerContextId,
      label: "screenshot.png",
    });
    useComposerDraftStore.getState().setPrompt(target, `Why does ${image} look wrong?`);

    const link = composerPromptLink({
      target,
      project: undefined,
      providers: [],
      threadModelSelection: null,
      threadStarted: false,
      withContext: false,
    });

    expect(link).not.toBeNull();
    const parsed = parseNewThreadLink(new URL(link!).search);
    expect(parsed).toMatchObject({
      ok: true,
      value: { prompt: { text: "Why does screenshot.png look wrong?" } },
    });
  });

  it("keeps the first line's indentation, as a sent message does", () => {
    const target = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-2"));
    useComposerDraftStore.getState().setPrompt(target, '    if ready:\n        print("go")\n');

    const link = composerPromptLink({
      target,
      project: undefined,
      providers: [],
      threadModelSelection: null,
      threadStarted: false,
      withContext: false,
    });

    expect(link).not.toBeNull();
    const parsed = parseNewThreadLink(new URL(link!).search);
    expect(parsed).toMatchObject({
      ok: true,
      value: { prompt: { text: '    if ready:\n        print("go")' } },
    });
  });
});
