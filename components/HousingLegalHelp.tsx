import { housingLegalGuidance, housingLegalGuidanceLimit } from '@/lib/housing-legal-guidance';
import './housing-legal-help.css';

export default function HousingLegalHelp() {
  return <details className="housing-legal-help"><summary>ОСИ, председатель и основания полномочий</summary>
    <p>{housingLegalGuidanceLimit}</p>
    <div className="housing-legal-grid">{housingLegalGuidance.map(item => <section key={item.id}>
      <h3>{item.title}</h3><p>{item.detail}</p>
      <a href={item.url} target="_blank" rel="noopener noreferrer">{item.article}</a>
    </section>)}</div>
    <p className="housing-legal-method">Проверка источников: 1 декабря 2026 года. Сверены доступные индексированные фрагменты официальных текстов и изменений; полное прямое чтение текущих страниц доступно не для всех актов.</p>
  </details>;
}
