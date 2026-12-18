// RAASTA Change Engine — PRD §7 Flow 4, §12, AT-07
// Detects changed journey nodes, propagates downstream impacts, records change events, and guides re-verification.

import type {
  JourneyNode,
  Dependency,
  ChangeEvent,
  ChangeType,
} from '../../types/domain.ts';
import { DomainError } from './errors.ts';
import { getDownstreamNodeIds } from './graph.ts';

export interface ChangeSimulationResult {
  updatedNodes: JourneyNode[];
  changeEvent: ChangeEvent;
  affectedNodeIds: string[];
  impactMessages: string[];
}

/**
 * Propagate a node change event downstream through the dependency graph.
 * For example: Venue A -> Venue B triggers transit re-routing, arrival time review,
 * and resets venue accessibility verification to UNKNOWN / NEEDS_VERIFICATION.
 */
export function applyJourneyChange(
  journeyId: string,
  targetNodeId: string,
  changeType: ChangeType,
  oldValue: string,
  newValue: string,
  nodes: JourneyNode[],
  dependencies: Dependency[]
): ChangeSimulationResult {
  const updatedNodes = nodes.map((node) => ({ ...node }));
  const targetNode = updatedNodes.find((n) => n.id === targetNodeId);
  if (!targetNode) {
    throw new DomainError('NODE_NOT_FOUND', 'Journey node not found.');
  }

  const affectedNodeIds = getDownstreamNodeIds(targetNodeId, dependencies);
  const impactMessages: string[] = [];

  const now = new Date().toISOString();

  // Apply domain-specific change impact rules
  if (changeType === 'VENUE_CHANGE') {
    impactMessages.push(`Primary venue relocated from "${oldValue}" to "${newValue}".`);
    impactMessages.push('Transit route and travel duration must be re-evaluated.');
    impactMessages.push('Arrival time buffer requires recalculation for security & registration.');
    impactMessages.push('All on-site accessibility verifications reset to UNKNOWN / Needs Verification.');

    for (const node of updatedNodes) {
      if (node.id === targetNodeId) {
        const baseDescription = node.description.split('\n[UPDATED VENUE:')[0];
        node.description = `${baseDescription}\n[UPDATED VENUE: ${newValue} (previously ${oldValue})]`;
        node.status = 'NEEDS_VERIFICATION';
        node.blockedReason = null;
        node.nextAction = `Verify new venue location at ${newValue} and check updated entrance guide`;
        node.updatedAt = now;
      } else if (affectedNodeIds.has(node.id) && /travel|transit|commute|metro|cab/i.test(node.title)) {
        node.status = 'NEEDS_VERIFICATION';
        node.blockedReason = `Venue changed to ${newValue}; transit route must be re-planned.`;
        node.nextAction = `Re-plan transit route to ${newValue}`;
        node.updatedAt = now;
      } else if (node.type === 'ACCESSIBILITY' && node.status !== 'NOT_APPLICABLE') {
        node.status = 'NEEDS_VERIFICATION';
        node.blockedReason = `Venue changed; previous accessibility information is now STALE/UNKNOWN.`;
        node.nextAction = `Contact new venue at ${newValue} to confirm step-free access and accommodations`;
        node.updatedAt = now;
        affectedNodeIds.add(node.id);
      } else if (affectedNodeIds.has(node.id) && node.status === 'COMPLETED') {
        // Downstream completed tasks may need review
        node.status = 'NEEDS_VERIFICATION';
        node.blockedReason = `Upstream venue change may invalidate previous confirmation.`;
        node.nextAction = `Re-verify step under new venue conditions (${newValue})`;
        node.updatedAt = now;
      }
    }
  } else if (changeType === 'DATE_CHANGE') {
    const newDate = Date.parse(newValue);
    if (!Number.isFinite(newDate) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(newValue)) {
      throw new DomainError('INVALID_UPDATE', 'Provide a valid new date with a time zone.');
    }
    const previousDate = targetNode.dueAt ? Date.parse(targetNode.dueAt) : Date.parse(oldValue);
    const offset = newDate - previousDate;
    impactMessages.push(`Schedule adjusted from "${oldValue}" to "${newValue}".`);
    impactMessages.push('Review affected dates and booking confirmations.');

    for (const node of updatedNodes) {
      if (!affectedNodeIds.has(node.id)) continue;
      node.updatedAt = now;
      if (node.id === targetNodeId) node.dueAt = new Date(newDate).toISOString();
      else if (node.dueAt && Number.isFinite(offset)) node.dueAt = new Date(Date.parse(node.dueAt) + offset).toISOString();
      if (node.status === 'COMPLETED') {
        node.status = 'NEEDS_VERIFICATION';
        node.nextAction = `Confirm this step aligns with the new date (${newValue})`;
      }
    }
  } else {
    impactMessages.push(`Information updated: ${oldValue} -> ${newValue}`);
    for (const node of updatedNodes) {
      if (node.id === targetNodeId) {
        node.updatedAt = now;
      }
    }
  }

  const changeEvent: ChangeEvent = {
    id: `event-chg-${crypto.randomUUID()}`,
    journeyId,
    nodeId: targetNodeId,
    changeType,
    oldValue,
    newValue,
    impact: impactMessages,
    source: 'SIMULATED_CHANGE_ENGINE',
    createdAt: now,
  };

  return {
    updatedNodes,
    changeEvent,
    affectedNodeIds: [...affectedNodeIds],
    impactMessages,
  };
}
