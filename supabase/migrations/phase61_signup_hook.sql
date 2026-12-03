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
-- it trimmed, at most 80 characters, when it is not blank. Otherwise the
-- email-prefix rule stands, as before. An explicit display_name still wins.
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
BEGIN
  INSERT INTO public.profiles (id, display_name, avatar_key)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'display_name',
      NULLIF(btrim(left(btrim(NEW.raw_user_meta_data->>'full_name', E' \t\r\n'), 80), E' \t\r\n'), ''),
      NULLIF(btrim(left(btrim(NEW.raw_user_meta_data->>'name', E' \t\r\n'), 80), E' \t\r\n'), ''),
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

insert into public.migration_ledger (name, fingerprint) values ('phase61_signup_hook', '9bdd47b0b0f6ddc3') on conflict do nothing;
