'use client';

import { ArrowUpRight, FileCheck2, LockKeyhole } from 'lucide-react';
import { dataReadinessChecks } from '@/lib/data-governance';

export interface RegulatoryReadinessProps { onCreate?: (ruleId: string) => void; canCreateRule?: (ruleId: string) => boolean }

export function RegulatoryReadiness({ onCreate, canCreateRule }: RegulatoryReadinessProps) {
  return <section className="panel reg-readiness" aria-labelledby="regulatory-readiness-title">
    <div className="reg-readiness-lead">
      <LockKeyhole size={22} aria-hidden="true" />
      <div>
        <h2 id="regulatory-readiness-title">Условия промышленной эксплуатации</h2>
        <p>Условия обработки персональных данных пока не подтверждены. При новой загрузке нужно указать состав данных; документы, отмеченные как содержащие персональные данные, не принимаются.</p>
      </div>
    </div>
    <details className="reg-readiness-detail">
      <summary className="reg-readiness-summary">Что требуется подтвердить и подключить</summary>
      <div className="reg-readiness-grid">
        {dataReadinessChecks.map(check => <article key={check.id} className="reg-readiness-item">
          <div className="reg-readiness-heading">
            <h3>{check.title}</h3>
            <span className="reg-readiness-status">{check.status === 'not_connected' ? 'Не подключено' : 'Не подтверждено'}</span>
          </div>
          <p>{check.detail}</p>
          <ul>{check.evidence.map(item => <li key={item}>{item}</li>)}</ul>
          {onCreate && (!canCreateRule || canCreateRule(check.ruleId)) && <button type="button" className="text-button reg-readiness-action" onClick={() => onCreate(check.ruleId)} aria-label={`Создать контрольное дело: ${check.title}`}><FileCheck2 size={15} aria-hidden="true" />Создать контрольное дело<ArrowUpRight size={14} aria-hidden="true" /></button>}
        </article>)}
      </div>
      <p className="reg-readiness-note">Классификацию указывает загрузивший документ. Содержимое файлов и другие текстовые поля автоматически не проверяются на персональные данные. Ранее загруженные документы не классифицированы. Закрытие контрольного дела не включает обработку персональных данных и не подтверждает готовность всей системы.</p>
    </details>
  </section>;
}

export default RegulatoryReadiness;
