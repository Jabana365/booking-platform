// The idempotency key of a booking request. It is kept until a request has succeeded, whatever is
// edited meanwhile: after a lost answer, sending again books only once.
//
// One case differs. A visitor sent on to pay may press Back to correct something: the places are
// held for the request they sent, and a changed request with the same key would be refused as
// "other details". From then on, a change of time, party size or details starts a new request.
export function requestKeys(make: () => string) {
  let key: string | null = null;
  let sent: string | null = null;
  return {
    get(request: string): string {
      if (sent !== null && sent !== request) this.forget();
      return (key ??= make());
    },
    forget() {
      key = null;
      sent = null;
    },
    sentToPay(request: string) {
      sent = request;
    },
    edited() {
      if (sent !== null) this.forget();
    },
  };
}
