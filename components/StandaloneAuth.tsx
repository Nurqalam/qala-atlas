'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, KeyRound, LogOut, Plus, Search, ShieldCheck, UserRound, X } from 'lucide-react';
import type { StandaloneAccount } from '@/lib/standalone-runtime';
import type { PublicWorkspaceMembership } from '@/lib/membership-contracts';
import type { SectionKey, ViewRole } from '@/lib/contracts';
import { accountHref, standaloneLoginDestination, userManagementHref, workingSystemHref } from '@/lib/interface-navigation';
import { Modal } from './ui-helpers';
import QalaBrand from './QalaBrand';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import './standalone-auth.css';
import './caspian-cases.css';

async function requestJson<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) {
    const publicAuth = ['/api/auth/login', '/api/auth/admin-login', '/api/auth/activate'].includes(path);
    if ((response.status === 401 && !publicAuth) || (response.status === 403 && path.startsWith('/api/admin/'))) authBoundary('/login');
    throw new Error(result?.error || 'Не удалось выполнить запрос.');
  }
  if (!result) throw new Error('Ответ сервера недоступен. Повторите запрос.');
  return result;
}

function authBoundary(path: string) {
  window.dispatchEvent(new Event('qala-auth-boundary'));
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith('qala')) sessionStorage.removeItem(key);
    }
  } catch {}
  // The marker invalidates other tabs. Authorization always comes from the server.
  try { localStorage.setItem('qala-auth-generation', crypto.randomUUID()); } catch {}
  window.location.replace(path);
}

function useAuthLifetime(onBoundary: () => void, adminOnly = false) {
  const generation = useRef(0);
  useEffect(() => {
    const lifetime = generation;
    let marker: string | null = null;
    try { marker = localStorage.getItem('qala-auth-generation'); } catch {}
    let principalId: string | null = null;
    let checking = false;
    const clear = () => { lifetime.current++; onBoundary(); };
    const checkMarker = () => {
      try {
        if (localStorage.getItem('qala-auth-generation') !== marker) {
          clear();
          window.location.replace('/login');
          return false;
        }
      } catch {}
      return true;
    };
    const check = async () => {
      if (!checkMarker() || checking || document.visibilityState === 'hidden') return;
      const at = lifetime.current;
      checking = true;
      try {
        const { account } = await requestJson<{ account: StandaloneAccount }>('/api/auth/session');
        if (at !== lifetime.current) return;
        if (adminOnly && !account.admin || principalId && account.principalId !== principalId) {
          authBoundary('/login');
          return;
        }
        principalId = account.principalId;
      } catch {
        // Authentication failures are handled by requestJson. Transient network errors can retry.
      } finally {
        checking = false;
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === 'qala-auth-generation') checkMarker();
    };
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clear();
      window.location.reload();
    };
    window.addEventListener('qala-auth-boundary', clear);
    window.addEventListener('storage', storage);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', check);
    const interval = window.setInterval(check, 30_000);
    void check();
    return () => {
      lifetime.current++;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('qala-auth-boundary', clear);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', restore);
    };
  }, [adminOnly, onBoundary]);
  return generation;
}

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function Brand({ href = workingSystemHref }: { href?: string }) {
  return <a href={href} className="sa-brand">
    <QalaBrand />
  </a>;
}

function EntryPage({ title, context, intro, children }: { title: string; context: string; intro: string; children: ReactNode }) {
  return <main className="sa-page sa-entry">
    <div className="sa-entry-layout">
      <div className="sa-entry-context">
        <Brand />
        <h2>{context}</h2>
        <p>{intro}</p>
      </div>
      <section className="sa-card sa-entry-card" aria-labelledby="sa-entry-title">
        <h1 id="sa-entry-title">{title}</h1>
        {children}
      </section>
    </div>
  </main>;
}

export function LoginForm({ admin = false }: { admin?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      await requestJson(admin ? '/api/auth/admin-login' : '/api/auth/login', {
        email: data.get('email'), password: data.get('password'),
      });
      form.reset();
      authBoundary(standaloneLoginDestination(admin));
    } catch (failure) {
      setError(message(failure, 'Ошибка входа.'));
      setBusy(false);
    }
  }

  return <EntryPage title={admin ? 'Вход администратора' : 'Вход в рабочий кабинет'}
    context={admin ? 'Управление доступом' : 'Город и его объекты'}
    intro={admin ? 'Откройте консоль, чтобы управлять пользователями и назначениями. Из консоли можно перейти в рабочую систему.'
      : 'Работайте с картой, паспортами и документами в пределах назначенных вам полномочий.'}>
    <p>{admin ? 'Используйте личный аккаунт с правами администратора.' : 'Введите данные своего личного аккаунта.'}</p>
    <form className="sa-form" onSubmit={submit}>
      <label>Электронная почта<input name="email" type="email" autoComplete="username" required maxLength={254} /></label>
      <label>Пароль<input name="password" type="password" autoComplete="current-password" required maxLength={1024} /></label>
      {error && <p className="sa-error" role="alert">{error}</p>}
      <button className="sa-button primary" disabled={busy}>{busy ? 'Проверяем…' : 'Войти'}<ArrowRight size={18} /></button>
    </form>
    <nav className="sa-entry-links" aria-label="Другие способы входа">
      <a href="/activate">Активация или сброс доступа</a>
      <a href={admin ? '/login' : '/admin/login'}>{admin ? 'Вход в рабочий кабинет' : 'Вход администратора'}</a>
    </nav>
  </EntryPage>;
}

export function ActivationForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError('');
    if (data.get('password') !== data.get('confirm')) {
      setError('Пароли не совпадают.');
      return;
    }
    setBusy(true);
    try {
      await requestJson('/api/auth/activate', { token: data.get('token'), password: data.get('password') });
      form.reset();
      setDone(true);
    } catch (failure) {
      setError(message(failure, 'Ошибка активации.'));
    } finally {
      setBusy(false);
    }
  }

  return <EntryPage title="Активация и сброс доступа" context="Настройка доступа"
    intro="Получите одноразовый код у администратора. С его помощью можно задать или обновить личный пароль.">
    {done ? <div className="sa-result" role="status">
      <ShieldCheck size={23} /><p>Пароль сохранён. Прежние сеансы завершены.</p>
      <a className="sa-button primary" href="/login">Войти с новым паролем<ArrowRight size={16} /></a>
    </div> : <>
      <p>Введите код доступа и придумайте пароль.</p>
      <form className="sa-form" onSubmit={submit}>
        <label>Одноразовый код<input type="password" name="token" autoComplete="off" required pattern="[a-f0-9]{64}" /></label>
        <label>Новый пароль<input type="password" name="password" autoComplete="new-password" required minLength={12} maxLength={1024} /></label>
        <label>Повторите пароль<input type="password" name="confirm" autoComplete="new-password" required minLength={12} maxLength={1024} /></label>
        <small>Не менее 12 символов. Код действует ограниченное время и используется один раз.</small>
        {error && <p className="sa-error" role="alert">{error}</p>}
        <button className="sa-button primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить пароль'}</button>
      </form>
    </>}
    <a href="/login" className="sa-back"><ArrowLeft size={16} /> Вернуться ко входу</a>
  </EntryPage>;
}

export function AccountPanel() {
  const [account, setAccount] = useState<StandaloneAccount | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const clear = useCallback(() => { setAccount(null); setError(''); setBusy(false); }, []);
  const generation = useAuthLifetime(clear);
  useEffect(() => {
    let active = true;
    const at = generation.current;
    requestJson<{ account: StandaloneAccount }>('/api/auth/session')
      .then(result => { if (active && at === generation.current) setAccount(result.account); })
      .catch(() => { if (active && at === generation.current) authBoundary('/login'); });
    return () => { active = false; };
  }, [generation]);

  async function logout() {
    const at = generation.current;
    setBusy(true);
    setError('');
    try {
      await requestJson('/api/auth/logout', {});
      if (at === generation.current) authBoundary('/login');
    } catch (failure) {
      if (at === generation.current) {
        setError(message(failure, 'Не удалось выйти.'));
        setBusy(false);
      }
    }
  }

  async function password(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const at = generation.current;
    setBusy(true);
    setError('');
    try {
      await requestJson('/api/auth/password', { currentPassword: data.get('current'), newPassword: data.get('password') });
      if (at === generation.current) {
        form.reset();
        authBoundary('/login');
      }
    } catch (failure) {
      if (at === generation.current) {
        setError(message(failure, 'Ошибка смены пароля.'));
        setBusy(false);
      }
    }
  }

  return <main className="sa-page">
    <div className="sa-container sa-account">
      <header className="sa-header"><Brand /><a href={workingSystemHref} className="sa-button secondary">Рабочая система<ArrowRight size={16} /></a></header>
      <h1>Мой аккаунт</h1>
      {account ? <div className="sa-account-grid">
        <section className="sa-card sa-account-summary">
          <span className="sa-avatar"><UserRound size={25} /></span>
          <h2>{account.displayName}</h2>
          <p>{account.email}</p>
          <span className="sa-badge">{account.admin ? 'Администратор' : 'Пользователь'}</span>
          {account.admin && <a href={userManagementHref} className="sa-button secondary"><ShieldCheck size={17} />Управление пользователями</a>}
          <button type="button" className="sa-button secondary" disabled={busy} onClick={logout}><LogOut size={17} />Выйти</button>
        </section>
        <section className="sa-card">
          <h2>Сменить пароль</h2>
          <p>После смены пароля потребуется заново войти на всех устройствах.</p>
          <form className="sa-form" onSubmit={password}>
            <label>Текущий пароль<input type="password" name="current" autoComplete="current-password" required /></label>
            <label>Новый пароль<input type="password" name="password" autoComplete="new-password" required minLength={12} maxLength={1024} /></label>
            {error && <p role="alert" className="sa-error">{error}</p>}
            <button className="sa-button primary" disabled={busy}><KeyRound size={17} />Сменить пароль</button>
          </form>
        </section>
      </div> : <p className="sa-state" role="status">Загружаем аккаунт…</p>}
    </div>
  </main>;
}

const sections: Record<SectionKey, string> = {
  overview: 'Обзор', technical: 'Технические сведения', utilities: 'Сети и услуги',
  condition: 'Состояние', facade: 'Фасад и территория', finance: 'Финансы',
  works: 'Работы', documents: 'Документы', relations: 'Связи', history: 'История',
};
const roleLabels: Record<ViewRole, string> = {
  operator: 'Оператор', manager: 'Управление организацией', lift: 'Лифтовая организация',
  resident: 'Житель / представитель объекта', public: 'Наблюдатель',
};
const statusLabels: Record<StandaloneAccount['status'], string> = {
  active: 'Активен', disabled: 'Отключён', pending: 'Ожидает активации',
};
type GrantData = {
  members: PublicWorkspaceMembership[];
  entities: { id: string; name: string; typeId: string }[];
};
type Space = { id: string; name: string };
type Activation = { token: string; expiresAt: string };

function Grants({ account, workspaceId }: { account: StandaloneAccount; workspaceId: string }) {
  const [data, setData] = useState<GrantData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PublicWorkspaceMembership | null>(null);
  const [confirm, setConfirm] = useState<PublicWorkspaceMembership | null>(null);
  const generation = useRef(0);
  const path = '/api/admin/accounts/' + encodeURIComponent(account.principalId) + '/grants?workspaceId=' + encodeURIComponent(workspaceId);
  async function refresh() {
    const at = generation.current;
    const result = await requestJson<GrantData>(path);
    if (at === generation.current) setData(result);
  }
  useEffect(() => {
    const lifetime = generation;
    const at = ++lifetime.current;
    requestJson<GrantData>(path)
      .then(result => { if (at === lifetime.current) setData(result); })
      .catch(failure => { if (at === lifetime.current) setError(message(failure, 'Ошибка загрузки полномочий.')); });
    return () => { lifetime.current++; };
  }, [path]);

  function showForm(member: PublicWorkspaceMembership | null) {
    setEditing(member);
    setError('');
    setFormOpen(true);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const at = generation.current;
    setBusy(true);
    setError('');
    try {
      await requestJson(path, {
        action: editing ? 'update' : 'create',
        ...(editing ? { id: editing.id, expectedVersion: editing.version } : {}),
        grant: {
          organizationId: values.get('organizationId') || null,
          role: values.get('role'),
          entityIds: values.getAll('entityIds'),
          modules: values.getAll('modules'),
          validTo: values.get('validTo') ? new Date(String(values.get('validTo'))).toISOString() : null,
        },
      });
      if (at !== generation.current) return;
      setEditing(null);
      setFormOpen(false);
      await refresh();
    } catch (failure) {
      if (at === generation.current) setError(message(failure, 'Ошибка сохранения назначения.'));
    } finally {
      if (at === generation.current) setBusy(false);
    }
  }

  async function revoke(member: PublicWorkspaceMembership) {
    const at = generation.current;
    setConfirm(null);
    setBusy(true);
    setError('');
    try {
      await requestJson(path, { action: 'revoke', id: member.id, expectedVersion: member.version });
      if (at === generation.current) {
        if (editing?.id === member.id) { setEditing(null); setFormOpen(false); }
        await refresh();
      }
    } catch (failure) {
      if (at === generation.current) setError(message(failure, 'Ошибка отзыва назначения.'));
    } finally {
      if (at === generation.current) setBusy(false);
    }
  }

  const nameFor = (id: string) => data?.entities.find(entity => entity.id === id)?.name ?? id;
  return <section className="sa-grants" aria-label="Назначения пользователя">
    {error && <p className="sa-error" role="alert">{error}</p>}
    {!data && !error && <p className="sa-state" role="status">Загружаем назначения…</p>}
    {data && <>
      {data.members.length ? <ul className="sa-grant-list">{data.members.map(member => <li key={member.id}>
        <strong>{member.organizationId ? nameFor(member.organizationId) : 'Отдельный объект'}</strong>
        <p>{roleLabels[member.role]} · {member.revokedAt ? 'Отозвано' : member.validTo ? 'до ' + new Date(member.validTo).toLocaleString('ru-RU') : 'Без ограничения срока'}</p>
        {member.entityIds.length > 0 && <small>{member.entityIds.map(nameFor).join(', ')}</small>}
        {!member.revokedAt && <div className="sa-actions">
          <button type="button" className="sa-button quiet" disabled={busy} onClick={() => showForm(member)}>Изменить</button>
          <button type="button" className="sa-button quiet danger" disabled={busy} onClick={() => setConfirm(member)}>Отозвать</button>
        </div>}
      </li>)}</ul> : <p className="sa-state">В этом пространстве назначений пока нет.</p>}
      {!formOpen && <button type="button" className="sa-button secondary" disabled={busy} onClick={() => showForm(null)}><Plus size={16} />Добавить назначение</button>}
      {formOpen && <form className="sa-form sa-grant-editor" key={editing?.id ?? 'new'} onSubmit={submit}
        onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); setFormOpen(false); } }}>
        <h3>{editing ? 'Изменить назначение' : 'Новое назначение'}</h3>
        <label>Организация<select name="organizationId" defaultValue={editing?.organizationId ?? ''} disabled={!!editing}>
          <option value="">Без организации · отдельный объект</option>
          {data.entities.filter(entity => entity.typeId === 'organization').map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}
        </select></label>
        {editing && <input type="hidden" name="organizationId" value={editing.organizationId ?? ''} />}
        <label>Рабочая роль<select name="role" defaultValue={editing?.role ?? 'manager'}>
          {Object.entries(roleLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <fieldset><legend>Доступные объекты</legend><div className="sa-checks">
          {data.entities.filter(entity => entity.typeId !== 'organization').map(entity =>
            <label key={entity.id} className="sa-check"><input name="entityIds" type="checkbox" value={entity.id} defaultChecked={editing?.entityIds.includes(entity.id)} />{entity.name}</label>)}
        </div></fieldset>
        <fieldset><legend>Разделы рабочего кабинета</legend><div className="sa-checks">
          {(Object.keys(sections) as SectionKey[]).map(section =>
            <label key={section} className="sa-check"><input name="modules" type="checkbox" value={section} defaultChecked={editing ? editing.modules.includes(section) : section === 'overview'} />{sections[section]}</label>)}
        </div></fieldset>
        <label>Срок окончания (местное время)<input name="validTo" type="datetime-local" defaultValue={editing?.validTo ?
          new Date(Date.parse(editing.validTo) - new Date(editing.validTo).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''} /></label>
        <div className="sa-actions">
          <button className="sa-button primary" disabled={busy}>Сохранить назначение</button>
          <button type="button" className="sa-button secondary" disabled={busy} onClick={() => setFormOpen(false)}>Отмена</button>
        </div>
      </form>}
    </>}
    {confirm && <Modal title="Отозвать назначение?" onClose={() => setConfirm(null)}>
      <div className="sa-dialog-body">
        <p>Пользователь потеряет доступ по этому назначению. Другие назначения сохранятся.</p>
        <div className="sa-actions">
          <button type="button" className="sa-button secondary" onClick={() => setConfirm(null)}>Отмена</button>
          <button type="button" className="sa-button destructive" onClick={() => void revoke(confirm)}>Отозвать</button>
        </div>
      </div>
    </Modal>}
  </section>;
}

type AccountAction = 'role' | 'disable' | 'reactivate' | 'reset' | 'activation' | 'token.revoke';

function availableActions(account: StandaloneAccount): { id: AccountAction; label: string; detail: string; danger?: boolean }[] {
  return [
    {
      id: 'role', label: account.admin ? 'Снять права администратора' : 'Назначить администратором',
      detail: account.admin ? 'Пользователь потеряет полный доступ ко всем пространствам и управление пользователями. Действующие сеансы завершатся. После повторного входа останется только доступ по действующим назначениям.'
        : 'Пользователь получит доступ к управлению пользователями и рабочим пространствам установки. Действующие сеансы будут завершены.',
      danger: account.admin,
    },
    account.status === 'disabled'
      ? { id: 'reactivate', label: 'Восстановить доступ', detail: 'Аккаунт снова сможет использовать назначенные полномочия после входа.' }
      : { id: 'disable', label: 'Отключить аккаунт', detail: 'Вход будет недоступен. Действующие сеансы будут завершены.', danger: true },
    account.status === 'pending'
      ? { id: 'activation', label: 'Выпустить код активации', detail: 'Создадим новый одноразовый код для первого входа.' }
      : { id: 'reset', label: 'Выпустить код сброса пароля', detail: 'Создадим одноразовый код. Передайте его владельцу аккаунта безопасным способом.' },
    { id: 'token.revoke', label: 'Отозвать выданные коды', detail: 'Ранее выданные одноразовые коды этого аккаунта перестанут действовать.', danger: true },
  ];
}

export function AccountsAdmin() {
  const [accounts, setAccounts] = useState<StandaloneAccount[] | null>(null);
  const [workspaces, setWorkspaces] = useState<Space[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('all');
  const [status, setStatus] = useState('all');
  const [createOpen, setCreateOpen] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (createOpen) createInput.current?.focus(); }, [createOpen]);

  function closeCreate() {
    setCreateOpen(false);
    createButton.current?.focus();
  }
  const [pending, setPending] = useState<ReturnType<typeof availableActions>[number] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<Activation | null>(null);
  const clear = useCallback(() => {
    setAccounts(null);
    setWorkspaces([]);
    setWorkspaceId('');
    setSelectedId(null);
    setQuery('');
    setRole('all');
    setStatus('all');
    setCreateOpen(false);
    setPending(null);
    setToken(null);
    setError('');
    setNotice('');
    setBusy(false);
  }, []);
  const generation = useAuthLifetime(clear, true);
  const selected = accounts?.find(account => account.principalId === selectedId);

  async function refresh() {
    const at = generation.current;
    try {
      const result = await requestJson<{ accounts: StandaloneAccount[] }>('/api/admin/accounts');
      if (at === generation.current) setAccounts(result.accounts);
    } catch (failure) {
      if (at === generation.current) setError(message(failure, 'Не удалось загрузить список пользователей.'));
    }
  }

  useEffect(() => {
    const at = generation.current;
    requestJson<{ accounts: StandaloneAccount[] }>('/api/admin/accounts')
      .then(result => { if (at === generation.current) setAccounts(result.accounts); })
      .catch(failure => { if (at === generation.current) setError(message(failure, 'Не удалось загрузить список пользователей.')); });
    requestJson<{ workspaces: Space[]; defaultWorkspaceId: string | null }>('/api/workspaces')
      .then(result => {
        if (at !== generation.current) return;
        setWorkspaces(result.workspaces);
        setWorkspaceId(result.defaultWorkspaceId ?? '');
      })
      .catch(failure => { if (at === generation.current) setError(message(failure, 'Не удалось загрузить пространства.')); });
  }, [generation]);

  function choose(id: string | null) {
    setSelectedId(id);
    setError('');
    setNotice('');
    setToken(null);
    setPending(null);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const at = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    setToken(null);
    try {
      const result = await requestJson<{ activation: Activation }>('/api/admin/accounts', {
        email: data.get('email'), displayName: data.get('displayName'), admin: data.get('admin') === 'on',
      });
      if (at !== generation.current) return;
      form.reset();
      closeCreate();
      setToken(result.activation);
      setNotice('Пользователь создан.');
      await refresh();
    } catch (failure) {
      if (at === generation.current) setError(message(failure, 'Ошибка создания аккаунта.'));
    } finally {
      if (at === generation.current) setBusy(false);
    }
  }

  async function runAction(account: StandaloneAccount, action: AccountAction) {
    const at = generation.current;
    setPending(null);
    setBusy(true);
    setError('');
    setNotice('');
    setToken(null);
    try {
      const result = await requestJson<Partial<Activation>>('/api/admin/accounts/' + encodeURIComponent(account.principalId), {
        action, expectedVersion: account.version, ...(action === 'role' ? { admin: !account.admin } : {}),
      });
      if (at !== generation.current) return;
      if (result.token && result.expiresAt) setToken({ token: result.token, expiresAt: result.expiresAt });
      setNotice('Изменения сохранены.');
      await refresh();
    } catch (failure) {
      if (at === generation.current) setError(message(failure, 'Ошибка изменения аккаунта.'));
    } finally {
      if (at === generation.current) setBusy(false);
    }
  }

  const search = query.trim().toLocaleLowerCase('ru-RU');
  const filtered = accounts?.filter(account =>
    (!search || [account.email, account.displayName].some(value => value.toLocaleLowerCase('ru-RU').includes(search))) &&
    (role === 'all' || account.admin === (role === 'admin')) &&
    (status === 'all' || account.status === status));

  return <main className="sa-page">
    <div className="sa-container sa-console">
      <header className="sa-header">
        <div className="sa-header-identity"><Brand /><span><ShieldCheck size={16} /> Административная консоль</span></div>
        <nav className="sa-actions" aria-label="Переходы из консоли">
          <a href={accountHref} className="sa-button secondary"><UserRound size={16} />Мой аккаунт</a>
          <a href={workingSystemHref} className="sa-button primary">Открыть рабочую систему<ArrowRight size={17} /></a>
        </nav>
      </header>
      <div className="sa-heading">
        <div><h1>Управление пользователями</h1><p>Личные аккаунты, администраторы и доступ к объектам.</p></div>
        {accounts && <button ref={createButton} type="button" className="sa-button secondary" aria-expanded={createOpen} aria-controls="sa-user-create"
          disabled={busy} onClick={() => { if (createOpen) closeCreate(); else setCreateOpen(true); setError(''); }}><Plus size={18} />Создать пользователя</button>}
      </div>
      {error && <p className="sa-error" role="alert">{error}</p>}
      {notice && <p className="sa-notice" role="status">{notice}</p>}
      {token && <section className="sa-card sa-token" aria-label="Одноразовый код доступа">
        <div className="sa-card-heading"><h2>Одноразовый код доступа</h2><button type="button" className="sa-icon" aria-label="Скрыть код" onClick={() => setToken(null)}><X size={19} /></button></div>
        <p>Передайте код владельцу аккаунта защищённым способом. Пользователь задаст пароль на странице <a href="/activate">активации</a>. Действует до {new Date(token.expiresAt).toLocaleString('ru-RU')}.</p>
        <label>Код доступа<textarea readOnly value={token.token} spellCheck={false} /></label>
      </section>}
      <div className="sa-admin-grid">
        <section className="sa-card sa-users" aria-labelledby="sa-users-title" aria-busy={accounts === null && !error}>
          <div className="sa-card-heading"><h2 id="sa-users-title">Пользователи</h2>
            {accounts && <span className="sa-count" role="status">{filtered?.length} из {accounts.length}</span>}
          </div>
          {accounts && <div className="sa-filters">
            <label className="sa-search"><span>Поиск</span><span className="sa-search-input"><Search size={17} />
              <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Имя или электронная почта" /></span></label>
            <label>Роль<select value={role} onChange={event => setRole(event.target.value)}>
              <option value="all">Все роли</option><option value="admin">Администраторы</option><option value="user">Пользователи</option>
            </select></label>
            <label>Статус<select value={status} onChange={event => setStatus(event.target.value)}>
              <option value="all">Все статусы</option>{Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
          </div>}
          {accounts === null ? <div className="sa-state" role="status">{error ? <>
            <p>Список недоступен.</p><button type="button" className="sa-button secondary" onClick={() => { setError(''); void refresh(); }}>Повторить</button>
          </> : 'Загружаем пользователей…'}</div> : filtered?.length ? (
            <div className="sa-table-scroll" role="region" tabIndex={0} aria-label="Список пользователей">
              <table className="sa-users-table">
                <thead><tr><th scope="col">Пользователь</th><th scope="col">Роль</th><th scope="col">Статус</th></tr></thead>
                <tbody>{filtered.map(account => <tr key={account.principalId} data-selected={selectedId === account.principalId || undefined}>
                  <th scope="row"><button type="button" aria-pressed={selectedId === account.principalId} disabled={busy} onClick={() => choose(account.principalId)}>
                    <strong>{account.displayName}</strong><small>{account.email}</small>
                  </button></th>
                  <td>{account.admin ? 'Администратор' : 'Пользователь'}</td>
                  <td><span className={'sa-badge sa-status-' + account.status}>{statusLabels[account.status]}</span></td>
                </tr>)}</tbody>
              </table>
            </div>
          ) : <div className="sa-state" role="status">
            <strong>{accounts.length ? 'Пользователи не найдены' : 'Пользователей пока нет'}</strong>
            {accounts.length > 0 && <button type="button" className="sa-button quiet" onClick={() => { setQuery(''); setRole('all'); setStatus('all'); }}>Сбросить фильтры</button>}
          </div>}
        </section>

        <div className="sa-admin-detail">
          <section id="sa-user-create" className="sa-card" hidden={!createOpen}
            onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); closeCreate(); } }}>
            <div className="sa-card-heading"><h2>Новый пользователь</h2><button type="button" className="sa-icon" disabled={busy} aria-label="Закрыть создание" onClick={closeCreate}><X size={19} /></button></div>
            {createOpen && <form className="sa-form" onSubmit={create}>
              <label>Имя пользователя<input ref={createInput} name="displayName" required maxLength={180} /></label>
              <label>Электронная почта<input name="email" type="email" required maxLength={254} autoComplete="off" /></label>
              <label className="sa-check"><input name="admin" type="checkbox" />Администратор всей установки</label>
              <p className="sa-form-hint">После создания появится код. Пользователь задаст пароль самостоятельно.</p>
              <button className="sa-button primary" disabled={busy}>{busy ? 'Создаём…' : 'Создать и выпустить код'}</button>
            </form>}
          </section>
          {selected ? <section className="sa-card sa-selected-user" aria-label="Карточка пользователя">
            <div className="sa-card-heading"><div><h2>{selected.displayName}</h2><p>{selected.email}</p></div>
              <button className="sa-icon" type="button" aria-label="Закрыть карточку пользователя" onClick={() => choose(null)} disabled={busy}><X size={19} /></button>
            </div>
            <div className="sa-actions"><span className="sa-badge">{selected.admin ? 'Администратор' : 'Пользователь'}</span>
              <span className={'sa-badge sa-status-' + selected.status}>{statusLabels[selected.status]}</span></div>
            <details className="sa-account-actions" onKeyDown={closeDetailsOnEscape}>
              <summary>Действия с аккаунтом<ChevronDown size={16} /></summary>
              <div>{availableActions(selected).map(action =>
                <button type="button" key={action.id} className={'sa-button quiet' + (action.danger ? ' danger' : '')}
                  disabled={busy} onClick={() => setPending(action)}>{action.label}</button>)}</div>
            </details>
            <h3>Доступ к объектам</h3>
            <label>Рабочее пространство<select value={workspaceId} disabled={busy} onChange={event => { setToken(null); setWorkspaceId(event.target.value); }}>
              <option value="">Выберите пространство</option>
              {workspaces.map(space => <option key={space.id} value={space.id}>{space.name}</option>)}
            </select></label>
            <small>{selected.admin
              ? 'У администратора полный доступ ко всем пространствам установки. Действующие назначения определят его рабочий доступ после снятия глобальной роли.'
              : 'Назначение действует в выбранном пространстве. Если выбрана организация, доступ также ограничен её полномочиями.'}</small>
            {workspaceId && <Grants key={selected.principalId + ':' + workspaceId} account={selected} workspaceId={workspaceId} />}
          </section> : !createOpen && <aside className="sa-card sa-selection-hint">
            <UserRound size={25} /><h2>Доступ и назначения</h2><p>Выберите пользователя из списка.</p>
          </aside>}
        </div>
      </div>
      {selected && pending && <Modal title={pending.label + '?'} onClose={() => setPending(null)}>
        <div className="sa-dialog-body">
          <p><strong>{selected.displayName}</strong></p><p>{pending.detail}</p>
          <div className="sa-actions">
            <button type="button" className="sa-button secondary" onClick={() => setPending(null)}>Отмена</button>
            <button type="button" className={'sa-button ' + (pending.danger ? 'destructive' : 'primary')}
              onClick={() => void runAction(selected, pending.id)}>Подтвердить</button>
          </div>
        </div>
      </Modal>}
    </div>
  </main>;
}
