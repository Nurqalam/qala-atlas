import { qalaBrandMark } from '@/lib/qala-brand';

export default function QalaBrand({markOnly = false, className}: {markOnly?: boolean; className?: string}) {
  const {viewBox, outline, towers, tail, navy, turquoise} = qalaBrandMark;
  return <span className={className ? `qala-brand ${className}` : 'qala-brand'}>
    <svg className="qala-brand-mark" viewBox={viewBox} width="34" height="34" aria-hidden="true" focusable="false">
      <path fill={navy} d={`${outline} ${towers}`}/><path fill={turquoise} d={tail}/>
    </svg>
    {!markOnly && <span className="qala-brand-wordmark"><strong>QALA</strong> <span>Atlas</span></span>}
  </span>;
}
