#!/bin/bash
# Real Postgres concurrency test for Aura 2.0 (throwaway local database; nothing real is touched).
# Runs the same conditional UPDATE / INSERT statements the server sends through PostgREST, from 30 parallel sessions.
set -u
D=$(cd "$(dirname "$0")" && pwd); PGD=$D/db; MIG=$1
rm -rf $PGD; mkdir -p $PGD/sock
/opt/homebrew/bin/initdb -D $PGD/data -U pg -A trust >/dev/null
/opt/homebrew/bin/pg_ctl -D $PGD/data -o "-p 55434 -k $PGD/sock -c listen_addresses='' -c max_connections=200" -l $PGD/log -w start >/dev/null
P() { /opt/homebrew/bin/psql -h $PGD/sock -p 55434 -U pg -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
P -c "create table clients (id uuid primary key default gen_random_uuid(), name text); create table app_settings (id int primary key); insert into app_settings values (1);" >/dev/null
P -f $MIG >/dev/null 2>&1 || { echo "migration failed"; exit 1; }
pass=0; fail=0; ok() { echo "  PASS $1"; pass=$((pass+1)); }; bad() { echo "  FAIL $1"; fail=$((fail+1)); }
par() { local sql=$1 n=$2; for i in $(seq 1 $n); do P -c "$sql" > $PGD/out.$i 2>&1 & done; wait; cat $PGD/out.* 2>/dev/null; rm -f $PGD/out.*; }

# 1. Thirty taps on one quote at the same instant: exactly one wins the checkout claim.
Q=$(P -c "insert into quotes(package,price,deposit,event_date,status,expires_at) values ('deluxe',1000,500,'2027-06-12','open',now()+interval '1 day') returning id")
W=$(par "update quotes set status='checkout', hold_until=now()+interval '30 minutes' where id='$Q' and (status='open' or (status='checkout' and hold_until<now())) returning id" 30 | grep -c "$Q")
[ "$W" = 1 ] && ok "one quote, 30 parallel claims: exactly 1 checkout" || bad "one quote: $W winners"

# 2. Thirty different customers, thirty quotes, the same date: only one can be in checkout.
P -c "insert into quotes(package,price,deposit,event_date,status,expires_at) select 'signature',1500,750,'2027-07-03','open',now()+interval '1 day' from generate_series(1,30)" >/dev/null
for id in $(P -c "select id from quotes where event_date='2027-07-03'"); do P -c "update quotes set status='checkout', hold_until=now()+interval '30 minutes' where id='$id' and status='open' returning id" > $PGD/o.$id 2>&1 & done; wait
W=$(cat $PGD/o.* | grep -c -E '^[0-9a-f-]{36}$'); E=$(cat $PGD/o.* | grep -c "quotes_one_inflight_per_date"); rm -f $PGD/o.*
[ "$W" = 1 ] && [ "$E" = 29 ] && ok "30 competing quotes for one date: 1 checkout, 29 refused by the index" || bad "competing quotes: $W winners, $E refused"

# 3. A paid quote is never released by the sweep, even after its hold time passes; an unpaid expired hold is.
P -c "update quotes set status='paid', hold_until=now()-interval '1 hour' where id='$Q'" >/dev/null
Q2=$(P -c "insert into quotes(package,price,deposit,event_date,status,hold_until,expires_at) values ('deluxe',1000,500,'2027-08-01','checkout',now()-interval '1 minute',now()+interval '1 day') returning id")
P -c "update quotes set status='open', hold_until=null, stripe_session_url=null where status='checkout' and hold_until<now()" >/dev/null
S1=$(P -c "select status from quotes where id='$Q'"); S2=$(P -c "select status from quotes where id='$Q2'")
[ "$S1" = paid ] && [ "$S2" = open ] && ok "sweep: paid quote kept, expired unpaid hold released" || bad "sweep: paid=$S1 unpaid=$S2"
# ...and a released date cannot be grabbed by a second quote while the first is still paid.
Q3=$(P -c "insert into quotes(package,price,deposit,event_date,status,expires_at) values ('deluxe',1000,500,'2027-06-12','open',now()+interval '1 day') returning id")
P -c "update quotes set status='checkout', hold_until=now()+interval '30 minutes' where id='$Q3' and status='open'" >/dev/null 2>&1 && bad "a second checkout on a paid date was allowed" || ok "a date with a paid quote cannot go into a second checkout"

# 4. The same Stripe event delivered 30 times at once: one ledger row, one claim.
W=$(par "insert into fulfillments(session_id,kind) values ('cs_dup','quote') on conflict do nothing returning session_id" 30 | grep -c cs_dup)
N=$(P -c "select count(*) from fulfillments where session_id='cs_dup'")
[ "$W" = 1 ] && [ "$N" = 1 ] && ok "30 parallel deliveries of one payment: 1 ledger row, 1 winner" || bad "ledger: $W winners, $N rows"
# A stale 'processing' row is re-claimed by exactly one retry (compare-and-set on updated_at).
P -c "update fulfillments set status='processing', updated_at=now()-interval '5 minutes' where session_id='cs_dup'" >/dev/null
T=$(P -c "select updated_at from fulfillments where session_id='cs_dup'")
W=$(par "update fulfillments set attempts=attempts+1, updated_at=now() where session_id='cs_dup' and status='processing' and updated_at='$T' returning session_id" 30 | grep -c cs_dup)
[ "$W" = 1 ] && ok "stale fulfilment: 30 parallel retries, exactly 1 re-claims it" || bad "re-claim: $W winners"

# 5. Repeated tool calls in one phone call: one request row per call and kind.
W=$(par "insert into callbacks(call_id,kind,topic) values ('call_x','premium','t') returning id" 20 | grep -c -E '^[0-9a-f-]{36}$')
[ "$W" = 1 ] && ok "20 parallel premium requests from one call: 1 row" || bad "requests: $W rows"

/opt/homebrew/bin/pg_ctl -D $PGD/data -m fast stop >/dev/null; rm -rf $PGD
echo "concurrency: $pass passed, $fail failed"; [ $fail = 0 ]
