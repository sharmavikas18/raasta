import { takeProviderSlot } from '@/lib/api/provider-limit';
// RAASTA API — POST & GET /api/journeys — PRD §25
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/api/identity';
import { journeyStore } from '@/lib/domain/journeyStore';
import { normalizeExplicitDeadline, type IntentExtractionResult } from '@/lib/api/validation';
import { extractGoalIntent, IS_MOCK_AI } from '@/lib/api/bedrock';
import { Journey, JourneyNode, Dependency } from '@/types/domain';
import { routeErrorResponse } from '@/lib/api/routeError';

export async function GET(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    const journeys = await journeyStore.getJourneys(userId);
    return NextResponse.json({ journeys });
  } catch (error: unknown) {
    return routeErrorResponse(error, 'Failed to fetch journeys');
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUser(request);
    const body: { intent?: unknown; context?: unknown; steps?: unknown; deadline?: unknown } = await request.json() ?? {};
    const { intent } = body;

    if (!intent || typeof intent !== 'string' || !intent.trim() || intent.trim().length > 2000) {
      return NextResponse.json({ error: 'Intent description is required' }, { status: 400 });
    }
    const context = isStringRecord(body.context) ? body.context : undefined;

    const manual = body.steps !== undefined;
    const deadline = normalizeExplicitDeadline(body.deadline);
    if (manual && (!isStepList(body.steps) || deadline === undefined)) {
      return NextResponse.json({ error: 'Add 1–30 steps with up to 250 characters each and a valid deadline, if you have one.' }, { status: 400 });
    }
    if (!manual && IS_MOCK_AI && userId.startsWith('account_')) {
      return NextResponse.json({ error: 'AI planning is unavailable. Add your own steps to create a journey.' }, { status: 503 });
    }
    if (!manual && !IS_MOCK_AI && !await takeProviderSlot(userId, 'ai')) {
      return NextResponse.json({ error: 'You have reached your daily AI planning limit.' }, { status: 429 });
    }
    const extracted = isStepList(body.steps)
      ? manualPlan(intent.trim(), body.steps, deadline ?? null)
      : await extractGoalIntent(intent, context);
    if (!extracted) {
      return NextResponse.json({ error: 'Failed to extract structured goal intent' }, { status: 422 });
    }

    const journeyId = `jrn_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newJourney: Journey = {
      id: journeyId,
      userId,
      title: extracted.normalizedGoal,
      originalIntent: intent,
      category: extracted.category,
      status: 'ACTIVE',
      readinessPercent: null,
      deadline: extracted.estimatedDeadline,
      deadlineConfirmed: manual && Boolean(deadline),
      priority: 'HIGH',
      createdAt: now,
      updatedAt: now,
    };

    // Map candidate nodes to JourneyNodes
    const tempIdToRealId = new Map<string, string>();
    const nodes: JourneyNode[] = extracted.candidateNodes.map((cn, index) => {
      const nodeId = `node_${journeyId}_${index + 1}`;
      tempIdToRealId.set(cn.tempId, nodeId);

      let dueAt: string | null = null;
      if (extracted.estimatedDeadline && cn.estimatedDaysBeforeDeadline !== null) {
        const d = new Date(extracted.estimatedDeadline);
        d.setDate(d.getDate() - cn.estimatedDaysBeforeDeadline);
        dueAt = d.toISOString();
      }

      return {
        id: nodeId,
        journeyId,
        title: cn.title,
        description: cn.description,
        type: cn.type,
        status: 'NOT_STARTED',
        priority: cn.priority,
        dueAt,
        blockedReason: null,
        nextAction: cn.title,
        isRequired: cn.isRequired ?? true,
        weight: cn.priority === 'CRITICAL' ? 10 : cn.priority === 'HIGH' ? 8 : 5,
        createdAt: now,
        updatedAt: now,
      };
    });

    // Map candidate dependencies
    const dependencies: Dependency[] = [];
    extracted.candidateDependencies.forEach((dependency, index) => {
      const fromId = tempIdToRealId.get(dependency.fromTempId);
      const toId = tempIdToRealId.get(dependency.toTempId);
      if (!fromId || !toId) return;
      dependencies.push({
        id: `dep_${journeyId}_${index + 1}`,
        journeyId,
        fromNodeId: fromId,
        toNodeId: toId,
        relationship: dependency.relationship,
        isBlocking: dependency.isBlocking,
      });
    });

    // Save into journeyStore
    const detail = await journeyStore.createJourney(newJourney, nodes, dependencies, []);

    // Check if user has active accessibility constraints to auto-adapt
    const user = await journeyStore.getUser(userId);
    const hasActiveAcc = user.accessibilityPreferences.some((p) => p.enabled);
    const finalDetail = hasActiveAcc
      ? await journeyStore.adaptAccessibility(journeyId, userId)
      : detail;

    return NextResponse.json({
      journeyId: finalDetail.journey.id,
      status: finalDetail.journey.status,
      readinessPercent: finalDetail.readiness.percent,
      nextAction: finalDetail.nextAction,
      nodes: finalDetail.nodes,
      clarifyingQuestions: extracted.missingHighValueQuestions,
      detail: finalDetail,
    });
  } catch (error: unknown) {
    return routeErrorResponse(error, 'Failed to create journey');
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === 'string')
  );
}

function isStepList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 30 &&
    value.every(step => typeof step === 'string' && step.trim().length > 0 && step.trim().length <= 250);
}

function manualPlan(intent: string, steps: string[], deadline: string | null): IntentExtractionResult {
  return {
    normalizedGoal: intent.slice(0, 250),
    category: 'OTHER',
    estimatedDeadline: deadline,
    keyEntities: [],
    constraints: [],
    missingHighValueQuestions: [],
    candidateNodes: steps.map((step, i) => ({
      tempId: String(i), title: step.trim(), description: '', type: 'TASK',
      priority: 'MEDIUM', isRequired: true,
      estimatedDaysBeforeDeadline: i === steps.length - 1 ? 0 : null,
      suggestedVerificationState: null,
    })),
    candidateDependencies: steps.slice(1).map((_, i) => ({
      fromTempId: String(i), toTempId: String(i + 1), isBlocking: true,
      relationship: 'PREREQUISITE',
    })),
  };
}
