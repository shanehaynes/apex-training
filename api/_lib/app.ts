import { Hono, type Context } from 'hono';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import events from './handlers/events.js';
import coachAnnotations from './handlers/coachAnnotations.js';
import workoutSessions from './handlers/workoutSessions.js';
import profile from './handlers/profile.js';
import exerciseDefinitions from './handlers/exerciseDefinitions.js';
import templateCopy from './handlers/templateCopy.js';
import eventInstances from './handlers/eventInstances.js';
import coachSummary from './handlers/coachSummary.js';
import mutationsLog from './handlers/mutationsLog.js';
import completions from './handlers/completions.js';
import workoutTemplates from './handlers/workoutTemplates.js';
import analyticsTiles from './handlers/analyticsTiles.js';
import weeklyReview from './handlers/weeklyReview.js';
import mcp from './handlers/mcp.js';
import mcpTokens from './handlers/mcpTokens.js';
import oauthMetadata from './handlers/oauthMetadata.js';
import oauthRegister from './handlers/oauthRegister.js';
import signup from './handlers/signup.js';
import oauthAuthorize from './handlers/oauthAuthorize.js';
import oauthApprove from './handlers/oauthApprove.js';
import oauthToken from './handlers/oauthToken.js';
import providerSync from './handlers/providerSync.js';
import providerCallback from './handlers/providerCallback.js';
import providerCron from './handlers/providerCron.js';
import reflectionCron from './handlers/reflectionCron.js';
import version from './handlers/version.js';
import termsAcceptance from './handlers/termsAcceptance.js';
import liveActivityTokens from './handlers/liveActivityTokens.js';
import dailyMetrics from './handlers/dailyMetrics.js';
import account from './handlers/account.js';
import schedule from './handlers/schedule.js';
import query from './handlers/query.js';
import coachTool from './handlers/coachTool.js';
import coachConversations from './handlers/coachConversations.js';
import coachMemory from './handlers/coachMemory.js';
import coachReflections from './handlers/coachReflections.js';
import workoutDraft from './handlers/workoutDraft.js';
import analyticsCompute from './handlers/analyticsCompute.js';
import blockCycle from './handlers/blockCycle.js';
import { notes, notesConventions, notesFlags, notesParse, notesResolve, notesReview, notesRoutines } from './handlers/notes.js';
import { handleTrainingBlocks } from './trainingBlocks.js';
import { handleMeals } from './meals.js';
import { handleMealFavorites } from './mealFavorites.js';
import { reportError } from './errorReport.js';

// All consolidated /api/* routes live here, served by the single catch-all
// function api/[...path].ts — the Vercel Hobby plan caps a deployment at 12
// serverless functions, so per-endpoint api/*.ts files don't scale. Only
// chat (streaming, heavy imports), review-cron (cron target), and
// calendar-feed (public token auth) remain standalone functions.
//
// Handlers keep their Vercel (req, res) signatures; Hono only routes. Each
// bridge writes the response through the raw Node objects and returns the
// RESPONSE_ALREADY_SENT sentinel so Hono doesn't produce a second response.

type NodeHandler = (req: VercelRequest, res: VercelResponse) => void | Promise<void>;
type Env = { Bindings: { incoming: VercelRequest; outgoing: VercelResponse } };

// Every consolidated route's errors funnel through here — the one place the
// API has that sees an unhandled throw. reportError logs a structured,
// grep-able line and, when APEX_ERROR_WEBHOOK_URL is set, forwards it
// (errorReport.ts explains why that rather than an SDK). The error is then
// rethrown unchanged: the seam observes, it does not change what a caller
// sees, so a handler that throws still produces exactly the 500 it did
// before. Standalone functions (api/chat.ts, calendar-feed.ts,
// review-cron.ts) do not pass through here — the same reason /api/version's
// fields are a body, not a header.
const bridge =
  (h: NodeHandler, patch?: (req: VercelRequest) => void) => async (c: Context<Env>) => {
    if (patch) patch(c.env.incoming);
    try {
      await h(c.env.incoming, c.env.outgoing);
    } catch (err) {
      await reportError(err, {
        route: new URL(c.req.url).pathname,
        method: c.env.incoming.method,
      });
      throw err;
    }
    return RESPONSE_ALREADY_SENT;
  };

export const app = new Hono<Env>().basePath('/api');
app.all('/events', bridge(events));
app.all('/coach-annotations', bridge(coachAnnotations)); // coach notes on days/events/blocks (phase49)
// handleTrainingBlocks dispatches on query.resource internally (its original
// contract as an events.ts delegate); the clean paths inject it. The cycle
// preview (W10) shares the path, so `?resource=cycle` is dispatched before
// the injection that would otherwise rewrite it to 'block'.
app.all('/blocks', bridge(async (req, res) => {
  if (req.query.resource === 'cycle') return blockCycle(req, res);
  req.query.resource = 'block';
  return handleTrainingBlocks(req, res);
}));
app.all('/objectives', bridge(handleTrainingBlocks, r => { r.query.resource = 'objective'; }));
app.all('/meals', bridge(handleMeals));
app.all('/meal-favorites', bridge(handleMealFavorites));
app.all('/workout-templates', bridge(workoutTemplates));
app.all('/analytics-tiles', bridge(analyticsTiles));
// The weekly review as a document (lane D03): generated on demand on the
// caller's own key, stored nowhere.
app.all('/weekly-review', bridge(weeklyReview));
app.all('/workout-sessions', bridge(workoutSessions));
app.all('/profile', bridge(profile));
app.all('/exercise-definitions', bridge(exerciseDefinitions));
app.all('/template-copy', bridge(templateCopy));
app.all('/event-instances', bridge(eventInstances));
app.all('/coach-summary', bridge(coachSummary));
app.all('/mutations-log', bridge(mutationsLog));
app.all('/completions', bridge(completions));
// Native-client read surface (docs/ios/backend-changes.md, W0): the expanded
// schedule for a date window, and a JWT door onto the read-only MCP tools.
app.all('/schedule', bridge(schedule));
app.all('/query', bridge(query));
// Confirmed coach tool calls execute here, with the executors the evals
// test, so no client carries them (docs/ios/backend-changes.md, W5b).
app.all('/coach-tool', bridge(coachTool));
// Coach thread persistence (D-013): the web thread used to die with the tab.
app.all('/coach-conversations', bridge(coachConversations));
app.all('/coach-memory', bridge(coachMemory));
// The nightly reflection's proposals (lane D01): list, accept or reject.
app.all('/coach-reflections', bridge(coachReflections));
// The builder's Apply for native clients: the draft JSON in, the template
// upsert + event write done with the web's own pure functions (docs/ios/
// backend-changes.md, W7).
app.all('/workout-draft', bridge(workoutDraft));
// Note logging (docs/specs/note-logging): the note, its parse, the athlete's
// answers on flagged lines, and their shorthand and routines.
app.all('/notes', bridge(notes));
app.all('/notes-parse', bridge(notesParse));
app.all('/notes-resolve', bridge(notesResolve));
app.all('/notes-review', bridge(notesReview));
app.all('/notes-flags', bridge(notesFlags));
app.all('/notes-conventions', bridge(notesConventions));
app.all('/notes-routines', bridge(notesRoutines));
// The analytics engine over the caller's rows, for clients that render
// TileData instead of raw logs (docs/ios/backend-changes.md, W8).
app.all('/analytics-compute', bridge(analyticsCompute));
// Remote MCP server (bearer PAT auth, not Supabase JWT) + its token CRUD.
app.all('/mcp', bridge(mcp));
app.all('/mcp-tokens', bridge(mcpTokens));
// OAuth 2.1 server for MCP connectors. Single-segment route names on
// purpose — dev/vercelApiPlugin.ts rejects nested /api/* paths. The
// /.well-known/* discovery paths rewrite to oauth-metadata (vercel.json in
// prod, the dev plugin locally); only oauth-approve carries a Supabase JWT.
app.all('/oauth-metadata', bridge(oauthMetadata));
app.all('/oauth-register', bridge(oauthRegister));
app.all('/oauth-authorize', bridge(oauthAuthorize));
app.all('/oauth-approve', bridge(oauthApprove));
app.all('/oauth-token', bridge(oauthToken));
// Fitness-provider sync (COROS): connection + activity grab, and the OAuth
// redirect target (browser navigation, state-token auth — no Supabase JWT).
app.all('/provider-sync', bridge(providerSync));
app.all('/provider-callback', bridge(providerCallback));
// Nightly auto-sync cron target (CRON_SECRET bearer, vercel.json schedule).
app.all('/provider-cron', bridge(providerCron));
// Nightly coach reflection cron target (CRON_SECRET bearer, vercel.json schedule).
app.all('/reflection-cron', bridge(reflectionCron));
// Deployed-build identity for scripts/deploy-verify.sh: the commit SHA
// Vercel stamped on this build. Unauthenticated — the repo is public.
app.all('/version', bridge(version));
// Clickwrap: recording an acceptance, and the account's own data rights.
// Both are exempt from the terms gate in requireUser — accepting is how a
// blocked user unblocks, and export/delete must not be held hostage to it.
app.all('/terms-acceptance', bridge(termsAcceptance));
// Open sign-up behind Turnstile; unauthenticated, GoTrue's /signup stays shut.
app.all('/signup', bridge(signup));
app.all('/live-activity-tokens', bridge(liveActivityTokens));
app.all('/daily-metrics', bridge(dailyMetrics));
app.all('/account', bridge(account));
// Distinctive message: if /api/chat (or another standalone route) ever lands
// here, filesystem precedence over the catch-all broke — see the plan's
// preview-deploy curl matrix.
app.notFound(c => c.text(`No API route: ${new URL(c.req.url).pathname}`, 404));

// OAuth discovery paths. The vercel.json rewrites route /.well-known/* into
// this function, but Vercel hands the function the ORIGINAL req.url — the
// rewrite destination only selects the function — so the router would 404 on
// the /api basePath. Normalize here (the dev plugin does the same for vite).
const WELL_KNOWN: Array<[prefix: string, kind: string]> = [
  ['/.well-known/oauth-protected-resource', 'resource'],
  ['/.well-known/oauth-authorization-server', 'server'],
];

function normalizeWellKnown(req: VercelRequest): void {
  for (const [prefix, kind] of WELL_KNOWN) {
    if (req.url?.startsWith(prefix)) {
      req.url = `/api/oauth-metadata?kind=${kind}`;
      // The metadata handler reads req.query.kind; stamp it rather than
      // trusting Vercel to have merged the rewrite destination's query.
      req.query = { ...req.query, kind };
      return;
    }
  }
}

// Node (req, res) entrypoint — the same callable shape Vercel invokes in
// prod, dev/vercelApiPlugin.ts invokes in dev, and tests invoke directly.
// (@hono/node-server v2 dropped its /vercel adapter; this is the same thing:
// route via app.fetch, but let handlers write to the real res. Only the
// router's own responses — the 404 — come back as a fetch Response.)
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  normalizeWellKnown(req);
  const url = `http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`;
  const response = await app.fetch(new Request(url, { method: req.method }), {
    incoming: req,
    outgoing: res,
  });
  if (response !== RESPONSE_ALREADY_SENT) {
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(await response.text());
  }
}
