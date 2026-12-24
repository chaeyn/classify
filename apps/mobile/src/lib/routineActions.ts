import type { Routine, Schedule } from '../protocol';
import { call, key } from './server';

function routineId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `routine-${Date.now().toString(36)}-${random}`;
}

export async function createRoutine(
  bot: string,
  input: { readonly name: string; readonly prompt: string; readonly schedule: Schedule },
): Promise<Routine> {
  return call('routine.create', {
    id: routineId(),
    bot,
    name: input.name,
    prompt: input.prompt,
    schedule: input.schedule,
    enabled: true,
  });
}

export async function deleteRoutine(id: string): Promise<void> {
  await call('routine.delete', { id, key: key() });
}
