import type { NightshiftSceneView, NightshiftViewName, ProjectId } from "@t3tools/contracts";
import { viewMarks } from "@t3tools/shared/nightshift/sceneViews";
import { msg, T, useGT, useMessages } from "gt-react";
import { use, useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { MediaLibraryContext } from "./MediaLibrary";
import type { NightshiftEnabledState } from "./NightshiftPanel";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import { PICTURES_NEED_VISIBLE_STUDIO } from "./nightshiftLabels";
import { ROLE_LABELS } from "./PlanLegend";

const VIEW_LABELS = {
  top: msg({ context: "picture view" })`Top down`,
  "north-east": msg({ context: "picture view" })`From the north-east`,
  "south-east": msg({ context: "picture view" })`From the south-east`,
  "south-west": msg({ context: "picture view" })`From the south-west`,
  "north-west": msg({ context: "picture view" })`From the north-west`,
} satisfies Record<NightshiftViewName, unknown>;

type Views = NonNullable<NightshiftEnabledState["views"]>;

/** One picture with its numbered marks drawn over it; only the large picture's marks are buttons. */
function Picture(props: {
  readonly views: Views;
  readonly view: NightshiftSceneView;
  readonly selectedId: string | null;
  readonly onSelect?: ((objectId: string) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, threadId } = use(MediaLibraryContext);
  const { view, views } = props;
  const asset = useAssetUrlState(
    environmentId,
    { _tag: "media-file", threadId, path: `${views.folder}/${view.file}` },
    views.manifest.capturedAt,
  );
  const marks = viewMarks(view, views.manifest.labels);
  const label = messages(VIEW_LABELS[view.name]);
  return (
    <div
      className="relative w-full overflow-hidden rounded-md border border-border bg-muted"
      style={{ aspectRatio: `${view.width} / ${view.height}` }}
    >
      {asset._tag === "Success" ? (
        <img src={asset.url} alt={label} className="absolute inset-0 size-full" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          {label}
        </span>
      )}
      {marks.map((mark) => {
        const style = {
          left: `${(mark.x / view.width) * 100}%`,
          top: `${(mark.y / view.height) * 100}%`,
        };
        const className = cn(
          "absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-background bg-foreground font-semibold text-background tabular-nums shadow-sm",
          props.onSelect
            ? "min-w-5 px-1 text-xs leading-5"
            : "min-w-3.5 px-0.5 text-3xs leading-3.5",
          mark.objectId === props.selectedId &&
            "bg-nightshift-decision ring-2 ring-nightshift-decision",
        );
        return props.onSelect ? (
          <button
            key={mark.number}
            type="button"
            className={className}
            style={style}
            aria-pressed={mark.objectId === props.selectedId}
            aria-label={gt`Number ${{ number: mark.number }}: ${{ name: mark.name }}, ${{ role: messages(ROLE_LABELS[mark.role]) }}`}
            onClick={() => props.onSelect?.(mark.objectId)}
          >
            {mark.number}
          </button>
        ) : (
          <span
            key={mark.number}
            aria-hidden
            className={cn(className, "pointer-events-none")}
            style={style}
          >
            {mark.number}
          </span>
        );
      })}
    </div>
  );
}

/** The Game map's Picture mode: Studio's pictures of the scene with numbered marks over them. */
export function ScenePictures(props: {
  readonly state: NightshiftEnabledState;
  readonly projectId: ProjectId;
  readonly commands: NightshiftCommands;
  readonly selectedId: string | null;
  readonly onSelect: (objectId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { state } = props;
  const [shown, setShown] = useState<NightshiftViewName>("top");
  if (state.scene?.sample) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Pictures need a place captured from Studio</T>
      </p>
    );
  }
  const views = state.views;
  const capture = (
    <>
      <NightshiftCommandButton
        commands={props.commands}
        command={{ type: "captureViews", projectId: props.projectId }}
        size="sm"
        variant="outline"
      >
        <T>Capture views</T>
      </NightshiftCommandButton>
      <span className="text-xs text-muted-foreground">
        {messages(PICTURES_NEED_VISIBLE_STUDIO)}
      </span>
    </>
  );
  if (!views || views.manifest.views.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>No pictures yet</T>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <EmptyDescription>
            <T>
              Bind the place in the Studio tab, keep Studio in Edit mode, then capture views. Studio
              takes one picture from above and four from the corners.
            </T>
          </EmptyDescription>
          {capture}
        </EmptyContent>
      </Empty>
    );
  }
  const { manifest } = views;
  const main = manifest.views.find((view) => view.name === shown) ?? manifest.views[0]!;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {capture}
        <span className="text-xs text-muted-foreground">
          {gt`Captured ${{ at: new Date(manifest.capturedAt).toLocaleString() }}`}
        </span>
        {manifest.sceneRevision !== state.sceneRevision ? (
          <Badge variant="warning" size="sm">
            <T>STALE</T>
          </Badge>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        <T>Label positions are computed, not read from Studio</T>
      </p>
      <figure className="flex min-w-0 flex-col gap-1">
        <Picture
          views={views}
          view={main}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
        />
        <figcaption className="text-xs text-muted-foreground">
          {messages(VIEW_LABELS[main.name])}
          {main.name === "top" ? (
            <>
              {" · "}
              <T>North (−Z) is up, east (+X) is right</T>
            </>
          ) : null}
        </figcaption>
      </figure>
      <ul className="grid grid-cols-5 gap-1.5" aria-label={gt`Views`}>
        {manifest.views.map((view) => (
          <li key={view.name}>
            <button
              type="button"
              className="block w-full rounded-md p-0.5 aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-inset"
              aria-pressed={view.name === main.name}
              aria-label={messages(VIEW_LABELS[view.name])}
              onClick={() => setShown(view.name)}
            >
              <Picture views={views} view={view} selectedId={props.selectedId} />
            </button>
          </li>
        ))}
      </ul>
      <section className="flex min-w-0 flex-col gap-1">
        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>Labels</T>
        </h3>
        <ul className="flex flex-col text-xs">
          {manifest.labels.map((label) => (
            <li key={label.number}>
              <button
                type="button"
                className="flex w-full min-w-0 items-baseline gap-2 rounded-sm px-1 py-0.5 text-start hover:bg-accent aria-pressed:bg-accent"
                aria-pressed={label.objectId === props.selectedId}
                onClick={() => props.onSelect(label.objectId)}
              >
                <span className="w-7 shrink-0 font-semibold tabular-nums">#{label.number}</span>
                <span className="min-w-0 truncate text-foreground">{label.name}</span>
                <span className="text-muted-foreground">{messages(ROLE_LABELS[label.role])}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
