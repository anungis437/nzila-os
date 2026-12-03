/**
 * Dependency Propagation Models
 *
 * Data structures for modeling continuity impact propagation through
 * organizational dependency chains.
 *
 * All models remain organizationally scoped — no employee evaluation.
 */

export interface DependencyNode {
  /** Unique identifier for this dependency node */
  id: string;
  /** Human-readable name (e.g., "WSIB claims process", "payroll system") */
  label: string;
  /** 'expertise' | 'system' | 'vendor' | 'governance' | 'procedure' */
  nodeType: 'expertise' | 'system' | 'vendor' | 'governance' | 'procedure';
  /** Category for visualization (system, vendor, governance, compliance, operational, general) */
  category: string;
  /** How many roles/interviews contributed to this knowledge */
  frequency: number;
  /** Roles that contributed this knowledge, each behind at least INTERVIEW_COHORT_FLOOR interviews; smaller roles are withheld. */
  associatedRoles: string[];
  /** If true, this knowledge comes from a single source */
  isSingleSource: boolean;
  /**
   * A band of the mention count (one interview: high; two to four: medium; five or more: low). It is not an assessed sensitivity:
   * no owner, process or system record is held, so 'critical' is never assigned.
   */
  continuitySensitivity: 'low' | 'medium' | 'high' | 'critical';
  /** What the band rests on: always the mention count. */
  sensitivityBasis: 'mention_count_band';
  /** The fact the band is taken from, stated as a count of published interviews. */
  sensitivityReason: string;
}

/**
 * Two topics mentioned together in at least two published interviews. A co-mention is not a recorded dependency and carries no
 * direction: the pair is ordered by id only, and `directionRecorded` is always false.
 */
export interface DependencyEdge {
  /** The first topic of the pair (by id). Not a dependent. */
  dependentId: string;
  /** The second topic of the pair (by id). Not depended upon. */
  dependsOnId: string;
  relationship: 'co_mentioned';
  directionRecorded: false;
  /** Strength of dependency: how much the dependent relies on the dependency */
  strength: 'weak' | 'medium' | 'strong' | 'critical';
  /** How many interviews reference this relationship */
  evidenceCount: number;
  /** Human-readable explanation of why this dependency exists */
  rationale: string;
}

export interface PropagationPath {
  /** Starting node (the affected knowledge/system) */
  originId: string;
  /** Sequence of nodes from origin to endpoint */
  chainPath: string[];
  /** Total continuity impact score (0-100) */
  impactScore: number;
  /** Estimated operational disruption scope */
  disruptionScope: 'isolated' | 'local' | 'organizational' | 'critical';
  /** Estimated recovery time if this chain collapses */
  recoveryTimeWeeks: number;
  /** Roles affected by this propagation */
  affectedRoles: string[];
  /** Depth of the propagation chain */
  chainDepth: number;
}

export interface DownstreamImpact {
  /** The knowledge/system being analyzed */
  nodeId: string;
  /** Direct nodes that immediately depend on this */
  directDependents: string[];
  /** All nodes indirectly affected (transitive closure) */
  allAffectedNodes: string[];
  /** Propagation paths showing impact chains */
  propagationPaths: PropagationPath[];
  /** Overall continuity exposure from losing this knowledge */
  totalExposureScore: number;
  /** Governance/compliance areas affected */
  governanceExposure: string[];
  /** Vendor relationships affected */
  vendorDependencyExposure: string[];
  /** Recommended resilience mitigations */
  mitigation: {
    priority: 'critical' | 'high' | 'medium' | 'low';
    actions: string[];
  };
}

export interface UpstreamDependencies {
  /** The knowledge/system being analyzed */
  nodeId: string;
  /** Immediate dependencies (what this node requires) */
  directDependencies: string[];
  /** All transitive dependencies */
  allRequiredDependencies: string[];
  /** How fragile these dependencies are (concentration, single-source risk) */
  dependencyFragility: 'low' | 'medium' | 'high' | 'critical';
  /** Which dependencies are single-source */
  singleSourceDependencies: string[];
  /** Total operational complexity to maintain this knowledge */
  complexityScore: number; // 0-100
}

export interface OperationalCouplingAnalysis {
  /** The primary knowledge/system being analyzed */
  nodeId: string;
  /** Nodes that are tightly coupled (high co-occurrence, frequent interaction) */
  tightlyCoupledNodes: Array<{ nodeId: string; couplingStrength: number }>;
  /** Nodes that are loosely coupled */
  looselyCoupledNodes: Array<{ nodeId: string; couplingStrength: number }>;
  /** If removed, what would break immediately */
  criticalDependents: string[];
  /** How isolated this knowledge is (0-100, higher = more isolated) */
  isolationScore: number;
  /** Operational cohesion score: how well integrated with the rest of the org */
  cohesionScore: number;
}

export interface PropagationMap {
  organizationId: string;
  generatedAt: string;
  /** Nodes in the dependency graph */
  nodes: DependencyNode[];
  /** Edges in the dependency graph */
  edges: DependencyEdge[];
  /** Downstream analysis for key nodes */
  downstreamImpacts: DownstreamImpact[];
  /** Upstream analysis for key nodes */
  upstreamDependencies: UpstreamDependencies[];
  /** Coupling analysis for critical nodes */
  couplingAnalysis: OperationalCouplingAnalysis[];
  /** High-risk bottlenecks identified */
  bottlenecks: Array<{
    nodeId: string;
    reason: 'single_source' | 'high_dependents' | 'critical_vendor' | 'governance_concentration';
    riskLevel: 'high' | 'critical';
    affectedRoles: string[];
  }>;
  /**
   * Downstream, upstream, coupling, propagation paths, exposure and recovery weeks need recorded dependencies between processes,
   * systems and owners. None is held, so those lists are empty and this says why.
   */
  dependencyAnalysis: { state: 'NOT_RECORDED'; reason: string };
  /** Recommendations for resilience improvement */
  resilience: {
    recommendations: string[];
    priorityOrder: string[];
    estimatedEffort: Record<string, 'low' | 'medium' | 'high'>;
  };
}
