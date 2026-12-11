import type { SectionKey, WorkspaceMeta } from './contracts.ts';
import type { WorkspacePage } from './workspace-route.ts';

export const workingSystemHref = '/';
export const accountHref = '/account';
export const userManagementHref = '/admin/accounts';

export function standaloneLoginDestination(adminEntrance: boolean) {
  return adminEntrance ? userManagementHref : workingSystemHref;
}

/** The displayed role and the selected organization do not grant platform access. */
export function canOpenUserManagement(meta: Pick<WorkspaceMeta, 'storage' | 'signedIn' | 'platformAdmin'>) {
  return meta.storage === 'standalone' && meta.signedIn && meta.platformAdmin === true;
}

export type ShellPage = WorkspacePage | 'aktau';

export const workspaceNavigationGroups = [
  { id: 'city', title: 'Обзор и город', primary: ['home-preview', 'aktau', 'my-work', 'overview'], more: ['registry', 'house-operations', 'calendar'] },
  { id: 'operations', title: 'Эксплуатация', primary: ['networks', 'works'], more: ['requests', 'operations'] },
  { id: 'resources', title: 'Финансы и документы', primary: ['finance', 'documents'], more: ['publications', 'regulatory'] },
  { id: 'management', title: 'Управление', primary: ['organizations'], more: ['governance', 'mandates', 'quality', 'access', 'import', 'builder'] },
] as const satisfies ReadonlyArray<{ id: string; title: string; primary: readonly ShellPage[]; more: readonly ShellPage[] }>;

export function isWorkspaceNavigationVisible(page: ShellPage, isOwner: boolean, hasModule: (module: SectionKey) => boolean) {
  switch (page) {
    case 'builder':
    case 'import': return isOwner;
    case 'finance': return hasModule('finance');
    case 'works': return hasModule('works');
    case 'documents': return hasModule('documents');
    case 'operations': return hasModule('utilities') || hasModule('finance');
    default: return true;
  }
}

export function groupWorkspaceNavigation<T extends { id: ShellPage }>(items: readonly T[]) {
  const available = new Map(items.map(item => [item.id, item]));
  const permitted = (ids: readonly ShellPage[]) => ids.flatMap(id => {
    const item = available.get(id);
    return item ? [item] : [];
  });
  return workspaceNavigationGroups.map(group => ({
    id: group.id,
    title: group.title,
    primary: permitted(group.primary),
    more: permitted(group.more),
  })).filter(group => group.primary.length || group.more.length);
}

export const houseSectionGroups = [
  { id: 'building', title: 'Дом и территория', sections: ['passport', 'technical', 'safety', 'territory', 'business'] },
  { id: 'engineering', title: 'Сети и обслуживание', sections: ['networks', 'meters', 'lifts', 'services', 'works'] },
  { id: 'money', title: 'Финансы и документы', sections: ['current-account', 'savings-account', 'tariffs', 'odn', 'estimates', 'documents'] },
  { id: 'organization', title: 'Управление', sections: ['management', 'publications', 'governance', 'regulatory', 'records'] },
] as const;

export function groupHouseSections<T extends { id: string }>(items: readonly T[]) {
  const groups = houseSectionGroups.map(group => ({
    id: group.id,
    title: group.title,
    items: items.filter(item => (group.sections as readonly string[]).includes(item.id)),
  }));
  const other = items.filter(item => !groups.some(group => group.items.includes(item)));
  return other.length ? [...groups, { id: 'other', title: 'Другие разделы', items: other }] : groups;
}
