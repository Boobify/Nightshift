import type { NightshiftRecommendation } from "@t3tools/contracts";
import { snapshotRuns, staleCause } from "@t3tools/shared/nightshift/checks";
import { composeFixRequest } from "@t3tools/shared/nightshift/fixRequest";
import { fastestRoute } from "@t3tools/shared/nightshift/route";
import { T, Var } from "gt-react";
import { useId, useRef, useState } from "react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { dispatchSnapShotComposerFocus } from "../../lib/desktopSnapShot";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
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
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { appendToComposer } from "./nightshiftComposer";
import type { NightshiftEnabledState } from "./NightshiftPanel";

function initialRequest(state: NightshiftEnabledState, recommendation: NightshiftRecommendation) {
  const { scene, sceneRevision } = state;
  const run = snapshotRuns(state).find((candidate) => candidate.id === recommendation.runIds[0]);
  const rule = run && state.rules.find((candidate) => candidate.id === run.ruleId);
  if (!scene || sceneRevision === null || !run || !rule) return null;
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const text = composeFixRequest({
    project: state.project,
    scene,
    sceneRevision,
    run,
    rule,
    route: spawn && run.subjectId ? fastestRoute(scene, spawn.id, run.subjectId) : null,
    generatedAt: new Date().toISOString(),
    staleness: state,
  });
  // A run from an older layout, or from before scripts or tunables changed, is not current.
  const cause = staleCause(run, sceneRevision, state);
  const stale =
    cause === null
      ? null
      : { cause, measured: run.sceneRevision.slice(0, 8), current: sceneRevision.slice(0, 8) };
  return { text, stale };
}

/** Turns a finding into an editable request in the composer. It never sends anything. */
export function PlanFixDialog(props: {
  readonly state: NightshiftEnabledState;
  readonly recommendation: NightshiftRecommendation | null;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onClose: () => void;
}) {
  const added = useRef(false);
  return (
    <Dialog
      open={props.recommendation !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (open || !added.current) return;
        added.current = false;
        dispatchSnapShotComposerFocus();
      }}
    >
      <DialogPopup className="max-w-2xl">
        {props.recommendation ? (
          <PlanFixBody
            key={props.recommendation.key}
            state={props.state}
            recommendation={props.recommendation}
            onAdd={(text) => {
              appendToComposer(props.composerDraftTarget, text);
              added.current = true;
              props.onClose();
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function PlanFixBody(props: {
  readonly state: NightshiftEnabledState;
  readonly recommendation: NightshiftRecommendation;
  readonly onAdd: (text: string) => void;
}) {
  const id = useId();
  const [initial] = useState(() => initialRequest(props.state, props.recommendation));
  const [text, setText] = useState(initial?.text ?? "");
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Plan a fix</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Edit the request, then add it to the composer. Nothing is sent until you press send in
            the composer.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {initial === null ? (
          <p className="text-sm text-muted-foreground">
            <T>This finding has no measured run on the current scene to plan from.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {initial.stale ? (
              <Alert variant="warning" size="compact">
                <AlertDescription>
                  {initial.stale.cause === "geometry" ? (
                    <T>
                      Stale: this run was measured at scene revision{" "}
                      <Var>{initial.stale.measured}</Var>, before the geometry changed (current
                      revision <Var>{initial.stale.current}</Var>). Rerun the check before relying
                      on it.
                    </T>
                  ) : initial.stale.cause === "scripts" ? (
                    <T>
                      Stale: scripts changed since this run was measured. Rerun or re-record the
                      check before relying on it.
                    </T>
                  ) : initial.stale.cause === "walls" ? (
                    <T>
                      Stale: walls or other parts changed since this was measured. Rerun the checks
                      before relying on it.
                    </T>
                  ) : (
                    <T>
                      Stale: tunables changed since this run was measured. Rerun or re-record the
                      check before relying on it.
                    </T>
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
            <Label htmlFor={`${id}-request`}>
              <T>Request</T>
            </Label>
            <Textarea
              id={`${id}-request`}
              rows={16}
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-describedby={`${id}-wait`}
            />
            <p id={`${id}-wait`} className="text-xs text-muted-foreground">
              <T>
                Why not add a long wait? It would reach the number without adding a decision: the
                timer gets padded, and the thief and the guard both feel it as dead time.
              </T>
            </p>
          </div>
        )}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        {initial === null ? null : (
          <Button disabled={text.trim().length === 0} onClick={() => props.onAdd(text)}>
            <T>Add to composer</T>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
