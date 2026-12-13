import type {
  NightshiftCapabilityRow,
  NightshiftStudioSession,
  NightshiftStudioState,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import { PathScriptSection } from "./PathScriptSection";
import { SandboxSection } from "./SandboxSection";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { captureView, parseCommandLine, studioIdentity } from "./studio.logic";

export const STUDIO_STATUS_LABELS = {
  "not-configured": msg({ context: "Studio connection status" })`Not set up`,
  disconnected: msg({ context: "Studio connection status" })`Not connected`,
  connected: msg({ context: "Studio connection status" })`Connected`,
} satisfies Record<NightshiftStudioState["status"], unknown>;

const BINDING_STATUS_LABELS = {
  none: msg({ context: "Studio binding status" })`Not bound`,
  ok: msg({ context: "Studio binding status" })`Verified: the same place is open`,
  stale: msg({
    context: "Studio binding status",
  })`The bound Studio session ended. Rebind to continue.`,
  mismatch: msg({
    context: "Studio binding status",
  })`The Studio session now has a different place open.`,
  unknown: msg({ context: "Studio binding status" })`Not checked: Studio is not connected`,
} satisfies Record<NightshiftStudioState["bindingStatus"], unknown>;

const SUPPORT_LABELS = {
  native: msg({ context: "capability support" })`Nightshift reads it`,
  agent: msg({ context: "capability support" })`Agent only`,
  manual: msg({ context: "capability support" })`Manual`,
  unsupported: msg({ context: "capability support" })`Not supported`,
  unknown: msg({ context: "capability support" })`Unknown until connected`,
} satisfies Record<NightshiftCapabilityRow["support"], unknown>;

const CAPABILITY_LABELS = {
  reading: msg({ context: "Studio capability" })`Reading`,
  selection: msg({ context: "Studio capability" })`Selection`,
  "script inspection": msg({ context: "Studio capability" })`Script inspection`,
  screenshots: msg({ context: "Studio capability" })`Screenshots`,
  "play control": msg({ context: "Studio capability" })`Play control`,
  multiplayer: msg({ context: "Studio capability" })`Multiplayer`,
  "device and network simulation": msg({
    context: "Studio capability",
  })`Device and network simulation`,
  profiling: msg({ context: "Studio capability" })`Profiling`,
  saving: msg({ context: "Studio capability" })`Saving`,
  undo: msg({ context: "Studio capability" })`Undo`,
} satisfies Record<NightshiftCapabilityRow["capability"], unknown>;

function Section(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

function Identity(props: { readonly session: Pick<NightshiftStudioSession, "file" | "placeId"> }) {
  const identity = studioIdentity(props.session);
  if (identity.kind === "unsaved") {
    return (
      <span className="text-warning-foreground">
        <T>Unsaved place: identity is the session only</T>
      </span>
    );
  }
  if (identity.kind === "place") {
    return (
      <T>
        Place ID <Var>{identity.placeId}</Var>
      </T>
    );
  }
  return (
    <span className="break-all">
      {identity.file}
      {identity.placeId === undefined ? null : (
        <>
          {" · "}
          <T>
            Place ID <Var>{identity.placeId}</Var>
          </T>
        </>
      )}
    </span>
  );
}

export function StudioView(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const { state, commands, projectId } = props;
  const studio = state.studio;
  const commandId = useId();
  const [typed, setTyped] = useState("");
  const parsed = parseCommandLine(typed);
  const view = captureView(studio);
  const needsRebind = studio.bindingStatus === "stale" || studio.bindingStatus === "mismatch";
  const connected = studio.status === "connected";
  const lastCapture = state.scene?.source === "studio-native" ? state.scene.place : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      <Section title={<T>Connection</T>}>
        <p className="text-sm text-foreground">
          <T>
            Studio connection: <Var>{messages(STUDIO_STATUS_LABELS[studio.status])}</Var>
          </T>
        </p>
        <p className="text-xs text-muted-foreground">
          {studio.liveVerified && studio.liveVerifiedAt ? (
            <T>
              Live integration: verified at{" "}
              <Var>{new Date(studio.liveVerifiedAt).toLocaleTimeString()}</Var>
            </T>
          ) : (
            <T>Live integration: not verified in this session</T>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          <T>
            Nightshift only reads your game place. It never edits, saves or plays it, and generates
            models only in a sandbox place you mark below.
          </T>
        </p>
        {studio.detectedCommand ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Detected launcher:{" "}
              <Var>{<code className="break-all">{studio.detectedCommand}</code>}</Var>
            </T>
          </p>
        ) : null}
        {studio.lastError ? (
          <Alert variant="error" size="compact">
            <AlertTitle>
              <T>Last error</T>
            </AlertTitle>
            <AlertDescription className="break-words">{studio.lastError}</AlertDescription>
          </Alert>
        ) : null}
        {studio.status === "not-configured" ? (
          <Alert variant="info" size="compact">
            <AlertTitle>
              <T>Set up the Studio MCP server</T>
            </AlertTitle>
            <AlertDescription>
              <T>
                In Roblox Studio, turn on the Studio MCP server option (search Studio's settings for
                MCP), then keep the place open. On Windows its launcher is usually at
                %LOCALAPPDATA%\Roblox\mcp.bat, where Nightshift looks for it. Otherwise enter the
                command that starts it below.
              </T>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={commandId}>
            <T>Command (optional)</T>
          </Label>
          <Input
            id={commandId}
            size="sm"
            value={typed}
            placeholder={gt`cmd.exe /c "C:\\path\\to\\mcp.bat"`}
            onChange={(event) => setTyped(event.currentTarget.value)}
          />
          <p className="text-xs text-muted-foreground">
            <T>
              Leave empty to use the detected launcher or the command saved last time. It runs on
              the computer that hosts Nightshift.
            </T>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {connected ? (
            <NightshiftCommandButton
              size="sm"
              variant="outline"
              commands={commands}
              command={{ type: "disconnectStudio", projectId }}
            >
              <T>Disconnect</T>
            </NightshiftCommandButton>
          ) : null}
          <NightshiftCommandButton
            size="sm"
            commands={commands}
            command={
              parsed
                ? { type: "connectStudio", projectId, command: parsed }
                : { type: "connectStudio", projectId }
            }
          >
            {connected || studio.lastError ? <T>Reconnect</T> : <T>Connect</T>}
          </NightshiftCommandButton>
          {connected ? (
            <NightshiftCommandButton
              size="sm"
              variant="outline"
              commands={commands}
              command={{ type: "refreshStudios", projectId }}
            >
              <T>Refresh sessions</T>
            </NightshiftCommandButton>
          ) : null}
        </div>
      </Section>

      <Section title={<T>Open Studio sessions</T>}>
        {studio.studios.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {connected ? (
              <T>No Studio session is open.</T>
            ) : (
              <T>Connect to see the open Studio sessions.</T>
            )}
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-border">
            {studio.studios.map((session) => {
              if (session.unnamed) {
                return (
                  <li key={session.id} className="flex min-w-0 flex-col gap-1 py-2 text-xs">
                    <span className="truncate text-sm text-muted-foreground">
                      <T>Unnamed Studio session (starting, or a test client)</T>
                    </span>
                    <p className="text-muted-foreground">
                      <T>
                        Session <Var>{<code className="break-all">{session.id}</code>}</Var>. It
                        cannot be bound until Studio has opened a place in it.
                      </T>
                    </p>
                  </li>
                );
              }
              const isBound = studio.binding?.studioId === session.id;
              const readable = isBound && studio.bindingStatus === "ok";
              return (
                <li key={session.id} className="flex min-w-0 flex-col gap-1 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {session.name}
                    </span>
                    {session.mode ? <Badge variant="outline">{session.mode}</Badge> : null}
                    {readable ? (
                      <Badge variant="info">
                        <T>Bound</T>
                      </Badge>
                    ) : isBound ? (
                      <Badge variant="warning">
                        <T>Bound, place changed</T>
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-muted-foreground">
                    <Identity session={session} />
                  </p>
                  <p className="text-muted-foreground">
                    <T>
                      Session <Var>{<code className="break-all">{session.id}</code>}</Var>
                    </T>
                  </p>
                  {readable ? null : (
                    <div>
                      <NightshiftCommandButton
                        size="xs"
                        variant="outline"
                        commands={commands}
                        command={{ type: "bindStudio", projectId, studioId: session.id }}
                      >
                        {needsRebind ? <T>Rebind</T> : <T>Bind</T>}
                      </NightshiftCommandButton>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={<T>Binding</T>}>
        {studio.binding ? (
          <div className="flex min-w-0 flex-col gap-1 text-xs">
            <p className="text-sm text-foreground">{studio.binding.name}</p>
            <p className="text-muted-foreground">
              <Identity session={studio.binding} />
            </p>
            <p
              className={
                studio.bindingStatus === "ok" ? "text-foreground" : "text-warning-foreground"
              }
            >
              {messages(BINDING_STATUS_LABELS[studio.bindingStatus])}
            </p>
            {needsRebind ? (
              <p className="text-muted-foreground">
                <T>Nothing is read from it until you pick a session above and press Rebind.</T>
              </p>
            ) : null}
            <div>
              <NightshiftCommandButton
                size="xs"
                variant="outline"
                commands={commands}
                command={{ type: "unbindStudio", projectId }}
              >
                <T>Unbind</T>
              </NightshiftCommandButton>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            <T>No Studio session is bound to this project. Bind one to capture it.</T>
          </p>
        )}
      </Section>

      <SandboxSection {...props} />

      <Section title={<T>Studio writes</T>}>
        <p className="text-xs text-muted-foreground">
          <T>
            One thread at a time may change the place. Agents are asked to hold this before changing
            the place; Nightshift cannot stop a tool call that does not.
          </T>
        </p>
        {state.lease ? (
          <p className="text-sm text-foreground">
            <T>
              Held by <Var>{state.lease.threadTitle}</Var>
            </T>
          </p>
        ) : (
          <div>
            <NightshiftCommandButton
              size="xs"
              variant="outline"
              commands={commands}
              command={{
                type: "studioLease",
                projectId,
                action: "acquire",
                threadId: props.threadRef.threadId,
              }}
            >
              <T>Hold for this thread</T>
            </NightshiftCommandButton>
          </div>
        )}
      </Section>

      <Section title={<T>Capture</T>}>
        <p className="text-xs text-muted-foreground">
          {view === "Edit" ? (
            <T>Reads the Edit data model under Workspace.</T>
          ) : view === "Server" ? (
            <T>The place is in Play mode, so the capture reads the Server data model.</T>
          ) : needsRebind ? (
            messages(BINDING_STATUS_LABELS[studio.bindingStatus])
          ) : (
            <T>Bind a connected Studio session to capture it.</T>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          <T>
            Roles are guessed from names unless an instance has a NightshiftRole attribute. Without
            a walkable graph, route times are straight-line lower bounds.
          </T>
        </p>
        <div>
          <NightshiftCommandButton
            size="sm"
            commands={commands}
            command={{ type: "captureScene", projectId }}
          >
            <T>Capture scene (read-only)</T>
          </NightshiftCommandButton>
        </div>
        {lastCapture?.dataModel ? (
          <p className="text-xs text-muted-foreground">
            <T>
              The current scene was read from the <Var>{lastCapture.dataModel}</Var> data model.
            </T>
          </p>
        ) : null}
      </Section>

      <PathScriptSection {...props} />

      <Section title={<T>What this Studio connection can do</T>}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <T>Capability</T>
              </TableHead>
              <TableHead>
                <T>Support</T>
              </TableHead>
              <TableHead>
                <T>Verified</T>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {studio.capabilities.map((row) => (
              <TableRow key={row.capability}>
                <TableCell className="align-top whitespace-normal">
                  <span className="font-medium">{messages(CAPABILITY_LABELS[row.capability])}</span>
                  <span className="block text-muted-foreground">{row.note}</span>
                  {row.tools.length > 0 ? (
                    <span className="block text-muted-foreground">
                      <code className="break-all">{row.tools.join(", ")}</code>
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  {messages(SUPPORT_LABELS[row.support])}
                </TableCell>
                <TableCell className="align-top">{row.verified ? <T>Yes</T> : <T>No</T>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
    </div>
  );
}
