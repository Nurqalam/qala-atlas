import { apiFailure, getContext } from '@/lib/server-context';
import { loadWorkspace } from '@/lib/repository';
import { filterWorkspace, organizationReferences, workspacePermissions } from '@/lib/workspace-policy';
import { buildRootReport, rootReportCsv } from '@/lib/organization-report';
import { buildEngineeringReport, engineeringReportCsv } from '@/lib/engineering-report';
import { RecordExportError, validateRecordId } from '@/lib/record-export';
import { projectSyntheticMap } from '@/lib/caspian-map';
import { trainingReportRecordIds } from '@/lib/report-dataset';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const context = await getContext(request);
    const query = new URL(request.url).searchParams;
    for (const key of ['view', 'from', 'to', 'format']) {
      if (query.getAll(key).length > 1) throw new RecordExportError('Параметры отчёта должны быть указаны один раз.');
    }
    const view = query.get('view') || 'object';
    if (!['object', 'engineering'].includes(view)) throw new RecordExportError('Вид отчёта не поддерживается.');
    const rootIds = query.getAll('rootId');
    if (view === 'object' && rootIds.length > 1) throw new RecordExportError('Выберите один объект этого отчёта.');
    const from = query.get('from') || '', to = query.get('to') || '';
    const format = query.get('format') || 'json';
    if (!['json', 'csv'].includes(format)) throw new RecordExportError('Допустимы форматы отчёта JSON и CSV.');
    const original = await loadWorkspace(context.ownerId);
    const allowed = filterWorkspace(original, context);
    const options = {
      workspaceId: context.workspaceId, membershipId: context.membership?.id, from, to, isOwner: context.isOwner,
      permissions: workspacePermissions(original, context), organizationRefs: organizationReferences(original, context),
      trainingReportRecordIds: trainingReportRecordIds(original.entities, allowed.entities),
    };
    let body: string;
    let name: string;
    if (view === 'engineering') {
      const projectedFeatures = projectSyntheticMap(original,(id,section)=>context.isOwner||options.permissions[id]?.read.includes(section)===true).features;
      const report = buildEngineeringReport(allowed, { ...options, rootIds, projectedFeatures });
      name = 'engineering';
      body = format === 'csv' ? engineeringReportCsv(report) : JSON.stringify(report, null, 2);
    } else {
      const rootId = rootIds[0];
      validateRecordId(rootId);
      const report = buildRootReport(allowed, { ...options, rootId });
      name = rootId.replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 60);
      body = format === 'csv' ? rootReportCsv(report) : JSON.stringify(report, null, 2);
    }
    const filename = `qala-report-${name}-${from}-${to}.${format}`;
    return new Response(body, { headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) { return apiFailure(error); }
}
