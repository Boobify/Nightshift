import { fixedScriptText, type FixedScriptKind } from "@t3tools/shared/nightshift/fixedScripts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import type { NightshiftTabProps } from "./NightshiftPanel";

/** The exact Luau Nightshift may send, behind a disclosure. */
export function ShowScript(props: { readonly kind: FixedScriptKind }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        <T>Show the script</T>
      </summary>
      <pre className="mt-1 max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-2xs leading-snug">
        {fixedScriptText(props.kind)}
      </pre>
    </details>
  );
}

/** The Studio tab's opt-in for Roblox pathfinding route times, and the map check. */
export function PathScriptSection(props: NightshiftTabProps) {
  const gt = useGT();
  const { state, commands, projectId } = props;
  const allowed = state.project.allowPathScript === true;
  const [confirming, setConfirming] = useState(false);
  const checked = useRelativeTimeState(state.mapCheck?.checkedAt ?? null);
  const speed = state.scene?.speed ?? 16;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <T>Route times</T>
      </h3>
      <p className="text-xs text-muted-foreground">
        <T>
          A captured place has no walkable graph, so route times are straight-line lower bounds:
          they can fail a target but never pass it. Roblox's own path solver can do both.
        </T>
      </p>
      <label className="flex min-w-0 items-start gap-2 text-sm text-foreground">
        <Switch
          size="sm"
          checked={allowed}
          disabled={!commands.canWrite || commands.pending !== null}
          onCheckedChange={(next) => {
            if (next) setConfirming(true);
            else void commands.run({ type: "setPathScript", projectId, allow: false });
          }}
          aria-label={gt`Let Nightshift run its own path-measuring script in the game place`}
        />
        <span>
          <T>Let Nightshift run its own path-measuring script in the game place</T>
        </span>
      </label>
      <p className="text-xs text-muted-foreground">
        {gt`Times use Roblox pathfinding at ${{ speed }} studs/s: ignores doors, hazards, interactions and other players. Only on the bound place, in Edit mode, when you run the checks.`}
      </p>
      <ShowScript kind="paths" />
      {allowed ? (
        <div className="flex min-w-0 flex-col items-start gap-1 text-xs">
          <NightshiftCommandButton
            size="xs"
            variant="outline"
            commands={commands}
            command={{ type: "checkMapChanges", projectId }}
          >
            <T>Check for map changes</T>
          </NightshiftCommandButton>
          <p className="text-muted-foreground">
            {state.mapCheck && checked.status === "relative" ? (
              <T>
                Map last read <Var>{checked.label}</Var>: <Var>{state.mapCheck.parts}</Var> parts
                that can collide. Nightshift cannot see wall changes by itself.
              </T>
            ) : (
              <T>The map has not been read yet. Nightshift cannot see wall changes by itself.</T>
            )}
          </p>
        </div>
      ) : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Let Nightshift measure paths in the game place?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This runs a fixed script in Studio that reads the map and computes paths. It
                creates, changes and saves nothing.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            <ShowScript kind="paths" />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <NightshiftCommandButton
              commands={commands}
              command={{ type: "setPathScript", projectId, allow: true }}
              onSuccess={() => setConfirming(false)}
            >
              <T>Allow the path script</T>
            </NightshiftCommandButton>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
