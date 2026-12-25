-- Run in the Supabase SQL editor BEFORE rolling the server back to main.
-- Lists every Aura 2.0 quote a client could still act on, so Shine can text each a fresh link.
-- Read-only. Nothing is changed or deleted.
select q.id, q.status, q.package, q.price, q.deposit, q.event_date, q.expires_at, q.hold_until,
       c.name, c.phone
from quotes q left join clients c on c.id = q.client_id
where q.status in ('open', 'checkout', 'paid')
order by q.event_date;
-- 'paid' rows: money taken but not yet booked. Resolve these first (Needs your attention, or book by hand).
