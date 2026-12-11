'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { AlertTriangle, Check, ClipboardPaste, Download, FileCheck2, FileText, LoaderCircle, Upload } from 'lucide-react';
import type { WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { IMPORT_SAMPLE, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, type ImportFormat, type ImportPreview, type ImportSummary } from '@/lib/importer';
import './import-quality.css';

interface Props {
  state: WorkspaceState;
  workspaceId?: string;
  onCommitted: (response: WorkspaceResponse) => void;
  canWrite: boolean;
}
type Checked = { preview: ImportPreview; input: string; format: ImportFormat; workspaceId?: string; clientRevision: number };
type ApiResponse = { preview?: ImportPreview; state?: WorkspaceState; meta?: WorkspaceResponse['meta']; summary?: ImportSummary; error?: string };
type ImportStep = 'preview' | 'commit' | 'file';
const importSize = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
const fileSize = (size: number) => size < 1024 ? `${importSize.format(size)} Б` : `${importSize.format(size / 1024)} КБ`;

export function ImportPanel(props: Props) {
  return <WorkspaceImportPanel key={props.workspaceId ?? 'personal'} {...props} />;
}

function WorkspaceImportPanel({ state, workspaceId, onCommitted, canWrite }: Props) {
  const transport=useWorkspaceTransport();
  const [input, setInput] = useState('');
  const [format, setFormat] = useState<ImportFormat>('csv');
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState<ImportStep | null>(null);
  const [selectedFile,setSelectedFile] = useState<{name:string;size:number;edited?:boolean} | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<ImportSummary | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const requestNumber = useRef(0);
  const flight = useRef<number | null>(null);
  useEffect(() => () => { requestNumber.current++; flight.current=null; }, []);
  const stale = !!checked && (checked.input !== input || checked.format !== format || checked.workspaceId !== workspaceId || checked.clientRevision !== state.revision);
  const preview = checked?.preview;
  const sample = IMPORT_SAMPLE.replace('block-samal', state.entities.some(entity => entity.id === 'block-samal') ? 'block-samal' : '');

  function start(phase: ImportStep) {
    if (flight.current !== null) return null;
    const ticket = ++requestNumber.current;
    flight.current = ticket;
    setBusy(phase);
    return ticket;
  }
  function finish(ticket: number) {
    if (flight.current !== ticket || requestNumber.current !== ticket) return;
    flight.current = null;
    setBusy(null);
  }
  function editInput(value: string, template = false) {
    if (flight.current !== null || !canWrite) return;
    setInput(value); setChecked(null); setError(''); setSuccess(null);
    setSelectedFile(previous => template || !previous ? null : {...previous,edited:true});
  }
  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const target = event.currentTarget;
    const file = target.files?.[0]; if (!file || !canWrite || flight.current !== null) return;
    setError(''); setChecked(null); setSuccess(null);
    if (file.size > MAX_IMPORT_BYTES) { setError('Файл превышает 750 КБ. Разделите его на несколько частей.'); target.value = ''; return; }
    if (!/\.(csv|json|txt|tsv)$/i.test(file.name)) { setError('Выберите CSV, TSV, TXT или JSON в кодировке UTF-8.'); target.value = ''; return; }
    const ticket = start('file');
    if (ticket === null) return;
    setSelectedFile({name:file.name,size:file.size});
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (ticket !== requestNumber.current) return;
      setInput(decoded); setFormat(/\.json$/i.test(file.name) ? 'json' : 'csv');
    } catch {
      if (ticket === requestNumber.current) {
        setSelectedFile(selectedFile);
        setError('Не удалось прочитать UTF-8. Сохраните файл в кодировке UTF-8 и повторите.');
      }
    } finally {
      if (ticket === requestNumber.current) target.value = '';
      finish(ticket);
    }
  }
  function downloadSample() {
    const url = URL.createObjectURL(new Blob(['\uFEFF' + sample], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'qala-object-import-template.csv'; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function request(phase: 'preview' | 'commit') {
    if (!canWrite || !input.trim()) return;
    if (phase === 'commit' && (!checked?.preview.valid || stale)) return;
    const ticket = start(phase);
    if (ticket === null) return;
    const snapshot = { input, format, workspaceId, clientRevision: state.revision };
    setError(''); setSuccess(null);
    try {
      const response = await transport.fetch('/api/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}) },
        body: JSON.stringify({ phase, format, text: input, revision: phase === 'commit' ? checked!.preview.revision : state.revision }),
      });
      const data = await response.json() as ApiResponse;
      if (ticket !== requestNumber.current) return;
      if (!response.ok) {
        if (response.status === 409) setChecked(null);
        throw new Error(data.error || 'Не удалось обработать импорт. Повторите проверку.');
      }
      if (phase === 'preview') {
        if (!data.preview) throw new Error('Сервер не вернул результат проверки.');
        setChecked({ ...snapshot, preview: data.preview });
      } else {
        if (!data.state || !data.meta || !data.summary) throw new Error('Сервер не подтвердил сохранение. Обновите пространство и проверьте результат перед повтором.');
        onCommitted({ state: data.state, meta: data.meta }); setSuccess(data.summary); setChecked(null); setInput(''); setSelectedFile(null);
      }
    } catch (failure) {
      if (ticket === requestNumber.current) setError(failure instanceof Error ? failure.message : 'Сетевая ошибка. Проверьте соединение.');
    }
    finally { finish(ticket); }
  }

  return <div className="import-layout">
    <section className="panel import-editor" data-workspace-dirty={input || busy ? 'true' : undefined}>
      <div className="panel-heading"><div><h2>Импорт объектов</h2><p>Сначала проверка каждой строки, затем общее сохранение.</p></div><FileCheck2 size={24} /></div>
      <div className="import-instructions"><strong>CSV или JSON · до {MAX_IMPORT_ROWS} объектов</strong><p>Для нового объекта укажите тип, название и источник. Для обновления добавьте существующий <code>id</code>. Родитель должен быть создан заранее. Пустая ячейка характеристики очищает её значение.</p></div>
      {!canWrite && <div className="iq-notice warning"><AlertTriangle size={18} /><span>Импорт доступен владельцу рабочего пространства.</span></div>}
      <div className="import-controls">
        <label className="import-format">Формат<select value={format} disabled={!!busy} onChange={event => { if (flight.current !== null) return; setFormat(event.target.value as ImportFormat); setChecked(null); setSuccess(null); }}><option value="csv">CSV / TSV</option><option value="json">JSON</option></select></label>
        <button type="button" className="button secondary" disabled={!!busy || !canWrite} onClick={() => fileRef.current?.click()}><Upload size={16} />Выбрать файл</button>
        <input ref={fileRef} className="iq-file-input" type="file" accept=".csv,.tsv,.txt,.json" disabled={!!busy || !canWrite} onChange={event => void readFile(event)} tabIndex={-1} aria-label="Файл импорта объектов" />
        <button className="text-button" disabled={!!busy} onClick={downloadSample}><Download size={16} />Шаблон CSV</button>
      </div>
      {selectedFile && <p className="import-file-meta"><FileText size={16} aria-hidden="true"/><span><strong>{selectedFile.name}</strong> · {fileSize(selectedFile.size)}{selectedFile.edited && ' · Текст изменён'}</span></p>}
      <label className="import-text-label" htmlFor="qala-import-text">Содержимое файла</label>
      <textarea id="qala-import-text" className="import-source" spellCheck={false} disabled={!!busy || !canWrite} value={input} onChange={event => editInput(event.target.value)} placeholder={'typeId;name;parentId;source\nbuilding;Название дома;идентификатор квартала;Источник сведений'} />
      <div className="import-editor-footer"><span>UTF-8 · разделитель «;», запятая или табуляция</span><button className="text-button" disabled={!!busy || !canWrite} onClick={() => { if (flight.current !== null) return; editInput(sample,true); setFormat('csv'); }}><ClipboardPaste size={15} />Вставить пример</button></div>
      <div id="qala-import-check-status" className="import-wait" role="status" aria-live="polite" aria-atomic="true">
        {busy === 'file' ? 'Читаем выбранный файл.' : busy === 'preview' ? 'Проверяем строки пакета. Дождитесь результата, данные ещё не сохранены.' : ''}
      </div>
      <div className="import-actions"><p>При ошибке пакет остаётся несохранённым.</p><button type="button" className="button primary" aria-describedby="qala-import-check-status"
        disabled={!!busy || !input.trim() || !canWrite} onClick={() => void request('preview')}>{busy === 'preview' ? <LoaderCircle className="spin" size={17} aria-hidden="true"/> : <FileCheck2 size={17} aria-hidden="true"/>}{busy === 'preview' ? 'Проверяем…' : 'Проверить данные'}</button></div>
    </section>
    <aside className="panel import-help"><div className="panel-heading"><h2>Правила загрузки</h2></div><div className="import-help-body">
      <h3>Колонки объекта</h3><p><code>typeId</code>, <code>name</code>, <code>parentId</code>, <code>address</code>, <code>description</code>, <code>source</code>.</p>
      <h3>Характеристики</h3><p><code>data.year</code>, <code>data.floors</code> и другие ключи из конструктора. JSON также принимает объект <code>data</code>.</p>
      <h3>Состояние и видимость</h3><p><code>status</code>: active, attention, planned, archived.<br /><code>visibility</code>: public, members, staff. Для новых объектов по умолчанию: planned и staff.</p>
      <h3>Положение на схеме</h3><p>Укажите вместе <code>x</code>, <code>z</code>, <code>width</code>, <code>depth</code>, <code>height</code>. Эти координаты относятся к условной схеме квартала.</p>
      <h3>Обновление</h3><p>Колонка <code>id</code> явно выбирает существующий объект. Совпадение одного названия не перезаписывает паспорт. Пропущенные колонки сохраняют прежние значения.</p>
    </div></aside>
    {error && <div className="iq-notice error import-wide" role="alert"><AlertTriangle size={19} /><span>{error}</span></div>}
    {success && <div className="iq-notice success import-wide" role="status"><Check size={20} /><span>Импорт сохранён. Создано: <strong>{success.created}</strong>, обновлено: <strong>{success.updated}</strong>. Записи добавлены в историю.</span></div>}
    {preview && <section className="panel import-wide import-preview">
      <div className="panel-heading"><div><h2>Результат проверки</h2><p>Ревизия пространства: {preview.revision}. Строк: {preview.total}.</p></div><span className={'iq-badge ' + (preview.valid && !stale ? 'success' : 'warning')}>{stale ? 'Требуется новая проверка' : preview.valid ? 'Готово к сохранению' : 'Есть ошибки'}</span></div>
      <div className="import-summary"><span><b>{preview.createCount}</b> новых объектов</span><span><b>{preview.updateCount}</b> обновлений</span><span><b>{preview.rows.filter(row => row.errors.length).length + preview.errors.length}</b> ошибок</span></div>
      {stale && <div className="iq-notice warning"><AlertTriangle size={18} /><span>Данные изменились после проверки. Проверьте файл заново перед сохранением.</span></div>}
      {!!preview.errors.length && <div className="iq-notice error" role="alert"><AlertTriangle size={18} /><div>{preview.errors.map((message, index) => <p key={index}>{message}</p>)}</div></div>}
      {!!preview.rows.length && <div className="table-scroll"><table className="data-table import-table"><thead><tr><th>Строка</th><th>Объект</th><th>Действие</th><th>Результат</th></tr></thead><tbody>{preview.rows.map(row => <tr key={row.row}><td>{row.row}</td><td><strong>{row.name || 'Название не указано'}</strong><small>{state.types.find(type => type.id === row.typeId)?.label || row.typeId || 'Тип не указан'}{row.id ? ` · ${row.id}` : ''}</small></td><td><span className={'iq-badge ' + (row.action === 'invalid' ? 'warning' : 'neutral')}>{row.action === 'create' ? 'Создание' : row.action === 'update' ? 'Обновление' : 'Ошибка'}</span></td><td>{row.errors.length ? row.errors.map((message, index) => <p className="import-row-error" key={index}>{message}</p>) : <span className="import-row-valid"><Check size={15} />Проверено<span className="import-changes">{row.changes.slice(0, 5).join(', ')}{row.changes.length > 5 ? ` и ещё ${row.changes.length - 5}` : ''}</span></span>}</td></tr>)}</tbody></table></div>}
      <div id="qala-import-save-status" className="import-wait" role="status" aria-live="polite" aria-atomic="true">
        {busy === 'commit' ? 'Сохраняем проверенный пакет. Дождитесь подтверждения.' : ''}
      </div>
      <div className="import-actions"><p>Все строки будут сохранены одним пакетом с историей изменений.</p><button type="button" className="button primary" aria-describedby="qala-import-save-status"
        disabled={!preview.valid || stale || !!busy || !canWrite} onClick={() => void request('commit')}>{busy === 'commit' ? <LoaderCircle className="spin" size={17} aria-hidden="true"/> : <Check size={17} aria-hidden="true"/>}{busy === 'commit' ? 'Сохраняем…' : 'Сохранить'}</button></div>
    </section>}
  </div>;
}
export default ImportPanel;
