import { assertExpectedWorkspaceRevision } from '@/lib/workspace-write-guard';
import { env } from 'cloudflare:workers';
import { getContext, checkOrigin, apiFailure, ApiError, workspaceResponse } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace, documentKey } from '@/lib/repository';
import { importBankStatement } from '@/lib/bank-reconciliation';
import { parseBankImportRequest } from '@/lib/bank-import-server';
import type { DocumentRecord } from '@/lib/contracts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  let uploadedKey: string | null = null;
  try {
    const ctx = await getContext(request);
    checkOrigin(request);
    if (!env.BUCKET) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Хранилище файлов временно недоступно.');
    const parsed = await parseBankImportRequest(request);
    const previous = await loadWorkspace(ctx.ownerId);
    assertExpectedWorkspaceRevision(request,previous.revision);
    const now = new Date().toISOString();
    const statementId = 'bank-statement-' + crypto.randomUUID();
    const key = await documentKey(ctx.ownerId, parsed.filename);
    const document: DocumentRecord = {
      id: 'doc-' + crypto.randomUUID(), entityId: parsed.input.entityId,
      title: 'Банковская выписка · ' + parsed.filename,
      category: 'Банковская выписка', filename: parsed.filename, uploadedAt: now,
      validUntil: null, visibility: 'staff', dataClass: parsed.dataClass,
      source: parsed.source, fileKey: key, mime: 'text/csv', size: parsed.bytes.byteLength,
      version: 1, demo: false, bankStatementId: statementId, linkedRecordIds: [statementId],
    };
    // Domain authorization and duplicate/overlap validation precede any file write.
    const next = await importBankStatement(previous, ctx, parsed.input, {
      statementId, document, sourceSha256: parsed.sourceSha256, rows: parsed.rows,
      mapping: parsed.mapping, delimiter: parsed.delimiter,
    }, now);
    await env.BUCKET.put(key, parsed.bytes, { httpMetadata: { contentType: 'text/csv; charset=utf-8' }, customMetadata: { entityId: parsed.input.entityId } });
    uploadedKey = key;
    // Document financial marker and statement become visible in the same revision.
    await saveWorkspace(ctx.ownerId, previous, next, ctx);
    uploadedKey = null;
    return Response.json({ ...workspaceResponse(ctx, next), importedStatementId: statementId }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (uploadedKey && env.BUCKET) {
      try { await env.BUCKET.delete(uploadedKey); } catch { console.error('Uncommitted bank upload cleanup failed'); }
    }
    return apiFailure(error);
  }
}
