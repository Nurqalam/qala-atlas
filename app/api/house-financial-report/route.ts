import { apiFailure, ApiError, getContext } from '@/lib/server-context';
import { loadWorkspace } from '@/lib/repository';
import { filterWorkspace, workspacePermissions } from '@/lib/workspace-policy';
import { buildHouseFinancialReport, houseFinancialReportCsv, houseFinancialScopeCoverage } from '@/lib/house-financial-report';

export const dynamic = 'force-dynamic';

/** Export the same permitted revision that the user inspected in the report panel. */
export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    for (const key of ['workspaceId', 'membershipId', 'houseId', 'periodKind', 'period', 'format', 'expectedRevision']) {
      if (query.getAll(key).length > 1) throw new ApiError(422, 'VALIDATION', 'Параметры отчёта должны быть указаны один раз.');
    }
    const houseId = query.get('houseId') || '';
    const periodKind = query.get('periodKind') || 'month';
    const period = query.get('period') || '';
    const format = query.get('format') || 'json';
    if (!['month', 'year'].includes(periodKind)) throw new ApiError(422, 'VALIDATION', 'Выберите месяц или год отчёта.');
    if (!['json', 'csv'].includes(format)) throw new ApiError(422, 'VALIDATION', 'Допустимы форматы отчёта JSON и CSV.');
    const expected = query.get('expectedRevision');
    if (expected !== null && (!/^(0|[1-9]\d*)$/u.test(expected) || !Number.isSafeInteger(Number(expected)))) {
      throw new ApiError(422, 'VALIDATION', 'Некорректная версия данных отчёта.');
    }
    const context = await getContext(request);
    const original = await loadWorkspace(context.ownerId);
    if (expected !== null && Number(expected) !== original.revision) {
      throw new ApiError(409, 'CONFLICT', 'Данные изменились. Обновите страницу и сформируйте отчёт повторно.');
    }
    const permissions = workspacePermissions(original, context);
    const report = buildHouseFinancialReport(filterWorkspace(original, context), {
      houseId, workspaceId: context.workspaceId, periodKind: periodKind as 'month' | 'year', period,
      generatedAt: new Date().toISOString(), isOwner: context.isOwner,
      permissions, scopeCoverage: houseFinancialScopeCoverage(original, permissions, context.isOwner)[houseId],
    });
    const safeHouseId = houseId.replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 80);
    const filename = `qala-house-report-${safeHouseId}-${period}.${format}`;
    return new Response(format === 'csv' ? houseFinancialReportCsv(report) : JSON.stringify(report, null, 2), {
      headers: {
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'X-Qala-Revision': String(report.workspaceRevision),
      },
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'FORBIDDEN') {
      return apiFailure(new ApiError(403, 'FORBIDDEN', error instanceof Error ? error.message : 'Просмотр финансов ограничен правами доступа.'));
    }
    return apiFailure(error);
  }
}
