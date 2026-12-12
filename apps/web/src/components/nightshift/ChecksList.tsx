import type { NightshiftCheckRun, NightshiftCheckState } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";
import {
  BanIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  HistoryIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { CHECK_STATE_LABELS, howObtained } from "./nightshiftLabels";
import type { checkRows } from "./today.logic";

const STATE_ICONS = {
  pass: { Icon: CircleCheckIcon, className: "text-success" },
  fail: { Icon: CircleXIcon, className: "text-destructive" },
  unknown: { Icon: CircleHelpIcon, className: "text-muted-foreground" },
  blocked: { Icon: BanIcon, className: "text-warning" },
  stale: { Icon: HistoryIcon, className: "text-warning" },
} satisfies Record<NightshiftCheckState, { Icon: LucideIcon; className: string }>;

export function ValueAgainstTarget({ run }: { readonly run: NightshiftCheckRun }) {
  const gt = useGT();
  if (run.value === undefined) return null;
  const value = run.value.toFixed(1);
  const units = run.units ?? "";
  if (!run.target) return <>{gt`${{ value }} ${{ units }}`}</>;
  const target = run.target.value;
  const max = run.target.max ?? target;
  return (
    <>
      {run.target.op === ">="
        ? gt`${{ value }} ${{ units }} against a target of at least ${{ target }} ${{ units }}`
        : run.target.op === "<="
          ? gt`${{ value }} ${{ units }} against a target of at most ${{ target }} ${{ units }}`
          : gt`${{ value }} ${{ units }} against a target between ${{ target }} and ${{ max }} ${{ units }}`}
    </>
  );
}

/** One row per rule and subject, its state always spelled out next to the icon. */
export function ChecksList(props: {
  readonly rows: ReturnType<typeof checkRows>;
  /** Controls at the end of a row, such as showing its subject on the map. */
  readonly renderActions?: ((row: ReturnType<typeof checkRows>[number]) => ReactNode) | undefined;
}) {
  const messages = useMessages();
  if (props.rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>No checks have run on this scene yet.</T>
      </p>
    );
  }
  return (
    <ul className="flex min-w-0 flex-col divide-y divide-border">
      {props.rows.map((row) => {
        const { key, run, title, state } = row;
        const { Icon, className } = STATE_ICONS[state];
        return (
          <li key={key} data-check-state={state} className="flex min-w-0 gap-2 py-2">
            <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-medium text-foreground">
                  {messages(CHECK_STATE_LABELS[state])}
                </span>
                <span className="text-foreground">
                  {title}
                  {run.subjectId ? ` · ${run.subjectId}` : null}
                  {run.variant ? ` · ${run.variant}` : null}
                </span>
              </p>
              {run.value !== undefined ? (
                <p data-numeric className="text-xs text-foreground">
                  <ValueAgainstTarget run={run} />
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">{howObtained(run, messages)}</p>
              {state === "stale" ? (
                <p className="text-xs text-warning-foreground">
                  <T>Stale: something it depends on changed since this was measured</T>
                </p>
              ) : null}
              {(state === "unknown" || state === "blocked") && run.missing.length > 0 ? (
                <ul className="list-disc ps-4 text-xs text-muted-foreground">
                  {run.missing.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {props.renderActions ? (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {props.renderActions(row)}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
