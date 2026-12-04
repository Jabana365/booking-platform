import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// Each loss means somebody else's write went through, so contention drains. Beyond this the caller
// is told to come back rather than kept waiting.
const MAX_ATTEMPTS = 8;

const queues = new Map<string, Promise<void>>();

// Writers of one slot wait for each other here. Left to race, the version guard makes most of a rush
// lose until it gives up, with places unsold. The guard still decides against other processes.
export function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(work);
  const done = () => {
    if (queues.get(key) === settled) queues.delete(key);
  };
  const settled: Promise<void> = result.then(done, done);
  queues.set(key, settled);
  return result;
}

// Thrown inside a transaction, it also rolls back everything the attempt had written.
export class LostRace extends Error {}

export async function retryOnLostRace<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof LostRace)) throw error;
      if (tries === MAX_ATTEMPTS) {
        throw Object.assign(new Error('This slot is busy, please try again'), { statusCode: 409 });
      }
      // Apart in time, the losers are less likely to collide again.
      await sleep(randomInt(1, 10 * tries));
    }
  }
}
