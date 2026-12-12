import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  NightshiftCommand,
  NightshiftContextLogEntry,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  askPrompt,
  contextLabel,
  parseRef,
  resolveRef,
  type NightshiftAskAction,
  type NightshiftRefKind,
  type ResolvedRef,
} from "@t3tools/shared/nightshift/askAbout";
import { composeContextBlock } from "@t3tools/shared/nightshift/contextBlock";
import { contextViews } from "@t3tools/shared/nightshift/sceneViews";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { HistoryIcon, MessageCircleQuestionIcon, XIcon } from "lucide-react";
import { createContext, use, useState } from "react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { m } from "../../i18n/messages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import type { NightshiftCommands } from "./NightshiftCommandButton";
import { appendToComposer, attachImageToComposer } from "./nightshiftComposer";
import type { NightshiftEnabledState, NightshiftTabProps } from "./NightshiftPanel";
import { type NightshiftSelection, useNightshiftSelection } from "./selection";

/** What the inspector's tabs use to select something and to log what reached a thread. */
export interface NightshiftAskTools {
  readonly select: (selection: NightshiftSelection | null) => void;
  readonly record: (entries: ReadonlyArray<{ reference: string; label: string }>) => void;
}

export const NightshiftAskContext = createContext<NightshiftAskTools | null>(null);

/** Records what reached a thread; the text is already in the composer, so a failure only says so. */
export async function recordContext(
  commands: Pick<NightshiftCommands, "append">,
  command: Extract<NightshiftCommand, { type: "recordContext" }>,
) {
  if (await commands.append(command)) return;
  toastManager.add({
    type: "warning",
    title: m(msg("Added to the thread, but not recorded in Recent context")),
  });
}

export const KIND_LABELS = {
  object: msg({ context: "Nightshift selection kind" })`Object`,
  route: msg({ context: "Nightshift selection kind" })`Route`,
  run: msg({ context: "Nightshift selection kind" })`Check result`,
  change: msg({ context: "Nightshift selection kind" })`Change`,
  event: msg({ context: "Nightshift selection kind" })`Playtest moment`,
  log: msg({ context: "Nightshift selection kind" })`Console error line`,
  media: msg({ context: "Nightshift selection kind" })`Media`,
  region: msg({ context: "Nightshift selection kind" })`Screenshot region`,
  memory: msg({ context: "Nightshift selection kind" })`Memory entry`,
} satisfies Record<NightshiftRefKind, unknown>;

const ACTIONS = [
  { id: "explain", label: msg("Explain simply") },
  { id: "code", label: msg("Show the code") },
  { id: "break", label: msg("What could break?") },
  { id: "test", label: msg("Test this") },
] as const satisfies ReadonlyArray<{ id: NightshiftAskAction; label: unknown }>;

function StatusBadge(props: { readonly status: ResolvedRef["status"] }) {
  switch (props.status) {
    case "current":
      return null;
    case "stale":
      return (
        <Badge variant="warning">
          <T>Stale</T>
        </Badge>
      );
    case "missing":
      return (
        <Badge variant="error">
          <T>Missing</T>
        </Badge>
      );
    case "forgotten":
      return (
        <Badge variant="secondary">
          <T>Forgotten</T>
        </Badge>
      );
    case "not-loaded":
      return (
        <Badge variant="secondary">
          <T>Older result, not loaded</T>
        </Badge>
      );
  }
}

/** Makes `reference` the thread's selection, which the Ask bar above the tab then offers. */
export function AskButton(props: NightshiftSelection & { readonly name: string }) {
  const gt = useGT();
  const tools = use(NightshiftAskContext);
  if (!tools) return null;
  const { name, ...selection } = props;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`Ask about ${{ name }}`}
      onClick={() => tools.select(selection)}
    >
      <MessageCircleQuestionIcon aria-hidden />
      <T>Ask about this</T>
    </Button>
  );
}

const resolveSelection = (state: NightshiftEnabledState, selection: NightshiftSelection) => {
  const ref = parseRef(selection.reference);
  return ref ? resolveRef(ref, state, selection.event ? { event: selection.event } : {}) : null;
};

/** The bar under the tab strip: what is selected, whether it is still current, and four questions. */
export function AskBar(props: {
  readonly state: NightshiftEnabledState;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const gt = useGT();
  const messages = useMessages();
  const tools = use(NightshiftAskContext);
  const selection = useNightshiftSelection(props.threadRef);
  const [action, setAction] = useState<NightshiftAskAction | null>(null);
  const [session, setSession] = useState(0);
  if (!selection || !tools) return null;
  const resolved = resolveSelection(props.state, selection);
  if (!resolved) return null;

  return (
    <div
      role="region"
      aria-label={gt`Ask about this`}
      className="flex min-w-0 flex-col gap-1.5 border-b border-border px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-xs text-muted-foreground">
          {messages(KIND_LABELS[resolved.ref.kind])}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{resolved.label}</span>
        <StatusBadge status={resolved.status} />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Clear the selection`}
          onClick={() => tools.select(null)}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {resolved.status === "stale" ? (
        <p className="text-xs text-muted-foreground">
          <T>This was selected on an older version. The question quotes it as it is now.</T>
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-1">
        {ACTIONS.map((entry) => (
          <Button
            key={entry.id}
            size="xs"
            variant="outline"
            disabled={resolved.item === null}
            onClick={() => {
              setSession(session + 1);
              setAction(entry.id);
            }}
          >
            {messages(entry.label)}
          </Button>
        ))}
      </div>
      <Dialog open={action !== null} onOpenChange={(open) => (open ? null : setAction(null))}>
        <DialogPopup className="max-w-2xl">
          {action !== null ? (
            <AskPreview
              key={session}
              state={props.state}
              resolved={resolved}
              action={action}
              onAdd={async (text) => {
                // The crop goes first: text that mentions an attached image must not stand alone.
                const failure = selection.crop
                  ? await attachImageToComposer(props.composerDraftTarget, selection.crop).then(
                      () => null,
                      (error: unknown) => error,
                    )
                  : null;
                setAction(null);
                if (failure !== null) {
                  toastManager.add({
                    type: "error",
                    title: m(msg("The crop could not be attached, so nothing was added")),
                    description: thrownErrorMessage(failure, m) ?? m(msg("Try again.")),
                  });
                  return;
                }
                appendToComposer(props.composerDraftTarget, text);
                tools.record([
                  {
                    reference: selection.reference,
                    label: contextLabel(resolved.ref, resolved.label),
                  },
                ]);
              }}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function AskPreview(props: {
  readonly state: NightshiftEnabledState;
  readonly resolved: ResolvedRef;
  readonly action: NightshiftAskAction;
  readonly onAdd: (text: string) => Promise<void>;
}) {
  const gt = useGT();
  const { state, resolved } = props;
  const [timestamp] = useState(() => new Date().toISOString());
  const scene = state.scene;
  const block = composeContextBlock(resolved.item ? [resolved.item] : [], {
    projectName: state.project.name,
    place: scene?.place?.placeName ?? scene?.place?.placeId ?? null,
    sceneId: scene?.id ?? null,
    sceneRevision: state.sceneRevision,
    timestamp,
    sample: scene?.sample ?? false,
    views: contextViews(state.views),
  });
  const text = askPrompt(props.action, resolved, block);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Ask about this</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            The text below is exactly what will be added to the composer. Nothing is sent until you
            press send in the composer.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <pre
          aria-label={gt`Preview of the question`}
          className="max-h-72 overflow-auto rounded-md border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere text-foreground"
        >
          {text}
        </pre>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button onClick={() => void props.onAdd(text)}>
          <T>Add to composer</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** What was added to threads from the inspector; each entry jumps back to its evidence. */
export function RecentContext(props: {
  readonly state: NightshiftEnabledState;
  readonly threadRef: ScopedThreadRef;
  readonly openTab: NightshiftTabProps["openTab"];
}) {
  const tools = use(NightshiftAskContext);
  const entries = props.state.contextLog;
  if (entries.length === 0 || !tools) return null;
  return (
    <div className="border-b border-border px-3 py-1.5">
      <Collapsible>
        <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none">
          <HistoryIcon className="size-3.5" aria-hidden />
          <T>
            Recent context (<Var>{entries.length}</Var>)
          </T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="flex flex-col gap-1 pt-1.5">
            {entries.map((entry) => (
              <RecentRow
                key={`${entry.at}:${entry.reference}:${entry.threadId}`}
                entry={entry}
                state={props.state}
                elsewhere={entry.threadId !== props.threadRef.threadId}
                onOpen={(resolved) => {
                  tools.select({ reference: entry.reference });
                  const { tab, objectId, ruleId, runId, playtestId } = resolved.open;
                  props.openTab(tab, {
                    ...(objectId === undefined ? {} : { selectedObjectId: objectId }),
                    ...(ruleId === undefined ? {} : { selectedRuleId: ruleId }),
                    ...(runId === undefined ? {} : { selectedRunId: runId }),
                    ...(playtestId === undefined ? {} : { selectedPlaytestId: playtestId }),
                  });
                }}
              />
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function RecentRow(props: {
  readonly entry: NightshiftContextLogEntry;
  readonly state: NightshiftEnabledState;
  /** Added to another thread of this project. */
  readonly elsewhere: boolean;
  readonly onOpen: (resolved: ResolvedRef) => void;
}) {
  const messages = useMessages();
  const { entry } = props;
  const ago = useRelativeTimeState(entry.at);
  const ref = parseRef(entry.reference);
  const resolved = ref ? resolveRef(ref, props.state) : null;
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:opacity-64"
        disabled={resolved === null}
        onClick={() => (resolved ? props.onOpen(resolved) : undefined)}
      >
        <span className="shrink-0 text-muted-foreground">
          {ref ? messages(KIND_LABELS[ref.kind]) : null}
        </span>
        <span className="min-w-0 truncate text-foreground">{entry.label}</span>
      </button>
      {resolved ? <StatusBadge status={resolved.status} /> : null}
      {props.elsewhere ? (
        <span className="shrink-0 text-muted-foreground">
          <T>Other thread</T>
        </span>
      ) : null}
      <span className="shrink-0 text-muted-foreground">
        {ago.status === "relative" ? ago.label : null}
      </span>
    </li>
  );
}
