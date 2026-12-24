import { tokenize } from '../duplicate-scorer.mjs';
import { cleanTicketFields } from '../ticket-clean.mjs';
import { singleLine } from '../ticket-brief-fields.mjs';
import { readAttachments } from '../attachment-uploader.mjs';
import { isSafeRedirectUrl, validateResolvedHost, defaultLookupFor } from '../jira-client.mjs';
import { SINGLE_PROJECT_TTL_MS, isFresh, mergeTeamLabels } from '../ticket-metadata-cache.mjs';

const LINEAR_API = 'https://api.linear.app/graphql';

const PRIORITY_LABELS = { 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' };

/** Linear's IssueRelationType enum — fixed schema-level values, confirmed via GraphQL introspection. */
const LINK_TYPES = ['blocks', 'duplicate', 'related'];

// How each relation reads, performer first. Symmetric types have no meaningful direction.
const RELATION_PHRASES = { blocks: 'blocks', duplicate: 'is a duplicate of', related: 'is related to', similar: 'is similar to' };
const SYMMETRIC_RELATIONS = new Set(['related', 'similar']);
const RELATION_PAGE = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const UNMERGE_NOTE = 'Linear also runs its unmerge for a duplicate: the ticket may change state.';

const ISSUE_FIELDS = `
  identifier
  title
  description
  state { name }
  priority
  assignee { name email }
  creator { name email }
  createdAt
  updatedAt
  labels { nodes { name } }
  comments { nodes { body createdAt user { name email } } }
`;

/**
 * Maps a raw Linear GraphQL issue node to the normalized ticket shape.
 */
export function normalizeLinearIssue(raw) {
  return cleanTicketFields({
    key: raw.identifier,
    summary: raw.title,
    type: 'Issue',
    status: raw.state?.name ?? null,
    priority: PRIORITY_LABELS[raw.priority] ?? null,
    assignee: raw.assignee?.name ?? null,
    reporter: raw.creator?.name ?? null,
    description: raw.description ?? null,
    created: raw.createdAt ?? null,
    updated: raw.updatedAt ?? null,
    labels: (raw.labels?.nodes ?? []).map(l => l.name),
    components: [],
    comments: (raw.comments?.nodes ?? []).map(c => ({
      author: c.user?.name ?? null,
      authorAccountId: null,
      authorName: c.user?.name ?? null,
      body: c.body ?? '',
      created: c.createdAt ?? null,
    })),
    linkedIssues: [],
    attachments: [],
  });
}

const RATE_LIMITED_CODE = 'RATELIMITED';
const MAX_SERVER_TEXT_LENGTH = 300;
// Only this much of a reply is cleaned: an error body can be megabytes long.
const MAX_SERVER_TEXT_SCAN = 4096;

// "prefix: text" with Linear's own words (response body, GraphQL error) on one
// clean line, or just "prefix" when it sent none.
function withServerText(prefix, text) {
  const shown = singleLine(String(text ?? '').slice(0, MAX_SERVER_TEXT_SCAN), MAX_SERVER_TEXT_LENGTH);
  return shown ? `${prefix}: ${shown}` : prefix;
}

async function gql(query, variables, { token, fetcher, signal }) {
  const res = await fetcher(LINEAR_API, {
    method: 'POST',
    headers: {
      Authorization: token,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(Object.keys(variables).length ? { query, variables } : { query }),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // status and rateLimit let a batch tell a halting failure (401, rate limit) from a one-ticket failure.
    // The reason phrase is left out (same rule as jira-client); the rate-limit check reads the raw body.
    throw Object.assign(new Error(withServerText(`Linear API error ${res.status}`, detail)), {
      status: res.status,
      ...(res.status === 429 || detail.includes(RATE_LIMITED_CODE) ? { rateLimit: {} } : {}),
    });
  }
  // A parse error quotes the reply, so it is reported through the same cleaning.
  const { data, errors } = await res.json().catch((err) => {
    throw new Error(withServerText('Linear API returned invalid JSON', err?.message));
  });
  // A GraphQL error inside a 200 is a rejected request, never a network failure: report it as a terminal 400.
  if (errors?.length) {
    throw Object.assign(new Error(withServerText('Linear GraphQL error', errors[0].message)), {
      status: 400,
      ...(errors[0].extensions?.code === RATE_LIMITED_CODE ? { rateLimit: {} } : {}),
    });
  }
  return data;
}

/**
 * Resolves a human identifier (e.g. "ENG-123") to the issue's internal id
 * plus its current state and team — mutations require the UUID id, never
 * the identifier string (confirmed against Linear's own SDK docs).
 */
async function fetchIssueStateInfo(key, { token, fetcher, signal }) {
  const data = await gql(
    `query ($id: String!) {
      issues(filter: { identifier: { eq: $id } }, first: 1) {
        nodes { id state { id name } team { id } }
      }
    }`,
    { id: key },
    { token, fetcher, signal },
  );
  const node = data.issues?.nodes?.[0];
  if (!node) throw new Error(`Linear issue not found: ${key}`);
  return node;
}

/** Splits a list of label names into those found in `byName` (with their resolved id) and those not. */
function resolveLabelNames(names, byName) {
  const resolved = [];
  const missing = [];
  for (const name of names) {
    const id = byName.get(name.toLowerCase());
    if (id) resolved.push({ id, name }); else missing.push(name);
  }
  return { resolved, missing };
}

/**
 * Real, currently-configured labels for one team — extracted from
 * updateFields' own inline query so the cache read-through wrapper around
 * it (see updateFields below) and this raw fetch stay independently
 * testable. Returns {id, name} to match ticket-metadata-cache.mjs's
 * documented labelsByTeam shape exactly.
 */
async function fetchTeamLabels(teamId, { token, fetcher, signal }) {
  const data = await gql(
    `query ($teamId: ID!) { issueLabels(filter: { team: { id: { eq: $teamId } } }, first: 250) { nodes { id name } } }`,
    { teamId },
    { token, fetcher, signal },
  );
  return (data.issueLabels?.nodes ?? []).map(l => ({ id: l.id, name: l.name }));
}

async function fetchTeamWorkflowStates(teamId, { token, fetcher, signal }) {
  const data = await gql(
    `query ($teamId: ID!) {
      workflowStates(filter: { team: { id: { eq: $teamId } } }, first: 50) {
        nodes { id name }
      }
    }`,
    { teamId },
    { token, fetcher, signal },
  );
  return data.workflowStates?.nodes ?? [];
}

/**
 * Returns a tracker adapter backed by the Linear GraphQL API.
 * Profile baseUrl must contain linear.app. Auth token stored as apiToken in credentials.json.
 */
export function createLinearAdapter(conn, { fetcher = globalThis.fetch } = {}) {
  const token = conn.apiToken || conn.pat;
  const parentIdByKey = Object.create(null);

  return {
    type: 'linear',

    async fetchTicket(key, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `query ($id: String!) {
          issues(filter: { identifier: { eq: $id } }, first: 1) {
            nodes { ${ISSUE_FIELDS} }
          }
        }`,
        { id: key },
        { token, fetcher, signal },
      );
      const node = data.issues?.nodes?.[0];
      if (!node) throw new Error(`Linear issue not found: ${key}`);
      return normalizeLinearIssue(node);
    },

    async fetchCurrentUser(opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `{ viewer { id name email } }`,
        {},
        { token, fetcher, signal },
      );
      const v = data.viewer;
      return { displayName: v.name, email: v.email ?? null, id: v.id };
    },

    async searchTickets(_query, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `{
          viewer {
            assignedIssues(
              filter: { state: { type: { nin: ["completed", "cancelled"] } } }
              first: 50
            ) {
              nodes { ${ISSUE_FIELDS} }
            }
          }
        }`,
        {},
        { token, fetcher, signal },
      );
      return (data.viewer?.assignedIssues?.nodes ?? []).map(normalizeLinearIssue);
    },

    async fetchStatuses(opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `{ workflowStates(first: 50) { nodes { name } } }`,
        {},
        { token, fetcher, signal },
      );
      return (data.workflowStates?.nodes ?? []).map(s => s.name);
    },

    async addComment(key, body, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const { id: issueId } = await fetchIssueStateInfo(key, { token, fetcher, signal });
      const data = await gql(
        `mutation ($issueId: String!, $body: String!) {
          commentCreate(input: { issueId: $issueId, body: $body }) {
            success
            comment { id url }
          }
        }`,
        { issueId, body },
        { token, fetcher, signal },
      );
      if (!data.commentCreate?.success) {
        throw new Error(`Linear commentCreate reported success:false for ${key}`);
      }
      return { id: data.commentCreate.comment.id, url: data.commentCreate.comment.url ?? null };
    },

    /**
     * Scoped to the issue's own team — Linear's workflow states are
     * per-team, so an unscoped list would offer states from teams this
     * issue can never actually move into.
     */
    async getTransitions(key, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const info = await fetchIssueStateInfo(key, { token, fetcher, signal });
      const states = await fetchTeamWorkflowStates(info.team.id, { token, fetcher, signal });
      return states
        .filter(s => s.id !== info.state?.id)
        .map(s => ({ id: s.id, name: s.name, to: s.name }));
    },

    /**
     * Always re-resolves the issue's current state and team-scoped
     * options fresh before executing — a caller can never blind-mutate
     * with a stale stateId. Explicitly checks `success` on the mutation
     * payload: Linear can return HTTP 200 with no top-level GraphQL
     * `errors` and still report success:false (e.g. permission denial),
     * so absence of `errors` alone does not mean the mutation applied.
     */
    async transition(key, target, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const info = await fetchIssueStateInfo(key, { token, fetcher, signal });
      const states = await fetchTeamWorkflowStates(info.team.id, { token, fetcher, signal });
      const t = String(target).toLowerCase();
      const options = states
        .filter(s => s.id !== info.state?.id)
        .map(s => ({ id: s.id, name: s.name, to: s.name }));
      const match = options.find(o => o.id === String(target) || o.name.toLowerCase() === t);
      if (!match) {
        return { executed: false, reason: 'not-found', options };
      }
      const data = await gql(
        `mutation ($id: String!, $stateId: String!) {
          issueUpdate(id: $id, input: { stateId: $stateId }) {
            success
          }
        }`,
        { id: info.id, stateId: match.id },
        { token, fetcher, signal },
      );
      if (!data.issueUpdate?.success) {
        return { executed: false, reason: 'mutation-rejected', options };
      }
      return { executed: true, to: match.to };
    },

    /**
     * Self-assign only — arbitrary-user assignment would need a
     * user-search query this codebase doesn't have yet.
     */
    async assignToSelf(key, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const me = await this.fetchCurrentUser(opts);
      if (!me.id) {
        throw new Error(`Cannot determine current user's id — Linear did not return it for this connection.`);
      }
      const info = await fetchIssueStateInfo(key, { token, fetcher, signal });
      const data = await gql(
        `mutation ($id: String!, $assigneeId: String!) {
          issueUpdate(id: $id, input: { assigneeId: $assigneeId }) {
            success
          }
        }`,
        { id: info.id, assigneeId: me.id },
        { token, fetcher, signal },
      );
      if (!data.issueUpdate?.success) {
        throw new Error(`Linear issueUpdate reported success:false assigning ${key}`);
      }
      return { assignee: me.displayName ?? me.id };
    },

    /**
     * Candidate search for duplicate-ticket detection. Linear's `contains`/
     * `containsIgnoreCase` filters are literal substring matches, not
     * full-text search (confirmed — Linear has no built-in similarity
     * matching) — passing the whole source text as one substring filter
     * would almost never match anything. Instead ORs across the
     * significant tokens, ANDed with a team scope derived from the source
     * key's prefix. Ranking happens in duplicate-scorer.mjs.
     */
    async findCandidates(text, sourceKey, opts = {}) {
      const terms = tokenize(text).slice(0, 5);
      if (terms.length === 0) return [];
      const hyphenIndex = sourceKey.lastIndexOf('-');
      if (hyphenIndex < 1) {
        throw new Error(`Cannot derive a team key from "${sourceKey}" — expected TEAM-123.`);
      }
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const prefix = sourceKey.slice(0, hyphenIndex);
      const filter = {
        team: { key: { eq: prefix } },
        or: terms.map(term => ({ title: { containsIgnoreCase: term } })),
      };
      const data = await gql(
        `query ($filter: IssueFilter) {
          issues(filter: $filter, first: 50) {
            nodes { ${ISSUE_FIELDS} }
          }
        }`,
        { filter },
        { token, fetcher, signal },
      );
      return (data.issues?.nodes ?? [])
        .filter(node => node.identifier !== sourceKey)
        .map(normalizeLinearIssue);
    },

    /** Fixed schema-level enum (confirmed via GraphQL introspection) — never per-instance configurable, unlike Jira's link types. */
    async getLinkTypes() {
      return LINK_TYPES;
    },

    /**
     * Validates typeName against the fixed enum before ever touching the
     * network — an invalid type must never reach gql(), which throws a
     * plain Error with no .status, and would otherwise be misclassified
     * as a network/timeout failure by classifyWriteFailure. Resolves both
     * issues' internal UUIDs via fetchIssueStateInfo — issueRelationCreate
     * needs the UUID, never the human identifier. Explicitly checks
     * `success`: Linear can return HTTP 200 with no top-level GraphQL
     * errors and still report success:false.
     */
    async linkTo(sourceKey, targetKey, typeName, opts = {}) {
      const normalizedType = typeName.toLowerCase();
      if (!LINK_TYPES.includes(normalizedType)) {
        return { executed: false, reason: 'not-found', options: LINK_TYPES };
      }
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const source = await fetchIssueStateInfo(sourceKey, { token, fetcher, signal });
      const target = await fetchIssueStateInfo(targetKey, { token, fetcher, signal });
      const data = await gql(
        `mutation ($issueId: String!, $relatedIssueId: String!, $type: IssueRelationType!) {
          issueRelationCreate(input: { issueId: $issueId, relatedIssueId: $relatedIssueId, type: $type }) {
            success
          }
        }`,
        { issueId: source.id, relatedIssueId: target.id, type: normalizedType },
        { token, fetcher, signal },
      );
      if (!data.issueRelationCreate?.success) {
        throw new Error(`Linear issueRelationCreate reported success:false linking ${sourceKey} to ${targetKey}`);
      }
      return { executed: true };
    },

    /**
     * Relations between the two tickets, in both directions. Read with
     * `issue(id:)`, which takes a human identifier; only the first page of each
     * direction is read, and `truncated` says when there was more.
     */
    async listLinks(sourceKey, targetKey, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `query ($id: String!) {
          issue(id: $id) {
            relations(first: ${RELATION_PAGE}) { nodes { id type relatedIssue { identifier } } pageInfo { hasNextPage } }
            inverseRelations(first: ${RELATION_PAGE}) { nodes { id type issue { identifier } } pageInfo { hasNextPage } }
          }
        }`,
        { id: sourceKey },
        { token, fetcher, signal },
      );
      if (!data.issue) throw new Error(`Linear issue not found: ${sourceKey}`);
      const toLink = (node, forward) => {
        const [from, to] = forward ? [sourceKey, targetKey] : [targetKey, sourceKey];
        return {
          id: node.id,
          type: node.type,
          forward,
          symmetric: SYMMETRIC_RELATIONS.has(node.type),
          sentence: `${from} ${RELATION_PHRASES[node.type] ?? node.type} ${to}`,
          ...(node.type === 'duplicate' && { note: UNMERGE_NOTE }),
        };
      };
      const { relations, inverseRelations } = data.issue;
      return {
        links: [
          ...relations.nodes.filter(n => n.relatedIssue?.identifier === targetKey).map(n => toLink(n, true)),
          ...inverseRelations.nodes.filter(n => n.issue?.identifier === targetKey).map(n => toLink(n, false)),
        ],
        truncated: relations.pageInfo.hasNextPage || inverseRelations.pageInfo.hasNextPage,
      };
    },

    /** Deletes exactly the relation listLinks() returned. */
    async removeLink(sourceKey, targetKey, link, opts = {}) {
      if (!UUID.test(String(link.id))) throw new Error('Refusing to delete: the relation id is not a UUID.');
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `mutation ($id: String!) { issueRelationDelete(id: $id) { success } }`,
        { id: link.id },
        { token, fetcher, signal },
      );
      if (!data.issueRelationDelete?.success) {
        throw new Error(`Linear issueRelationDelete reported success:false unlinking ${sourceKey} from ${targetKey}`);
      }
      return {};
    },

    /** Linear's parent is always available; any issue can be a parent. */
    async checkParentSupport() {
      return { supported: true };
    },

    /**
     * Linear has no sub-task type: every issue can hold a parent, so `isSubtask`
     * is always false and `type` is null.
     */
    async getParentInfo(key, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `query ($id: String!) {
          issues(filter: { identifier: { eq: $id } }, first: 1) {
            nodes { id identifier parent { identifier } }
          }
        }`,
        { id: key },
        { token, fetcher, signal },
      );
      const node = data.issues?.nodes?.[0];
      if (!node) throw new Error(`Linear issue not found: ${key}`);
      return { key: node.identifier ?? key, type: null, isSubtask: false, parentKey: node.parent?.identifier ?? null };
    },

    /**
     * Sets `parentKey` as the parent of `childKey` through issueUpdate's
     * `parentId` (the UUID, never the identifier). The parent's UUID is resolved
     * once per adapter, since a batch reuses one parent for every child.
     * Idempotent. Explicitly checks `success`, like every Linear mutation here.
     */
    async setParent(childKey, parentKey, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const child = await fetchIssueStateInfo(childKey, { token, fetcher, signal });
      parentIdByKey[parentKey] ??= (await fetchIssueStateInfo(parentKey, { token, fetcher, signal })).id;
      const data = await gql(
        `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        { id: child.id, input: { parentId: parentIdByKey[parentKey] } },
        { token, fetcher, signal },
      );
      if (!data.issueUpdate?.success) {
        throw new Error(`Linear issueUpdate reported success:false setting the parent of ${childKey}`);
      }
      return { executed: true };
    },

    /**
     * Unlike Jira's freeform label strings, Linear's addedLabelIds/
     * removedLabelIds (IssueUpdateInput) take real label UUIDs and never
     * auto-create a missing one — a name must be resolved against the
     * issue's own team first (same shape as fetchTeamWorkflowStates).
     * Resolution failures (unknown label name, unresolvable priority name)
     * are collected into `errors` and simply excluded from the mutation
     * input rather than blocking it — whatever DID resolve still lands in
     * one atomic issueUpdate call. Empty input skips the mutation entirely
     * (nothing valid to send). Priority is accepted as a display name for
     * cross-tracker consistency and reverse-mapped via the same
     * PRIORITY_LABELS table normalizeLinearIssue already uses for reads.
     */
    async updateFields(key, { title, description, priority, addLabels, removeLabels } = {}, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const info = await fetchIssueStateInfo(key, { token, fetcher, signal });

      const input = {};
      const applied = {};
      const errors = {};

      if (title !== undefined) input.title = title;
      if (description !== undefined) input.description = description;

      let resolvedPriorityLabel;
      if (priority !== undefined) {
        const normalized = priority.trim().toLowerCase();
        if (normalized === 'none') {
          input.priority = 0;
          resolvedPriorityLabel = 'None';
        } else {
          const entry = Object.entries(PRIORITY_LABELS).find(([, label]) => label.toLowerCase() === normalized);
          if (entry) {
            input.priority = Number(entry[0]);
            resolvedPriorityLabel = entry[1];
          } else {
            errors.priority = { reason: 'not-found', options: ['None', ...Object.values(PRIORITY_LABELS)] };
          }
        }
      }

      let addLabelsResolved, addLabelsMissing, removeLabelsResolved, removeLabelsMissing;
      if (addLabels?.length || removeLabels?.length) {
        const teamId = info.team.id;
        const { readMetadataCacheFn, writeMetadataCacheFn, profileName, configDir } = opts;
        const cached = readMetadataCacheFn ? readMetadataCacheFn(profileName, configDir) : null;
        // Keyed on the timestamp existing, not on the cached array having
        // entries — a team with genuinely zero labels configured caches
        // `[]`, and gating on `.length` would re-fetch on every single
        // subsequent call, never respecting SINGLE_PROJECT_TTL_MS. Same
        // fix as ticket-update-enrichment.mjs's prioritiesByProject check.
        const hasFreshLabels = cached?.labelsByTeam?.[teamId] !== undefined
          && isFresh(cached?.labelsFetchedAt?.[teamId], SINGLE_PROJECT_TTL_MS);

        let labels;
        if (hasFreshLabels) {
          labels = cached.labelsByTeam[teamId];
        } else {
          labels = await fetchTeamLabels(teamId, { token, fetcher, signal });
          if (writeMetadataCacheFn) {
            const { labelsByTeam, labelsFetchedAt } = mergeTeamLabels(cached, teamId, labels);
            writeMetadataCacheFn(profileName, { ...cached, labelsByTeam, labelsFetchedAt }, configDir);
          }
        }
        const byName = new Map(labels.map(l => [l.name.toLowerCase(), l.id]));

        if (addLabels?.length) {
          ({ resolved: addLabelsResolved, missing: addLabelsMissing } = resolveLabelNames(addLabels, byName));
          if (addLabelsResolved.length) input.addedLabelIds = addLabelsResolved.map(l => l.id);
          if (addLabelsMissing.length) errors.addLabels = { reason: 'not-found', missing: addLabelsMissing };
        }
        if (removeLabels?.length) {
          ({ resolved: removeLabelsResolved, missing: removeLabelsMissing } = resolveLabelNames(removeLabels, byName));
          if (removeLabelsResolved.length) input.removedLabelIds = removeLabelsResolved.map(l => l.id);
          if (removeLabelsMissing.length) errors.removeLabels = { reason: 'not-found', missing: removeLabelsMissing };
        }
      }

      if (Object.keys(input).length === 0) {
        return { applied, errors };
      }

      const data = await gql(
        `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        { id: info.id, input },
        { token, fetcher, signal },
      );
      if (!data.issueUpdate?.success) {
        throw new Error(`Linear issueUpdate reported success:false updating ${key}`);
      }

      if (title !== undefined) applied.title = true;
      if (description !== undefined) applied.description = true;
      if (input.priority !== undefined) applied.priority = resolvedPriorityLabel;
      if (addLabelsResolved?.length) applied.addLabels = addLabelsResolved.map(l => l.name);
      if (removeLabelsResolved?.length) applied.removeLabels = removeLabelsResolved.map(l => l.name);

      return { applied, errors };
    },

    /**
     * `project` is the team's short key (e.g. "ENG") — mutations need the
     * UUID, never the key, so it's resolved via TeamFilter.key first
     * (confirmed against Linear's own official generated GraphQL schema).
     * No discovery call on an unresolvable key, same "surface a clear
     * terminal error" choice already made for Jira's issuetype — there is
     * no partial-creation concept here, unlike updateFields' best-effort
     * shape. `type` has no Linear equivalent and is intentionally ignored.
     */
    async createTicket({ project, summary, description } = {}, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const teamData = await gql(
        `query ($key: String!) { teams(filter: { key: { eq: $key } }, first: 1) { nodes { id } } }`,
        { key: project },
        { token, fetcher, signal },
      );
      const team = teamData.teams?.nodes?.[0];
      if (!team) {
        const err = new Error(`Linear team not found for project "${project}".`);
        // Marked, not message-sniffed — ticket-command.mjs's cache-refresh
        // enrichment needs a clean way to detect "the project/team didn't
        // resolve" without parsing this string.
        err.code = 'PROJECT_NOT_FOUND';
        throw err;
      }
      const input = { teamId: team.id, title: summary };
      if (description !== undefined) input.description = description;
      const data = await gql(
        `mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier id url } } }`,
        { input },
        { token, fetcher, signal },
      );
      if (!data.issueCreate?.success) {
        throw new Error(`Linear issueCreate reported success:false creating an issue in team "${project}".`);
      }
      const issue = data.issueCreate.issue;
      return { key: issue.identifier, id: issue.id, url: issue.url ?? null };
    },

    /**
     * Real, currently-accessible teams for this token — unfiltered, used
     * only to enrich a ticket_create failure message with actual options
     * (Jira calls the equivalent concept "projects"; --project already
     * conflates the two at the CLI level, so the shape matches for a
     * uniform cache).
     */
    async listCreatableProjects(opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
      const data = await gql(
        `query { teams(first: 250) { nodes { key name } } }`,
        {},
        { token, fetcher, signal },
      );
      return (data.teams?.nodes ?? []).map(t => ({ key: t.key, name: t.name }));
    },

    /**
     * Linear's fileUpload mutation is workspace-scoped, not issue-scoped —
     * unlike Jira, there is no issue key involved in the upload itself, so
     * this works identically whether the target issue already exists
     * (comment) or was just created (create). Two-step, both officially
     * documented: request a signed PUT URL, then PUT the bytes directly to
     * it. Linear renders any Markdown image URL inline automatically — no
     * separate node-graph system the way Jira's ADF has, so this is the one
     * tracker in this family with a fully working, gap-free thumbnail path.
     * Best-effort per file, same `{uploaded, errors}` shape as Jira's
     * attachFiles.
     */
    async attachFiles(key, filePaths, opts = {}) {
      const signal = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
      const { lookup = defaultLookupFor(fetcher), allowPrivateIp = false } = opts;
      const { files, droppedCount, cap } = readAttachments(filePaths, opts.maxAttachments);
      const uploaded = [];
      const errors = [];
      for (const f of files) {
        if (!f.ok) {
          errors.push({ path: f.path, message: f.error });
          continue;
        }
        try {
          const data = await gql(
            `mutation ($contentType: String!, $filename: String!, $size: Int!) {
              fileUpload(contentType: $contentType, filename: $filename, size: $size) {
                success
                uploadFile { uploadUrl assetUrl headers { key value } }
              }
            }`,
            { contentType: f.mimeType, filename: f.filename, size: f.size },
            { token, fetcher, signal },
          );
          const target = data.fileUpload?.uploadFile;
          if (!data.fileUpload?.success || !target) {
            errors.push({ path: f.path, message: 'Linear fileUpload did not return an upload target' });
            continue;
          }
          if (!isSafeRedirectUrl(target.uploadUrl)) {
            errors.push({ path: f.path, message: 'refusing an unsafe upload URL returned by Linear (non-HTTPS or a private/internal host)' });
            continue;
          }
          // DNS-rebinding guard, same as every other server-supplied URL
          // this codebase connects to (see jira-client.mjs's guardedFetch) —
          // isSafeRedirectUrl above only checks the hostname string; this
          // resolves it. redirect:'manual' + the explicit 3xx refusal below
          // mirrors guardedFetch's "never follow a redirect on a write" rule.
          await validateResolvedHost(new URL(target.uploadUrl).hostname, lookup, allowPrivateIp);
          const putHeaders = Object.fromEntries((target.headers ?? []).map(h => [h.key, h.value]));
          const putRes = await fetcher(target.uploadUrl, { method: 'PUT', headers: putHeaders, body: f.buffer, signal, redirect: 'manual' });
          if (putRes.status >= 300 && putRes.status < 400) {
            errors.push({ path: f.path, message: `upload PUT redirected unexpectedly (status ${putRes.status}) — refusing to follow` });
            continue;
          }
          if (!putRes.ok) {
            errors.push({ path: f.path, message: `upload PUT failed with ${putRes.status}` });
            continue;
          }
          uploaded.push({
            filename: f.filename,
            size: f.size,
            url: target.assetUrl,
            inlineMarkup: f.mimeType.startsWith('image/') ? `![${f.filename}](${target.assetUrl})` : `[${f.filename}](${target.assetUrl})`,
          });
        } catch (err) {
          errors.push({ path: f.path, message: err.message });
        }
      }
      return { uploaded, errors, droppedCount, cap };
    },
  };
}
