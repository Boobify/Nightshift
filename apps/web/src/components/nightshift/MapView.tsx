import type {
  NightshiftCapabilityRow,
  NightshiftEvidenceBasis,
  NightshiftSceneObject,
} from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { effectiveState, snapshotRuns, staleCause } from "@t3tools/shared/nightshift/checks";
import { fastestRoute } from "@t3tools/shared/nightshift/route";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ChecksList } from "./ChecksList";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { useNightshiftPanelStore, useNightshiftView } from "./nightshiftPanelStore";
import { SavePlanToMedia } from "./MediaLibrary";
import { AskButton } from "./AskAboutThis";
import { useNightshiftSelectionStore } from "./selection";
import { PinPlanScreenshot, PinToThread } from "./PinToThread";
import { PlanLegend, ROLE_LABELS } from "./PlanLegend";
import { ScenePictures } from "./ScenePictures";
import { ScenePlan } from "./ScenePlan";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { measuredPath, routeLegs, sliceScene } from "./scenePlan.logic";

import { checkRows } from "./today.logic";

const BASIS_LABELS = {
  "design-goal": msg("Design goal"),
  "user-report": msg("User report"),
  observed: msg({ context: "evidence basis" })`Observed`,
  proposed: msg({ context: "evidence basis" })`Proposed`,
  verified: msg({ context: "evidence basis" })`Verified`,
} satisfies Record<NightshiftEvidenceBasis, unknown>;

// Client labels for the selection capability; the server's note is English data, not UI copy.
const SELECT_REASONS = {
  native: msg("Nightshift cannot select in Studio in this build."),
  agent: msg("Only an agent session can select in Studio."),
  manual: msg("Select it in Studio yourself."),
  unsupported: msg("No tool on this Studio connection selects an instance."),
  unknown: msg("Unknown until Studio is connected."),
} satisfies Record<NightshiftCapabilityRow["support"], unknown>;
const ALL_LEVELS = "all";

function Field(props: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 wrap-anywhere text-foreground">{props.children}</dd>
    </>
  );
}

export function MapView(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const baseId = useId();
  const { state, threadRef } = props;
  const { selectedObjectId } = useNightshiftView(threadRef);
  const [slice, setSlice] = useState({ sceneId: state.scene?.id, level: ALL_LEVELS });
  const [mode, setMode] = useState<"plan" | "picture">("plan");
  const plan = useRef<SVGSVGElement>(null);
  const scene = state.scene;
  // A slice belongs to the scene it was picked on; a new scene starts at all heights.
  const level = slice.sceneId === scene?.id ? slice.level : ALL_LEVELS;

  if (scene === null) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>No scene to map yet</T>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <EmptyDescription>
            <T>Load the sample from Today to see a scene here.</T>
          </EmptyDescription>
          <Button size="sm" variant="outline" onClick={() => props.openTab("today")}>
            <T>Go to Today</T>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const levels = [
    ...new Set(scene.objects.flatMap((o) => (o.elevation === null ? [] : [o.elevation]))),
  ].toSorted((a, b) => a - b);
  const selected = scene.objects.find((o) => o.id === selectedObjectId) ?? null;

  // The route is recomputed from the current geometry every render, never read from a stored run.
  const jewel =
    selected?.role === "jewel" ? selected : scene.objects.find((o) => o.role === "jewel");
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const path = jewel && spawn ? fastestRoute(scene, spawn.id, jewel.id)?.path : undefined;
  const route = jewel && path ? routeLegs(scene, path, jewel.pickupSeconds ?? 0) : null;
  // The plan leaves out a route or a change that touches an object the slice hides.
  const { shown, routeShown, ghosts } = sliceScene(
    scene,
    level === ALL_LEVELS ? null : level,
    state.changes,
    path,
  );
  const shownRoute = routeShown ? route : null;
  // Roblox's measured path to the jewel, when the path script timed it.
  const measured = jewel ? measuredPath(state.latestByCheck, state.rules, scene, jewel.id) : null;
  const measuredStale =
    measured !== null &&
    (state.sceneRevision === null ||
      effectiveState(measured.run, state.sceneRevision, state) === "stale");
  const measuredShown =
    measured &&
    spawn &&
    jewel &&
    [spawn.id, jewel.id].every((id) => shown.objects.some((o) => o.id === id))
      ? {
          points: measured.points,
          label: measuredStale
            ? gt`Roblox pathfinding (stale): ${{ seconds: measured.seconds.toFixed(1) }} s`
            : gt`Roblox pathfinding: ${{ seconds: measured.seconds.toFixed(1) }} s`,
        }
      : null;
  const selectedRows = selected
    ? checkRows({
        rules: state.rules,
        runs: snapshotRuns(state),
        invalidations: state.invalidations,
        sceneId: scene.id,
        sceneRevision: state.sceneRevision,
      }).filter((row) => row.run.subjectId === selected.id)
    : [];
  // Selecting on the map is also what the Ask bar asks about.
  const select = (id: string) => {
    useNightshiftPanelStore.getState().setView(threadRef, { selectedObjectId: id });
    if (state.sceneRevision !== null) {
      useNightshiftSelectionStore.getState().select(threadRef, {
        reference: formatRef({ kind: "object", id: [id], at: state.sceneRevision }),
      });
    }
  };

  const modeSwitch = (
    <ToggleGroup
      aria-label={gt`Map view`}
      value={[mode]}
      onValueChange={(values) => {
        const next = values[0];
        if (next === "plan" || next === "picture") setMode(next);
      }}
    >
      <Toggle value="plan">
        <T>Plan</T>
      </Toggle>
      <Toggle value="picture">
        <T>Picture</T>
      </Toggle>
    </ToggleGroup>
  );
  const details = selected ? (
    <ObjectDetails
      object={selected}
      rows={selectedRows}
      pin={
        <PinToThread
          state={state}
          items={[
            { kind: "object", object: selected },
            ...selectedRows.map(({ run, state: runState }) => ({
              kind: "run" as const,
              run,
              state: runState,
              staleCause:
                state.sceneRevision === null ? null : staleCause(run, state.sceneRevision, state),
            })),
          ]}
          composerDraftTarget={props.composerDraftTarget}
        />
      }
      baseId={baseId}
      roleLabel={messages(ROLE_LABELS[selected.role])}
      selectReason={messages(
        SELECT_REASONS[
          state.studio.capabilities.find((row) => row.capability === "selection")?.support ??
            "unknown"
        ],
      )}
      basisLabel={messages(BASIS_LABELS[selected.basis])}
    />
  ) : (
    <p className="text-sm text-muted-foreground">
      <T>Select an object on the map to see its details.</T>
    </p>
  );

  if (mode === "picture") {
    return (
      <div className="flex min-w-0 flex-col gap-4 p-3">
        {modeSwitch}
        <ScenePictures
          state={state}
          projectId={props.projectId}
          commands={props.commands}
          selectedId={selectedObjectId}
          onSelect={select}
        />
        {details}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4 p-3">
      {modeSwitch}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          value={level}
          disabled={levels.length === 0}
          onValueChange={(value) => setSlice({ sceneId: scene.id, level: value ?? ALL_LEVELS })}
        >
          <SelectTrigger
            size="sm"
            className="w-40"
            aria-label={gt`Elevation slice`}
            aria-describedby={levels.length === 0 ? `${baseId}-levels` : undefined}
          >
            <SelectValue>
              {level === ALL_LEVELS ? gt`All heights` : gt`At ${{ level }} studs`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL_LEVELS}>{gt`All heights`}</SelectItem>
            {levels.map((value) => (
              <SelectItem key={value} value={String(value)}>
                {gt`At ${{ level: value }} studs`}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {levels.length === 0 ? (
          <p id={`${baseId}-levels`} className="text-xs text-muted-foreground">
            <T>No elevation captured for this scene</T>
          </p>
        ) : null}
        <PinPlanScreenshot plan={plan} composerDraftTarget={props.composerDraftTarget} />
        <SavePlanToMedia
          plan={plan}
          commands={props.commands}
          projectId={props.projectId}
          sceneId={scene.id}
        />
      </div>

      <ScenePlan
        ref={plan}
        // A new scene or slice opens fitted to what it shows.
        key={`${scene.id}:${level}`}
        scene={shown}
        route={shownRoute}
        measuredPath={measuredShown}
        ghosts={ghosts}
        selectedId={selectedObjectId}
        onSelect={select}
      />

      {route && jewel && state.sceneRevision !== null ? (
        <AskButton
          reference={formatRef({
            kind: "route",
            id: [scene.id, jewel.id],
            at: state.sceneRevision,
          })}
          name={gt`Route to ${{ name: jewel.name }}`}
        />
      ) : null}
      {route && jewel ? (
        <p className="text-xs text-foreground">
          <T>
            Estimated route (simulated) to <Var>{jewel.name}</Var>:{" "}
            <Var>{route.legs.map((leg) => `${leg.seconds.toFixed(1)} s`).join(" + ")}</Var>, then{" "}
            <Var>{route.pickupSeconds.toFixed(1)}</Var> s to pick it up, about{" "}
            <Var>{route.totalSeconds.toFixed(1)}</Var> s in all. Recomputed from the current
            geometry; not a recorded run.
          </T>
        </p>
      ) : jewel && measured ? (
        <p className="text-xs text-foreground">
          {gt`Roblox pathfinding to ${{ name: jewel.name }} (dashed; the dotted line is straight): ${{ length: measured.length.toFixed(1) }} studs, ${{ seconds: measured.seconds.toFixed(1) }} s at ${{ speed: measured.run.walkSpeed ?? 0 }} studs/s. It ignores doors, hazards, interactions and other players.`}
          {measuredStale ? (
            <span className="text-warning-foreground">
              {" "}
              <T>Stale: measure again before trusting it.</T>
            </span>
          ) : null}
        </p>
      ) : jewel ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No walkable route from a spawn point to <Var>{jewel.name}</Var>.
          </T>
        </p>
      ) : null}

      {scene.gaps.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Geometry gaps</T>
          </h3>
          <ul className="list-disc ps-4 text-xs text-foreground">
            {scene.gaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <PlanLegend scene={shown} hasRoute={shownRoute !== null} ghosts={ghosts} />

      {details}
    </div>
  );
}

function ObjectDetails(props: {
  readonly object: NightshiftSceneObject;
  readonly rows: ReturnType<typeof checkRows>;
  readonly pin: ReactNode;
  readonly baseId: string;
  readonly roleLabel: string;
  readonly basisLabel: string;
  /** Why `Select in Studio` is unavailable, from the selection capability row. */
  readonly selectReason: string;
}) {
  const { object } = props;
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby={`${props.baseId}-name`}>
      <h3 id={`${props.baseId}-name`} className="text-sm font-medium text-foreground">
        {object.name}
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <Field label={<T>Role</T>}>
          {props.roleLabel}
          {object.roleInferred ? (
            <span className="text-muted-foreground">
              {" "}
              <T>(guessed from the name)</T>
            </span>
          ) : null}
        </Field>
        <Field label={<T>ID</T>}>
          <code>{object.id}</code>
        </Field>
        <Field label={<T>Position</T>}>
          <T>
            <Var>{object.position[0]}</Var>, <Var>{object.position[1]}</Var> studs
          </T>
        </Field>
        <Field label={<T>Elevation</T>}>
          {object.elevation === null ? (
            <T>Not captured</T>
          ) : (
            <T>
              <Var>{object.elevation}</Var> studs
            </T>
          )}
        </Field>
        <Field label={<T>Studio path</T>}>
          {object.instancePath ? <code>{object.instancePath}</code> : <T>Not linked</T>}
        </Field>
        <Field label={<T>Evidence basis</T>}>{props.basisLabel}</Field>
      </dl>
      <div className="flex">{props.pin}</div>
      <div className="flex flex-col items-start gap-1">
        <Button size="sm" variant="outline" disabled aria-describedby={`${props.baseId}-studio`}>
          <T>Select in Studio</T>
        </Button>
        <p id={`${props.baseId}-studio`} className="text-xs text-muted-foreground">
          {props.selectReason}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>Checks about this object</T>
        </h4>
        {props.rows.length > 0 ? (
          <ChecksList rows={props.rows} />
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>No check is about this object.</T>
          </p>
        )}
      </div>
    </section>
  );
}
