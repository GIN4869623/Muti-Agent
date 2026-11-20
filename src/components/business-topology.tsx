"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, RadioTower } from "lucide-react";
import type { BusinessTask } from "@/lib/integrations/collaboration-flow";
import styles from "@/app/command-center/collaboration.module.css";

type Branch = { id: string; path: string };

export function BusinessTopology({ tasks }: { tasks: BusinessTask[] }) {
  const board = useRef<HTMLDivElement>(null);
  const hub = useRef<HTMLSpanElement>(null);
  const [branches, setBranches] = useState<Branch[]>([]);

  useEffect(() => {
    const container = board.current;
    const source = hub.current;
    if (!container || !source) return;
    const cards = [...container.querySelectorAll<HTMLElement>("[data-business-node]")];
    const measure = () => {
      const origin = container.getBoundingClientRect();
      const point = source.getBoundingClientRect();
      const x = point.left + point.width / 2 - origin.left;
      const y = point.bottom - origin.top;
      const firstRow = cards[0]?.getBoundingClientRect().top;
      setBranches(cards.map(card => {
        const box = card.getBoundingClientRect();
        const endX = box.left + box.width / 2 - origin.left;
        const endY = box.top - origin.top - 2;
        const path = box.top <= firstRow + 1
          ? `M ${x} ${y} C ${x} ${y + 32} ${endX} ${endY - 29} ${endX} ${endY}`
          : `M ${x} ${y} Q ${x} ${y + 16} ${x - 16} ${y + 16} H 18 Q 8 ${y + 16} 8 ${y + 26}
            V ${endY - 19} Q 8 ${endY - 9} 18 ${endY - 9} H ${endX - 9} Q ${endX} ${endY - 9} ${endX} ${endY}`;
        return { id: card.dataset.businessNode ?? "", path };
      }));
    };

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const card of cards) observer.observe(card);
    measure();
    return () => observer.disconnect();
  }, [tasks]);

  if (tasks.length === 0) {
    return <div className={styles.empty}><Activity aria-hidden="true" />暂无执行中的业务</div>;
  }

  const currentIds = new Set(tasks.map(task => task.id));
  return <div className={styles.businessNetwork} ref={board}>
    <span className={styles.businessHub} ref={hub} aria-hidden="true" />
    <svg className={styles.businessWires} aria-hidden="true">
      {branches.filter(branch => currentIds.has(branch.id)).map(({ id, path }, index) => (
        <g key={id}>
          <path className={styles.businessBranch} d={path} />
          <path className={styles.businessBranchPulse} d={path} pathLength="100"
            style={{ animationDelay: `${-170 * index}ms` }} />
        </g>
      ))}
    </svg>
    <ul className={styles.businessTasks} data-columns={tasks.length === 1 ? "single" : tasks.length === 2 ? "pair" : "grid"}>
      {tasks.map(task => (
        <li key={task.id} data-business-node={task.id} className={styles.businessTask}>
          <span className={styles.businessIcon}><RadioTower aria-hidden="true" /></span>
          <div className={styles.businessTaskText}>
            <strong>{task.task}</strong>
            <p>{task.agent}{task.tool && task.tool !== task.task ? ` · ${task.tool}` : ""}</p>
            {task.hardware ? <p className={styles.hardware}>绑定设备：{task.hardware}</p> : null}
          </div>
          <span className={styles.businessStatus}>执行中</span>
        </li>
      ))}
    </ul>
  </div>;
}
