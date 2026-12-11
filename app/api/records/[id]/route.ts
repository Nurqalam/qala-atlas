import { apiFailure, getContext } from '@/lib/server-context';
import { loadWorkspace } from '@/lib/repository';
import { filterWorkspace, organizationReferences } from '@/lib/workspace-policy';
import { buildRecordExport, recordExportCsv, RecordExportError, type RecordExportScope } from '@/lib/record-export';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const context = await getContext(request);
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    if (query.getAll('format').length > 1 || query.getAll('scope').length > 1) throw new RecordExportError('Параметры выгрузки должны быть указаны один раз.');
    const format = query.get('format') || 'json';
    const scope = query.get('scope') || 'record';
    if (!['json', 'csv'].includes(format) || !['record', 'subtree'].includes(scope)) throw new RecordExportError('Допустимы форматы JSON/CSV и область record/subtree.');
    const original = await loadWorkspace(context.ownerId);
    const state = filterWorkspace(original, context);
    const payload = buildRecordExport(state, id, { workspaceId: context.workspaceId, membershipId: context.membership?.id ?? null, scope: scope as RecordExportScope, organizationRefs: organizationReferences(original, context) });
    const filename = `qala-record-${id.replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 80)}.${format}`;
    return new Response(format === 'csv' ? recordExportCsv(payload) : JSON.stringify(payload, null, 2), { headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) { return apiFailure(error); }
}
