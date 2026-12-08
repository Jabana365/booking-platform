import { describe, expect, it } from 'vitest';
import { ApiError, Unreachable } from './api/browser';
import { requestProblem } from './outcome';

const api = (status: number, message = 'x') => new ApiError(status, 'X', message);

describe('what to say when a booking request fails', () => {
  it.each([
    [api(409, 'Not enough places left'), 'choose-again', /places have just been taken/],
    [api(404, 'Slot not found'), 'choose-again', /no longer open/],
    [api(409, 'This slot is busy, please try again'), 'retry', /booking this time right now/],
    [api(409, 'This business cannot take payment right now'), 'ask', /cannot take payment/],
    [api(503), 'retry', /busy/],
    [api(429), 'retry', /Wait a minute/],
    [api(400, 'body.notes: too long'), 'retry', /Check your details/],
    [new Unreachable(false), 'retry', /Check your connection/],
    [api(422, 'This request was already sent with different details'), 'ask', /other details/],
  ])('%s: %s', (error, next, message) => {
    const problem = requestProblem(error, 'booking');

    expect(problem.next).toBe(next);
    expect(problem.message).toMatch(message);
  });

  const unknown = [new Unreachable(true), api(500), api(502), api(504), new TypeError('ours')];

  // Safe because the request carries a key: a first send that did arrive is only answered again.
  it.each(unknown)('invites another send when the outcome of %s is unknown', (error) => {
    expect(requestProblem(error, 'booking')).toEqual({
      next: 'retry',
      message:
        'We could not tell whether your request arrived. ' +
        'You can send it again: it will not book twice.',
    });
  });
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

  it('invites another send when the outcome is unknown', () => {
    expect(requestProblem(new Unreachable(true), 'question')).toEqual({
      next: 'retry',
      message:
        'We could not tell whether your message arrived. ' +
        'You can send it again: it will not be sent twice.',
    });
  });

  it('says that an earlier send arrived with other details', () => {
    expect(requestProblem(api(422), 'question')).toEqual({
      next: 'ask',
      message: 'Your earlier request arrived with other details. Ask the business to change it.',
    });
  });

  it('says the tour is gone when that is why', () => {
    expect(requestProblem(api(404, 'Package not found'), 'question')).toMatchObject({
      next: 'retry',
      message: expect.stringContaining('no longer listed') as string,
    });
  });
});
