'use client';

import { useId, useState, type ComponentType } from 'react';
import { ChevronDown, FlaskConical } from 'lucide-react';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import { groupWorkspaceNavigation, type ShellPage } from '@/lib/interface-navigation';
import { plural } from './ui-helpers';

type NavigationItem = {
  id: ShellPage;
  title: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
};

function NavigationGroup({
  group, current, openWork, onNavigate,
}: {
  group: ReturnType<typeof groupWorkspaceNavigation<NavigationItem>>[number];
  current: ShellPage;
  openWork: number;
  onNavigate: (page: ShellPage) => void;
}) {
  const listId = useId();
  const [choice, setChoice] = useState<{ page: ShellPage; open: boolean }>();
  const open = choice?.page === current ? choice.open : group.more.some(item => item.id === current);
  function itemLink(item: NavigationItem) {
    return (
      <button key={item.id} type="button" className={'workspace-nav-item' + (current === item.id ? ' active' : '')}
        aria-current={current === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}>
        <item.icon size={17} strokeWidth={1.8} />
        <span>{item.title}</span>
        {item.id === 'works' && openWork > 0 && <small aria-label={plural(openWork, ['открытая работа', 'открытые работы', 'открытых работ'])}>{openWork}</small>}
      </button>
    );
  }
  return (
    <section className="workspace-nav-group" aria-label={group.title}>
      <h2>{group.title}</h2>
      {group.primary.map(itemLink)}
      {group.more.length > 0 && <>
        <button type="button" className="workspace-nav-more" aria-label={'Другие пункты: ' + group.title}
          aria-expanded={open} aria-controls={listId} onClick={() => setChoice({ page: current, open: !open })}>
          <ChevronDown size={15} /> <span>{open ? 'Свернуть' : 'Ещё разделы'}</span>
        </button>
        <div id={listId} className="workspace-nav-secondary" hidden={!open}>
          {group.more.map(itemLink)}
        </div>
      </>}
    </section>
  );
}

export function WorkspaceNavigation({ items, current, openWork, onNavigate }: {
  items: NavigationItem[];
  current: ShellPage;
  openWork: number;
  onNavigate: (page: ShellPage) => void;
}) {
  return (
    <nav className="workspace-navigation" aria-label="Разделы рабочей системы">
      {groupWorkspaceNavigation(items).map(group => (
        <NavigationGroup key={group.id} group={group} current={current} openWork={openWork} onNavigate={onNavigate} />
      ))}
    </nav>
  );
}

export function TrainingIndicator({ mixed }: { mixed: boolean }) {
  return (
    <details className="training-indicator" onKeyDown={closeDetailsOnEscape}>
      <summary><FlaskConical size={15} /> Учебные данные</summary>
      <div>
        <strong>{mixed ? 'Учебные записи в рабочем пространстве' : 'Учебное рабочее пространство'}</strong>
        <p>Сведения с этой отметкой вымышлены. Они предназначены для обучения и не подходят для расчётов или реальных работ.</p>
        {mixed && <p>Рабочие и учебные записи показываются раздельно в отчётах.</p>}
      </div>
    </details>
  );
}
