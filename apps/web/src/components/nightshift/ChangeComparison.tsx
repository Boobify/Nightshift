import type { NightshiftChangeRecord, NightshiftCheckRun } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId, type ReactNode } from "react";

import type { changeComparison } from "./changes.logic";
import { CHECK_STATE_LABELS } from "./nightshiftLabels";
import type { NightshiftEnabledState } from "./NightshiftPanel";

export const VERDICT_LABELS = {
  improved: msg({ context: "comparison verdict" })`Improved`,
  regressed: msg({ context: "comparison verdict" })`Regressed`,
  unchanged: msg({ context: "comparison verdict" })`Unchanged`,
  added: msg({ context: "comparison verdict" })`Added`,
  removed: msg({ context: "comparison verdict" })`Removed`,
  "not-comparable": msg("Not comparable: different environments"),
};

const valueText = (run: NightshiftCheckRun) =>
  run.value === undefined ? null : `${run.value.toFixed(1)} ${run.units ?? ""}`.trimEnd();

function RunCell(props: { readonly run: NightshiftCheckRun | undefined }) {
  const messages = useMessages();
  const { run } = props;
  if (!run) {
    return (
      <span className="text-muted-foreground">
        <T>No run</T>
      </span>
    );
  }
  const value = valueText(run);
  return (
    <span className="flex flex-col">
      <span>
        {messages(CHECK_STATE_LABELS[run.state])}
        {value ? ` · ${value}` : null}
      </span>
      <code className="text-muted-foreground">{run.id.slice(0, 8)}</code>
    </span>
  );
}

function SubHeading(props: { readonly id: string; readonly children: ReactNode }) {
  return (
    <h5 id={props.id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {props.children}
    </h5>
  );
}

/** The recorded runs before and after a change, side by side; earlier evidence stays linked by id. */
export function ChangeComparison(props: {
  readonly record: NightshiftChangeRecord;
  readonly state: NightshiftEnabledState;
  readonly comparison: Exclude<NonNullable<ReturnType<typeof changeComparison>>, "not-loaded">;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const { comparison, state } = props;
  const titleOf = (ruleId: string) =>
    state.rules.find((rule) => rule.id === ruleId)?.title ?? ruleId;
  const subjectOf = (subjectId: string | undefined) =>
    subjectId === undefined
      ? ""
      : (state.scene?.objects.find((o) => o.id === subjectId)?.name ?? subjectId);

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <T>Before / after</T>
      </h4>
      {props.record.status === "reverted" ? (
        <p className="text-xs text-warning-foreground">
          <T>Restored: the after column describes a state that is no longer current</T>
        </p>
      ) : null}
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full text-start text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pe-2 text-start font-medium">
                <T>Check</T>
              </th>
              <th scope="col" className="py-1 pe-2 text-start font-medium">
                <T>Before</T>
              </th>
              <th scope="col" className="py-1 pe-2 text-start font-medium">
                <T>After</T>
              </th>
              <th scope="col" className="py-1 pe-2 text-start font-medium">
                <T>Change</T>
              </th>
              <th scope="col" className="py-1 text-start font-medium">
                <T>Verdict</T>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-foreground">
            {comparison.rows.map((row) => {
              const units = row.after?.units ?? row.before?.units ?? "";
              const delta =
                row.delta === undefined
                  ? gt`not comparable`
                  : `${row.delta > 0 ? "+" : ""}${row.delta.toFixed(1)} ${units}`.trimEnd();
              return (
                <tr key={`${row.ruleId}\u0000${row.subjectId ?? ""}`} className="align-top">
                  <th scope="row" className="py-1 pe-2 text-start font-normal">
                    {titleOf(row.ruleId)}
                    {row.subjectId ? (
                      <span className="block text-muted-foreground">
                        {subjectOf(row.subjectId)}
                      </span>
                    ) : null}
                  </th>
                  <td className="py-1 pe-2">
                    <RunCell run={row.before} />
                  </td>
                  <td className="py-1 pe-2">
                    <RunCell run={row.after} />
                  </td>
                  <td className="py-1 pe-2 tabular-nums">{delta}</td>
                  <td className="py-1">{messages(VERDICT_LABELS[row.verdict])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <SubHeading id={`${id}-unrelated`}>
        <T>Unrelated regressions</T>
      </SubHeading>
      {comparison.unrelated.length === 0 ? (
        <p className="text-xs text-foreground">
          <T>None found</T>
        </p>
      ) : (
        <ul aria-labelledby={`${id}-unrelated`} className="list-disc ps-4 text-xs text-foreground">
          {comparison.unrelated.map((row) => (
            <li key={`${row.ruleId}\u0000${row.subjectId ?? ""}`}>
              {[titleOf(row.ruleId), subjectOf(row.subjectId)].filter(Boolean).join(" · ")}
            </li>
          ))}
        </ul>
      )}

      <SubHeading id={`${id}-missing`}>
        <T>Still missing</T>
      </SubHeading>
      {comparison.stillMissing.length === 0 ? (
        <p className="text-xs text-foreground">
          <T>Every check has a result after this change.</T>
        </p>
      ) : (
        <ul
          aria-labelledby={`${id}-missing`}
          className="flex flex-col gap-1 text-xs text-foreground"
        >
          {comparison.stillMissing.map((run) => (
            <li key={run.id}>
              <span className="font-medium">{titleOf(run.ruleId)}</span>
              {": "}
              {run.missing.join("; ") || gt`not observed`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
