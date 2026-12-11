'use client';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { DocumentRecord, WorkspaceMeta, WorkspaceResponse } from '@/lib/contracts';
import { CityClientError } from '@/lib/city-client';
import { createDocumentRevisionGuard, documentRevisionOutcomeUnknown, documentRevisionPending, sendDocumentRevision, type DocumentRevisionPending } from '@/lib/document-revision-client';
import { useWorkspaceTransport } from './WorkspaceContext';
import { Field } from './ui-helpers';

export interface DocumentRevisionFormProps {
  document: DocumentRecord;
  head: DocumentRecord;
  meta: WorkspaceMeta;
  entityName: string;
  isContextCurrent: () => boolean;
  onCommitted: (response: WorkspaceResponse) => boolean;
  onOpenDocument: (id: string) => void;
  onRefresh: () => Promise<unknown> | void;
  onClose: () => void;
  canAppend?: boolean;
  permissionReason?: string;
}

export default function DocumentRevisionForm({ document, head, meta, entityName, isContextCurrent, onCommitted, onOpenDocument, onRefresh, onClose, canAppend=true, permissionReason='' }: DocumentRevisionFormProps) {
  const transport = useWorkspaceTransport();
  const [reason, setReason] = useState(''), [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [uncertain, setUncertain] = useState(false), [conflict, setConflict] = useState(false), [denied, setDenied] = useState(false), [completed, setCompleted] = useState(false);
  const [baseline, setBaseline] = useState({ id: head.id, version: head.version });
  const [compared, setCompared] = useState(false);
  const pending = useRef<DocumentRevisionPending | null>(null), locked = useRef(false);
  const [guard] = useState(createDocumentRevisionGuard);
  const scope = JSON.stringify([meta.workspaceId, meta.membershipId, meta.membershipVersion, document.id]);
  const [formScope, setFormScope] = useState(scope);
  if (formScope !== scope) {
    setFormScope(scope);
    setReason(''); setFile(null); setBusy(false); setError(''); setUncertain(false); setConflict(false); setDenied(false); setCompleted(false); setCompared(false); setBaseline({ id: head.id, version: head.version });
  }
  useLayoutEffect(() => { guard.mount(); pending.current = null; locked.current = false; return () => { guard.invalidate(); }; }, [scope, guard]);
  const current = () => guard.current() && isContextCurrent();
  const stale = baseline.id !== head.id || baseline.version !== head.version;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const owningDialog=event.currentTarget?.closest('dialog');
    if (!current() || denied || completed || locked.current || (!canAppend || conflict || stale) && !uncertain) return;
    if (!file && !pending.current) { setError('Выберите непустой файл.'); return; }
    const operation = guard.next();
    const valid = () => current() && guard.current(operation);
    locked.current = true; setBusy(true); setError('');
    let dispatched = false;
    try {
      pending.current = documentRevisionPending({ revisionOf: document.id, expectedHeadId: baseline.id, expectedVersion: baseline.version, file: file!, reason }, pending.current);
      dispatched = true;
      const result = await sendDocumentRevision({ transport, current: valid, onScopeDenied: () => { if (valid()) { setDenied(true); setUncertain(false); pending.current = null; } return valid; } }, pending.current);
      if (!result || !valid()) return;
      pending.current = null; setUncertain(false);
      setCompleted(true);
      if (!onCommitted(result) || !valid()) { if (valid()) setError('Редакция сохранена. Обновите сведения, чтобы открыть её из списка.'); return; }
      if(owningDialog)delete owningDialog.dataset.workspaceDirty;
      onOpenDocument(result.documentId);
    } catch (cause) {
      if (!valid()) return;
      const unknown = dispatched && documentRevisionOutcomeUnknown(cause);
      setUncertain(unknown);
      if (!unknown) pending.current = null;
      if (cause instanceof CityClientError && cause.status === 409) { setConflict(true); setCompared(false); }
      setError((cause instanceof Error ? cause.message : 'Редакция не сохранена.') + (unknown ? ' Исход не подтверждён. Повтор использует тот же файл, основание и ключ.' : ' Ввод формы сохранён.'));
    } finally {
      if (valid()) { locked.current = false; setBusy(false); }
    }
  }
  async function compare() {
    if (!current() || uncertain || busy || locked.current) return;
    const operation = guard.next();
    const valid = () => current() && guard.current(operation);
    try { await onRefresh(); if (valid()) setCompared(true); } catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : 'Не удалось обновить сведения.'); }
  }
  function useCurrentHead() {
    if (!current() || uncertain || busy || !compared) return;
    pending.current = null; setBaseline({ id: head.id, version: head.version }); setConflict(false); setCompared(false); setError('');
  }

  return <form className="document-revision-form" onSubmit={event => void submit(event)}>
    <h4>Добавить редакцию</h4>
    {denied ? <p role="alert" className="media-error">Документ больше недоступен в этом представительстве. Откройте актуальное рабочее пространство.</p> : !canAppend&&!uncertain&&!busy ? <><p className="media-warning">{permissionReason||'Новая редакция недоступна в текущем состоянии документа.'} Уже отправленная операция не отменяется при изменении списка.</p><button type="button" className="button secondary" onClick={onClose}>Закрыть</button></> : <>
      <p>Открыт файл «{document.title}». Новая редакция сохранится отдельно. Прежний файл и ссылки в делах сохранятся.</p>
      <dl className="document-revision-context"><dt>Объект</dt><dd>{entityName}</dd><dt>Представительство</dt><dd>{meta.isOwner || meta.role === 'owner' ? 'Владелец · административный режим' : meta.organizationName || 'Выбранное личное представительство'}</dd><dt>Текущий файл</dt><dd>{head.filename}</dd></dl>
      <fieldset disabled={busy || uncertain || completed}>
        <Field label="Новый файл *"><input type="file" required={!uncertain} accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.csv,.docx,.xlsx" onChange={event => setFile(event.target.files?.[0] || null)}/></Field>
        {file && <p className="document-revision-file">{file.name} · {file.size.toLocaleString('ru-RU')} байт</p>}
        <Field label="Основание изменения *"><textarea required minLength={3} maxLength={1000} rows={3} value={reason} onChange={event => setReason(event.target.value)} placeholder="Что изменилось и почему добавляется отдельная редакция"/></Field>
      </fieldset>
      {(stale || conflict) && !uncertain && <div className="media-warning"><p>Состояние документа изменилось. Файл и основание остаются в форме. Сначала обновите сведения и явно подготовьте новую команду.</p><div className="media-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void compare()}>Обновить сведения</button><button type="button" className="button secondary" disabled={busy || !compared} onClick={useCurrentHead}>Использовать показанную текущую редакцию</button></div></div>}
      {error && <p className="media-error" role="alert">{error}</p>}
      <div className="media-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Закрыть</button><button className="button primary" disabled={busy || completed || !uncertain && (!canAppend || stale || conflict || !file || reason.trim().length<3)}>{busy ? 'Сохраняем…' : uncertain ? 'Уточнить исход прежней загрузки' : completed ? 'Редакция сохранена' : 'Сохранить отдельную редакцию'}</button></div>
    </>}
  </form>;
}
