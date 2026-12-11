'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useState } from 'react';
import { Check, Copy, Download, Info, Link2 } from 'lucide-react';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import { formatRecordRoute } from '@/lib/record-tree';
import './record-identity.css';

export default function RecordIdentity({ id, workspaceId, version, subtree = false, link = false, hideMetadata = false }: { id: string; workspaceId?: string; version?: number; subtree?: boolean; link?: boolean; hideMetadata?: boolean }) {
  const transport=useWorkspaceTransport();
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const href = (format: 'json' | 'csv', scope = 'record') => {
    const params = new URLSearchParams({ format, scope });
    if (workspaceId) params.set('workspaceId', workspaceId);
    return transport.url('/api/records/' + encodeURIComponent(id) + '?' + params.toString());
  };
  async function copy(kind: 'id' | 'link') {
    setError('');
    try {
      const text = kind === 'id' ? id : new URL(formatRecordRoute(id, workspaceId, transport.membershipId), window.location.origin + '/').href;
      await navigator.clipboard.writeText(text); setCopied(kind);
    } catch { setError('Выделите и скопируйте идентификатор.'); }
  }
  // ID, version, link and export are for staff who need them, not for every card a visitor
  // reads: they stay one click away behind a single disclosure.
  return <details className="record-identity-disclosure" onKeyDown={closeDetailsOnEscape}>
    <summary><Info size={15} aria-hidden="true"/>Сведения о записи</summary>
    <div className="record-identity">
    {!hideMetadata && <><span className="record-identity-label">ID</span><code>{id}</code>
      <button type="button" aria-label="Скопировать идентификатор" title="Скопировать идентификатор" onClick={() => void copy('id')}>{copied === 'id' ? <Check size={15}/> : <Copy size={15}/>}</button>
      {version !== undefined && <span className="record-version">Версия {version}</span>}
    </>}
    {link && <button type="button" onClick={() => void copy('link')}><Link2 size={15}/>{copied === 'link' ? 'Ссылка скопирована' : 'Ссылка'}</button>}
    <details className="record-export-menu"><summary><Download size={15}/>Выгрузить</summary><div>
      <a href={href('json')}>Карточка · JSON</a><a href={href('csv')}>Карточка · CSV</a>
      {subtree && <><a href={href('json', 'subtree')}>С вложенными записями · JSON</a><a href={href('csv', 'subtree')}>С вложенными записями · CSV</a></>}
    </div></details>
    {error && <span role="status" className="record-copy-error">{error}</span>}
    </div>
  </details>;
}
