import type { NightshiftScene, NightshiftSceneObject } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  EDGE_DASH,
  edgeStyle,
  GHOST_CLASS,
  InferredMark,
  ROLE_LABELS,
  RoleGlyph,
} from "./PlanLegend";
import {
  centerOn,
  fitView,
  panBy,
  planBounds,
  scaleBar,
  VIEWPORT,
  worldToView,
  zoomAt,
  type ChangeGhost,
  type PlanView,
  type routeLegs,
} from "./scenePlan.logic";

const PAN_STEP = 40;
const ZOOM_STEP = 1.25;
const DRAG_THRESHOLD = 4;
const LABEL_CLASS =
  "fill-foreground stroke-background stroke-3 text-3xs [paint-order:stroke] select-none";

const studs = (value: number) => String(Math.round(value * 10) / 10);

/**
 * The overhead plan of a scene, to scale, with pan, zoom and selection. `ref` receives the
 * `<svg>` (watermark included) for a caller that rasterises the plan.
 */
export function ScenePlan({
  ref,
  ...props
}: {
  readonly scene: Pick<NightshiftScene, "objects" | "edges" | "sample">;
  readonly route: ReturnType<typeof routeLegs> | null;
  readonly ghosts: ReadonlyMap<string, ChangeGhost>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly ref?: Ref<SVGSVGElement> | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const markerId = `ns-arrow-${useId().replace(/[^\w-]/g, "")}`;
  const hintId = useId();
  const { scene, route, ghosts, selectedId } = props;
  const fit = fitView(
    planBounds(
      scene.objects,
      [...ghosts.values()].flatMap((ghost) => [ghost.from, ghost.to]),
    ),
  );
  const [view, setView] = useState<PlanView>(fit);
  const [centeredFor, setCenteredFor] = useState<string | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);

  // A selection made elsewhere (Today, a check row) brings that object to the middle.
  const selected = scene.objects.find((o) => o.id === selectedId) ?? null;
  if (selected && selected.id !== centeredFor) {
    setCenteredFor(selected.id);
    setView(centerOn(view, selected.position));
  }

  const select = (id: string) => {
    setCenteredFor(id);
    props.onSelect(id);
  };
  const zoomCenter = (factor: number) =>
    setView((current) =>
      zoomAt(current, factor, [VIEWPORT.width / 2, VIEWPORT.height / 2], fit.scale),
    );

  // React's wheel listener is passive, so it cannot keep the page from scrolling.
  const wheelRef = (element: HTMLDivElement | null) => {
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const ratio = VIEWPORT.width / rect.width;
      const anchor = [(event.clientX - rect.left) * ratio, (event.clientY - rect.top) * ratio];
      // A pinch arrives as a wheel event with ctrlKey and small deltas.
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      setView((current) => zoomAt(current, factor, [anchor[0]!, anchor[1]!], fit.scale));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    dragged.current = false;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragged.current) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      // Captured only once it is a drag, so a plain click still reaches the object under it.
      dragged.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const ratio = VIEWPORT.width / event.currentTarget.getBoundingClientRect().width;
    setView((current) => panBy(current, dx * ratio, dy * ratio));
    drag.current = { ...start, x: event.clientX, y: event.clientY };
  };
  const endDrag = () => {
    drag.current = null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const pan = {
      ArrowLeft: [PAN_STEP, 0],
      ArrowRight: [-PAN_STEP, 0],
      ArrowUp: [0, PAN_STEP],
      ArrowDown: [0, -PAN_STEP],
    }[event.key];
    if (pan) setView((current) => panBy(current, pan[0]!, pan[1]!));
    else if (event.key === "+" || event.key === "=") zoomCenter(ZOOM_STEP);
    else if (event.key === "-") zoomCenter(1 / ZOOM_STEP);
    else if (event.key === "0") setView(fit);
    else return;
    event.preventDefault();
  };

  const at = (point: readonly [number, number]) => worldToView(view, point);
  const positions = new Map(scene.objects.map((o) => [o.id, o.position]));
  const lastLeg = route?.legs.at(-1);
  const pickupAt = lastLeg && route?.pickupSeconds ? at(lastLeg.end) : null;
  const bar = scaleBar(view.scale, VIEWPORT.width / 4);
  const accessibleName = (o: NightshiftSceneObject) =>
    gt`${{ role: messages(ROLE_LABELS[o.role]) }}: ${{ name: o.name }}, at ${{ x: studs(o.position[0]) }}, ${{ z: studs(o.position[1]) }} studs`;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-1">
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={gt`Zoom in`}
          onClick={() => zoomCenter(ZOOM_STEP)}
        >
          <PlusIcon aria-hidden />
        </Button>
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={gt`Zoom out`}
          onClick={() => zoomCenter(1 / ZOOM_STEP)}
        >
          <MinusIcon aria-hidden />
        </Button>
        <Button size="xs" variant="outline" onClick={() => setView(fit)}>
          <T>Fit</T>
        </Button>
        <p id={hintId} className="ms-1 min-w-0 truncate text-xs text-muted-foreground">
          <T>
            Drag or use the arrow keys to pan, + and − to zoom, 0 to fit, Tab to move between
            objects.
          </T>
        </p>
      </div>
      <div
        ref={wheelRef}
        role="group"
        aria-label={gt`Game map`}
        aria-describedby={hintId}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className="aspect-[4/3] w-full cursor-grab touch-none overflow-hidden rounded-md border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing"
      >
        <svg
          ref={ref}
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${VIEWPORT.width} ${VIEWPORT.height}`}
          className="size-full"
        >
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 8 8"
              refX={7}
              refY={4}
              markerWidth={6}
              markerHeight={6}
              orient="auto"
            >
              <path d="M0 0 L8 4 L0 8 Z" className="fill-nightshift-decision" />
            </marker>
          </defs>
          {scene.sample ? (
            <text
              x={VIEWPORT.width / 2}
              y={VIEWPORT.height / 2}
              textAnchor="middle"
              dominantBaseline="middle"
              className="pointer-events-none fill-warning/15 text-7xl font-bold tracking-widest select-none"
            >
              <T>SAMPLE</T>
            </text>
          ) : null}

          {scene.objects
            .filter((o) => o.role === "obstruction" && o.size)
            .map((o) => {
              const [x, y] = at(o.position);
              return (
                <rect
                  key={`area-${o.id}`}
                  x={x}
                  y={y}
                  width={o.size![0] * view.scale}
                  height={o.size![1] * view.scale}
                  className="fill-muted/70 stroke-muted-foreground stroke-1"
                />
              );
            })}

          {scene.edges.map((edge) => {
            const from = positions.get(edge.from);
            const to = positions.get(edge.to);
            if (!from || !to) return null;
            const [x1, y1] = at(from);
            const [x2, y2] = at(to);
            return (
              <line
                key={`${edge.from}-${edge.to}-${edge.kind}`}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className="stroke-muted-foreground"
                strokeWidth={1.5}
                strokeDasharray={EDGE_DASH[edgeStyle(edge)]}
              />
            );
          })}

          {route ? (
            <g aria-hidden>
              {route.legs.map((leg) => {
                const [x1, y1] = at(leg.start);
                const [x2, y2] = at(leg.end);
                return (
                  <g key={`${leg.from}-${leg.to}`}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      className="stroke-info stroke-3"
                      strokeLinecap="round"
                    />
                    <text
                      x={(x1 + x2) / 2}
                      y={(y1 + y2) / 2 - 5}
                      textAnchor="middle"
                      className={LABEL_CLASS}
                    >
                      {gt`${{ seconds: leg.seconds.toFixed(1) }} s`}
                    </text>
                  </g>
                );
              })}
            </g>
          ) : null}

          {[...ghosts].map(([id, ghost]) => {
            const object = scene.objects.find((o) => o.id === id);
            if (!object) return null;
            // A proposal points from where it is to where it would go; an applied change from where it was.
            const ghostAt = at(ghost.kind === "proposed" ? ghost.to : ghost.from);
            const [ax, ay] = at(ghost.from);
            const [bx, by] = at(ghost.to);
            return (
              <g key={`ghost-${id}`} className="pointer-events-none">
                <line
                  x1={ax}
                  y1={ay}
                  x2={bx}
                  y2={by}
                  className="stroke-nightshift-decision"
                  strokeWidth={1.5}
                  markerEnd={`url(#${markerId})`}
                />
                <g transform={`translate(${ghostAt[0]} ${ghostAt[1]})`}>
                  <RoleGlyph role={object.role} className={GHOST_CLASS} dashed />
                  <text y={-11} textAnchor="middle" className={LABEL_CLASS}>
                    {ghost.kind === "proposed" ? gt`Proposed` : gt`Before`}
                  </text>
                </g>
              </g>
            );
          })}

          {scene.objects.map((o) => {
            const [x, y] = at(o.position);
            const isSelected = o.id === selectedId;
            const area = o.role === "obstruction" && o.size;
            const [gx, gy] = area
              ? [x + (o.size![0] * view.scale) / 2, y + (o.size![1] * view.scale) / 2]
              : [x, y];
            return (
              <g
                key={o.id}
                role="button"
                tabIndex={0}
                aria-label={accessibleName(o)}
                aria-pressed={isSelected}
                transform={`translate(${gx} ${gy})`}
                className="cursor-pointer outline-none focus-visible:[&>[data-focus-ring]]:stroke-ring"
                onClick={() => {
                  if (!dragged.current) select(o.id);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  event.stopPropagation();
                  select(o.id);
                }}
              >
                <circle
                  r={12}
                  data-focus-ring
                  className="fill-transparent stroke-transparent stroke-2"
                />
                {isSelected ? (
                  <circle
                    r={11}
                    className="fill-nightshift-select/15 stroke-nightshift-select stroke-2"
                  />
                ) : null}
                <RoleGlyph
                  role={o.role}
                  className={isSelected ? "stroke-nightshift-select" : undefined}
                />
                {o.roleInferred ? <InferredMark x={9} y={-8} /> : null}
                <text
                  y={17}
                  textAnchor="middle"
                  className={cn(LABEL_CLASS, isSelected && "font-semibold")}
                >
                  {o.name}
                </text>
              </g>
            );
          })}

          {pickupAt && route ? (
            <text x={pickupAt[0] + 10} y={pickupAt[1] - 8} className={LABEL_CLASS} aria-hidden>
              {gt`pickup ${{ seconds: route.pickupSeconds.toFixed(1) }} s`}
            </text>
          ) : null}
          {route ? (
            <text x={8} y={16} className={cn(LABEL_CLASS, "text-2xs font-medium")}>
              {gt`Estimated route (simulated): ${{ seconds: route.totalSeconds.toFixed(1) }} s`}
            </text>
          ) : null}

          <g transform={`translate(8 ${VIEWPORT.height - 10})`} aria-hidden>
            <path
              d={`M0 -4 V0 H${bar.length} V-4`}
              fill="none"
              strokeWidth={1.5}
              className="stroke-foreground"
            />
            <text x={bar.length + 4} y={0} className={LABEL_CLASS}>
              {gt`${{ count: bar.studs }} studs`}
            </text>
          </g>
          <text
            x={VIEWPORT.width - 8}
            y={VIEWPORT.height - 10}
            textAnchor="end"
            className={LABEL_CLASS}
          >
            {gt`Plan view: X right, Z down`}
          </text>
        </svg>
      </div>
    </div>
  );
}
