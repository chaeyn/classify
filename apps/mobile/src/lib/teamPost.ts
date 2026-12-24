import type { Bot, Conversation, Message, TeamRoute } from '../protocol';

export type RerouteCandidate = { readonly id: string; readonly name: string };

function memberIds(team: Pick<Conversation, 'members' | 'seats'>): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const member of team.members ?? []) add(member.bot);
  for (const seat of team.seats ?? []) add(seat.bot);
  return ids;
}

export function answeringBots(route: TeamRoute): string[] {
  const ids: string[] = [];
  for (const role of route.roles) {
    if (role.role === 'answer' && !ids.includes(role.bot)) ids.push(role.bot);
  }
  return ids;
}

export function rerouteCandidates(input: {
  readonly team: Pick<Conversation, 'members' | 'seats'>;
  readonly route: TeamRoute;
  readonly bots: Readonly<Record<string, Bot>>;
}): RerouteCandidate[] {
  const answering = new Set(answeringBots(input.route));
  return memberIds(input.team).flatMap((id) => {
    if (answering.has(id)) return [];
    const bot = input.bots[id];
    return bot ? [{ id, name: bot.name }] : [];
  });
}

export function routeWithAnswer(route: TeamRoute, bot: string, at: string): TeamRoute {
  if (route.roles.some((item) => item.bot === bot && item.role === 'answer')) return route;
  const roles: TeamRoute['roles'] = [
    { bot, role: 'answer' },
    ...route.roles
      .filter((item) => item.bot !== bot)
      .map((item) => (item.role === 'answer' ? { ...item, role: 'read' as const } : item)),
  ];
  const corrections: NonNullable<TeamRoute['corrections']> = [
    ...(route.corrections ?? []),
    { bot, at },
  ];
  return {
    ...route,
    roles,
    corrections,
  };
}

export function reroutedPost(message: Message, route: TeamRoute): Message {
  return message.kind === 'user' ? { ...message, teamRoute: route } : message;
}
