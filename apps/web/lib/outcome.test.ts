import { describe, expect, it } from 'vitest';
import { ApiError, Unreachable } from './api/browser';
import { requestProblem } from './outcome';

const api = (status: number, message = 'x') => new ApiError(status, 'X', message);

describe('what to say when a booking request fails', () => {
  it.each([
    [api(409, 'Not enough places left'), 'choose-again', /places have just been taken/],
    [api(404, 'Slot not found'), 'choose-again', /no longer open/],
    [api(409, 'This slot is busy, please try again'), 'retry', /booking this time right now/],
    [api(503), 'retry', /busy/],
    [api(429), 'retry', /Wait a minute/],
    [api(400, 'body.notes: too long'), 'retry', /Check your details/],
    [new Unreachable(false), 'retry', /Check your connection/],
  ])('%s: %s', (error, next, message) => {
    const problem = requestProblem(error, 'booking');

    expect(problem.next).toBe(next);
    expect(problem.message).toMatch(message);
  });

  const unknown = [new Unreachable(true), api(500), api(502), api(504), new TypeError('ours')];

  it.each(unknown)(
    'never invites a blind second try after %s',
    (error) => {
      expect(requestProblem(error, 'booking')).toEqual({
        next: 'ask',
        message:
          'We could not tell whether your request arrived. ' +
          'Ask the business before sending it again.',
      });
    },
  );
});

describe('what to say when a question fails', () => {
  it.each([
    api(409),
    api(503),
    api(429),
    api(400),
    api(404, 'Package not found'),
    new Unreachable(false),
    new Unreachable(true),
    api(500),
  ])('speaks of a message, not of places, after %s', (error) => {
    expect(requestProblem(error, 'question').message).not.toMatch(/booking|places|time right now/i);
  });

  it('asks to wait for a reply when the outcome is unknown', () => {
    expect(requestProblem(new Unreachable(true), 'question')).toEqual({
      next: 'ask',
      message:
        'We could not tell whether your message arrived. Wait for a reply before sending it again.',
    });
  });

  it('says the tour is gone when that is why', () => {
    expect(requestProblem(api(404, 'Package not found'), 'question')).toMatchObject({
      next: 'retry',
      message: expect.stringContaining('no longer listed') as string,
    });
  });
});
