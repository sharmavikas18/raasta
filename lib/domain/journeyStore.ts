// RAASTA Journey Storage & Business Service — PRD §8, §25, §26
// Bridges the API to deterministic calculation engines and durable storage.

import {
  Journey,
  JourneyNode,
  Dependency,
  Evidence,
  ChangeEvent,
  User,
  JourneyDetail,
  NodeStatus,
  ChangeType,
} from '@/types/domain';
import { DomainError } from '@/lib/domain/errors';
import {
  assertValidJourneyGraph,
  getUnmetBlockingDependencies,
  isChangeType,
  isNodeStatus,
} from '@/lib/domain/graph';
import { calculateReadiness } from '@/lib/readiness/engine';
import { selectNextAction } from '@/lib/readiness/nextAction';
import { generateForesightInsights } from '@/lib/foresight/engine';
import { adaptJourneyForAccessibility } from '@/lib/accessibility/adapter';
import { applyJourneyChange } from '@/lib/domain/changeEngine';
import {
  DEMO_USER,
  SCHOLARSHIP_JOURNEY,
  SCHOLARSHIP_NODES,
  SCHOLARSHIP_DEPENDENCIES,
  SCHOLARSHIP_EVIDENCE,
  CONFERENCE_JOURNEY,
  CONFERENCE_NODES,
  CONFERENCE_DEPENDENCIES,
  CONFERENCE_EVIDENCE,
} from '@/lib/mock/demoData';

import { Collection, transaction } from '@/lib/storage/database';

class JourneyStore {
  private users = new Collection<User>('users');
  private journeys = new Collection<Journey>('journeys');
  private nodes = new Collection<JourneyNode[]>('nodes');
  private dependencies = new Collection<Dependency[]>('dependencies');
  private evidence = new Collection<Evidence[]>('evidence');
  private changeEvents = new Collection<ChangeEvent[]>('changeEvents');
  private metadata = new Collection<boolean>('metadata');

  private async seedDefaults(userId: string): Promise<void> {
    if (userId !== DEMO_USER.id || (await this.metadata.get('demo_seeded'))) return;
    await transaction(async () => {
      if (await this.metadata.get('demo_seeded')) return;
      await this.users.set(DEMO_USER.id, cloneUser(DEMO_USER));
      await this.storeGraph(SCHOLARSHIP_JOURNEY, SCHOLARSHIP_NODES, SCHOLARSHIP_DEPENDENCIES, SCHOLARSHIP_EVIDENCE);
      await this.storeGraph(CONFERENCE_JOURNEY, CONFERENCE_NODES, CONFERENCE_DEPENDENCIES, CONFERENCE_EVIDENCE);
      await this.metadata.set('demo_seeded', true);
    });
  }

  public async ensureAccount(userId: string, email: string | null, accountName = 'Raasta user'): Promise<void> {
    // Avoid opening a write transaction on every authenticated read.
    if ((await this.users.get(userId))?.verifiedEmail === email) return;
    await transaction(async () => {
      const existing = await this.users.get(userId);
      if (existing?.verifiedEmail === email) return;
      const now = new Date().toISOString();
      await this.users.set(userId, {
        ...existing,
        id: userId,
        name: existing?.name ?? accountName,
        verifiedEmail: email,
        preferredLanguage: existing?.preferredLanguage ?? 'en',
        accessibilityPreferences: existing?.accessibilityPreferences ?? [],
        notificationPreferences: existing?.notificationPreferences ?? {
          deadlineReminders: false,
          journeyChanges: false,
          newInsights: false,
        },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
    });
  }

  public async getUser(userId: string): Promise<User> {
    await this.seedDefaults(userId);
    const user = await this.users.get(userId);
    if (!user) {
      // Return default user for smooth demo
      return { ...DEMO_USER, id: userId };
    }
    return cloneUser(user);
  }

  public async updateUser(userId: string, updates: Partial<User>): Promise<User> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const user = await this.getUser(userId);
      const updated = {
        ...user,
        ...updates,
        updatedAt: new Date().toISOString(),
      };
      await this.users.set(userId, cloneUser(updated));
      return cloneUser(updated);
    });
  }

  public async getJourneys(userId: string): Promise<Journey[]> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const list: Journey[] = [];
      for (const journey of await this.journeys.byOwner(userId)) {
        // Recompute current readiness percent
        const nodes = (await this.nodes.get(journey.id)) || [];
        const deps = (await this.dependencies.get(journey.id)) || [];
        const readiness = calculateReadiness(nodes, deps);
        list.push({
          ...cloneJourney(journey),
          readinessPercent: readiness.percent,
        });
      }
      return list.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }, false);
  }

  public async getJourneyDetail(journeyId: string, userId: string): Promise<JourneyDetail | null> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const journey = await this.journeys.get(journeyId);
      if (!journey) return null;

      // PRD §24 / AT-08: Enforce ownership check
      if (journey.userId !== userId) {
        throw new DomainError('FORBIDDEN_OWNERSHIP_MISMATCH', 'Forbidden: You do not own this journey.');
      }

      const nodes = (await this.nodes.get(journeyId)) || [];
      const deps = (await this.dependencies.get(journeyId)) || [];
      const ev = (await this.evidence.get(journeyId)) || [];
      const events = (await this.changeEvents.get(journeyId)) || [];
      const user = await this.getUser(userId);

      const readiness = calculateReadiness(nodes, deps);
      const nextAction = selectNextAction(nodes, deps);
      const foresightInsights = generateForesightInsights(
        nodes,
        deps,
        ev,
        user.accessibilityPreferences,
        journey.deadline
      );

      return {
        journey: {
          ...cloneJourney(journey),
          readinessPercent: readiness.percent,
        },
        nodes: nodes.map(cloneNode),
        dependencies: deps.map(cloneDependency),
        evidence: ev.map(cloneEvidence),
        changeEvents: events.map(cloneChangeEvent),
        readiness,
        nextAction,
        foresightInsights,
      };
    }, false);
  }

  public async createJourney(
    journey: Journey,
    nodes: JourneyNode[],
    dependencies: Dependency[],
    evidence: Evidence[] = []
  ): Promise<JourneyDetail> {
    return transaction(async () => {
      if (await this.journeys.get(journey.id)) {
        throw new DomainError('DUPLICATE_ID', `Journey "${journey.id}" already exists.`);
      }

      const now = new Date().toISOString();
      const createdJourney = { ...journey, createdAt: now, updatedAt: now };
      const createdNodes = nodes.map((node) => ({
        ...node,
        journeyId: createdJourney.id,
        createdAt: node.createdAt || now,
        updatedAt: node.updatedAt || now,
      }));
      const createdDependencies = dependencies.map((dependency) => ({
        ...dependency,
        journeyId: createdJourney.id,
      }));
      const createdEvidence = evidence.map((item) => ({ ...item, journeyId: createdJourney.id }));

      await this.storeGraph(createdJourney, createdNodes, createdDependencies, createdEvidence);
      await this.changeEvents.set(createdJourney.id, []);

      return (await this.getJourneyDetail(createdJourney.id, createdJourney.userId))!;
    });
  }

  public async updateNode(
    journeyId: string,
    nodeId: string,
    userId: string,
    updates: NodeUpdate
  ): Promise<JourneyDetail> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const journey = await this.journeys.get(journeyId);
      if (!journey) throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      if (journey.userId !== userId) {
        throw new DomainError('FORBIDDEN_OWNERSHIP_MISMATCH', 'Forbidden: You do not own this journey.');
      }

      const nodes = (await this.nodes.get(journeyId)) || [];
      const nodeIndex = nodes.findIndex((n) => n.id === nodeId);
      if (nodeIndex === -1) throw new DomainError('NODE_NOT_FOUND', 'Journey node not found.');

      if (updates.status !== undefined && !isNodeStatus(updates.status)) {
        throw new DomainError('INVALID_NODE_STATUS', 'The requested node status is invalid.');
      }
      if (updates.status === undefined && updates.nextAction === undefined && updates.blockedReason === undefined) {
        throw new DomainError('INVALID_UPDATE', 'Provide at least one node field to update.');
      }

      const currentNode = nodes[nodeIndex];
      if (updates.status === 'COMPLETED') {
        const unmet = getUnmetBlockingDependencies(nodeId, nodes, (await this.dependencies.get(journeyId)) || []);
        if (unmet.length > 0) {
          throw new DomainError(
            'NODE_DEPENDENCY_UNMET',
            `Complete "${unmet[0].title}" before marking this step complete.`
          );
        }
      }

      const updatedNode = {
        ...currentNode,
        ...updates,
        blockedReason:
          updates.status && updates.status !== 'BLOCKED' && updates.blockedReason === undefined
            ? null
            : updates.blockedReason === undefined
              ? currentNode.blockedReason
              : updates.blockedReason,
        nextAction:
          updates.status === 'COMPLETED' && updates.nextAction === undefined
            ? null
            : updates.nextAction === undefined
              ? currentNode.nextAction
              : updates.nextAction,
        updatedAt: new Date().toISOString(),
      };
      const updatedNodes = nodes.map((node, index) => (index === nodeIndex ? updatedNode : node));

      await this.storeGraph(
        this.reconcileJourneyStatus(journey, updatedNodes),
        updatedNodes,
        (await this.dependencies.get(journeyId)) || [],
        (await this.evidence.get(journeyId)) || []
      );

      return (await this.getJourneyDetail(journeyId, userId))!;
    });
  }

  public async simulateChange(
    journeyId: string,
    nodeId: string,
    userId: string,
    changeType: ChangeType,
    oldValue: string,
    newValue: string
  ): Promise<JourneyDetail> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const journey = await this.journeys.get(journeyId);
      if (!journey) throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      if (journey.userId !== userId) {
        throw new DomainError('FORBIDDEN_OWNERSHIP_MISMATCH', 'Forbidden: You do not own this journey.');
      }
      if (!isChangeType(changeType)) {
        throw new DomainError('INVALID_CHANGE_TYPE', 'The requested change type is invalid.');
      }

      const nodes = (await this.nodes.get(journeyId)) || [];
      const deps = (await this.dependencies.get(journeyId)) || [];
      if (!nodes.some((node) => node.id === nodeId)) {
        throw new DomainError('NODE_NOT_IN_JOURNEY', 'The change target does not belong to this journey.');
      }

      const { updatedNodes, changeEvent, affectedNodeIds } = applyJourneyChange(
        journeyId,
        nodeId,
        changeType,
        oldValue,
        newValue,
        nodes,
        deps
      );

      const evidence = ((await this.evidence.get(journeyId)) || []).map((item): Evidence =>
        affectedNodeIds.includes(item.nodeId) && item.verificationState !== 'UNKNOWN'
          ? { ...item, verificationState: 'STALE' }
          : item
      );
      let updatedJourney = this.reconcileJourneyStatus(journey, updatedNodes);
      if (changeType === 'DATE_CHANGE' && journey.deadline && nodes.find((node) => node.id === nodeId)?.dueAt === journey.deadline) {
        updatedJourney = { ...updatedJourney, deadline: updatedNodes.find((node) => node.id === nodeId)!.dueAt, deadlineConfirmed: false };
      }
      await this.storeGraph(updatedJourney, updatedNodes, deps, evidence);
      const existingEvents = (await this.changeEvents.get(journeyId)) || [];
      await this.changeEvents.set(journeyId, [cloneChangeEvent(changeEvent), ...existingEvents.map(cloneChangeEvent)]);

      return (await this.getJourneyDetail(journeyId, userId))!;
    });
  }

  public async adaptAccessibility(journeyId: string, userId: string): Promise<JourneyDetail> {
    await this.seedDefaults(userId);
    return transaction(async () => {
      const journey = await this.journeys.get(journeyId);
      if (!journey) throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      if (journey.userId !== userId) {
        throw new DomainError('FORBIDDEN_OWNERSHIP_MISMATCH', 'Forbidden: You do not own this journey.');
      }

      const user = await this.getUser(userId);
      const nodes = (await this.nodes.get(journeyId)) || [];
      const deps = (await this.dependencies.get(journeyId)) || [];
      const ev = (await this.evidence.get(journeyId)) || [];

      const { updatedNodes, updatedDependencies, updatedEvidence, addedEvents } =
        adaptJourneyForAccessibility(
          journeyId,
          nodes,
          deps,
          ev,
          user.accessibilityPreferences
        );

      await this.storeGraph(
        this.reconcileJourneyStatus(journey, updatedNodes),
        updatedNodes,
        updatedDependencies,
        updatedEvidence
      );

      const existingEvents = (await this.changeEvents.get(journeyId)) || [];
      await this.changeEvents.set(journeyId, [
        ...addedEvents.map(cloneChangeEvent),
        ...existingEvents.map(cloneChangeEvent),
      ]);

      return (await this.getJourneyDetail(journeyId, userId))!;
    });
  }

  public async editJourney(
    journeyId: string,
    userId: string,
    updates: Partial<Pick<Journey, 'title' | 'deadline' | 'deadlineConfirmed'>>
  ): Promise<JourneyDetail> {
    return transaction(async () => {
      const detail = await this.getJourneyDetail(journeyId, userId);
      if (!detail) throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      const journey = { ...detail.journey, ...updates, updatedAt: new Date().toISOString() };
      const nodes = updates.deadline !== undefined && updates.deadline !== detail.journey.deadline
        ? detail.nodes.map((node) => {
          if (node.dueAt === detail.journey.deadline && node.dueAt !== null) {
            return { ...node, dueAt: updates.deadline ?? null, updatedAt: journey.updatedAt };
          }
          return node;
        })
        : detail.nodes;
      if (!journey.deadline) journey.deadlineConfirmed = false;
      const evidence = detail.evidence.map((item): Evidence => {
        if (item.type !== 'DOCUMENT_DEADLINE' || updates.deadlineConfirmed !== true) return item;
        const changedDate = updates.deadline !== undefined && updates.deadline !== detail.journey.deadline;
        return { ...item, verificationState: changedDate || item.verificationState === 'STALE' ? 'STALE' : 'VERIFIED_USER' };
      });
      await this.storeGraph(journey, nodes, detail.dependencies, evidence);
      return (await this.getJourneyDetail(journeyId, userId))!;
    });
  }

  public async deleteJourney(journeyId: string, userId: string): Promise<void> {
    await transaction(async () => {
      if (!(await this.getJourneyDetail(journeyId, userId))) {
        throw new DomainError('JOURNEY_NOT_FOUND', 'Journey not found.');
      }
      await this.journeys.delete(journeyId);
      await this.nodes.delete(journeyId);
      await this.dependencies.delete(journeyId);
      await this.evidence.delete(journeyId);
      await this.changeEvents.delete(journeyId);
    });
  }

  private async storeGraph(
    journey: Journey,
    nodes: JourneyNode[],
    dependencies: Dependency[],
    evidence: Evidence[]
  ): Promise<void> {
    assertValidJourneyGraph(journey, nodes, dependencies);
    const nodeIds = new Set(nodes.map((node) => node.id));
    for (const item of evidence) {
      if (item.journeyId !== journey.id || !nodeIds.has(item.nodeId)) {
        throw new DomainError('INVALID_GRAPH', 'Every evidence item must belong to a node in its journey.');
      }
    }

    await this.journeys.set(journey.id, cloneJourney(journey));
    await this.nodes.set(journey.id, nodes.map(cloneNode));
    await this.dependencies.set(journey.id, dependencies.map(cloneDependency));
    await this.evidence.set(journey.id, evidence.map(cloneEvidence));
  }

  private reconcileJourneyStatus(journey: Journey, nodes: JourneyNode[]): Journey {
    const requiredNodes = nodes.filter((node) => node.isRequired);
    const allRequiredComplete =
      requiredNodes.length > 0 &&
      requiredNodes.every(
        (node) => node.status === 'COMPLETED' || node.status === 'NOT_APPLICABLE'
      );
    const status = allRequiredComplete
      ? 'COMPLETED'
      : journey.status === 'COMPLETED'
        ? 'ACTIVE'
        : journey.status;
    return { ...journey, status, updatedAt: new Date().toISOString() };
  }
}

interface NodeUpdate {
  status?: NodeStatus;
  nextAction?: string | null;
  blockedReason?: string | null;
}

function cloneJourney(journey: Journey): Journey {
  return { ...journey };
}

function cloneNode(node: JourneyNode): JourneyNode {
  return { ...node };
}

function cloneDependency(dependency: Dependency): Dependency {
  return { ...dependency };
}

function cloneEvidence(evidence: Evidence): Evidence {
  return { ...evidence };
}

function cloneChangeEvent(event: ChangeEvent): ChangeEvent {
  return { ...event, impact: [...event.impact] };
}

function cloneUser(user: User): User {
  return {
    ...user,
    accessibilityPreferences: user.accessibilityPreferences.map((preference) => ({ ...preference })),
    notificationPreferences: { ...user.notificationPreferences },
  };
}

// Global singleton instance
export const journeyStore = new JourneyStore();
