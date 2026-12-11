'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { BookOpen, Building2, Check, ChevronDown, ClipboardList, Download, ExternalLink, FileText, Layers, Plus, Search, ShieldCheck, Wallet, Wrench } from 'lucide-react';
import type { Entity, WorkspaceState } from '@/lib/contracts';
import { HOUSE_OPERATIONS_CATALOG_VERSION, houseOperationGroups, houseOperationModules, houseOperationTypes, isHouseOperationsSchemaComplete, getHouseOperationParentTypeIds } from '@/lib/house-operations-catalog';
import { houseManagementRules, houseManagementSources } from '@/lib/house-management-rules';
import { houseMoneyConcepts, houseServiceLibrary } from '@/lib/house-service-library';
import { date, plural } from './ui-helpers';
import './house-operations.css';

interface Props {
  houseName: string;
  houseId?: string;
  state?: WorkspaceState;
  onInstall?: () => Promise<void>;
  onCreate?: (typeId: string, parentId: string) => void;
  onOpen?: (id: string) => void;
  busy?: boolean;
  workspaceAction?: ReactNode;
}

function scopedEntities(state: WorkspaceState | undefined, houseId: string | undefined): Entity[] {
  if (!state || !houseId) return [];
  const ids = new Set([houseId]);
  for (let expanded = true; expanded;) {
    expanded = false;
    for (const item of state.entities) if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) { ids.add(item.id); expanded = true; }
  }
  return state.entities.filter(item => item.id !== houseId && ids.has(item.id));
}

const searchable = (value: string) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\bodn\b/g, 'одн');

function downloadStructure(houseName: string) {
  const blob = new Blob([JSON.stringify({ title: houseName, purpose: 'Структура эксплуатационного паспорта; не фактические сведения дома', catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, checkedAt: '2026-11-26', groups: houseOperationGroups, modules: houseOperationModules, types: houseOperationTypes, serviceLibrary: houseServiceLibrary, rules: houseManagementRules, sources: houseManagementSources }, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = 'qala-house-operations-structure.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export default function HouseOperations({ houseName, houseId, state, onInstall, onCreate, onOpen, busy = false, workspaceAction }: Props) {
  const [view, setView] = useState<'modules' | 'services' | 'money' | 'rules'>('modules');
  const [query, setQuery] = useState('');
  const [estimateParent, setEstimateParent] = useState('');
  const [group, setGroup] = useState('all');
  const [selectedId, setSelectedId] = useState(houseOperationModules.find(module => /кровл/i.test(module.title))?.id || houseOperationModules[0]?.id || '');
  const records = useMemo(() => scopedEntities(state, houseId), [state, houseId]);
  const installedIds = new Set(state?.types.map(type => type.id) || []);
  const allInstalled = isHouseOperationsSchemaComplete(state?.types || []);
  const estimates = records.filter(item => item.typeId === 'hop_estimate' && item.status !== 'archived');
  const selectedEstimate = estimates.find(item => item.id === estimateParent);
  const filtered = houseOperationModules.filter(module => (group === 'all' || module.groupId === group) && (!query.trim() || searchable([module.title, module.description, ...module.inputs, ...module.documents, ...houseOperationTypes.filter(type => module.typeIds.includes(type.id)).flatMap(type => type.fields.map(field => field.label))].join(' ')).includes(searchable(query.trim()))));
  const selected = filtered.find(module => module.id === selectedId) || filtered[0];
  const selectedTypes = houseOperationTypes.filter(type => selected?.typeIds.includes(type.id));
  const moduleRecords = selected ? records.filter(item => selected.typeIds.includes(item.typeId)) : [];
  const fieldsCount = houseOperationTypes.reduce((sum, type) => sum + type.fields.length, 0);
  const canCreate = !!onCreate && !!houseId;

  return <section className="house-operations" aria-label="Эксплуатационный паспорт дома">
    <header className="hop-heading">
      <div><span className="hop-eyebrow">ЭКСПЛУАТАЦИЯ И ДЕНЬГИ</span><h2>Всё, из чего складывается жизнь дома</h2><p>{houseName}. Конструкции, обслуживание, ресурсы, решения и средства связываются с документами и ответственными.</p></div>
      <button className="button secondary" onClick={() => downloadStructure(houseName)}><Download size={17}/>Скачать структуру</button>
    </header>
    <div className="hop-summary"><span><Layers size={20}/><b>{houseOperationModules.length}</b> разделов</span><span><ClipboardList size={20}/><b>{fieldsCount}</b> полей в шаблонах</span><span><Wrench size={20}/><b>{houseServiceLibrary.reduce((sum, group) => sum + group.services.length, 0)}</b> видов обслуживания</span><span><ShieldCheck size={20}/>Правила РК · 26.11.2026</span></div>
    <div className="hop-evidence-note"><FileText size={20}/><div><strong>{state ? 'Данные вашего пространства' : 'Структура полного паспорта'}</strong><p>{state ? 'Число записей показывает внесённые карточки. Подтверждение фактов проверяется по источникам, документам и области их применения.' : 'Параметры кровли, ОДН, сметы и состояние счетов этого дома в найденных открытых материалах не подтверждены. Здесь показано, какие сведения и документы нужно собрать; счета, суммы и оборудование автоматически не создаются.'}</p></div></div>
    {state && onInstall && !allInstalled && <div className="hop-install"><div><strong>Подключить формы эксплуатационного паспорта</strong><p>Добавятся шаблоны карточек. Существующие записи и ваши дополнительные поля сохранятся.</p></div><button className="button primary" onClick={() => void onInstall()} disabled={busy}><Plus size={17}/>{busy ? 'Подключаем…' : 'Подключить формы'}</button></div>}
    {state && allInstalled && <div className="hop-ready"><Check size={16}/>Формы подключены. Выберите раздел и добавьте сведения по первичному документу.</div>}
    {!state && workspaceAction && <div className="hop-workspace-action"><span>Для ведения документов и карточек откройте рабочий паспорт дома.</span>{workspaceAction}</div>}
    <div className="hop-tabs" aria-label="Содержание эксплуатационного паспорта">{([{ id: 'modules', title: 'Разделы дома', icon: Building2 }, { id: 'services', title: 'Каталог услуг', icon: Wrench }, { id: 'money', title: 'Сметы и счета', icon: Wallet }, { id: 'rules', title: 'Управление и правила', icon: BookOpen }] as const).map(tab => <button key={tab.id} aria-pressed={view === tab.id} className={view === tab.id ? 'active' : ''} onClick={() => setView(tab.id)}><tab.icon size={18}/>{tab.title}</button>)}</div>
    {view === 'modules' && <>
      <div className="hop-filter"><label><Search size={18}/><input aria-label="Поиск разделов и документов" placeholder="Кровля, ОДН, смета, счёт, договор…" value={query} onChange={event => setQuery(event.target.value)}/></label><select aria-label="Группа разделов" value={group} onChange={event => setGroup(event.target.value)}><option value="all">Все разделы</option>{houseOperationGroups.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
      {selected ? <div className="hop-explorer"><nav className="hop-modules" aria-label="Разделы дома">{filtered.map(module => { const count = records.filter(item => module.typeIds.includes(item.typeId)).length; return <button key={module.id} className={selected.id === module.id ? 'active' : ''} aria-pressed={selected.id === module.id} onClick={() => setSelectedId(module.id)}><span>{module.title}</span><small>{state ? count ? plural(count, ['карточка', 'карточки', 'карточек']) : 'Карточек раздела нет' : 'Состав паспорта'}</small></button>; })}</nav><article className="hop-detail" aria-label={selected.title}>
        <div className="hop-detail-heading"><span className="hop-eyebrow">{houseOperationGroups.find(item => item.id === selected.groupId)?.title}</span><h3>{selected.title}</h3><p>{selected.description}</p></div>
        <div className="hop-detail-columns"><section><h4>Что должно быть в карточке</h4><ul>{selected.inputs.map(item => <li key={item}>{item}</li>)}</ul></section><section><h4>Чем подтверждается</h4><ul>{selected.documents.map(item => <li key={item}>{item}</li>)}</ul><p className="hop-responsible"><b>Кто предоставляет:</b> {selected.responsible}</p></section></div>
        {selected.workflow.length > 0 && <section className="hop-workflow"><h4>Как ведётся работа</h4><ol>{selected.workflow.map(item => <li key={item}>{item}</li>)}</ol></section>}
        {selected.limitations && <p className="hop-limitation">{selected.limitations}</p>}
        {selected.relatedModuleIds.length > 0 && <div className="hop-related"><b>Связанные разделы</b>{selected.relatedModuleIds.map(id => { const target = houseOperationModules.find(module => module.id === id); return target ? <button key={id} onClick={() => { setGroup('all'); setQuery(''); setSelectedId(id); }}>{target.title}</button> : null; })}</div>}
        {selectedTypes.map(type => <details className="hop-fields" key={type.id}><summary><span>{type.label}<small>{plural(type.fields.length, ['поле', 'поля', 'полей'])}</small></span><ChevronDown size={17}/></summary><dl>{type.fields.map(field => <div key={field.key}><dt>{field.label}</dt><dd>{field.type === 'select' ? field.options?.join(' / ') : ({ text: 'Текст', number: 'Число', date: 'Дата', boolean: 'Да / нет' } as Record<string, string>)[field.type]}{field.unit && ` · ${field.unit}`}</dd></div>)}</dl></details>)}
        {state && <section className="hop-records"><h4>Карточки в этом доме</h4>{moduleRecords.length ? <div>{moduleRecords.map(record => <button key={record.id} onClick={() => onOpen?.(record.id)} disabled={!onOpen}><FileText size={18}/><span><b>{record.name}</b><small>{record.verified ? 'Пометка проверки в реестре' : 'Проверка по источнику'} · {date(record.updatedAt)}</small></span></button>)}</div> : <p>Записей пока нет. Отсутствие карточки не означает, что услуги, оборудования или средств нет.</p>}{canCreate && selectedTypes.some(type => getHouseOperationParentTypeIds(type.id)) && <div className="hop-estimate-parent"><label htmlFor="hop-estimate-parent">Смета для новой позиции</label><select id="hop-estimate-parent" value={selectedEstimate?.id || ''} onChange={event => setEstimateParent(event.target.value)}><option value="">{estimates.length ? 'Выберите смету этого дома' : 'Сначала создайте смету дома'}</option>{estimates.map(estimate => <option key={estimate.id} value={estimate.id}>{estimate.name}</option>)}</select></div>}{canCreate && <div className="hop-create-actions">{selectedTypes.map(type => { const restricted = getHouseOperationParentTypeIds(type.id); const parent = restricted ? selectedEstimate?.id : houseId; return <button key={type.id} className="button secondary" disabled={busy || !installedIds.has(type.id) || !parent} onClick={() => parent && onCreate?.(type.id, parent)}><Plus size={16}/>{type.label}</button>; })}</div>}</section>}
      </article></div> : <div className="hop-empty">Совпадений нет. Попробуйте «кровля», «ОДН», «счёт» или снимите фильтр.</div>}
    </>}
    {view === 'services' && <><div className="hop-section-intro"><h3>От уборки подъезда до капитального ремонта</h3><p>Для каждой фактически выбранной услуги нужны состав работ, объект обслуживания, исполнитель, периодичность, цена, договор, условия приёмки и источник оплаты. Наличие услуги в каталоге не делает её обязательной для каждого дома.</p></div><div className="hop-service-grid">{houseServiceLibrary.map(group => <article key={group.id}><Wrench size={22}/><h4>{group.title}</h4><ul>{group.services.map(service => <li key={service}>{service}</li>)}</ul><p>{group.applicability}</p></article>)}</div></>}
    {view === 'money' && <><div className="hop-section-intro"><h3>Разные деньги требуют разных оснований</h3><p>Платформа хранит назначение платежа и подтверждающие документы. Расчётная цена, начисление, обязательство и оплаченный расход должны прослеживаться отдельно.</p></div><div className="hop-money-grid">{houseMoneyConcepts.map(item => <article key={item.title}><Wallet size={22}/><h4>{item.title}</h4><p>{item.description}</p></article>)}</div><section className="hop-account-note"><h4>Что раскрывать по текущему и накопительному счетам</h4><p>Дом, назначение счёта, держатель и его полномочия, банк, реквизиты с ограничением доступа, период и документ выписки, начальный остаток, поступления, расходы, конечный остаток, сверка и обязательства. Для целевых сборов — отдельная аналитика по решению и назначению.</p><p>{!state && <><b>По Green Plaza, дому 8, выписки и подтверждённые суммы пока не получены.</b> </>}В рабочем пространстве доступен ручной финансовый реестр. Банковская интеграция, автоматическое начисление ОДН и юридически значимое подписание решений ещё не подключены.</p></section></>}
    {view === 'rules' && <><div className="hop-section-intro"><h3>Управление домом в Казахстане</h3><p>Справка проверена по указанным первичным источникам 26 ноября 2026 года. Нормативные требования и документы конкретного дома хранятся отдельно; размер платы дома подтверждается применимыми решениями и договорами.</p></div><div className="hop-rules">{houseManagementRules.map(rule => <article key={rule.id}><span className="hop-rule-scope">{rule.scope === 'aktau' ? 'Актау' : 'Казахстан'}</span><h4>{rule.title}</h4><p>{rule.summary}</p><ul>{rule.details.map(detail => <li key={detail}>{detail}</li>)}</ul>{rule.caution && <p className="hop-rule-caution">{rule.caution}</p>}<div className="hop-rule-sources">{rule.sourceIds.map(id => { const source = houseManagementSources.find(item => item.id === id); return source ? <a key={id} href={source.url} target="_blank" rel="noreferrer" title={source.effectiveNote}>{source.title}<ExternalLink size={14}/></a> : null; })}</div></article>)}</div></>}
    <footer className="hop-footer">Каталог поддерживает повторяемые карточки и вложенность: у дома может быть несколько участков кровли, договоров, смет и приборов. Проверенность и полнота определяются документами каждого объекта.</footer>
  </section>;
}
