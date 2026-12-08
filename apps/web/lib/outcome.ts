import { ApiError, Unreachable } from './api/browser';

export interface Problem {
  message: string;
  // What the visitor may do now. "ask" means: sending again will not help, so ask the business.
  next: 'retry' | 'choose-again' | 'ask';
}

const retry = (message: string): Problem => ({ message, next: 'retry' });
const chooseAgain = (message: string): Problem => ({ message, next: 'choose-again' });

export function requestProblem(error: unknown, kind: 'booking' | 'question'): Problem {
  const booking = kind === 'booking';
  if (error instanceof Unreachable && !error.sent) return retry(error.message);
  if (error instanceof ApiError && error.status < 500) {
    const { status, message } = error;
    if (booking && status === 409 && message === 'Not enough places left') {
      return chooseAgain('Those places have just been taken. Choose another time.');
    }
    if (booking && status === 404 && message === 'Slot not found') {
      return chooseAgain('That date is no longer open. Choose another.');
    }
    if (booking && status === 409 && message === 'This business cannot take payment right now') {
      // Stripe refused the checkout: sending again cannot help, the business has to look at it.
      return { next: 'ask', message: 'This business cannot take payment right now. Please ask the business.' };
    }
    if (status === 409) {
      return retry(
        booking
          ? 'Others are booking this time right now. Please try again.'
          : 'That could not be sent just now. Please try again.',
      );
    }
    if (status === 429) return retry('Too many tries. Wait a minute, then try again.');
    if (status === 422) {
      // The key of this request already stands for what was sent the first time.
      return {
        next: 'ask',
        message: 'Your earlier request arrived with other details. Ask the business to change it.',
      };
    }
    if (!booking && message === 'Package not found') {
      return retry('That tour is no longer listed. Choose no particular tour and send again.');
    }
    return retry('That could not be sent. Check your details and try again.');
  }
  if (error instanceof ApiError && error.status === 503) {
    return retry('The service is busy. Please try again in a moment.');
  }
  // The request carries a key, so a first send that did arrive is only answered again.
  return retry(
    booking
      ? 'We could not tell whether your request arrived. You can send it again: it will not book twice.'
      : 'We could not tell whether your message arrived. You can send it again: it will not be sent twice.',
  );
}
