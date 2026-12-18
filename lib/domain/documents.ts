import { randomUUID } from 'node:crypto';
import type { Dependency, Evidence, Journey, JourneyNode } from '@/types/domain';
import { validateDocumentExtraction, type DocumentExtractionResult } from '@/lib/api/validation';
import { Collection, transaction } from '@/lib/storage/database';
import { DomainError } from './errors';
import { journeyStore } from './journeyStore';

interface Notice {
  id: string;
  userId: string;
  fileName: string;
  key: string | null;
  uploadedToS3: boolean;
  uploadedToBlob?: boolean;
  size: number | null;
  uploadExpiresAt: number;
  createdAt: number;
  extraction?: DocumentExtractionResult;
  extractedDeadline?: string | null;
  journeyId?: string;
  analysisLease?: string;
  leaseUntil?: number;
  removedAt?: number;
}

export const notices = new Collection<Notice>('notices');
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export async function reserveNotice(userId: string, fileName: string, size: number | null, storage?: 's3' | 'blob'): Promise<Notice> {
  const id = randomUUID();
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const now = Date.now();
  const notice = {
    id, userId, fileName, size, uploadedToS3: storage === 's3', uploadedToBlob: storage === 'blob',
    key: size === null ? null : `private/${userId}/${id}-${safeName}`,
    uploadExpiresAt: now + 300_000,
    createdAt: now,
  };
  await notices.set(id, notice);
  return notice;
}

export async function getNotice(id: string, userId: string): Promise<Notice> {
  const notice = await notices.get(id);
  if (!notice || notice.removedAt || notice.userId !== userId) {
    throw new DomainError('DOCUMENT_NOT_FOUND', 'Notice not found.');
  }
  return notice;
}

export async function getNoticeByKey(key: string, userId: string): Promise<Notice> {
  const id = key.split('/')[2]?.slice(0, 36);
  const notice = await getNotice(id || '', userId);
  if (notice.key !== key) throw new DomainError('DOCUMENT_NOT_FOUND', 'Notice not found.');
  return notice;
}

export async function startAnalysis(id: string, userId: string): Promise<string> {
  return transaction(async () => {
    const notice = await getNotice(id, userId);
    const now = Date.now();
    if (notice.extraction || (notice.leaseUntil ?? 0) > now) {
      throw new DomainError('CONFLICT', 'This notice is already being analyzed or is ready to review.');
    }
    const analysisLease = randomUUID();
    await notices.set(id, { ...notice, analysisLease, leaseUntil: now + 180_000 });
    return analysisLease;
  });
}

export async function finishAnalysis(id: string, userId: string, lease: string, extraction?: DocumentExtractionResult): Promise<Notice> {
  return transaction(async () => {
    const notice = await getNotice(id, userId);
    if (notice.analysisLease !== lease) throw new DomainError('CONFLICT', 'A newer analysis is in progress.');
    const updated = {
      ...notice, extraction, extractedDeadline: extraction?.deadline,
      analysisLease: undefined, leaseUntil: undefined,
    };
    await notices.set(id, updated);
    return updated;
  });
}

export async function saveReview(id: string, userId: string, changes: Record<string, unknown>): Promise<Notice> {
  return transaction(async () => {
    const notice = await getNotice(id, userId);
    if (!notice.extraction || notice.journeyId) {
      throw new DomainError('CONFLICT', 'Only an analyzed draft can be edited.');
    }
    const validation = validateDocumentExtraction({
      ...notice.extraction, ...changes, deadlineSource: notice.extraction.deadlineSource,
    });
    if (!validation.data) throw new DomainError('INVALID_UPDATE', validation.errors.join('. '));
    const updated = { ...notice, extraction: validation.data };
    await notices.set(id, updated);
    return updated;
  });
}

export async function publishNotice(id: string, userId: string, confirmed: boolean) {
  return transaction(async () => {
    const notice = await getNotice(id, userId);
    const extraction = notice.extraction;
    if (!extraction) throw new DomainError('CONFLICT', 'Analyze this notice before confirming it.');
    if (notice.journeyId) {
      const detail = await journeyStore.getJourneyDetail(notice.journeyId, userId);
      if (!detail) throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      if (confirmed && !detail.journey.deadlineConfirmed) {
        return journeyStore.editJourney(notice.journeyId, userId, { deadlineConfirmed: Boolean(detail.journey.deadline) });
      }
      return detail;
    }

    const journeyId = `jrn_doc_${id}`;
    const now = new Date().toISOString();
    const confirmedDeadline = Boolean(confirmed && extraction.deadline);
    const journey: Journey = {
      id: journeyId,
      userId,
      title: extraction.title,
      originalIntent: `Extracted from uploaded document: ${notice.fileName}`,
      category: 'SCHOLARSHIP',
      status: 'ACTIVE',
      readinessPercent: null,
      deadline: extraction.deadline,
      deadlineConfirmed: confirmedDeadline,
      priority: 'CRITICAL',
      createdAt: now,
      updatedAt: now,
    };

    const nodes: JourneyNode[] = [];
    const dependencies: Dependency[] = [];
    const evidence: Evidence[] = [];
    const makeNode = (id: string, title: string, description: string, type: JourneyNode['type']): JourneyNode => ({
      id, journeyId, title, description, type,
      status: type === 'VERIFICATION' ? 'NEEDS_VERIFICATION' : 'NOT_STARTED',
      priority: 'HIGH',
      dueAt: extraction.deadline,
      blockedReason: null,
      nextAction: title,
      isRequired: true,
      weight: 8,
      createdAt: now,
      updatedAt: now,
    });

    const stepIds = new Map(extraction.steps.map((step) => [step.stepNumber, `${journeyId}-step-${step.stepNumber}`]));
    const prerequisiteIds = new Set(extraction.steps.flatMap((step) => step.prerequisiteStepNumbers));
    for (const step of extraction.steps) {
      const id = stepIds.get(step.stepNumber)!;
      const isFinal = !prerequisiteIds.has(step.stepNumber) && /\b(submit|submission|dispatch)\b/i.test(step.title);
      const node = makeNode(id, step.title, step.description, isFinal ? 'DEADLINE' : 'TASK');
      if (nodes.length === 0 && step.prerequisiteStepNumbers.length === 0) {
        node.status = 'IN_PROGRESS';
        node.priority = 'CRITICAL';
      }
      nodes.push(node);
      for (const prerequisite of step.prerequisiteStepNumbers) {
        const fromId = stepIds.get(prerequisite)!;
        dependencies.push({
          id: `${fromId}-to-${id}`, journeyId, fromNodeId: fromId, toNodeId: id,
          relationship: 'DOCUMENT_SEQUENCE_PREREQUISITE', isBlocking: true,
        });
      }
    }

    for (const [index, clause] of extraction.uncertainties.entries()) {
      const node = makeNode(`${journeyId}-unc-${index}`, `Verify Ambiguous Requirement: Clause ${index + 1}`, clause, 'VERIFICATION');
      node.nextAction = `Contact the issuing authority to clarify: ${clause}`;
      node.weight = 6;
      nodes.push(node);
      evidence.push({
        id: `ev-${node.id}`, journeyId, nodeId: node.id, type: 'DOCUMENT_AMBIGUOUS_PROVISO',
        label: `Ambiguous Notice Clause ${index + 1}`, url: null, referenceText: clause,
        verificationState: 'UNKNOWN', capturedAt: now,
      });
    }

    const evidenceNode = nodes.find((node) => node.type === 'DEADLINE') ?? nodes[0];
    if (extraction.deadlineSource) {
      const { excerpt, page } = extraction.deadlineSource;
      evidence.push({
        id: `ev-${journeyId}-deadline`, journeyId, nodeId: evidenceNode.id, type: 'DOCUMENT_DEADLINE',
        label: page ? `Deadline in notice, page ${page}` : 'Deadline in notice',
        url: null, referenceText: excerpt,
        verificationState: notice.extractedDeadline !== extraction.deadline
          ? 'STALE' : confirmedDeadline ? 'VERIFIED_USER' : 'AI_INFERRED',
        capturedAt: now,
      });
    }
    for (const [index, source] of extraction.official_sources.entries()) {
      evidence.push({
        id: `ev-${journeyId}-source-${index}`, journeyId, nodeId: nodes[0].id, type: 'DOCUMENT_SOURCE',
        label: source.name, url: /^https?:\/\//i.test(source.contactOrUrl) ? source.contactOrUrl : null,
        referenceText: source.contactOrUrl, verificationState: 'AI_INFERRED', capturedAt: now,
      });
    }

    const detail = await journeyStore.createJourney(journey, nodes, dependencies, evidence);
    await notices.set(id, { ...notice, journeyId });
    const { accessibilityPreferences: preferences } = await journeyStore.getUser(userId);
    return preferences.some((preference) => preference.enabled)
      ? journeyStore.adaptAccessibility(journeyId, userId)
      : detail;
  });
}

export async function removeNotice(id: string, userId: string): Promise<void> {
  await transaction(async () => {
    const notice = await getNotice(id, userId);
    if (notice.journeyId) await journeyStore.deleteJourney(notice.journeyId, userId);
    // Remove extracted data now. The worker removes private objects after the signed
    // upload window closes, so a valid upload URL cannot bring them back.
    if (notice.uploadedToS3 || notice.uploadedToBlob) {
      await notices.set(id, {
        ...notice, extraction: undefined, extractedDeadline: undefined, journeyId: undefined,
        analysisLease: undefined, leaseUntil: undefined, removedAt: Date.now(),
      });
    } else {
      await notices.delete(id);
    }
  });
}

export async function removeJourneyAndNotice(journeyId: string, userId: string): Promise<void> {
  await transaction(async () => {
    const notice = (await notices.byOwner(userId)).find((item) => item.journeyId === journeyId);
    if (notice) await removeNotice(notice.id, userId);
    else await journeyStore.deleteJourney(journeyId, userId);
  });
}

export function noticeResponse(notice: Notice) {
  return {
    id: notice.id,
    fileName: notice.fileName,
    journeyId: notice.journeyId ?? null,
    extraction: notice.extraction ?? null,
    extractedDeadline: notice.extractedDeadline ?? null,
  };
}

export async function getJourneyNotice(journeyId: string, userId: string) {
  const notice = (await notices.byOwner(userId)).find((item) => item.journeyId === journeyId);
  return notice ? noticeResponse(notice) : null;
}
