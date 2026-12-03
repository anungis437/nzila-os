/**
 * Dependency Propagation Map
 *
 * What the published, consented exit interviews say about which topics are mentioned, how often, and which are mentioned together.
 * (DEF-0B7-COGB-PROPAGATION-DEPENDENCIES-AND-SENSITIVITY-INFERRED-FROM-TAG-CO-OCCURRENCE.) It used to turn two tags mentioned in the
 * same two interviews into a dependency whose direction was whichever tag had the lower count, call a tag in one interview a "sole
 * expert" whose loss "would create compliance gap", and derive path impact, exposure and recovery weeks from fixed formulas. None of
 * that rests on a record of a process, system or owner, so it is no longer stated: edges are undirected co-mentions, the sensitivity
 * is a band of the mention count, and the downstream, upstream and coupling analyses are empty with dependencyAnalysis saying why.
 * Roles come from the topic graph and are already held to the interview cohort floor.
 *
 * This is ORGANIZATIONAL ANALYSIS ONLY. No employee evaluation, no labor analytics.
 */

import { INTERVIEW_READ_LIMIT } from '@/lib/knowledge-transfer/governance/interview-read-limit';
import { derivedAnalyticsCondition } from '../governance/interview-access';
import { inOrganization } from '../org-scope';
import { exitInterviews } from '@/db/schema';
import { buildTopicGraph } from '../topic-graph/topic-graph-builder';
import type { DependencyNode, DependencyEdge, PropagationMap } from './propagation-models';

export const DEPENDENCY_ANALYSIS_NOT_RECORDED = {
  state: 'NOT_RECORDED' as const,
  reason:
    'No record of a dependency between processes, systems or owners is held. Topics mentioned together in exit interviews are shown as co-mentions; impact, exposure, propagation paths and recovery time are not estimated.',
};

function sensitivityBand(frequency: number): DependencyNode['continuitySensitivity'] {
  if (frequency <= 1) return 'high';
  if (frequency <= 4) return 'medium';
  return 'low';
}

/** The topic mention map of the organization's published, consented exit interviews (see the module header). */
export async function buildDependencyPropagationMap(orgId: string): Promise<PropagationMap> {
  // Load published interviews, as the runtime role in the organization's own tenant transaction
  const interviews = await inOrganization(orgId, (tx) =>
    tx
      .select({
        id: exitInterviews.id,
        roleInUnion: exitInterviews.roleInUnion,
        topics: exitInterviews.topics,
        expertiseTags: exitInterviews.expertiseTags,
      })
      .from(exitInterviews)
      .where(derivedAnalyticsCondition(orgId))
      .limit(INTERVIEW_READ_LIMIT),
  );

  if (interviews.length === 0) {
    return {
      organizationId: orgId,
      generatedAt: new Date().toISOString(),
      nodes: [],
      edges: [],
      downstreamImpacts: [],
      upstreamDependencies: [],
      couplingAnalysis: [],
      bottlenecks: [],
      dependencyAnalysis: DEPENDENCY_ANALYSIS_NOT_RECORDED,
      resilience: { recommendations: [], priorityOrder: [], estimatedEffort: {} },
    };
  }

  // Build topic graph for foundational structure
  const topicGraph = await buildTopicGraph(orgId);

  // Nodes: each topic with its mention count. The band is a description of that count, nothing more.
  const nodes: DependencyNode[] = topicGraph.nodes.map((topic) => ({
    id: topic.id,
    label: topic.label,
    nodeType: (
      topic.category === 'system' ? 'system' :
      topic.category === 'vendor' ? 'vendor' :
      topic.category === 'governance' ? 'governance' :
      'expertise'
    ) as DependencyNode['nodeType'],
    category: topic.category,
    frequency: topic.frequency,
    associatedRoles: topic.contributingRoles,
    isSingleSource: topic.frequency === 1,
    continuitySensitivity: sensitivityBand(topic.frequency),
    sensitivityBasis: 'mention_count_band' as const,
    sensitivityReason: `Mentioned in ${topic.frequency} of ${interviews.length} published exit interview${interviews.length === 1 ? '' : 's'}. No owner, process or system record is held.`,
  }));

  // Edges: undirected co-mentions, ordered by id only.
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: DependencyEdge[] = topicGraph.edges
    .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map((edge) => {
      const [first, second] = [edge.source, edge.target].sort();
      const strength: DependencyEdge['strength'] =
        edge.weight >= 5 ? 'critical' : edge.weight >= 4 ? 'strong' : edge.weight >= 3 ? 'medium' : 'weak';
      return {
        dependentId: first,
        dependsOnId: second,
        relationship: 'co_mentioned' as const,
        directionRecorded: false as const,
        strength,
        evidenceCount: edge.weight,
        rationale: `Mentioned together in ${edge.weight} published exit interviews. A co-mention is not a recorded dependency and has no direction.`,
      };
    });

  // Topics mentioned in a single interview: the one fact behind a bottleneck that the records support.
  const singleSource = nodes.filter((n) => n.isSingleSource);
  const bottlenecks = singleSource.map((n) => ({
    nodeId: n.id,
    reason: 'single_source' as const,
    riskLevel: 'high' as const,
    affectedRoles: n.associatedRoles,
  }));

  const effort: Record<string, 'low' | 'medium' | 'high'> = {};
  for (const n of singleSource) effort[n.id] = 'medium';

  return {
    organizationId: orgId,
    generatedAt: new Date().toISOString(),
    nodes,
    edges,
    downstreamImpacts: [],
    upstreamDependencies: [],
    couplingAnalysis: [],
    bottlenecks,
    dependencyAnalysis: DEPENDENCY_ANALYSIS_NOT_RECORDED,
    resilience: {
      recommendations: singleSource.map((n) => `Document "${n.label}": only one published exit interview mentions it.`),
      priorityOrder: singleSource.slice(0, 5).map((n) => n.id),
      estimatedEffort: effort,
    },
  };
}
