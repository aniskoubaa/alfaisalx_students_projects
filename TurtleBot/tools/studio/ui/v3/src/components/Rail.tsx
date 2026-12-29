import { Bot, Code, GraduationCap, Map as MapIcon, Package, Radar } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { TASKS } from '../logic/tasks';
import type { TaskId } from '../logic/tasks';

const ICONS: Record<TaskId, LucideIcon> = {
  deliver: Package,
  drive: Radar,
  maps: MapIcon,
  learn: GraduationCap,
  code: Code,
  robot: Bot,
};

/** In a narrow window the panel sits under the map: bring it into view when a task is chosen. */
export function showPanel() {
  if (!window.matchMedia('(max-width: 900px)').matches) return;
  const area = document.querySelector('.workspace');
  const panel = document.querySelector('.panel');
  if (!area || !panel) return;
  area.scrollTop += panel.getBoundingClientRect().top - area.getBoundingClientRect().top;
}

export function Rail({ current }: { current: TaskId }) {
  return (
    <nav className="rail" aria-label="Tasks">
      <ul>
        {TASKS.map((t) => {
          const Icon = ICONS[t.id];
          return (
            <li key={t.id}>
              <a
                href={'#/' + t.id}
                aria-current={t.id === current ? 'page' : undefined}
                onClick={showPanel}
              >
                <Icon size={18} aria-hidden="true" />
                {t.label}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
