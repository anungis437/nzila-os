/**
 * Organizational Topic Graph Builder
 *
 * Maps operational knowledge relationships across published exit interviews.
 * Identifies topic co-occurrences, isolated knowledge clusters, and
 * operational concentration risks.
 *
 * Graph entities: departments, systems, vendors, processes, agreements,
 * recurring issues, governance obligations, specialized procedures.
 *
 * This produces a data structure ready for visualization or further analysis.
 * It does NOT rank employees or evaluate individual performance.
 */

import { INTERVIEW_READ_LIMIT } from '@/lib/knowledge-transfer/governance/interview-read-limit';
import { derivedAnalyticsCondition } from '../governance/interview-access';
import { inOrganization } from '../org-scope';
import { rolesMeetingCohortFloor } from '../governance/interview-cohort';
import { exitInterviews } from '@/db/schema';

export interface TopicNode {
  id: string;
  label: string;
  /** Number of interviews mentioning this topic */
  frequency: number;
  /**
   * Roles that each contributed at least INTERVIEW_COHORT_FLOOR interviews mentioning this topic. A role behind fewer interviews is
   * withheld, because it would name the departing person who gave them.
   */
  contributingRoles: string[];
  /** True when at least one contributing role was withheld under the cohort floor. */
  rolesWithheld: boolean;
  /** 'system' | 'process' | 'governance' | 'vendor' | 'compliance' | 'general' */
  category: string;
}

export interface TopicEdge {
  source: string;
  target: string;
  /** Number of interviews where both topics co-occur */
  weight: number;
}

export interface TopicGraph {
  organizationId: string;
  generatedAt: string;
  nodes: TopicNode[];
  edges: TopicEdge[];
  /** Topics that appear in only one interview — isolated knowledge clusters */
  isolatedNodes: string[];
  /** Topics appearing in 3+ interviews — well-distributed knowledge */
  wellDistributedTopics: string[];
  /** Topics with high co-occurrence — operational interdependencies */
  concentrationClusters: Array<{ topics: string[]; risk: 'low' | 'medium' | 'high' }>;
}

const SYSTEM_KEYWORDS = ['system', 'software', 'platform', 'tool', 'application', 'database', 'tracker', 'portal'];
const VENDOR_KEYWORDS = ['vendor', 'provider', 'contractor', 'supplier', 'partner', 'insurer', 'consultant'];
const GOVERNANCE_KEYWORDS = ['committee', 'policy', 'bylaw', 'procedure', 'regulation', 'compliance', 'obligation', 'meeting', 'report'];
const COMPLIANCE_KEYWORDS = ['wsib', 'ohsa', 'esa', 'privacy', 'legal', 'arbitration', 'grievance', 'labour board'];

/**
 * A keyword matches a tag only as a whole word or phrase (with an optional plural s): "esa" is not found inside
 * "message", nor "tool" inside "stool".
 */
export function tagHasKeyword(tag: string, keywords: readonly string[]): boolean {
  const lower = tag.toLowerCase();
  return keywords.some((keyword) => new RegExp(`(^|[^a-z0-9])${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?($|[^a-z0-9])`).test(lower));
}

export function categorize(tag: string): string {
  if (tagHasKeyword(tag, SYSTEM_KEYWORDS)) return 'system';
  if (tagHasKeyword(tag, VENDOR_KEYWORDS)) return 'vendor';
  if (tagHasKeyword(tag, GOVERNANCE_KEYWORDS)) return 'governance';
  if (tagHasKeyword(tag, COMPLIANCE_KEYWORDS)) return 'compliance';
  return 'general';
}

export async function buildTopicGraph(orgId: string): Promise<TopicGraph> {
  // Read as the runtime role in the organization's own tenant transaction.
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

  // Build frequency map
  const nodeMap = new Map<
    string,
    { frequency: number; roles: Map<string, number>; category: string }
  >();

  for (const interview of interviews) {
    const allTags = [
      ...(interview.topics ?? []),
      ...(interview.expertiseTags ?? []),
    ].map((t) => t.toLowerCase().trim()).filter(Boolean);

    const seen = new Set<string>();
    for (const tag of allTags) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      const existing = nodeMap.get(tag);
      if (existing) {
        existing.frequency++;
        existing.roles.set(interview.roleInUnion, (existing.roles.get(interview.roleInUnion) ?? 0) + 1);
      } else {
        nodeMap.set(tag, { frequency: 1, roles: new Map([[interview.roleInUnion, 1]]), category: categorize(tag) });
      }
    }
  }

  // Build co-occurrence edges
  const edgeMap = new Map<string, number>();
  for (const interview of interviews) {
    const allTags = [...new Set([
      ...(interview.topics ?? []),
      ...(interview.expertiseTags ?? []),
    ].map((t) => t.toLowerCase().trim()).filter(Boolean))];

    for (let i = 0; i < allTags.length; i++) {
      for (let j = i + 1; j < allTags.length; j++) {
        const key = [allTags[i], allTags[j]].sort().join('||');
        edgeMap.set(key, (edgeMap.get(key) ?? 0) + 1);
      }
    }
  }

  const nodes: TopicNode[] = [...nodeMap.entries()].map(([label, data]) => {
    const { roles, withheld } = rolesMeetingCohortFloor(data.roles);
    return {
      id: label.replace(/\s+/g, '_'),
      label,
      frequency: data.frequency,
      contributingRoles: roles,
      rolesWithheld: withheld,
      category: data.category,
    };
  });

  const edges: TopicEdge[] = [...edgeMap.entries()]
    .filter(([, weight]) => weight >= 2)
    .map(([key, weight]) => {
      const [source, target] = key.split('||');
      return {
        source: source.replace(/\s+/g, '_'),
        target: target.replace(/\s+/g, '_'),
        weight,
      };
    });

  const isolatedNodes = nodes.filter((n) => n.frequency === 1).map((n) => n.label);
  const wellDistributedTopics = nodes.filter((n) => n.frequency >= 3).map((n) => n.label);

  // High co-occurrence clusters (edges with weight ≥ 3)
  const concentrationClusters = edges
    .filter((e) => e.weight >= 3)
    .map((e) => ({
      topics: [e.source, e.target],
      risk: (e.weight >= 5 ? 'high' : e.weight >= 4 ? 'medium' : 'low') as 'low' | 'medium' | 'high',
    }));

  return {
    organizationId: orgId,
    generatedAt: new Date().toISOString(),
    nodes,
    edges,
    isolatedNodes,
    wellDistributedTopics,
    concentrationClusters,
  };
}
