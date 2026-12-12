import { getHousePassportPath } from './house-passport-navigation.ts';
import { formatAktauRoute, normalizeHousePassportLocation, type AktauRoute } from './house-passport-route.ts';
import { formatWorkspaceRoute, type WorkspacePage } from './workspace-route.ts';

const marker = 'qalaWorkspaceEntry';

export interface NavigationPosition {
  x: number;
  y: number;
  mainScroll: number;
  focusKey?: string;
}

interface Entry<Screen> {
  hash: string;
  scope: string;
  label: string;
  previous?: number;
  /** Opened from the main menu: the menu itself is the way out, so no «Назад» here. */
  root?: boolean;
  screen?: Screen;
  position?: NavigationPosition;
}

/** A marker is usable only while the same app instance remembers both visits. */
export class WorkspaceNavigationTrail<Screen> {
  private serial = 0;
  private readonly instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  private entries = new Map<number, Entry<Screen>>();

  identity(state: unknown): number | null {
    const value = state && typeof state === 'object' && marker in state ? state[marker] : null;
    if (!value||typeof value!=='object'||!('instance' in value)||value.instance!==this.instance||!('id' in value)||typeof value.id!=='number')return null;
    return value.id;
  }

  private stamp(state: unknown,id: number) {
    return {...(state&&typeof state==='object'?state:{}),[marker]:{instance:this.instance,id}};
  }

  private entry(state: unknown, hash: string, scope: string) {
    const id=this.identity(state);
    if (id===null) return null;
    const entry = this.entries.get(id);
    return entry?.hash === hash && entry.scope === scope ? { id, entry } : null;
  }

  private add(entry: Entry<Screen>) {
    const id = ++this.serial;
    this.entries.set(id, entry);
    if (this.entries.size > 48) this.entries.delete(this.entries.keys().next().value!);
    return id;
  }

  push(history: History, currentHash: string, hash: string, scope: string, currentLabel: string, position?: NavigationPosition, root = false) {
    if (hash === currentHash) return;
    const previous = this.entry(history.state, currentHash, scope);
    const from = previous?.id ?? this.add({ hash: currentHash, scope, label: currentLabel });
    const current = this.entries.get(from)!;
    current.label = currentLabel;
    current.position = position;
    if (!previous) history.replaceState(this.stamp(history.state,from), '', currentHash || '#');
    const next = this.add({ hash, scope, label: '', previous: from, root });
    history.pushState(this.stamp(history.state,next), '', hash);
  }

  replace(history: History, currentHash: string, hash: string, scope: string) {
    if (hash === currentHash) return;
    const current = this.entry(history.state, currentHash, scope);
    const next = this.add({ hash, scope, label: '', previous: current?.entry.previous, root: current?.entry.root });
    history.replaceState(this.stamp(history.state,next), '', hash);
  }

  save(state: unknown, hash: string, scope: string, label: string, screen: Screen) {
    const current = this.entry(state, hash, scope);
    if (current) Object.assign(current.entry, { screen, label });
  }

  adopt(history: History, hash: string, scope: string, label: string, screen: Screen) {
    const current = this.entry(history.state, hash, scope);
    if (current) { Object.assign(current.entry, { screen, label }); return; }
    const id = this.add({ hash, scope, label, screen });
    history.replaceState(this.stamp(history.state,id), '');
  }

  keepScope(scope: string) {
    for(const [id,entry] of this.entries)if(entry.scope!==scope)this.entries.delete(id);
  }

  restore(state: unknown, hash: string, scope: string) {
    const current = this.entry(state, hash, scope)?.entry;
    return current?.screen ? { screen: current.screen, position: current.position } : null;
  }

  savePosition(state: unknown, hash: string, scope: string, position: NavigationPosition) {
    const current = this.entry(state, hash, scope);
    if (current) current.entry.position = position;
  }

  travelOffset(from: { state: unknown; hash: string }, to: { state: unknown; hash: string }, scope: string) {
    const origin = this.entry(from.state, from.hash, scope), destination = this.entry(to.state, to.hash, scope);
    if (!origin || !destination) return null;
    const distance = (descendant: Entry<Screen>, ancestor: number) => {
      let previous = descendant.previous;
      for (let offset = 1; previous !== undefined && offset <= 48; offset++) {
        if (previous === ancestor) return offset;
        const entry = this.entries.get(previous);
        if (!entry || entry.scope !== scope) break;
        previous = entry.previous;
      }
      return null;
    };
    const back = distance(origin.entry, destination.id);
    return back ? -back : distance(destination.entry, origin.id);
  }

  isRoot(state: unknown, hash: string, scope: string) {
    return this.entry(state, hash, scope)?.entry.root === true;
  }

  ancestors(state: unknown, hash: string, scope: string) {
    const current = this.entry(state, hash, scope)?.entry;
    const result: Array<{ label: string; offset: number }> = [];
    if (current?.root) return result;
    let currentAncestor = current?.previous;
    while (currentAncestor !== undefined && result.length < 4) {
      const previous = this.entries.get(currentAncestor);
      if (!previous || previous.scope !== scope || !previous.screen) break;
      result.push({ label: previous.label, offset: -(result.length + 1) });
      if (previous.root) break;
      currentAncestor = previous.previous;
    }
    return result;
  }
}

export function workspaceDrafts(document: Document) {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-workspace-dirty="true"]'))
    .filter(marker=>!marker.closest('dialog:not([open]),[hidden]'));
}

export function canLeaveWorkspaceDraft(document: Document, confirm: (message: string) => boolean) {
  const forms=workspaceDrafts(document);
  if(!forms.length)return true;
  if(!confirm('Перейти без сохранения изменений? Введённые значения в открытой форме будут потеряны.'))return false;
  for(const form of forms)delete form.dataset.workspaceDirty;
  return true;
}

export function passportParentRoute(route: AktauRoute): { route: AktauRoute; label: string } | null {
  if (route.view === 'sources' || route.view === 'district') {
    return { route: { ...route, view: 'city', city: undefined, location: normalizeHousePassportLocation() }, label: 'Карта Актау' };
  }
  if (route.view !== 'house') {
    return route.view === 'city' && (route.featureId || route.city?.tab) ? {
      route: { ...route, featureId: null, city: undefined, location: normalizeHousePassportLocation() }, label: 'Карта Актау',
    } : null;
  }
  const location = normalizeHousePassportLocation(route.location);
  if (location.recordId && location.recordTab !== 'properties') return { route: { ...route, location: { ...location, recordTab: 'properties' } }, label: 'Карточка записи' };
  const path = getHousePassportPath(location.nodeId);
  if (location.recordId) return { route: { ...route, location: { nodeId: location.nodeId } }, label: path.at(-1)?.label || 'Раздел паспорта' };
  if (location.nodeId !== 'passport') {
    const parent = path.at(-2);
    return { route: { ...route, location: { nodeId: parent?.id || 'passport' } }, label: parent?.label || 'Паспорт' };
  }
  return { route: { ...route, view: 'city', city: undefined, location: normalizeHousePassportLocation() }, label: 'Карта Актау' };
}

export function fallbackWorkspaceHash(input: {
  page: WorkspacePage | 'aktau'; scope: { workspaceId?: string; membershipId?: string };
  aktau: AktauRoute; dialog?: 'document' | 'work'; selectedId?: string;
}) {
  const { page, scope, aktau, dialog, selectedId } = input;
  if (dialog === 'document') return { hash: formatWorkspaceRoute({ ...scope, page: 'documents', objectId: selectedId }), label: 'Документы' };
  if (dialog === 'work') return { hash: formatWorkspaceRoute({ ...scope, page: 'works', objectId: selectedId }), label: 'Работы' };
  if (page === 'aktau') {
    // «Сводка по городу» is a menu destination of its own, not a place inside the map.
    if (!dialog && aktau.view === 'city' && !aktau.featureId && aktau.city?.tab === 'summary' && !aktau.city.objectId && !aktau.city.incidentId) return null;
    const parent = passportParentRoute(aktau);
    return parent ? { hash: formatAktauRoute({ ...parent.route, ...scope }), label: parent.label } : null;
  }
  // A menu section opened directly (or after a page refresh) has nowhere to go back to:
  // the menu is the way out. Earlier this pointed to «Реестр объектов», a page the user never visited.
  return null;
}
