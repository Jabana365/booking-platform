# Web app design (Phase 1)

**Date:** 2026-12-03. Agreed from a clickable prototype of the storefront and the dashboard. `docs/BRIEF.md` stays the authority on scope and security; this file says what the screens are and how they behave.

## Look

Light page, white cards, one accent taken from the business's brand colour (default `#0b6e75`). Text on the accent is dark or white, whichever reads better. Headings Space Grotesk, text Inter. Large controls (44 px or more). English only. No photos: uploads are Phase 2.

## Public storefront: `/t/<slug>`

No account. Every step has its own address, so Back, reload and sharing work, and opens at its top.

| Step | Screen |
|---|---|
| Tours | One card per published tour: title, short text, duration, price per person, "See dates". "Ask a question" in the header. |
| Dates | Tour text, month calendar and the chosen day's times side by side (stacked on a phone). The first bookable day is chosen already. Month arrows run from the first to the last month with dates. Days with places are shaded; days that run but are sold out say "Full". Each time shows the places left. Party size, total and "Continue" in a bar that stays at the bottom. |
| Details | Summary beside the form: name and email required, phone and notes optional. |
| Done | "Booking request received", the reference, and that the business still has to confirm. |
| Question | Name, email, message, optional phone, optionally about one tour. |

Times are shown in the business's time zone, labelled with its city ("Lisbon time").

Failures are screens too: the places were taken meanwhile; the service is busy; too many requests; no dates; unknown or suspended business; and a request whose outcome is unknown (the connection dropped), which must not invite a blind second try.

## Dashboard: `/dashboard`

Owners and staff. Top bar with: Today and upcoming, Bookings, Inquiries, Tours and dates, and for owners Settings.

- **Today and upcoming** (first screen): the next 7 days, grouped by day. Each departure shows time, tour, places booked of capacity and every party with name, size, phone, note and status. Departures with nobody booked are listed. Shortcuts: bookings to confirm, past bookings to complete.
- **Booking details** (beside the list, same on both booking screens): Confirm, Mark completed (only once the tour has started, and visibly unavailable before), Cancel with a confirmation step. Stays in view while the list scrolls; on a phone, choosing a booking brings it into view.
- **Bookings:** newest first, filtered by status, searched by reference, name or email, "Show older".
- **Inquiries:** newest first, filtered by status; status New, In progress, Closed.
- **Tours and dates:** the tours; for the chosen one, publish or hide (owner), edit (owner), its dates with places booked and capacity, add one date, add a weekly series, change a capacity (saved with a button, not on every click), delete a date nobody has booked.
- **Settings** (owner): business name, contact email, brand colour; staff accounts.
- **Account:** change password, sign out.

## Platform admin: `/admin`

Super admin only: list businesses, create one with its owner, suspend and reactivate.

## Quality bar

- Works at 375, 768 and 1280 px without sideways scrolling; keyboard reachable with a visible focus ring; form errors named at the field.
- Text from tenants and customers is shown as plain text.
- Nothing authenticated is rendered or cached on the web server.
- A strict nonce-based content security policy.

## Not in Phase 1

Photos, payments, emails to customers (plan 4 adds the outbox), a calendar view of bookings, customer accounts or booking lookup, other languages, platform statistics.
