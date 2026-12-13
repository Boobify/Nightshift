import type {
  NightshiftModelKind,
  NightshiftModelState,
  NightshiftModelsState,
  NightshiftModelVersion,
} from "@t3tools/contracts";
import {
  composeModelAgentRequest,
  composeModelPrompt,
  modelViewPaths,
} from "@t3tools/shared/nightshift/models";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { Fragment, use, useId, useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { MediaLibraryContext } from "./MediaLibrary";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { appendToComposer } from "./nightshiftComposer";
import {
  changedPrompt,
  currentVersion,
  modelsTabView,
  parseSize,
  parseTriangles,
  versionsWithoutSpot,
  type ModelEntry,
} from "./models.logic";
import { PICTURES_NEED_VISIBLE_STUDIO } from "./nightshiftLabels";
import { ShowScript } from "./PathScriptSection";

const STATE_LABELS = {
  generating: msg({ context: "model version state" })`Generating`,
  ready: msg({ context: "model version state" })`Ready`,
  failed: msg({ context: "model version state" })`Failed`,
  unknown: msg({ context: "model version state" })`Unknown`,
} satisfies Record<NightshiftModelState, unknown>;

const KIND_LABELS = {
  procedural: msg({ context: "model kind" })`Procedural (editable parts)`,
  mesh: msg({ context: "model kind" })`Mesh (textured)`,
} satisfies Record<NightshiftModelKind, unknown>;

const STATE_VARIANTS = {
  generating: "info",
  ready: "outline",
  failed: "error",
  unknown: "warning",
} as const satisfies Record<NightshiftModelState, string>;

type Models = NightshiftModelsState;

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

/** The exact prompt a button will send, shown before it is sent. */
function PromptPreview(props: { readonly prompt: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        <T>Prompt that will be sent</T>
      </p>
      <pre className="rounded-md border border-border bg-muted p-2 text-xs break-words whitespace-pre-wrap">
        {props.prompt}
      </pre>
    </div>
  );
}

function ModelPicture(props: {
  readonly path: string;
  readonly label: string;
  readonly at: string;
}) {
  const { environmentId, threadId } = use(MediaLibraryContext);
  const asset = useAssetUrlState(
    environmentId,
    { _tag: "media-file", threadId, path: props.path },
    props.at,
  );
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-muted">
      {asset._tag === "Success" ? (
        <img
          src={asset.url}
          alt={props.label}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-xs text-muted-foreground">
          {props.label}
        </span>
      )}
    </div>
  );
}

function StateBadge(props: { readonly state: NightshiftModelState }) {
  const messages = useMessages();
  return <Badge variant={STATE_VARIANTS[props.state]}>{messages(STATE_LABELS[props.state])}</Badge>;
}

function Header(props: NightshiftTabProps & { readonly models: Models }) {
  const gt = useGT();
  const messages = useMessages();
  const { models, commands, projectId } = props;
  const artId = useId();
  const [art, setArt] = useState<string | null>(null);
  const text = art ?? models.artDirection;
  return (
    <Section title={<T>Models</T>}>
      <p className="text-sm text-foreground">
        <T>
          <Var>{models.generationsToday}</Var> of <Var>{models.dailyCap}</Var> generations today
        </T>
        {models.running > 0 ? (
          <span className="text-muted-foreground">
            {" · "}
            <T>
              <Var>{models.running}</Var> running
            </T>
          </span>
        ) : null}
      </p>
      <p className="text-xs text-muted-foreground">
        <T>Roblox does not publish what generation costs.</T>
      </p>
      <p className="text-xs text-muted-foreground">{messages(PICTURES_NEED_VISIBLE_STUDIO)}</p>
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={artId}>
          <T>Art direction</T>
        </Label>
        <Textarea
          id={artId}
          size="sm"
          value={text}
          maxLength={600}
          placeholder={gt`Muted 1950s palette, chunky rounded shapes`}
          onChange={(event) => setArt(event.currentTarget.value)}
        />
        <p className="text-xs text-muted-foreground">
          <T>Added to every generation prompt as "Art direction: …".</T>
        </p>
        {art !== null && art !== models.artDirection ? (
          <div>
            <NightshiftCommandButton
              size="xs"
              variant="outline"
              commands={commands}
              command={{ type: "setArtDirection", projectId, text: art }}
              onSuccess={() => setArt(null)}
            >
              <T>Save art direction</T>
            </NightshiftCommandButton>
          </div>
        ) : null}
      </div>
    </Section>
  );
}

function NewModel(props: NightshiftTabProps & { readonly models: Models }) {
  const gt = useGT();
  const messages = useMessages();
  const { models, commands, projectId } = props;
  const baseId = useId();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NightshiftModelKind>("procedural");
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState({ x: "", y: "", z: "" });
  const [triangles, setTriangles] = useState("");
  const parsedSize = kind === "mesh" ? parseSize(size.x, size.y, size.z) : undefined;
  const parsedTriangles = kind === "mesh" ? parseTriangles(triangles) : undefined;
  const sent = composeModelPrompt(prompt, [], models.artDirection);
  const ready =
    name.trim() !== "" && prompt.trim() !== "" && parsedSize !== null && parsedTriangles !== null;
  const reset = () => {
    setName("");
    setPrompt("");
    setSize({ x: "", y: "", z: "" });
    setTriangles("");
  };
  return (
    <Section title={<T>New model</T>}>
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={`${baseId}-name`}>
          <T>Name</T>
        </Label>
        <Input
          id={`${baseId}-name`}
          size="sm"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.currentTarget.value.replace(/[\r\n\t]/g, " "))}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={`${baseId}-kind`}>
          <T>Kind</T>
        </Label>
        <Select
          value={kind}
          onValueChange={(value) => setKind(value === "mesh" ? "mesh" : "procedural")}
        >
          <SelectTrigger id={`${baseId}-kind`} size="sm" className="w-56">
            <SelectValue>{messages(KIND_LABELS[kind])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="procedural">{messages(KIND_LABELS.procedural)}</SelectItem>
            <SelectItem value="mesh">{messages(KIND_LABELS.mesh)}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={`${baseId}-prompt`}>
          <T>What should it be?</T>
        </Label>
        <Textarea
          id={`${baseId}-prompt`}
          size="sm"
          value={prompt}
          maxLength={1000}
          onChange={(event) => setPrompt(event.currentTarget.value)}
        />
      </div>
      {kind === "mesh" ? (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          {(["x", "y", "z"] as const).map((axis) => (
            <div key={axis} className="flex w-20 flex-col gap-1">
              <Label
                htmlFor={`${baseId}-${axis}`}
              >{gt`Size ${{ axis: axis.toUpperCase() }}`}</Label>
              <Input
                id={`${baseId}-${axis}`}
                size="sm"
                inputMode="decimal"
                value={size[axis]}
                onChange={(event) => setSize({ ...size, [axis]: event.currentTarget.value })}
              />
            </div>
          ))}
          <div className="flex w-32 flex-col gap-1">
            <Label htmlFor={`${baseId}-triangles`}>
              <T>Max triangles</T>
            </Label>
            <Input
              id={`${baseId}-triangles`}
              size="sm"
              inputMode="numeric"
              value={triangles}
              placeholder="12–20000"
              onChange={(event) => setTriangles(event.currentTarget.value)}
            />
          </div>
          {parsedSize === null || parsedTriangles === null ? (
            <p className="w-full text-xs text-warning-foreground">
              <T>
                Size needs all three sides between 0.05 and 2048 studs; max triangles a whole number
                from 12 to 20000.
              </T>
            </p>
          ) : null}
        </div>
      ) : null}
      {prompt.trim() === "" ? null : <PromptPreview prompt={sent} />}
      <div>
        <NightshiftCommandButton
          size="sm"
          commands={commands}
          disabled={!ready}
          command={{
            type: "generateModel",
            projectId,
            name: name.trim() || "model",
            kind,
            prompt: prompt.trim() || "model",
            expectedPrompt: sent,
            ...(parsedSize ? { size: parsedSize } : {}),
            ...(parsedTriangles ? { maxTriangles: parsedTriangles } : {}),
          }}
          onSuccess={reset}
        >
          <T>Generate in the sandbox</T>
        </NightshiftCommandButton>
      </div>
    </Section>
  );
}

function ModelCard(props: {
  readonly entry: ModelEntry;
  readonly folder: string;
  readonly onOpen: () => void;
}) {
  const messages = useMessages();
  const { entry } = props;
  const version = currentVersion(entry);
  const picture = version ? modelViewPaths(props.folder, version)[0] : undefined;
  return (
    <li className="min-w-0">
      <button
        type="button"
        className="flex w-full min-w-0 flex-col gap-1 rounded-md border border-border p-2 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={props.onOpen}
      >
        {picture && version ? (
          <ModelPicture path={picture} label={entry.model.name} at={version.startedAt} />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
            <T>No picture</T>
          </div>
        )}
        <span className="truncate text-sm font-medium text-foreground">{entry.model.name}</span>
        <span className="text-xs text-muted-foreground">
          {messages(KIND_LABELS[entry.model.kind])}
          {" · "}
          <T>
            <Var>{entry.versionCount}</Var> versions
          </T>
        </span>
        {version ? <StateBadge state={version.state} /> : null}
      </button>
    </li>
  );
}

function VersionCard(props: {
  readonly entry: ModelEntry;
  readonly version: NightshiftModelVersion;
  readonly folder: string;
  readonly tab: NightshiftTabProps;
}) {
  const gt = useGT();
  const { entry, version, tab } = props;
  const inUse = entry.model.currentVersion === version.version;
  const canUse = version.state === "ready" && !inUse;
  // A version's instance path is stored only once Studio confirmed it.
  const canRetake = version.state === "ready" && version.instancePath !== undefined;
  const paths = modelViewPaths(props.folder, version);
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <span className="text-sm font-medium text-foreground">
          <T>
            Version <Var>{version.version}</Var>
          </T>
        </span>
        <StateBadge state={version.state} />
        {version.textureOnly ? (
          <Badge variant="outline">
            <T>Texture only</T>
          </Badge>
        ) : null}
        {inUse ? (
          <Badge variant="info">
            <T>In use</T>
          </Badge>
        ) : null}
        {version.pad === undefined ? null : (
          <Badge variant="outline">
            <T>
              Spot <Var>{version.pad + 1}</Var>
            </T>
          </Badge>
        )}
      </div>
      {paths.length > 0 ? (
        <div className="grid grid-cols-2 gap-1">
          {paths.map((path, i) => (
            <ModelPicture
              key={path}
              path={path}
              at={version.finishedAt ?? version.startedAt}
              label={gt`Version ${{ version: version.version }}, view ${{ view: version.views[i]!.name }}`}
            />
          ))}
        </div>
      ) : version.viewsNote ? (
        <p className="text-muted-foreground">{version.viewsNote}</p>
      ) : null}
      {version.padNote ? <p className="text-warning-foreground">{version.padNote}</p> : null}
      <p className="break-words text-foreground">{version.prompt}</p>
      {version.error ? (
        <p className="break-words text-warning-foreground">{version.error}</p>
      ) : null}
      {canUse || canRetake ? (
        <div className="flex flex-wrap gap-1">
          {canUse ? (
            <NightshiftCommandButton
              size="xs"
              variant="outline"
              commands={tab.commands}
              command={{
                type: "useModelVersion",
                projectId: tab.projectId,
                modelId: entry.model.id,
                version: version.version,
              }}
            >
              <T>Use this version</T>
            </NightshiftCommandButton>
          ) : null}
          {canRetake ? (
            <NightshiftCommandButton
              size="xs"
              variant="outline"
              commands={tab.commands}
              command={{
                type: "retakeModelPictures",
                projectId: tab.projectId,
                modelId: entry.model.id,
                version: version.version,
              }}
            >
              <T>Retake pictures</T>
            </NightshiftCommandButton>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ModelDetail(
  props: NightshiftTabProps & {
    readonly models: Models;
    readonly entry: ModelEntry;
    readonly onBack: () => void;
  },
) {
  const messages = useMessages();
  const { models, entry, commands, projectId } = props;
  const baseId = useId();
  const [change, setChange] = useState("");
  const [texture, setTexture] = useState("");
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const version = currentVersion(entry);
  const changePrompt = version ? changedPrompt(version, change, models.artDirection) : "";
  const texturePrompt = composeModelPrompt(texture.trim(), [], models.artDirection);
  const canRetexture =
    entry.model.kind === "mesh" && version?.state === "ready" && version.instancePath !== undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <Button size="xs" variant="outline" onClick={props.onBack}>
          <T>All models</T>
        </Button>
      </div>
      <Section title={<T>Model</T>}>
        <h4 className="text-base font-medium text-foreground">{entry.model.name}</h4>
        <p className="text-xs text-muted-foreground">
          {messages(KIND_LABELS[entry.model.kind])}
          {" · "}
          <T>
            Version <Var>{entry.model.currentVersion}</Var> in use
          </T>
        </p>
        {version?.instancePath ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <code className="break-all">{version.instancePath}</code>
            <Button
              size="xs"
              variant="outline"
              onClick={() => copyToClipboard(version.instancePath!, undefined)}
            >
              {isCopied ? <T>Copied</T> : <T>Copy instance path</T>}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Studio did not report an instance path for this version.</T>
          </p>
        )}
      </Section>
      {version?.attributes && version.attributes.length > 0 ? (
        <Section title={<T>Attributes you can change in Studio without regenerating</T>}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {version.attributes.map((attribute) => (
              <Fragment key={attribute.name}>
                <dt className="text-muted-foreground">{attribute.name}</dt>
                <dd className="break-words text-foreground">{attribute.value}</dd>
              </Fragment>
            ))}
          </dl>
        </Section>
      ) : null}
      {version ? (
        <Section title={<T>Change it</T>}>
          <Label htmlFor={`${baseId}-change`}>
            <T>What should change?</T>
          </Label>
          <Textarea
            id={`${baseId}-change`}
            size="sm"
            value={change}
            maxLength={300}
            onChange={(event) => setChange(event.currentTarget.value)}
          />
          {change.trim() === "" ? null : <PromptPreview prompt={changePrompt} />}
          <div className="flex flex-wrap gap-2">
            <NightshiftCommandButton
              size="sm"
              commands={commands}
              disabled={change.trim() === ""}
              command={{
                type: "changeModel",
                projectId,
                modelId: entry.model.id,
                change: change.trim() || "change",
                expectedPrompt: changePrompt,
              }}
              onSuccess={() => setChange("")}
            >
              <T>Make a new version</T>
            </NightshiftCommandButton>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                appendToComposer(
                  props.composerDraftTarget,
                  composeModelAgentRequest({
                    model: entry.model,
                    version,
                    sandbox: models.sandbox,
                    viewPaths: modelViewPaths(models.folder, version),
                    change,
                  }),
                )
              }
            >
              <T>Ask an agent to change it</T>
            </Button>
          </div>
        </Section>
      ) : null}
      {entry.model.kind === "mesh" && version ? (
        <Section title={<T>Re-texture</T>}>
          <Label htmlFor={`${baseId}-texture`}>
            <T>What should the surface look like?</T>
          </Label>
          <Textarea
            id={`${baseId}-texture`}
            size="sm"
            value={texture}
            maxLength={300}
            onChange={(event) => setTexture(event.currentTarget.value)}
          />
          {texture.trim() === "" ? null : <PromptPreview prompt={texturePrompt} />}
          {canRetexture ? null : (
            <p className="text-xs text-muted-foreground">
              <T>Re-texture needs a ready version with an instance path.</T>
            </p>
          )}
          <div>
            <NightshiftCommandButton
              size="sm"
              variant="outline"
              commands={commands}
              disabled={!canRetexture || texture.trim() === ""}
              command={{
                type: "retextureModel",
                projectId,
                modelId: entry.model.id,
                version: version.version,
                text: texture.trim() || "texture",
                expectedPrompt: texturePrompt,
              }}
              onSuccess={() => setTexture("")}
            >
              <T>Re-texture</T>
            </NightshiftCommandButton>
          </div>
        </Section>
      ) : null}
      <Section title={<T>Versions</T>}>
        <ul className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          {entry.versions.map((item) => (
            <VersionCard
              key={item.version}
              entry={entry}
              version={item}
              folder={models.folder}
              tab={props}
            />
          ))}
        </ul>
        {entry.versionCount > entry.versions.length ? (
          <p className="text-xs text-muted-foreground">
            <T>
              The newest <Var>{entry.versions.length}</Var> of <Var>{entry.versionCount}</Var>{" "}
              versions are shown.
            </T>
          </p>
        ) : null}
      </Section>
    </div>
  );
}

/** The models generated in the project's sandbox place, their versions and changes. */
export function ModelsView(props: NightshiftTabProps) {
  const models = props.state.models;
  const view = modelsTabView(models);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = models?.models.find((entry) => entry.model.id === selectedId);
  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      {models && view !== "no-sandbox" ? (
        <>
          <Header {...props} models={models} />
          <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            <p>
              <T>
                Sandbox: <Var>{models.sandbox!.name}</Var>
              </T>
              {models.sandboxStatus === "ok" ? null : (
                <span className="text-warning-foreground">
                  {" · "}
                  <T>Not open in Studio right now</T>
                </span>
              )}
            </p>
            <p>
              <T>Save the sandbox place in Studio to keep generated models.</T>
            </p>
            <p>
              <T>
                Each new version is moved to its own spot in the sandbox before its pictures, so
                versions do not overlap.
              </T>
            </p>
            {versionsWithoutSpot(models) > 0 ? (
              <div>
                <NightshiftCommandButton
                  size="xs"
                  variant="outline"
                  commands={props.commands}
                  command={{ type: "arrangeModels", projectId: props.projectId }}
                >
                  <T>Give every version its own spot</T>
                </NightshiftCommandButton>
              </div>
            ) : null}
            <ShowScript kind="arrange" />
            <p>
              <T>
                To use it, copy the model from the sandbox place into your game in Studio.
                Nightshift does not write to your game.
              </T>
            </p>
          </div>
        </>
      ) : null}
      {view === "no-sandbox" ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              <T>No sandbox place</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Nightshift builds and generates only in a scratch place you mark as the sandbox,
                never in your game. Open a scratch place in Studio, then mark it as the sandbox in
                the Studio tab.
              </T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={() => props.openTab("studio")}>
              <T>Go to the Studio tab</T>
            </Button>
          </EmptyContent>
        </Empty>
      ) : selected && models ? (
        <ModelDetail
          {...props}
          models={models}
          entry={selected}
          onBack={() => setSelectedId(null)}
        />
      ) : models ? (
        <>
          <NewModel {...props} models={models} />
          <Section title={<T>Library</T>}>
            {view === "empty" ? (
              <p className="text-sm text-muted-foreground">
                <T>No models yet. Generate one above.</T>
              </p>
            ) : (
              <ul className="grid min-w-0 grid-cols-2 gap-2">
                {models.models.map((entry) => (
                  <ModelCard
                    key={entry.model.id}
                    entry={entry}
                    folder={models.folder}
                    onOpen={() => setSelectedId(entry.model.id)}
                  />
                ))}
              </ul>
            )}
          </Section>
        </>
      ) : null}
    </div>
  );
}
