import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type NightshiftCommand,
  NightshiftError,
  type NightshiftProjectState,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { EllipsisIcon, Maximize2Icon, Minimize2Icon, MoonStarIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { m } from "../../i18n/messages";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import {
  NightshiftCommandButton,
  type NightshiftCommands,
  WriteScopeMenuNote,
} from "./NightshiftCommandButton";
import {
  AskBar,
  NightshiftAskContext,
  type NightshiftAskTools,
  RecentContext,
  recordContext,
} from "./AskAboutThis";
import { ChangesView } from "./ChangesView";
import { ChecksView } from "./ChecksView";
import { DemoView } from "./DemoView";
import { MediaLibraryContext } from "./MediaLibrary";
import { ImportExportMenuItems, ImportSceneDialog, StudioLeaseBanner } from "./ProjectRecords";
import { MapView } from "./MapView";
import { MemoryView } from "./MemoryView";
import { ModelsView } from "./ModelsView";
import { NIGHTSHIFT_DISCLOSURE } from "./nightshiftLabels";
import {
  nightshiftProjectKey,
  type NightshiftTab,
  type NightshiftThreadView,
  useNightshiftPanelStore,
  useNightshiftView,
} from "./nightshiftPanelStore";
import { subscriptionInput } from "./panel.logic";
import { PlaytestView } from "./PlaytestView";
import { ScenePicker } from "./ScenePicker";
import { useNightshiftSelectionStore } from "./selection";
import { StudioView } from "./StudioView";
import { seenMarker } from "./today.logic";
import { TodayView } from "./TodayView";

export type NightshiftEnabledState = Extract<NightshiftProjectState, { enabled: true }>;

/** What every inner tab body receives. */
export interface NightshiftTabProps {
  readonly state: NightshiftEnabledState;
  readonly projectId: ProjectId;
  /** Keys per-project client state, such as the "last worked" marker. */
  readonly projectKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly commands: NightshiftCommands;
  /** The thread's composer draft, where requests and pinned evidence are added, never sent. */
  readonly composerDraftTarget: ComposerThreadTarget;
  /** Switches the inner tab, and the selection with it when given. */
  readonly openTab: (
    tab: NightshiftTab,
    selection?: Partial<
      Pick<
        NightshiftThreadView,
        "selectedObjectId" | "selectedRunId" | "selectedRuleId" | "selectedPlaytestId"
      >
    >,
  ) => void;
}

const TABS: ReadonlyArray<{
  readonly id: NightshiftTab;
  readonly label: string | Msg;
  readonly Body: ComponentType<NightshiftTabProps> | null;
}> = [
  { id: "today", label: msg({ context: "Nightshift tab" })`Today`, Body: TodayView },
  { id: "checks", label: msg({ context: "Nightshift tab" })`Checks`, Body: ChecksView },
  { id: "map", label: msg({ context: "Nightshift tab" })`Map`, Body: MapView },
  { id: "changes", label: msg({ context: "Nightshift tab" })`Changes`, Body: ChangesView },
  { id: "studio", label: msg({ context: "Nightshift tab" })`Studio`, Body: StudioView },
  { id: "playtest", label: msg({ context: "Nightshift tab" })`Playtest`, Body: PlaytestView },
  { id: "demo", label: msg({ context: "Nightshift tab" })`Demo`, Body: DemoView },
  { id: "memory", label: msg({ context: "Nightshift tab" })`Memory`, Body: MemoryView },
  { id: "models", label: msg({ context: "Nightshift tab" })`Models`, Body: ModelsView },
];

const isNightshiftError = Schema.is(NightshiftError);

export function NightshiftPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly visible: boolean;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const messages = useMessages();
  const { environmentId, projectId } = props;
  const input = subscriptionInput(props.visible, projectId);
  const query = useEnvironmentQuery(
    input ? serverEnvironment.nightshiftLive({ environmentId, input }) : null,
    messages,
  );
  // While hidden there is no subscription; the last state keeps the view mounted for its return.
  // Kept per project: the panel is keyed by thread, and its thread can move to another project.
  const [last, setLast] = useState<{
    readonly projectId: ProjectId;
    readonly state: NightshiftProjectState;
  } | null>(null);
  if (
    projectId !== null &&
    query.data !== null &&
    (last?.state !== query.data || last.projectId !== projectId)
  ) {
    setLast({ projectId, state: query.data });
  }
  const lastState = last?.projectId === projectId ? last.state : null;
  const canWrite = useAtomValue(serverEnvironment.executeNightshift.permissionAtom(environmentId));
  const canStartStudio = useAtomValue(
    serverEnvironment.executeNightshift.permissionAtom(
      environmentId,
      projectId === null ? undefined : { type: "connectStudio", projectId },
    ),
  );
  const execute = useAtomCommand(serverEnvironment.executeNightshift, {
    label: "nightshift execute",
    reportFailure: false,
  });
  const [pending, setPending] = useState<NightshiftCommand | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);

  const run: NightshiftCommands["run"] = async (command, onSuccess) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(command);
    const result = await execute({ environmentId, input: command }).finally(() => {
      inFlight.current = false;
      setPending(null);
    });
    if (result._tag === "Success") onSuccess?.(result.value);
    if (result._tag === "Success" && result.value.alreadyMeasured) {
      toastManager.add(
        stackedThreadToast({ type: "info", title: m(msg("Already measured at this revision")) }),
      );
    }
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Nightshift could not finish that")),
        description: errorDisplayMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
    return isNightshiftError(error) ? error : null;
  };

  const append: NightshiftCommands["append"] = async (command) =>
    (await execute({ environmentId, input: command }))._tag === "Success";

  return (
    <NightshiftInspector
      threadRef={props.threadRef}
      environmentId={environmentId}
      projectId={projectId}
      projectName={props.projectName}
      visible={props.visible}
      composerDraftTarget={props.composerDraftTarget}
      state={query.data ?? lastState}
      error={query.error}
      commands={{ canWrite, canStartStudio, pending, run, refresh: query.refresh, append }}
    />
  );
}

/** The inspector for a state already read; `NightshiftPanel` feeds it the live subscription. */
export function NightshiftInspector(props: {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly visible: boolean;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly state: NightshiftProjectState | null;
  readonly error: string | null;
  readonly commands: NightshiftCommands;
}) {
  const { state, projectId, commands } = props;
  if (projectId === null) {
    return (
      <PanelEmpty title={<T>Open a project to use Nightshift</T>}>
        <T>Nightshift works on one project at a time.</T>
      </PanelEmpty>
    );
  }
  if (state === null) {
    return props.error !== null ? (
      <div className="p-3">
        <Alert variant="error">
          <AlertDescription>
            <T>
              Nightshift is not available right now: <Var>{props.error}</Var>
            </T>
          </AlertDescription>
        </Alert>
      </div>
    ) : (
      <PanelEmpty title={<T>Loading Nightshift</T>}>
        <Spinner size="md" tone="muted" />
      </PanelEmpty>
    );
  }
  if (!state.enabled) {
    const name = props.projectName ?? projectId;
    return (
      <>
        <StaleStateBanner error={props.error} />
        <PanelEmpty
          title={<T>Nightshift is off for this project</T>}
          actions={
            <>
              <DisclosureNote />
              <NightshiftCommandButton
                commands={commands}
                command={{ type: "enable", projectId, name }}
              >
                <T>Enable Nightshift for this project</T>
              </NightshiftCommandButton>
            </>
          }
        >
          <T>
            Nightshift checks your Roblox game against its design goals and tells you the one thing
            to do next. It keeps its records in a .nightshift folder inside this project.
          </T>
        </PanelEmpty>
      </>
    );
  }
  return (
    <EnabledInspector
      threadRef={props.threadRef}
      projectId={projectId}
      projectKey={nightshiftProjectKey(props.environmentId, projectId)}
      visible={props.visible}
      composerDraftTarget={props.composerDraftTarget}
      state={state}
      error={props.error}
      commands={commands}
    />
  );
}

function EnabledInspector(
  props: Omit<NightshiftTabProps, "openTab"> & { readonly error: string | null },
) {
  const gt = useGT();
  const messages = useMessages();
  const { state, threadRef, commands } = props;
  const view = useNightshiftView(threadRef);
  const maximized = useRightPanelStore(
    (store) => selectThreadRightPanelState(store.byThreadKey, threadRef).maximized === true,
  );
  const baseId = useId();
  const [importing, setImporting] = useState(false);
  const tabRefs = useRef(new Map<NightshiftTab, HTMLButtonElement>());
  const active = TABS.find((tab) => tab.id === view.tab) ?? TABS[0]!;
  const openTab: NightshiftTabProps["openTab"] = (tab, selection) =>
    useNightshiftPanelStore.getState().setView(threadRef, { tab, ...selection });
  const askTools: NightshiftAskTools = {
    select: (selection) => useNightshiftSelectionStore.getState().select(threadRef, selection),
    // Kept per project on the server, so it follows the user to another browser.
    record: (entries) => {
      if (!commands.canWrite) return;
      void recordContext(commands, {
        type: "recordContext",
        projectId: props.projectId,
        entries: entries.map((entry) => ({
          reference: entry.reference,
          label: entry.label.slice(0, 256),
          threadId: threadRef.threadId,
        })),
      });
    },
  };

  const ownerWindow = useOwnerWindow();
  const markSeen = useEffectEvent(() =>
    useNightshiftPanelStore
      .getState()
      .markSeen(props.projectKey, seenMarker(state.runs, new Date().toISOString())),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the persisted "last worked" marker when the panel stops being seen: hidden, unmounted, or its window hidden
  useEffect(() => {
    if (!props.visible) return;
    const doc = ownerWindow.document;
    const onVisibilityChange = () => {
      if (doc.visibilityState === "hidden") markSeen();
    };
    doc.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      markSeen();
    };
  }, [props.visible, ownerWindow]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.indexOf(active);
    const next =
      event.key === "ArrowRight"
        ? TABS[(index + 1) % TABS.length]
        : event.key === "ArrowLeft"
          ? TABS[(index - 1 + TABS.length) % TABS.length]
          : event.key === "Home"
            ? TABS[0]
            : event.key === "End"
              ? TABS[TABS.length - 1]
              : undefined;
    if (!next) return;
    event.preventDefault();
    openTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  };

  const Body = active.Body;
  return (
    <NightshiftAskContext value={askTools}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2">
          <MoonStarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col">
            <h2 className="truncate text-sm font-medium text-foreground">{state.project.name}</h2>
            <ScenePicker state={state} commands={commands} projectId={props.projectId} />
          </div>
          {state.scene?.sample ? (
            <Badge variant="warning" size="lg">
              <T>SAMPLE</T>
            </Badge>
          ) : null}
          <Toggle
            size="sm"
            variant="ghost"
            pressed={maximized}
            aria-label={gt`Full width`}
            onPressedChange={(pressed) =>
              useRightPanelStore.getState().setMaximized(threadRef, pressed)
            }
          >
            {maximized ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
          </Toggle>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt`Nightshift options`} />}
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <WriteScopeMenuNote commands={commands} />
              <ImportExportMenuItems
                commands={commands}
                projectId={props.projectId}
                onImport={() => setImporting(true)}
              />
              <MenuItem
                variant="destructive"
                disabled={!commands.canWrite || commands.pending !== null}
                onClick={() => void commands.run({ type: "disable", projectId: props.projectId })}
              >
                <T>Turn off for this project</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </header>
        <StudioLeaseBanner state={state} commands={commands} projectId={props.projectId} />
        <ImportSceneDialog
          open={importing}
          commands={commands}
          projectId={props.projectId}
          onClose={() => setImporting(false)}
        />
        <StaleStateBanner error={props.error} />
        <div
          role="tablist"
          aria-label={gt`Nightshift views`}
          data-segmented-tabs
          className="flex min-w-0 gap-1 border-b border-border px-2"
        >
          {TABS.map((tab) => {
            const selected = tab.id === active.id;
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  if (element) tabRefs.current.set(tab.id, element);
                  else tabRefs.current.delete(tab.id);
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`${baseId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => openTab(tab.id)}
                onKeyDown={onTabKeyDown}
                className={
                  selected
                    ? "-mb-px border-b-2 border-nightshift-select px-2 py-1.5 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    : "-mb-px border-b-2 border-transparent px-2 py-1.5 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                }
              >
                {messages(tab.label)}
              </button>
            );
          })}
        </div>
        <AskBar
          state={state}
          threadRef={threadRef}
          composerDraftTarget={props.composerDraftTarget}
        />
        <RecentContext state={state} threadRef={threadRef} openTab={openTab} />
        <div
          role="tabpanel"
          id={`${baseId}-panel`}
          aria-labelledby={`${baseId}-tab-${active.id}`}
          className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          {Body ? (
            <MediaLibraryContext
              value={{
                media: state.media,
                mediaFolder: state.mediaFolder,
                environmentId: threadRef.environmentId,
                threadId: threadRef.threadId,
              }}
            >
              <Body
                state={state}
                projectId={props.projectId}
                projectKey={props.projectKey}
                threadRef={threadRef}
                visible={props.visible}
                commands={commands}
                composerDraftTarget={props.composerDraftTarget}
                openTab={openTab}
              />
            </MediaLibraryContext>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              <T>Not built yet</T>
            </p>
          )}
        </div>
      </div>
    </NightshiftAskContext>
  );
}

/** The connection failed after a state was read: that state stays on screen, marked as old. */
function StaleStateBanner(props: { readonly error: string | null }) {
  if (props.error === null) return null;
  return (
    <div className="px-3 pt-2">
      <Alert variant="warning" size="compact">
        <AlertDescription>
          <T>
            Showing the last state read. The connection reported: <Var>{props.error}</Var>
          </T>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function PanelEmpty(props: {
  readonly title: ReactNode;
  readonly children: ReactNode;
  /** Below the description, each a gap apart: a disclosure, then the action. */
  readonly actions?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <EmptyDescription>{props.children}</EmptyDescription>
        {props.actions}
      </EmptyContent>
    </Empty>
  );
}

function DisclosureNote() {
  const messages = useMessages();
  return <p className="text-xs text-muted-foreground">{messages(NIGHTSHIFT_DISCLOSURE)}</p>;
}
