import type {
  NightshiftObjectRole,
  NightshiftScene,
  NightshiftSceneEdge,
} from "@t3tools/contracts";
import { msg, T, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import type { ChangeGhost } from "./scenePlan.logic";

export const ROLE_LABELS = {
  spawn: msg({ context: "map object role" })`Spawn`,
  jewel: msg({ context: "map object role" })`Jewel`,
  waypoint: msg({ context: "map object role" })`Waypoint`,
  vent: msg({ context: "map object role" })`Vent`,
  obstruction: msg({ context: "map object role" })`Obstruction`,
  van: msg({ context: "map object role" })`Van`,
  door: msg({ context: "map object role" })`Door`,
  hazard: msg({ context: "map object role" })`Hazard`,
  "guard-point": msg({ context: "map object role" })`Guard point`,
} satisfies Record<NightshiftObjectRole, unknown>;

type EdgeStyle = NightshiftSceneEdge["kind"] | "inferred";

/** Inferred edges are dotted whatever their kind, so an unobserved link never looks observed. */
export const edgeStyle = (edge: NightshiftSceneEdge): EdgeStyle =>
  edge.inferred ? "inferred" : edge.kind;

export const EDGE_DASH = {
  walk: undefined,
  vent: "6 4",
  door: "10 3 2 3",
  inferred: "1.5 3",
} satisfies Record<EdgeStyle, string | undefined>;

const EDGE_LABELS = {
  walk: msg("Walkable path"),
  vent: msg("Vent crawl"),
  door: msg("Door passage"),
  inferred: msg("Inferred, not observed"),
} satisfies Record<EdgeStyle, unknown>;

const GLYPH_CLASS = "fill-background stroke-foreground";
export const GHOST_CLASS = "fill-transparent stroke-nightshift-decision";

/** One distinct shape per role, centered on the origin, in view units. */
export function RoleGlyph(props: {
  readonly role: NightshiftObjectRole;
  readonly className?: string | undefined;
  readonly dashed?: boolean | undefined;
}) {
  const className = cn(GLYPH_CLASS, props.className);
  const stroke = { strokeWidth: 1.5, strokeDasharray: props.dashed ? "3 2" : undefined };
  switch (props.role) {
    case "spawn":
      return <circle r={6} className={className} {...stroke} />;
    case "jewel":
      return <path d="M0 -7 L7 0 L0 7 L-7 0 Z" className={className} {...stroke} />;
    case "waypoint":
      return <circle r={3.5} className={className} {...stroke} />;
    case "vent":
      return <rect x={-5.5} y={-5.5} width={11} height={11} className={className} {...stroke} />;
    case "van":
      return <rect x={-9} y={-5} width={18} height={10} rx={2} className={className} {...stroke} />;
    case "door":
      return <rect x={-7} y={-2} width={14} height={4} className={className} {...stroke} />;
    case "hazard":
      return <path d="M0 -7 L7 6 L-7 6 Z" className={className} {...stroke} />;
    case "guard-point":
      return <path d="M-7 -6 L7 -6 L0 7 Z" className={className} {...stroke} />;
    case "obstruction":
      return (
        <rect
          x={-7}
          y={-5}
          width={14}
          height={10}
          className={cn("fill-muted stroke-muted-foreground stroke-1", props.className)}
        />
      );
  }
}

function Swatch(props: { readonly children: ReactNode }) {
  return (
    <svg viewBox="-12 -8 24 16" className="h-4 w-6 shrink-0 overflow-visible" aria-hidden>
      {props.children}
    </svg>
  );
}

function LegendItem(props: { readonly swatch: ReactNode; readonly children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <Swatch>{props.swatch}</Swatch>
      <span>{props.children}</span>
    </li>
  );
}

/** Marks an object whose role a name matcher guessed. */
export function InferredMark(props: { readonly x: number; readonly y: number }) {
  return (
    <text
      x={props.x}
      y={props.y}
      textAnchor="middle"
      dominantBaseline="central"
      className="fill-warning-foreground text-3xs font-semibold"
      aria-hidden
    >
      ?
    </text>
  );
}

/** Lists only what the plan draws. */
export function PlanLegend(props: {
  readonly scene: Pick<NightshiftScene, "objects" | "edges">;
  readonly hasRoute: boolean;
  readonly ghosts: ReadonlyMap<string, ChangeGhost>;
}) {
  const messages = useMessages();
  const ids = new Set(props.scene.objects.map((o) => o.id));
  const roles = new Set(props.scene.objects.map((o) => o.role));
  const edges = new Set(
    props.scene.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map(edgeStyle),
  );
  const ghostKinds = new Set(
    [...props.ghosts].filter(([id]) => ids.has(id)).map(([, ghost]) => ghost.kind),
  );
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {(Object.keys(ROLE_LABELS) as NightshiftObjectRole[])
        .filter((role) => roles.has(role))
        .map((role) => (
          <LegendItem key={role} swatch={<RoleGlyph role={role} />}>
            {messages(ROLE_LABELS[role])}
          </LegendItem>
        ))}
      {(Object.keys(EDGE_LABELS) as EdgeStyle[])
        .filter((style) => edges.has(style))
        .map((style) => (
          <LegendItem
            key={style}
            swatch={
              <line
                x1={-11}
                x2={11}
                className="stroke-muted-foreground"
                strokeWidth={1.5}
                strokeDasharray={EDGE_DASH[style]}
              />
            }
          >
            {messages(EDGE_LABELS[style])}
          </LegendItem>
        ))}
      {props.scene.objects.some((o) => o.roleInferred) ? (
        <LegendItem swatch={<InferredMark x={0} y={0} />}>
          <T>Role guessed from the name</T>
        </LegendItem>
      ) : null}
      {props.hasRoute ? (
        <LegendItem swatch={<line x1={-11} x2={11} className="stroke-info stroke-3" />}>
          <T>Estimated route (simulated)</T>
        </LegendItem>
      ) : null}
      {ghostKinds.has("proposed") ? (
        <LegendItem
          swatch={<circle r={5} className={GHOST_CLASS} strokeWidth={1.5} strokeDasharray="3 2" />}
        >
          <T>Proposed position</T>
        </LegendItem>
      ) : null}
      {ghostKinds.has("applied") ? (
        <LegendItem
          swatch={<circle r={5} className={GHOST_CLASS} strokeWidth={1.5} strokeDasharray="3 2" />}
        >
          <T>Position before the applied change</T>
        </LegendItem>
      ) : null}
    </ul>
  );
}
