"use client";

import { useEffect, useId, useState, type CSSProperties, type RefObject } from "react";
import type { FlowNode, FlowSignal } from "@/lib/integrations/collaboration-flow";
import styles from "@/app/command-center/collaboration.module.css";

type Point = readonly [number, number];
type Bounds = { left: number; right: number; top: number; bottom: number; x: number; y: number };
type Layout = Record<FlowNode, Bounds>;
const nodeIds: FlowNode[] = ["intent", "orchestrator", "network", "knowledge", "business"];
type Link = { path: string; start: Point; end: Point };

function cubic(start: Point, first: Point, second: Point, end: Point): Link {
  return { start, end, path: `M ${start.join(" ")} C ${first.join(" ")} ${second.join(" ")} ${end.join(" ")}` };
}

function turnToward(start: Point, end: Point) {
  return cubic(start, [start[0] + (end[0] - start[0]) * .7, start[1]],
    [end[0], (start[1] + end[1]) / 2], end);
}

function outerRoute(start: Point, end: Point, lane: number): Link {
  const outward = Math.sign(lane - start[0]);
  const inward = Math.sign(end[0] - lane);
  const shoulder = Math.min(22, Math.abs(lane - start[0]) / 2);
  const path = `M ${start.join(" ")} C ${lane - outward * shoulder} ${start[1]} ${lane} ${start[1] + 8} ${lane} ${start[1] + 28}
    V ${end[1] - 25} Q ${lane} ${end[1] - 13} ${lane + inward * 14} ${end[1] - 13}
    H ${end[0] - inward * 12} Q ${end[0]} ${end[1] - 13} ${end.join(" ")}`.replace(/\s+/g, " ");
  return { start, end, path };
}

function route(layout: Layout, from: FlowNode, to: FlowNode): Link {
  const source = layout[from];
  const target = layout[to];
  const side = to === "network" ? -1 : 1;
  const stacked = layout.network.top >= layout.orchestrator.bottom + 8;
  const offset = (box: Bounds) => Math.min(40, (box.right - box.left) * .24);

  if (to === "orchestrator" || (to === "business" && from === "orchestrator")) {
    const start: Point = [source.x, source.bottom + 4];
    const end: Point = [target.x, target.top - 4];
    const span = end[1] - start[1];
    const bend = to === "orchestrator" ? Math.min(34, span * .72) : 0;
    return cubic(start, [start[0] + bend, start[1] + span * .29],
      [end[0] + bend, start[1] + span * .71], end);
  }

  if (from === "intent" && (to === "business" || stacked)) {
    const start: Point = [side < 0 ? source.left - 4 : source.right + 4, source.y];
    const end: Point = [target.x, target.top - 4];
    const lane = side < 0 ? layout.network.left - 8 : layout.knowledge.right + 8;
    return outerRoute(start, end, lane);
  }

  if (from === "network") {
    const start: Point = [source.x, source.bottom + 4];
    const end: Point = [target.x, target.bottom + 4];
    const below = Math.max(start[1], end[1]) + 27;
    return cubic(start, [start[0] + 20, below], [end[0] - 20, below], end);
  }

  if (from === "orchestrator" && !stacked) {
    const start: Point = [side < 0 ? source.left - 4 : source.right + 4, source.y + 8];
    const end: Point = [side < 0 ? target.right + 4 : target.left - 4, target.y - 8];
    const between = (start[0] + end[0]) / 2;
    return cubic(start, [between, start[1]], [between, end[1]], end);
  }

  const start: Point = [source.x + side * offset(source), source.bottom + 4];
  const end: Point = [target.x - side * offset(target) * .65, target.top - 4];
  return turnToward(start, end);
}

export function CollaborationConnections({ diagram, signals, onBusinessDispatchArrival }: {
  diagram: RefObject<HTMLDivElement | null>;
  signals: FlowSignal[];
  onBusinessDispatchArrival: (id: string) => void;
}) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [finished, setFinished] = useState<Set<string>>(() => new Set());
  const marker = useId().replaceAll(":", "");
  useEffect(() => {
    const board = diagram.current;
    if (!board) return;
    const nodes = nodeIds.map(id => board.querySelector<HTMLElement>(`[data-flow-node="${id}"]`));
    const measure = () => {
      const origin = board.getBoundingClientRect();
      const next = Object.fromEntries(nodes.map((node, i) => {
        const box = node!.getBoundingClientRect();
        return [nodeIds[i], {
          left: box.left - origin.left, right: box.right - origin.left,
          top: box.top - origin.top, bottom: box.bottom - origin.top,
          x: box.left - origin.left + box.width / 2,
          y: box.top - origin.top + box.height / 2,
        }];
      })) as Layout;
      setLayout(next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    for (const node of nodes) if (node) observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [diagram]);

  const playable = signals.filter(signal => signal.direction !== "trace");
  const signalIds = new Set(playable.map(signal => signal.id));
  const visibleSignals = playable.filter(signal =>
    !signal.after || finished.has(signal.after) || !signalIds.has(signal.after));
  if (!layout || visibleSignals.length === 0) return null;

  return <svg className={styles.connections} aria-hidden="true">
    <defs>
      <marker id={`${marker}-arrow`} viewBox="0 0 7 8" refX="6.5" refY="4"
        markerWidth="7" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
        <path d="M.8 1 Q.8 .3 1.5 .7 L6.2 3.4 Q7.1 4 6.2 4.6 L1.5 7.3 Q.8 7.7 .8 7 Z" fill="context-stroke" />
      </marker>
    </defs>
    {visibleSignals.map(signal => {
      const returning = signal.direction === "return";
      const link = route(layout, returning ? signal.to : signal.from, returning ? signal.from : signal.to);
      const path = link.path;
      const end = returning ? link.start : link.end;
      const arrow = `url(#${marker}-arrow)`;
      const timing = signal.delayMs ? { "--signal-delay": `${signal.delayMs}ms` } as CSSProperties : undefined;
      const businessDispatch = signal.direction === "send" && signal.to === "business";
      return <g key={signal.id} className={styles.signal} data-direction={signal.direction}
        data-flow-from={signal.from} data-flow-to={signal.to} style={timing}
        onAnimationStart={event => {
          if (businessDispatch && event.target === event.currentTarget &&
              window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            onBusinessDispatchArrival(signal.id);
          }
        }}
        onAnimationEnd={event => {
          if (event.target !== event.currentTarget) return;
          setFinished(previous => new Set([...previous].filter(id => signalIds.has(id)).concat(signal.id)));
          if (businessDispatch) onBusinessDispatchArrival(signal.id);
        }}>
        <path className={styles.signalGlow} d={path} />
        <path className={styles.signalLine} d={path}
          markerStart={returning ? arrow : undefined}
          markerEnd={signal.direction === "send" ? arrow : undefined} />
        <path className={styles.signalTrail} d={path} pathLength="100" />
        <circle r="3.6" className={styles.packet} data-flow-packet
          onAnimationEnd={businessDispatch ? () => onBusinessDispatchArrival(signal.id) : undefined}
          style={{ offsetPath: `path("${path}")` }} />
        <circle className={styles.arrival} cx={end[0]} cy={end[1]} r="5" />
      </g>;
    })}
  </svg>;
}
