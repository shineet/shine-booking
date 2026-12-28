#!/bin/bash
# Outbound Aura: real Postgres checks of the new tables and indexes (throwaway local database).
set -u
D=$(cd "$(dirname "$0")" && pwd); PGD=$D/obdb
rm -rf $PGD; mkdir -p $PGD/sock
/opt/homebrew/bin/initdb -D $PGD/data -U pg -A trust >/dev/null
/opt/homebrew/bin/pg_ctl -D $PGD/data -o "-p 55435 -k $PGD/sock -c listen_addresses='' -c max_connections=200" -l $PGD/log -w start >/dev/null
P() { /opt/homebrew/bin/psql -h $PGD/sock -p 55435 -U pg -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
P -c "create table clients (id uuid primary key default gen_random_uuid(), name text); create table app_settings (id int primary key); insert into app_settings values (1);" >/dev/null
P -f ${BASE_MIG:-$D/mig-all.sql} >/dev/null 2>&1 || { echo "base migrations failed"; P -f ${BASE_MIG:-$D/mig-all.sql} 2>&1 | tail -3; exit 1; }
P -f $D/../../migrations/2026-12-28-outbound.sql >/dev/null || { echo "outbound migration failed"; exit 1; }
P -f $D/../../migrations/2026-12-28-outbound.sql >/dev/null || { echo "outbound migration second run failed"; exit 1; }
echo "  PASS outbound migration runs twice"
pass=1; fail=0; ok() { echo "  PASS $1"; pass=$((pass+1)); }; bad() { echo "  FAIL $1"; fail=$((fail+1)); }
par() { local sql=$1 n=$2; for i in $(seq 1 $n); do P -c "$sql" > $PGD/out.$i 2>&1 & done; wait; cat $PGD/out.* 2>/dev/null; rm -f $PGD/out.*; }
A=$(P -c "insert into outbound_assignments(status,data) values ('ready','{}') returning id")
B=$(P -c "insert into outbound_assignments(status,data) values ('ready','{}') returning id")
W=$(par "insert into outbound_calls(assignment_id,status) values ('$A','queued') returning id" 30 | grep -c -E '^[0-9a-f-]{36}$')
[ "$W" = 1 ] && ok "30 parallel call starts for one assignment: exactly 1 live call" || bad "live calls: $W"
P -c "insert into outbound_calls(assignment_id,status) values ('$B','queued')" >/dev/null && ok "another assignment can call at the same time" || bad "other assignment blocked"
P -c "update outbound_calls set status='completed' where assignment_id='$A'" >/dev/null
P -c "insert into outbound_calls(assignment_id,status) values ('$A','queued')" >/dev/null && ok "after the call ends, a new attempt can be placed" || bad "second attempt blocked"
W=$(par "insert into quotes(package,price,deposit,event_date,status,expires_at,assignment_id,created_by) values ('outbound',650,325,'2027-02-06','open',now()+interval '1 day','$A','outbound') returning id" 30 | grep -c -E '^[0-9a-f-]{36}$')
[ "$W" = 1 ] && ok "30 parallel booking links for one assignment: exactly 1" || bad "open quotes: $W"
P -c "insert into quotes(package,price,deposit,event_date,status,expires_at,created_by) values ('signature',1500,750,'2027-03-06','open',now()+interval '1 day','aura'),('deluxe',1000,500,'2027-03-07','open',now()+interval '1 day','aura')" >/dev/null && ok "inbound quotes (no assignment) are unaffected" || bad "inbound quotes blocked"
P -c "insert into outbound_suppression(phone10,reason) values ('5125550199','x') on conflict do nothing; insert into outbound_suppression(phone10,reason) values ('5125550199','y') on conflict do nothing" >/dev/null
N=$(P -c "select count(*) from outbound_suppression"); [ "$N" = 1 ] && ok "opt-out list keeps one row per number" || bad "suppression rows: $N"
S=$(P -c "select outbound_settings->>'enabled', outbound_settings->>'live_calls' from app_settings where id=1"); [ "$S" = "false|false" ] && ok "outbound starts switched off (enabled false, live calls false)" || bad "settings default: $S"
R=$(P -c "select count(*) from pg_class where relname like 'outbound_%' and relrowsecurity"); [ "$R" = 4 ] && ok "row level security on all 4 outbound tables" || bad "rls: $R"
/opt/homebrew/bin/pg_ctl -D $PGD/data -m fast stop >/dev/null; rm -rf $PGD
echo "$pass passed, $fail failed"
