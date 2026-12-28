-- Phase 62: workout_notes, note_conventions, note_routines.
--
-- WHY THIS EXISTS
-- Note logging (docs/specs/note-logging/): the athlete types a workout as
-- free text, taps Finish, and one model pass plus code turns it into the
-- session's logs. Three things need a home that no table has today:
--
--   workout_notes     the text itself, kept forever (R1), and the parse made
--                     of it: validated positions, per-line status, flags and
--                     their resolutions. One row per session.
--   note_conventions  the athlete's own shorthand, each a sentence they
--                     confirmed on a real line (R33 to R35).
--   note_routines     a named group of lines the athlete saved to fill into a
--                     later note (R37 to R43).
--
-- No log table changes shape: sets, cardio and per-exercise notes land in the
-- tables the tracker already writes.
--
-- KEYS
-- workout_notes is keyed like workout_sessions, (event_id, event_date), so a
-- note and its session are one occurrence. text_version is bumped by every
-- save; a parse is claimed with a conditional update on it, so a save during
-- a parse discards that parse and a stale save is refused (R28).
--
-- LIMITS
-- The checks here are the ones a row can be judged by alone. The handler
-- holds the rest (20 conventions, 50 routines, 20 lines in a routine, no
-- blank line, name uniqueness after normalising), because they need the
-- athlete's other rows or the normaliser, and no normalised copy is stored.
-- raw_text's bound is a ceiling against abuse, far above any real note; the
-- parse, parse_model and prompt_version are written by the handler alone.
--
-- WHO WRITES
-- /api/notes (api/_lib/handlers/notes.ts), added by the milestones after
-- this one. Nothing reads or writes these tables until then.
--
-- GRANTS: the workout_exercise_notes (phase54) posture: RLS on with no
-- policies, service_role the only door, every query scoped by user_id, not
-- in the realtime publication.
--
-- coach_runs.mode gains 'note_parse': a parse is a model call on the
-- athlete's key and is recorded like every other (phase57). Same constraint
-- name, so there is one constraint of that name on the table.
--
-- ORDER: run this migration FIRST, deploy the code SECOND.

create table if not exists workout_notes (
  -- Cascades, so a deleted account takes its notes with it. Also listed in
  -- USER_DATA_TABLES (api/_lib/handlers/account.ts) for export and the sweep.
  user_id        uuid        not null references auth.users (id) on delete cascade,
  event_id       text        not null,
  event_date     date        not null,
  raw_text       text        not null check (char_length(raw_text) <= 20000),
  text_version   integer     not null default 1 check (text_version >= 1),
  parse          jsonb,
  -- The text_version the stored parse read. Behind text_version, the parse
  -- is of older text (R3, R28).
  parse_text_version integer,
  parse_status   text        not null default 'none'
                             check (parse_status in ('none','pending','parsed','failed')),
  -- When the pending parse was claimed. updated_at moves with every autosave,
  -- so it cannot say a parse has been pending five minutes (R14).
  parse_claimed_at timestamptz,
  parsed_at      timestamptz,
  parse_model    text,
  prompt_version text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (user_id, event_id, event_date)
);

alter table workout_notes enable row level security;

revoke all on table public.workout_notes from anon, authenticated;
grant select, insert, update, delete on table public.workout_notes to service_role;

create table if not exists note_conventions (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  id           uuid        not null default gen_random_uuid(),
  body         text        not null check (char_length(body) between 1 and 200),
  example_line text        check (char_length(example_line) <= 2000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (user_id, id)
);

alter table note_conventions enable row level security;

revoke all on table public.note_conventions from anon, authenticated;
grant select, insert, update, delete on table public.note_conventions to service_role;

create table if not exists note_routines (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  id         uuid        not null default gen_random_uuid(),
  name       text        not null check (char_length(name) between 3 and 60),
  body       text        not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table note_routines enable row level security;

revoke all on table public.note_routines from anon, authenticated;
grant select, insert, update, delete on table public.note_routines to service_role;

alter table public.coach_runs
  drop constraint if exists coach_runs_mode_check;
alter table public.coach_runs
  add constraint coach_runs_mode_check
  check (mode in ('chat','builder','analytics','planner','summary','weekly','reflection','recap','note_parse'));

notify pgrst, 'reload schema';

insert into public.migration_ledger (name, fingerprint) values ('phase62_workout_notes', '54ac965b0635516b') on conflict do nothing;
