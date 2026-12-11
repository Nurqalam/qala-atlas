import type { EngineeringReport } from '@/lib/engineering-report';
import { engineeringObjectKindLabel } from '@/lib/engineering-report';
import { syntheticLayerStyle } from '@/lib/caspian-map';
import { date, number } from './ui-helpers';

const counts: Record<keyof EngineeringReport['groups'][number]['counts'], string> = {
  house: 'Жилые дома', shop: 'Магазины', office: 'Офисы', utility: 'Технические здания и узлы',
  facility: 'Прочие здания и сооружения', plot: 'Участки', territory: 'Общие территории', path: 'Проезды и маршруты',
  network: 'Трассы', node: 'Инженерные узлы', meter: 'Приборы учёта', lift: 'Лифты', equipment: 'Оборудование',
  attention: 'Требуют внимания', defects: 'Дефекты', openWorks: 'Работы открыты', overdueWorks: 'Работы просрочены',
  overdueInspections: 'Осмотры и поверки просрочены', documents: 'Документы за период', readings: 'Показания за период',
};
const sections = {
  objects: 'Инженерные объекты', attention: 'Требуют внимания', defects: 'Дефекты',
  works: 'Работы', inspections: 'Просроченные осмотры и поверки', documents: 'Документы', readings: 'Показания приборов',
} as const;
type Row = EngineeringReport['groups'][number]['records'][number];
function dimensions(row: Row) {
  return [
    row.area !== undefined ? 'Контур ' + number(row.area) + ' м²' : '',
    row.floorArea !== undefined ? 'Общая площадь ' + number(row.floorArea) + ' м²' : '',
    row.height !== undefined ? 'Высота ' + number(row.height) + ' м' : '',
    row.levels !== undefined ? 'Этажей ' + number(row.levels) : '',
    row.value !== undefined ? number(row.value) + (row.unit ? ' ' + row.unit : '') : '',
  ].filter(Boolean).join(' · ');
}

export function EngineeringReportContent({ report, onOpenRecord }: { report: EngineeringReport; onOpenRecord: (id: string) => void }) {
  return <article className="engineering-report-print">
    <h2>Инженерный отчёт QALA Atlas</h2>
    <p>{date(report.period.from)} — {date(report.period.to)} · Состояние на {date(report.asOf)}</p>
    <p>Область: {report.roots.map(root => root.name).join(', ') || 'Нет доступных объектов'}</p>
    {report.groups.map(group => <section key={group.kind} className="engineering-report-group">
      <h3>{group.label}</h3>
      <dl className="engineering-report-counts">
        {Object.entries(group.counts).map(([metric, value]) => <div key={metric}><dt>{counts[metric as keyof typeof counts]}</dt><dd>{number(value)}</dd></div>)}
      </dl>
      {!!group.resources.length && <div className="engineering-report-table">
        <table><caption>Ресурсы и трассы</caption>
          <thead><tr><th>Ресурс</th><th>Трассы на схеме</th><th>Без линии</th><th>Узлы</th><th>Приборы</th><th>Длина, м</th></tr></thead>
          <tbody>{group.resources.map(item => <tr key={item.key}><th scope="row">{item.label}</th><td>{item.mappedTracks}</td><td>{item.tracksWithoutPath}</td><td>{item.nodes}</td><td>{item.meters}</td><td>{item.lengthM === null ? '—' : number(item.lengthM)}</td></tr>)}</tbody>
        </table>
      </div>}
      {Object.entries(sections).map(([section, label]) => {
        const rows = group.records.filter(row => row.section === section);
        if (!rows.length) return null;
        return <div className="engineering-report-table" key={section}>
          <table><caption>{label}</caption>
            <thead><tr><th>Запись</th><th>Сведения</th><th>Дата</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.id + ':' + row.detail}>
              <th scope="row"><button type="button" className="engineering-report-open" onClick={() => onOpenRecord(row.openId || row.id)}>{row.title}</button>
                {row.originalUrl && <a className="engineering-report-original" href={row.originalUrl}>Оригинал</a>}</th>
              <td>{[row.objectKind ? engineeringObjectKindLabel(row.objectKind) : '',
                row.resource && row.resource !== 'unknown' ? syntheticLayerStyle[row.resource].name : '',
                row.mapped === false ? 'На схеме не задано' : '', row.detail || '', dimensions(row)].filter(Boolean).join(' · ') || '—'}</td>
              <td>{row.date ? date(row.date) : '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>;
      })}
    </section>)}
    <ul className="engineering-report-notes">{report.notes.map(note => <li key={note}>{note}</li>)}</ul>
  </article>;
}
