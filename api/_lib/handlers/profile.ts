import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSupabaseAdmin } from '../supabaseAdmin.js';
import { requireUser } from '../auth.js';
import { getAnthropicKey, keyLast4, validateAnthropicKey } from '../anthropicKey.js';
import { encryptSecret, hasEncryptionSecret } from '../keyCrypto.js';
import { enforceRateLimit } from '../rateLimit.js';
import { isCurrent, latestAcceptance } from '../legal.js';
import { COACH_MODELS, isCoachModelId, resolveCoachModel } from '../../../src/lib/coach/models.js';
import { publicOrigin } from '../oauth/common.js';
import { isChecklistId, isSetupSkipId, localSetupDone, setupSkipId, skippedIds } from '../../../src/lib/onboarding/progress.js';
import { isTipId } from '../../../src/lib/onboarding/tips/index.js';
import { contractProblem, normalizeContract } from '../../../src/lib/coach/contract.js';
import { weightContextFromProfile } from '../../../src/lib/tracking/weight.js';
import { isValidTimezone } from '../userTimezone.js';
import { ageConfirmationRequired } from '../ageConfirmation.js';

// Profile reads/writes, same posture as every other table: the browser
// reads profiles via RLS (own row only) and mutates through this
// service-role endpoint. Strict allowlist — is_template_source,
// template_copied_at, and ics_token are never client-writable.
//
// Also owns the user's Anthropic API key (server-only user_api_keys
// table): PATCH { anthropic_api_key } saves/replaces/removes it, GET
// reports { hasAnthropicKey, anthropicKeyLast4 }. The raw key is never
// logged and never echoed back in any response.

const AVATAR_KEYS = [
  'goat', 'ibex', 'snow-leopard', 'eagle', 'wolf',
  'bighorn', 'marmot', 'raven', 'lynx', 'fox',
  'bear', 'owl', 'falcon', 'pika', 'elk',
  'wolverine', 'cougar', 'chamois', 'yak', 'hare',
  'orca', 'seal', 'otter', 'octopus',
];

const PROFILE_COLUMNS = 'display_name, avatar_key, coach_goal, coach_context, coach_model, max_hr, threshold_hr, ics_token, is_template_source, template_copied_at, onboarding_dismissed_at';

// Columns that arrive by a HELD migration applied to prod by hand, so until
// then every read or write of one fails with "no such column": 42703 from
// Postgres on a select, PGRST204 from PostgREST's schema cache on an update.
// Either one means "not yet", never a server fault. tips_seen (id → ISO time
// a tip was dismissed) came first; coach_contract and reflection_opt_in
// (lane D01), the weight-entry pair (phase55) and the time zone (phase58)
// ride the same pattern.
const TRAILING_COLUMNS = [
  'tips_seen', 'coach_contract', 'reflection_opt_in', 'weight_unit', 'body_weight_lb', 'timezone',
  'body_weight_updated_at', 'body_weight_source',
] as const;
const TRAILING_COLUMN_RE = new RegExp(TRAILING_COLUMNS.join('|'));

function isTrailingColumnMissing(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42703' || error.code === 'PGRST204')
    && TRAILING_COLUMN_RE.test(error.message ?? '');
}

/** The stored map, or {} for anything that is not one (null, absent column). */
function tipsSeenRecord(value: unknown): Record<string, string> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, string>
    : {};
}

async function keyStatus(supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>, userId: string) {
  const key = await getAnthropicKey(supabase, userId);
  return { hasAnthropicKey: key !== null, anthropicKeyLast4: key ? keyLast4(key) : null };
}

// The profiles row, for clients that do not read it directly. The web reads
// it over RLS through AuthContext; the native app does not (W6 put the coach
// model here for exactly that reason — "so the native app's badge never reads
// the profiles row directly"), and W11's You tab needs the rest of it.
//
// `coachModel` is the stored column as is (null = follow the default);
// `coachModelLabel` is what a badge shows, resolved the same way /api/chat
// resolves the request body, so a retired id reads as the default it will
// actually run on.
//
// `calendarFeedUrl` is composed here rather than shipping the bare ics_token,
// so no client has to know how the feed URL is spelled — the web builds the
// same string in ProfileView.tsx. It is the same secret the browser already
// holds via the profiles row, not a new exposure, and it is only ever sent to
// the authenticated owner of the row.
async function profileFields(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>, userId: string, req: VercelRequest,
) {
  // The trailing columns are asked for separately from the typed column list:
  // the migrations that add them are applied to prod by hand and can trail
  // this code by weeks, and a missing column must cost that field — not the
  // whole GET, which is also how every client learns its key and terms
  // status. Each miss names its column, so the select is retried without
  // exactly that one: the tips survive a database that has tips_seen but not
  // yet the contract.
  const fetchOnce = (columns: string) => supabase
    .from('profiles')
    .select(columns as typeof PROFILE_COLUMNS)
    .eq('id', userId)
    .maybeSingle();
  let wanted: string[] = [...TRAILING_COLUMNS];
  let data: Awaited<ReturnType<typeof fetchOnce>>['data'] = null;
  for (;;) {
    const res = await fetchOnce(wanted.length ? `${PROFILE_COLUMNS}, ${wanted.join(', ')}` : PROFILE_COLUMNS);
    if (!res.error) {
      data = res.data;
      break;
    }
    const missing = isTrailingColumnMissing(res.error) ? wanted.find(c => (res.error.message ?? '').includes(c)) : undefined;
    if (!missing) throw new Error(res.error.message);
    wanted = wanted.filter(c => c !== missing);
  }
  const trailing = (data ?? {}) as {
    tips_seen?: unknown; coach_contract?: unknown; reflection_opt_in?: unknown;
    weight_unit?: unknown; body_weight_lb?: unknown; timezone?: unknown;
    body_weight_updated_at?: unknown; body_weight_source?: unknown;
  };
  const tipsSeen = tipsSeenRecord(trailing.tips_seen);
  const weight = weightContextFromProfile(trailing);
  const stored = typeof data?.coach_model === 'string' ? data.coach_model : null;
  return {
    displayName: data?.display_name ?? null,
    avatarKey: data?.avatar_key ?? null,
    coachGoal: data?.coach_goal ?? null,
    coachContext: data?.coach_context ?? null,
    // The coaching contract and the reflection opt-in (lane D01): the stored
    // text as is (null = none, same as an absent column) and the flag, false
    // until the column exists.
    coachContract: typeof trailing.coach_contract === 'string' ? trailing.coach_contract : null,
    reflectionOptIn: trailing.reflection_opt_in === true,
    maxHr: data?.max_hr ?? null,
    thresholdHr: data?.threshold_hr ?? null,
    // Weight entry (phase55): the unit weights are typed and read in, and
    // the body weight "BW+25" resolves against — always pounds here; the
    // client shows it in weightUnit. Pounds and null until the columns exist.
    weightUnit: weight.unit,
    bodyWeightLb: weight.bodyWeightLb,
    // The athlete's IANA zone (phase58), null until a client has written one
    // or while the column is missing; the server computes in UTC meanwhile.
    timezone: isValidTimezone(trailing.timezone) ? trailing.timezone : null,
    // Where the body weight came from and when (phase59, W16 M3b): 'user'
    // from Profile, 'apple' from a newer Health weigh-in. Null until set.
    bodyWeightUpdatedAt: typeof trailing.body_weight_updated_at === 'string' ? trailing.body_weight_updated_at : null,
    bodyWeightSource: trailing.body_weight_source === 'user' || trailing.body_weight_source === 'apple' ? trailing.body_weight_source : null,
    coachModel: stored,
    coachModelLabel: resolveCoachModel(stored).label,
    calendarFeedUrl: data?.ics_token ? `${publicOrigin(req)}/api/calendar-feed?token=${data.ics_token}` : null,
    // W13: the native app's onboarding reads its state from here rather than
    // the profiles row, and the "done" verdicts are computed with the same
    // src/lib/onboarding/progress.ts the web uses (D-008). `applies` is the
    // OnboardingHost rule — the template source is Shane's own account, set up
    // by definition. The key signal is filled in by the caller, which already
    // knows it.
    onboardingRow: {
      dismissedAt: data?.onboarding_dismissed_at ?? null,
      isTemplateSource: data?.is_template_source === true,
      templateCopiedAt: data?.template_copied_at ?? null,
      coachGoal: data?.coach_goal ?? '',
      tipsSeen: Object.keys(tipsSeen),
    },
  };
}

function onboardingState(
  row: {
    dismissedAt: string | null; isTemplateSource: boolean; templateCopiedAt: string | null;
    coachGoal: string; tipsSeen: string[];
  },
  hasAnthropicKey: boolean,
) {
  return {
    dismissedAt: row.dismissedAt,
    applies: !row.isTemplateSource,
    setup: localSetupDone({ templateCopiedAt: row.templateCopiedAt, hasAnthropicKey, coachGoal: row.coachGoal }),
    // Ids of the one-time tips this account has dismissed (profiles.tips_seen),
    // for the native app. Empty until the column exists.
    tipsSeen: row.tipsSeen,
    // The checklist rows the user skipped (`setup-skip:<id>` in the same map),
    // so the native card drops them exactly as the web's does.
    skipped: skippedIds(new Set(row.tipsSeen)),
  };
}

// The picker's options, so a native client never hand-ports the catalog
// (D-008). `params` is deliberately omitted: it is a server request shape,
// not something a picker renders.
const coachModelCatalog = () => COACH_MODELS.map(({ id, label, badge, blurb, inputPerMTok, outputPerMTok, longPrompt }) => ({
  id, label, badge, blurb, inputPerMTok, outputPerMTok, ...(longPrompt ? { longPrompt } : {}),
}));

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'PATCH') {
    res.status(405).send('Method not allowed');
    return;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).send('Supabase admin client not configured');
    return;
  }

  // GET is exempt from the terms gate; PATCH is not. The app shell fetches
  // this endpoint on every load to learn the key status, and it is also
  // where it learns whether the acceptance modal is due — gating it would
  // mean a blocked user could never be told why they are blocked.
  const userId = await requireUser(req, res, { skipTermsGate: req.method === 'GET' });
  if (!userId) return;

  if (req.method === 'GET') {
    try {
      const [keys, accepted, fields, ageRequired] = await Promise.all([
        keyStatus(supabase, userId),
        latestAcceptance(supabase, userId),
        profileFields(supabase, userId, req),
        ageConfirmationRequired(supabase, userId),
      ]);
      const { onboardingRow, ...rest } = fields;
      res.status(200).json({
        ...keys,
        ...rest,
        coachModels: coachModelCatalog(),
        termsAccepted: accepted,
        termsCurrent: isCurrent(accepted),
        // R16 (google-passkey-signin): the terms gate asks an account Google
        // created for the 18+ attestation. Left out, not guessed, when the
        // account cannot be read; the POST decides either way.
        ...(ageRequired === null ? {} : { ageConfirmationRequired: ageRequired }),
        onboarding: onboardingState(onboardingRow, keys.hasAnthropicKey),
      });
    } catch (err) {
      console.error('[api/profile] status failed:', err instanceof Error ? err.message : err);
      res.status(500).send('Failed to load key status');
    }
    return;
  }

  // PATCH only — the key path below calls out to Anthropic, and without a
  // limit this endpoint doubles as a free key-validity oracle for arbitrary
  // sk-ant-* strings.
  if (!(await enforceRateLimit(supabase, res, userId, 'writes'))) return;

  const body = req.body as {
    display_name?: unknown;
    avatar_key?: unknown;
    coach_goal?: unknown;
    coach_context?: unknown;
    coach_model?: unknown;
    onboarding_dismissed?: unknown;
    anthropic_api_key?: unknown;
    max_hr?: unknown;
    threshold_hr?: unknown;
    tip_seen?: unknown;
    setup_unskip?: unknown;
    coach_contract?: unknown;
    reflection_opt_in?: unknown;
    weight_unit?: unknown;
    body_weight_lb?: unknown;
    timezone?: unknown;
  } | undefined;

  const fields: Record<string, string | number | boolean | null | Record<string, string>> = {};

  if (body?.display_name !== undefined) {
    if (typeof body.display_name !== 'string' || !body.display_name.trim() || body.display_name.length > 80) {
      res.status(400).send('Invalid display_name');
      return;
    }
    fields.display_name = body.display_name.trim();
  }

  if (body?.avatar_key !== undefined) {
    if (typeof body.avatar_key !== 'string' || !AVATAR_KEYS.includes(body.avatar_key)) {
      res.status(400).send('Invalid avatar_key');
      return;
    }
    fields.avatar_key = body.avatar_key;
  }

  // Coach fields accept '' — clearing them is a valid edit.
  if (body?.coach_goal !== undefined) {
    if (typeof body.coach_goal !== 'string' || body.coach_goal.length > 200) {
      res.status(400).send('Invalid coach_goal');
      return;
    }
    fields.coach_goal = body.coach_goal.trim();
  }

  if (body?.coach_context !== undefined) {
    if (typeof body.coach_context !== 'string' || body.coach_context.length > 1000) {
      res.status(400).send('Invalid coach_context');
      return;
    }
    fields.coach_context = body.coach_context.trim();
  }

  // Which model the coach runs on. null clears the pick, putting the user
  // back on DEFAULT_COACH_MODEL — the column has no CHECK constraint, so this
  // allowlist is the only thing keeping a junk id out of the row.
  if (body?.coach_model !== undefined) {
    if (body.coach_model !== null && !isCoachModelId(body.coach_model)) {
      res.status(400).send('Invalid coach_model');
      return;
    }
    fields.coach_model = body.coach_model;
  }

  // A one-way latch, and deliberately not a timestamp the client supplies:
  // `true` stamps now(), and there is no way to un-dismiss. Anything else is
  // a bug in the caller, not a request to clear the flag.
  if (body?.onboarding_dismissed !== undefined) {
    if (body.onboarding_dismissed !== true) {
      res.status(400).send('Invalid onboarding_dismissed');
      return;
    }
    fields.onboarding_dismissed_at = new Date().toISOString();
  }

  // HR-zone settings (phase 35): nullable ints — null clears a value the
  // user no longer stands behind. Bounds mirror the DB CHECK constraints so
  // a bad value 400s here instead of 500ing on the constraint.
  if (body?.max_hr !== undefined) {
    if (body.max_hr !== null && (typeof body.max_hr !== 'number' || !Number.isInteger(body.max_hr) || body.max_hr < 100 || body.max_hr > 250)) {
      res.status(400).send('max_hr must be an integer between 100 and 250, or null');
      return;
    }
    fields.max_hr = body.max_hr;
  }

  if (body?.threshold_hr !== undefined) {
    if (body.threshold_hr !== null && (typeof body.threshold_hr !== 'number' || !Number.isInteger(body.threshold_hr) || body.threshold_hr < 80 || body.threshold_hr > 230)) {
      res.status(400).send('threshold_hr must be an integer between 80 and 230, or null');
      return;
    }
    fields.threshold_hr = body.threshold_hr;
  }

  // One-time tip dismissed (docs/onboarding, D-O01): the id must be in the
  // catalog, or a skipped Getting started row (`setup-skip:<id>`), and the
  // time is the server's, like onboarding_dismissed. The column is a map, so
  // this reads it and writes back the merge — read here, before any other
  // write, so a missing column 409s with nothing changed. A skipped row taken
  // back (`setup_unskip: '<row id>'`) is the one key that ever leaves the
  // map; a dismissed tip stays dismissed.
  const unskip = body?.setup_unskip;
  if (unskip !== undefined && !isChecklistId(unskip)) {
    res.status(400).send('Invalid setup_unskip');
    return;
  }
  if (body?.tip_seen !== undefined || unskip !== undefined) {
    if (body?.tip_seen !== undefined && !isTipId(body.tip_seen) && !isSetupSkipId(body.tip_seen)) {
      res.status(400).send('Invalid tip_seen');
      return;
    }
    const { data, error } = await supabase
      .from('profiles')
      .select('tips_seen' as '*')
      .eq('id', userId)
      .maybeSingle();
    if (isTrailingColumnMissing(error)) {
      res.status(409).send('column-missing');
      return;
    }
    if (error) {
      console.error('[api/profile] tips_seen read failed:', error.message);
      res.status(500).send('Failed to update profile');
      return;
    }
    const next = { ...tipsSeenRecord((data as { tips_seen?: unknown } | null)?.tips_seen) };
    if (body?.tip_seen !== undefined) next[body.tip_seen as string] = new Date().toISOString();
    if (unskip !== undefined) delete next[setupSkipId(unskip)];
    fields.tips_seen = next;
  }

  // The coaching contract (lane D01): athlete-owned text, '' clears it. The
  // bound mirrors the column's CHECK so a long one 400s here instead of
  // 500ing on the constraint; the text is normalized the way every other
  // writer (a proposal accepted in chat or in the notebook) normalizes it.
  if (body?.coach_contract !== undefined) {
    const problem = contractProblem(body.coach_contract);
    if (problem) {
      res.status(400).send(`Invalid coach_contract: ${problem}`);
      return;
    }
    fields.coach_contract = normalizeContract(body.coach_contract);
  }

  // Whether the nightly reflection reads this athlete's day. A boolean and
  // nothing else — not "true"/"1" — because a mistaken truthy value would
  // start a model call on the athlete's key every night.
  if (body?.reflection_opt_in !== undefined) {
    if (typeof body.reflection_opt_in !== 'boolean') {
      res.status(400).send('reflection_opt_in must be a boolean');
      return;
    }
    fields.reflection_opt_in = body.reflection_opt_in;
  }

  // Weight entry (phase55). The unit is the display/parse default, never a
  // conversion of stored rows; body weight is pounds, null clears it. Bounds
  // mirror the column CHECKs so a bad value 400s here instead of 500ing on
  // the constraint.
  if (body?.weight_unit !== undefined) {
    if (body.weight_unit !== 'lb' && body.weight_unit !== 'kg') {
      res.status(400).send("weight_unit must be 'lb' or 'kg'");
      return;
    }
    fields.weight_unit = body.weight_unit;
  }

  if (body?.body_weight_lb !== undefined) {
    if (body.body_weight_lb !== null && (typeof body.body_weight_lb !== 'number' || !Number.isFinite(body.body_weight_lb) || body.body_weight_lb <= 0)) {
      res.status(400).send('body_weight_lb must be a positive number, or null');
      return;
    }
    fields.body_weight_lb = body.body_weight_lb;
    // The athlete's own entry, as of now: a Health weigh-in older than this
    // never overwrites it (services/dailyMetrics.ts applyHealthWeight).
    // Clearing the weight clears its provenance too — no body weight means
    // no stamp (phase59), and the next Health weigh-in then writes.
    fields.body_weight_updated_at = body.body_weight_lb === null ? null : new Date().toISOString();
    fields.body_weight_source = body.body_weight_lb === null ? null : 'user';
  }

  // The athlete's zone (phase58), written by the client from Intl. Validated
  // against this runtime's Intl so every server reader can compute in it;
  // null clears it back to UTC.
  if (body?.timezone !== undefined) {
    if (body.timezone !== null && !isValidTimezone(body.timezone)) {
      res.status(400).send('timezone must be an IANA time zone name, or null');
      return;
    }
    fields.timezone = body.timezone;
  }

  const hasKeyChange = body !== undefined && 'anthropic_api_key' in body;
  if (Object.keys(fields).length === 0 && !hasKeyChange) {
    res.status(400).send('No updatable fields');
    return;
  }

  if (hasKeyChange) {
    if (body!.anthropic_api_key === null) {
      const { error } = await supabase.from('user_api_keys').delete().eq('user_id', userId);
      if (error) {
        console.error('[api/profile] key delete failed:', error.message);
        res.status(500).send('Failed to remove API key');
        return;
      }
    } else {
      const raw = body!.anthropic_api_key;
      const key = typeof raw === 'string' ? raw.trim() : '';
      if (!key.startsWith('sk-ant-') || key.length < 20 || key.length > 300) {
        res.status(400).send('Invalid Anthropic API key format — keys start with sk-ant-');
        return;
      }

      // Anthropic's refusals are actionable by the user (wrong key, wrong
      // workspace scope), so they get the reason; only a genuine failure to
      // reach Anthropic is worth a "try again".
      const check = await validateAnthropicKey(key);
      if (check.verdict === 'rejected') {
        res.status(400).send(check.message);
        return;
      }
      if (check.verdict === 'unreachable') {
        res.status(502).send("Couldn't reach Anthropic to verify the key — try again in a moment");
        return;
      }

      if (!hasEncryptionSecret()) {
        // Deliberately not fatal: a missing env var must not brick key
        // saves, but every save without it stores plaintext.
        console.error('[api/profile] API_KEY_ENCRYPTION_SECRET is not set — storing API key UNENCRYPTED');
      }
      const stored = hasEncryptionSecret() ? encryptSecret(key) : key;
      const { error } = await supabase
        .from('user_api_keys')
        .upsert(
          { user_id: userId, anthropic_api_key: stored, updated_at: new Date().toISOString() },
          { onConflict: 'user_id' },
        );
      if (error) {
        console.error('[api/profile] key upsert failed:', error.message);
        res.status(500).send('Failed to save API key');
        return;
      }
    }
  }

  if (Object.keys(fields).length > 0) {
    const { error } = await supabase
      .from('profiles')
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq('id', userId);
    if (isTrailingColumnMissing(error)) {
      res.status(409).send('column-missing');
      return;
    }
    if (error) {
      console.error('[api/profile] update failed:', error.message);
      res.status(500).send('Failed to update profile');
      return;
    }
  }

  try {
    res.status(200).json({ ok: true, ...(await keyStatus(supabase, userId)) });
  } catch {
    // Write succeeded; only the status readback failed. Don't fail the PATCH.
    res.status(200).json({ ok: true });
  }
}
