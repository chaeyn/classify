import type {
  Conversation,
  HandoffChoice,
  HandoffRoute,
  TeamRoute,
  TeamRouteLogRow,
} from '../protocol';

export const TEAM_MIN_MEMBERS = 2;
export const TEAM_MAX_MEMBERS = 6;

export type TeamClassifyingEntry = {
  readonly conversation: string;
  readonly post: string;
  readonly bot: string;
};

export type TeamEditDraft = {
  readonly title: string;
  readonly members: readonly string[];
  readonly coordinator: string;
};

export type TeamDraftError = 'name' | 'members' | 'coordinator';

export function teamCoordinatorId(team: Pick<Conversation, 'bot' | 'members'>): string {
  return team.members?.find((member) => member.role === 'leader')?.bot ?? team.bot;
}

export function normalizeTeamMembers(
  coordinatorId: string,
  memberIds: readonly string[],
): string[] | null {
  const unique = [...new Set(memberIds.map((id) => id.trim()).filter(Boolean))];
  if (!unique.includes(coordinatorId)) unique.unshift(coordinatorId);
  else {
    const rest = unique.filter((id) => id !== coordinatorId);
    unique.splice(0, unique.length, coordinatorId, ...rest);
  }
  if (unique.length < TEAM_MIN_MEMBERS || unique.length > TEAM_MAX_MEMBERS) return null;
  return unique;
}

export function teamDraftError(
  title: string,
  members: readonly string[],
  coordinator: string,
): TeamDraftError | null {
  if (title.trim().length === 0) return 'name';
  const unique = [...new Set(members.map((id) => id.trim()).filter(Boolean))];
  if (unique.length < TEAM_MIN_MEMBERS || unique.length > TEAM_MAX_MEMBERS) return 'members';
  if (!unique.includes(coordinator)) return 'coordinator';
  return null;
}

export function toggleTeamMember(
  selected: readonly string[],
  id: string,
  coordinator: string,
  max = TEAM_MAX_MEMBERS,
): { readonly members: string[]; readonly coordinator: string } {
  if (selected.includes(id)) {
    const members = selected.filter((member) => member !== id);
    const next = coordinator === id ? (members[0] ?? '') : coordinator;
    return { members, coordinator: next };
  }
  if (selected.length >= max) return { members: [...selected], coordinator };
  const members = [...selected, id];
  return { members, coordinator: coordinator || id };
}

export function teamAnswerers(route: TeamRoute | undefined): string[] {
  if (!route) return [];
  return route.roles.filter((role) => role.role === 'answer').map((role) => role.bot);
}

export function teamRouteCandidates(
  route: TeamRoute | undefined,
  memberIds: readonly string[],
): string[] {
  if (!route) return [];
  const answering = new Set(teamAnswerers(route));
  return memberIds.filter((id) => !answering.has(id));
}

export function reroutedTeamRoute(
  route: TeamRoute,
  bot: string,
  at: string,
): TeamRoute {
  if (route.roles.some((role) => role.bot === bot && role.role === 'answer')) return route;
  const roles = [
    { bot, role: 'answer' as const },
    ...route.roles
      .filter((role) => role.bot !== bot)
      .map((role) => (role.role === 'answer' ? { ...role, role: 'read' as const } : role)),
  ];
  return {
    ...route,
    roles,
    corrections: [...(route.corrections ?? []), { bot, at }],
  };
}

export function applyTeamClassifying(
  current: Readonly<Record<string, TeamClassifyingEntry>>,
  data: { readonly conversation: string; readonly post: string; readonly bot: string | null },
): Readonly<Record<string, TeamClassifyingEntry>> {
  if (data.bot === null) {
    if (!(data.post in current)) return current;
    const next = { ...current };
    delete next[data.post];
    return next;
  }
  const existing = current[data.post];
  if (
    existing &&
    existing.bot === data.bot &&
    existing.conversation === data.conversation
  ) {
    return current;
  }
  return {
    ...current,
    [data.post]: { conversation: data.conversation, post: data.post, bot: data.bot },
  };
}

function offered(route: HandoffRoute): boolean {
  return route.parts.some((part) => part.state === 'offered');
}

export function handoffCounts(route: HandoffRoute): boolean {
  return route.mode === 'ask' && route.seconds !== undefined && offered(route);
}

export function handoffComposerPresent(text: string, picks: readonly unknown[]): boolean {
  return text.trim().length === 0 && picks.length === 0;
}

export function handoffHoldRequest(route: HandoffRoute, present: boolean): boolean | null {
  if (!handoffCounts(route)) return null;
  const running = route.expiresAt !== undefined;
  if (present) return running ? null : false;
  return running ? true : null;
}

export function handoffRemainingSeconds(
  route: HandoffRoute,
  now: number,
): number | null {
  if (route.mode !== 'ask' || route.seconds === undefined || route.expiresAt === undefined) {
    return null;
  }
  const expires = Date.parse(route.expiresAt);
  if (!Number.isFinite(expires)) return null;
  return Math.min(route.seconds, Math.max(0, Math.ceil((expires - now) / 1000)));
}

export function answerHandoffRoute(
  route: HandoffRoute,
  choice: HandoffChoice,
): HandoffRoute {
  if (!offered(route)) return route;
  const parts = route.parts.map((part) => {
    if (part.state !== 'offered') return part;
    return choice === 'keep'
      ? { ...part, state: 'kept' as const }
      : { ...part, state: 'handed' as const };
  });
  return { ...route, parts };
}

export function undoHandoffRoute(route: HandoffRoute, bot: string): HandoffRoute {
  let changed = false;
  const parts = route.parts.map((part) => {
    if (part.bot !== bot || part.state !== 'handed') return part;
    changed = true;
    return { ...part, state: 'undone' as const };
  });
  return changed ? { ...route, parts } : route;
}

export function holdHandoffRoute(
  route: HandoffRoute,
  hold: boolean,
  now: number,
): HandoffRoute {
  if (!offered(route) || route.seconds === undefined) return route;
  if (hold) {
    if (route.expiresAt === undefined) return route;
    const { expiresAt: _expiresAt, ...rest } = route;
    return rest;
  }
  if (route.expiresAt !== undefined) return route;
  return {
    ...route,
    expiresAt: new Date(now + route.seconds * 1000).toISOString(),
  };
}

export function routeLogForTeam(
  rows: readonly TeamRouteLogRow[],
  teamId: string,
): TeamRouteLogRow[] {
  return rows
    .filter((row) => row.conversation === teamId)
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function syncRouteLogWithRoute(
  rows: readonly TeamRouteLogRow[],
  message: {
    readonly id: string;
    readonly kind: string;
    readonly teamRoute?: TeamRoute;
  },
): readonly TeamRouteLogRow[] {
  if (message.kind !== 'user' || !message.teamRoute) return rows;
  const route = message.teamRoute;
  let changed = false;
  const next = rows.map((row) => {
    if (row.post !== message.id) return row;
    changed = true;
    const corrections = [...row.corrections];
    for (const correction of route.corrections ?? []) {
      if (
        corrections.some(
          (entry) => entry.bot === correction.bot && entry.at === correction.at,
        )
      ) {
        continue;
      }
      corrections.push({ bot: correction.bot, at: correction.at });
    }
    return { ...row, roles: route.roles, corrections };
  });
  return changed ? next : rows;
}
