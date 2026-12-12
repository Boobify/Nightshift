import type {
  NightshiftPlaytest,
  NightshiftPlaytestEvent,
  NightshiftScenario,
} from "@t3tools/contracts";
import { environmentKey } from "@t3tools/shared/nightshift/checks";

type Side = NightshiftPlaytestEvent["side"];

/** The indices of the events on the chosen sides whose text contains the query. */
export function filterEvents(
  events: ReadonlyArray<NightshiftPlaytestEvent>,
  filter: { readonly sides: ReadonlySet<Side>; readonly query: string },
) {
  const query = filter.query.trim().toLowerCase();
  const indices: number[] = [];
  events.forEach((event, index) => {
    if (
      filter.sides.has(event.side) &&
      (query === "" || event.text.toLowerCase().includes(query))
    ) {
      indices.push(index);
    }
  });
  return indices;
}

export interface TimelineMark {
  readonly t: number;
  readonly kind: "step" | "assertion";
  readonly id: string;
  readonly outcome: string;
  readonly label: string;
}

const offset = (playtest: NightshiftPlaytest, at: string) =>
  Math.max(0, Date.parse(at) - Date.parse(playtest.startedAt));
const durationOf = (playtest: NightshiftPlaytest) =>
  playtest.finishedAt === undefined ? null : offset(playtest, playtest.finishedAt);

/** Step and assertion outcomes as marks on the session's timeline, in time order. */
export function timelineMarks(playtest: NightshiftPlaytest): TimelineMark[] {
  const steps = playtest.steps.map((step) => ({
    t: offset(playtest, step.at),
    kind: "step" as const,
    id: step.stepId,
    outcome: step.outcome,
    label: playtest.scenario.steps.find((s) => s.id === step.stepId)?.instruction ?? step.stepId,
  }));
  const assertions = playtest.assertions.map((assertion) => ({
    t: offset(playtest, assertion.at),
    kind: "assertion" as const,
    id: assertion.assertionId,
    outcome: assertion.outcome,
    label:
      playtest.scenario.assertions.find((a) => a.id === assertion.assertionId)?.text ??
      assertion.assertionId,
  }));
  return [...steps, ...assertions].sort((a, b) => a.t - b.t);
}

/** The index of the last time at or before `t` in an ascending list, or -1 before the first. */
export function scrubTo(times: ReadonlyArray<number>, t: number) {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! <= t) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export interface ComparisonRow {
  readonly kind: "step" | "assertion";
  readonly id: string;
  readonly label: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly ruleId?: string;
  readonly beforeRunId?: string;
  readonly afterRunId?: string;
}

/** Two sessions side by side. Different devices, networks or emulators are not comparable. */
export function compareSessions(before: NightshiftPlaytest, after: NightshiftPlaytest) {
  const steps = new Map<string, string>();
  for (const step of [...before.scenario.steps, ...after.scenario.steps]) {
    if (!steps.has(step.id)) steps.set(step.id, step.instruction);
  }
  const assertions = new Map<string, { text: string; ruleId?: string }>();
  for (const assertion of [...before.scenario.assertions, ...after.scenario.assertions]) {
    if (!assertions.has(assertion.id)) assertions.set(assertion.id, assertion);
  }
  const runOf = (playtest: NightshiftPlaytest, assertionId: string) =>
    playtest.checkRuns?.find((entry) => entry.assertionId === assertionId)?.runId;
  const rows: ComparisonRow[] = [
    ...[...steps].map(([id, label]) => ({
      kind: "step" as const,
      id,
      label,
      before: before.steps.find((s) => s.stepId === id)?.outcome ?? null,
      after: after.steps.find((s) => s.stepId === id)?.outcome ?? null,
    })),
    ...[...assertions].map(([id, assertion]) => {
      const beforeRunId = runOf(before, id);
      const afterRunId = runOf(after, id);
      return {
        kind: "assertion" as const,
        id,
        label: assertion.text,
        before: before.assertions.find((a) => a.assertionId === id)?.outcome ?? null,
        after: after.assertions.find((a) => a.assertionId === id)?.outcome ?? null,
        ...(assertion.ruleId === undefined ? {} : { ruleId: assertion.ruleId }),
        ...(beforeRunId === undefined ? {} : { beforeRunId }),
        ...(afterRunId === undefined ? {} : { afterRunId }),
      };
    }),
  ];
  // A session's runs are named from its detail, so the detail alone decides the shared key.
  const key = (playtest: NightshiftPlaytest) =>
    environmentKey({ environment: "", environmentDetail: playtest.environmentDetail });
  return {
    comparable: key(before) === key(after),
    durations: [durationOf(before), durationOf(after)] as const,
    rows,
  };
}

export interface ScenarioDraft {
  readonly id: string;
  readonly name: string;
  readonly venue: string;
  readonly role: NightshiftScenario["role"];
  readonly seed: string;
  readonly device: string;
  readonly network: string;
  readonly startConditions: string;
  /** One step per line: `instruction | expected`. */
  readonly steps: string;
  readonly stopConditions: string;
  /** One assertion per line: `text | rule id`. */
  readonly assertions: string;
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
const pair = (line: string) => {
  const at = line.indexOf(" | ");
  return at === -1 ? [line] : [line.slice(0, at).trim(), line.slice(at + 3).trim()];
};

export function scenarioDraft(scenario: NightshiftScenario): ScenarioDraft {
  return {
    id: scenario.id,
    name: scenario.name,
    venue: scenario.venue,
    role: scenario.role,
    seed: scenario.seed ?? "",
    device: scenario.device ?? "",
    network: scenario.network ?? "",
    startConditions: scenario.startConditions.join("\n"),
    steps: scenario.steps
      .map((step) => (step.expected ? `${step.instruction} | ${step.expected}` : step.instruction))
      .join("\n"),
    stopConditions: scenario.stopConditions.join("\n"),
    assertions: scenario.assertions
      .map((a) => (a.ruleId ? `${a.text} | ${a.ruleId}` : a.text))
      .join("\n"),
  };
}

/** The scenario the editor's fields describe, or the first field that needs fixing. */
export function parseScenarioDraft(
  draft: ScenarioDraft,
): { readonly scenario: NightshiftScenario } | { readonly error: "name" | "steps" } {
  const name = draft.name.trim();
  if (name === "") return { error: "name" };
  const steps = lines(draft.steps).map((line, index) => {
    const [instruction, expected] = pair(line);
    return {
      id: `step-${index + 1}`,
      instruction: instruction!,
      ...(expected ? { expected } : {}),
    };
  });
  if (steps.length === 0) return { error: "steps" };
  const optional = (key: "seed" | "device" | "network") =>
    draft[key].trim() === "" ? {} : { [key]: draft[key].trim() };
  return {
    scenario: {
      id: draft.id,
      name,
      venue: draft.venue.trim(),
      role: draft.role,
      ...optional("seed"),
      ...optional("device"),
      ...optional("network"),
      startConditions: lines(draft.startConditions),
      steps,
      stopConditions: lines(draft.stopConditions),
      assertions: lines(draft.assertions).map((line, index) => {
        const [text, ruleId] = pair(line);
        return { id: `assertion-${index + 1}`, text: text!, ...(ruleId ? { ruleId } : {}) };
      }),
    },
  };
}
