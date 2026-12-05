-- Phase 61: the account-creation guard for Google sign-in, and a Google
-- account's display name (docs/specs/google-passkey-signin, R15 and R18).
--
-- WHY A HOOK
-- Production keeps GoTrue's "Allow new users to sign up" off because its
-- public /signup has no Turnstile; open sign-up goes through /api/signup
-- instead (api/_lib/handlers/signup.ts), which creates the user with the
-- admin API. Letting Google create accounts means switching sign-ups on, and
-- that would reopen /signup, /otp with create_user and /invite for a new
-- address. GoTrue's Before User Created hook runs on every one of those, and
-- on an OAuth sign-up that makes a new account, but never on admin
-- create-user. It carries no field that names the endpoint, so the rule is
-- the provider the new user would get: only Google, with an email, is let
-- through. Everything else answers 403 with a sentence a visitor can act on.
--
-- Switched on in the dashboard (Auth Hooks → Before User Created) before
-- sign-ups are, never after: in the other order there is a window where
-- /signup is open (plan.md, Rollout 2). With the hook on, the dashboard's
-- "Invite user" is refused too; operator invites go through Create account.
--
-- GRANTS: GoTrue calls the function as supabase_auth_admin, which needs the
-- schema and the function. Nobody else may call it: anon, authenticated and
-- public lose execute (Supabase's documented hook grants). service_role keeps
-- the default-privilege grant, which is what lets scripts/prod-schema-check.mjs
-- see it in the PostgREST schema; the function reads nothing and writes
-- nothing, so that grant exposes no data.
--
-- The display name: handle_new_user() is redefined from its latest body
-- (phase14_avatars.sql), changing only the name expression. A Google account
-- arrives with full_name (and name) in raw_user_meta_data; the profile takes
-- it by PATCH /api/profile's rule, so the stored name is one PATCH would
-- accept unchanged: JS trim()'s whitespace set stripped from both ends, at
-- most 80 UTF-16 code units (JS .length), never half a surrogate pair, and
-- only when something is left. Otherwise the email-prefix rule stands, as
-- before. An explicit display_name still wins.
--
-- Idempotent: create or replace, and grants that can be re-issued.

create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if event->'user'->'app_metadata'->>'provider' = 'google'
     and coalesce(btrim(event->'user'->>'email'), '') <> '' then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', 'Accounts are created at apex-training.app.'
    )
  );
end
$$;

comment on function public.hook_before_user_created(jsonb) is
  'GoTrue Before User Created hook: only a Google identity with an email may create an account; /api/signup uses the admin API, which the hook does not see.';

grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_before_user_created(jsonb) from authenticated, anon, public;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  -- JavaScript's String.prototype.trim set (ECMAScript WhiteSpace and
  -- LineTerminator): \t \n \v \f \r, space, NBSP, U+1680, U+2000-U+200A,
  -- U+2028, U+2029, U+202F, U+205F, U+3000 and the BOM.
  js_space constant text := E'\t\n\u000B\f\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
  candidate text;
  bounded text;
  ch text;
  units int;
  picked text;
BEGIN
  -- Google's full_name, else its name: trimmed as JS trims, cut to at most 80
  -- UTF-16 code units (PATCH /api/profile's .length) without splitting a
  -- surrogate pair, trimmed again, and only when something is left.
  FOREACH candidate IN ARRAY ARRAY[NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name'] LOOP
    candidate := btrim(coalesce(candidate, ''), js_space);
    bounded := '';
    units := 0;
    FOR i IN 1..least(char_length(candidate), 80) LOOP
      ch := substr(candidate, i, 1);
      units := units + CASE WHEN ascii(ch) > 65535 THEN 2 ELSE 1 END;
      EXIT WHEN units > 80;
      bounded := bounded || ch;
    END LOOP;
    bounded := btrim(bounded, js_space);
    IF bounded <> '' THEN
      picked := bounded;
      EXIT;
    END IF;
  END LOOP;

  INSERT INTO public.profiles (id, display_name, avatar_key)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'display_name',
      picked,
      split_part(NEW.email, '@', 1)
    ),
    (ARRAY[
      'goat','ibex','snow-leopard','eagle','wolf',
      'bighorn','marmot','raven','lynx','fox',
      'bear','owl','falcon','pika','elk',
      'wolverine','cougar','chamois','yak','hare',
      'orca','seal','otter','octopus'
    ])[floor(random()*24)::int + 1]
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END
$$;

insert into public.migration_ledger (name, fingerprint) values ('phase61_signup_hook', 'f64e9dd998318e63') on conflict do nothing;
