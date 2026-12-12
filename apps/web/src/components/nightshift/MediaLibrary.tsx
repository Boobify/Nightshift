import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type NightshiftMediaItem,
  type NightshiftMediaKind,
  type NightshiftMediaTruth,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { msg, T, useGT, useMessages } from "gt-react";
import { FolderOpenIcon, ImageIcon } from "lucide-react";
import { createContext, use, useId, useState, type RefObject } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { m } from "../../i18n/messages";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { useRemoteOpenResolution } from "../../remoteOpen";
import { useEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { canUseMarkdownFileShellActions } from "../chat/MarkdownFileLink.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { AskButton } from "./AskAboutThis";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import { rasterisePlan } from "./planRaster";
import { RegionPicker } from "./RegionPicker";

export const TRUTH_LABELS = {
  "actual-gameplay": msg({ context: "media truth label" })`Actual gameplay`,
  simulation: msg({ context: "media truth label" })`Simulation`,
  "draft-copy": msg({ context: "media truth label" })`Draft copy`,
  concept: msg({ context: "media truth label" })`Concept`,
} satisfies Record<NightshiftMediaTruth, unknown>;

const KIND_LABELS = {
  screenshot: msg({ context: "media kind" })`Screenshot`,
  clip: msg({ context: "media kind" })`Clip`,
  other: msg({ context: "media kind" })`Other`,
} satisfies Record<NightshiftMediaKind, unknown>;

const TRUTHS = Object.keys(TRUTH_LABELS) as NightshiftMediaTruth[];
const KINDS = Object.keys(KIND_LABELS) as NightshiftMediaKind[];
const INLINE_IMAGE = /\.(png|jpe?g|webp|gif)$/i;
// Larger images get a file card: a thumbnail is not worth fetching megabytes for.
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;

/** The project's media library, so evidence anywhere in the panel can name its items. */
export const MediaLibraryContext = createContext<{
  readonly media: ReadonlyArray<NightshiftMediaItem>;
  readonly mediaFolder: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}>({ media: [], mediaFolder: "", environmentId: "" as EnvironmentId, threadId: "" as ThreadId });

const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** A media evidence id as the item's name and truth label, or says it left the library. */
export function MediaEvidenceLabel(props: { readonly mediaId: string }) {
  const gt = useGT();
  const messages = useMessages();
  const item = use(MediaLibraryContext).media.find((entry) => entry.id === props.mediaId);
  if (!item) return gt`Media ${{ id: props.mediaId }} (not in the library)`;
  return gt`Media “${{ name: item.name }}” · ${{ truth: messages(TRUTH_LABELS[item.truth]) }}`;
}

/** Picks one library item; `filter` narrows the list, such as to clips. */
export function MediaPicker(props: {
  readonly label: string;
  readonly value: string | null;
  readonly onChange: (mediaId: string | null) => void;
  readonly filter?: (item: NightshiftMediaItem) => boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const media = use(MediaLibraryContext).media.filter(props.filter ?? (() => true));
  const selected = media.find((item) => item.id === props.value);
  return (
    <Select
      value={props.value ?? ""}
      disabled={media.length === 0}
      onValueChange={(value) => props.onChange(value ? value : null)}
    >
      <SelectTrigger size="sm" className="min-w-0 max-w-full" aria-label={props.label}>
        <SelectValue>
          {selected
            ? `${selected.name} · ${messages(TRUTH_LABELS[selected.truth])}`
            : media.length === 0
              ? gt`No media in the library`
              : gt`Choose media`}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value="">{gt`None`}</SelectItem>
        {media.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.name} · {messages(TRUTH_LABELS[item.truth])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Opens the host's file manager at `path` when this client runs there; otherwise shows the path. */
function OpenFolder(props: { readonly path: string }) {
  const { environmentId } = use(MediaLibraryContext);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: true });
  const canOpen =
    canOperateHost &&
    canUseMarkdownFileShellActions(environmentId, remoteOpen.state.mode, remoteOpen.isResolved);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {canOpen ? (
        <Button
          size="xs"
          variant="outline"
          className="self-start"
          onClick={() =>
            void openInEditor({
              environmentId,
              input: { cwd: props.path, editor: "file-manager" },
            })
          }
        >
          <FolderOpenIcon aria-hidden />
          <T>Open folder</T>
        </Button>
      ) : null}
      <code className="select-text text-xs break-all text-muted-foreground">{props.path}</code>
    </div>
  );
}

/** A thumbnail through the app's signed asset route, or a file card for large images and video. */
export function MediaThumb(props: { readonly item: NightshiftMediaItem }) {
  const gt = useGT();
  const messages = useMessages();
  const { item } = props;
  const { mediaFolder, environmentId, threadId } = use(MediaLibraryContext);
  const inline = INLINE_IMAGE.test(item.file) && item.sizeBytes <= MAX_INLINE_IMAGE_BYTES;
  const filePath = `${mediaFolder}/${item.file}`;
  const asset = useAssetUrlState(
    environmentId,
    inline && mediaFolder !== "" ? { _tag: "media-file", threadId, path: filePath } : null,
    item.sha256,
  );
  const truth = (
    <Badge variant={item.truth === "actual-gameplay" ? "success" : "warning"} size="sm">
      {messages(TRUTH_LABELS[item.truth])}
    </Badge>
  );
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      {inline && asset._tag === "Success" ? (
        <img
          src={asset.url}
          alt={item.name}
          className="aspect-video w-full rounded-md border border-border object-cover"
        />
      ) : (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-1 rounded-md border border-border p-2 text-center text-xs text-muted-foreground">
          <ImageIcon aria-hidden className="size-4" />
          <span className="break-all">{item.name}</span>
          <span data-numeric>{formatBytes(item.sizeBytes)}</span>
        </div>
      )}
      <figcaption className="flex min-w-0 flex-col gap-0.5 text-xs">
        <span className="flex flex-wrap items-center gap-1">
          {truth}
          <span className="text-muted-foreground">{messages(KIND_LABELS[item.kind])}</span>
        </span>
        <span className="break-all">{item.name}</span>
        <span className="text-muted-foreground">
          {item.capturedAt
            ? gt`Captured ${{ at: new Date(item.capturedAt).toLocaleString() }}`
            : gt`Capture time unknown`}
        </span>
        {!inline ? <OpenFolder path={mediaFolder} /> : null}
        <span className="flex flex-wrap gap-1">
          <AskButton
            reference={formatRef({ kind: "media", id: [item.id], at: item.importedAt })}
            name={item.name}
          />
          {inline && asset._tag === "Success" ? <RegionPicker item={item} url={asset.url} /> : null}
        </span>
      </figcaption>
    </figure>
  );
}

/** Copies a file already on the server's machine into the library, with its truth label. */
export function ImportMediaForm(props: {
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const [sourcePath, setSourcePath] = useState("");
  const [truth, setTruth] = useState<NightshiftMediaTruth | null>(null);
  const [kind, setKind] = useState<NightshiftMediaKind>("clip");
  const [capturedAt, setCapturedAt] = useState("");
  const captured = capturedAt === "" ? null : new Date(capturedAt);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`${id}-path`}>
        <T>Path of a file on the computer that runs Nightshift</T>
      </Label>
      <Input
        id={`${id}-path`}
        value={sourcePath}
        onChange={(event) => setSourcePath(event.target.value)}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          value={truth ?? ""}
          onValueChange={(value) => setTruth(TRUTHS.find((t) => t === value) ?? null)}
        >
          <SelectTrigger size="sm" className="w-44" aria-label={gt`What it shows`}>
            <SelectValue>
              {truth ? messages(TRUTH_LABELS[truth]) : gt`What it shows (required)`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {TRUTHS.map((value) => (
              <SelectItem key={value} value={value}>
                {messages(TRUTH_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          value={kind}
          onValueChange={(value) => setKind(KINDS.find((k) => k === value) ?? "clip")}
        >
          <SelectTrigger size="sm" className="w-32" aria-label={gt`Kind`}>
            <SelectValue>{messages(KIND_LABELS[kind])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {KINDS.map((value) => (
              <SelectItem key={value} value={value}>
                {messages(KIND_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Input
          type="datetime-local"
          className="w-52"
          aria-label={gt`Captured at (optional)`}
          value={capturedAt}
          onChange={(event) => setCapturedAt(event.target.value)}
        />
      </div>
      <NightshiftCommandButton
        commands={props.commands}
        disabled={sourcePath.trim() === "" || truth === null}
        command={{
          type: "importMedia",
          projectId: props.projectId,
          sourcePath: sourcePath.trim(),
          truth: truth ?? "concept",
          kind,
          ...(captured && !Number.isNaN(captured.getTime())
            ? { capturedAt: captured.toISOString() }
            : {}),
        }}
        onSuccess={() => setSourcePath("")}
      >
        <T>Import into the media library</T>
      </NightshiftCommandButton>
      <p className="text-xs text-muted-foreground">
        <T>
          The server copies the file; it never travels through the chat. Importing reads a file
          anywhere on that computer, so it needs permission to operate the host.
        </T>
      </p>
    </div>
  );
}

/** Saves the drawn plan as a simulation image, never as gameplay. */
export function SavePlanToMedia(props: {
  readonly plan: RefObject<SVGSVGElement | null>;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly sceneId: string;
}) {
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const svg = props.plan.current;
    if (busy || !svg) return;
    setBusy(true);
    const dataUrl = await rasterisePlan(svg)
      .then(readFileAsDataUrl)
      .catch(() => null);
    setBusy(false);
    if (dataUrl === null) {
      toastManager.add({ type: "error", title: m(msg("The plan could not be saved")) });
      return;
    }
    await props.commands.run(
      {
        type: "saveMediaBytes",
        projectId: props.projectId,
        name: `plan-${props.sceneId}.png`,
        base64: dataUrl.slice(dataUrl.indexOf(",") + 1),
        truth: "simulation",
      },
      () =>
        toastManager.add({
          type: "info",
          title: m(msg("Saved to the media library, labelled Simulation.")),
        }),
    );
  };
  return (
    <Button
      size="xs"
      variant="outline"
      aria-busy={busy || undefined}
      disabled={busy || !props.commands.canWrite || props.commands.pending !== null}
      onClick={() => void save()}
    >
      {busy ? <Spinner /> : <ImageIcon aria-hidden />}
      <T>Save to media library</T>
    </Button>
  );
}
