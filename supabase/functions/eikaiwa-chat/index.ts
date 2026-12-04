// Supabase Edge Function: AI English conversation partner.
// Deploy:  supabase functions deploy eikaiwa-chat
// Secrets: supabase secrets set ANTHROPIC_API_KEY=... [CHAT_MODEL=...] [FREE_DAILY_LIMIT=10] [PRO_DAILY_LIMIT=200]
//
// Cost controls (all enforced server-side, so the browser cannot bypass them):
//   - Daily message quota per user (free / pro), checked BEFORE calling the model
//   - History trimmed to the last MAX_TURNS, each message capped at MAX_CHARS
//   - Short replies (max_tokens) and low effort: a conversation reply needs little reasoning
import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = Deno.env.get('CHAT_MODEL') ?? 'claude-opus-5-5';
const FREE_DAILY_LIMIT = Number(Deno.env.get('FREE_DAILY_LIMIT') ?? 10);
const PRO_DAILY_LIMIT = Number(Deno.env.get('PRO_DAILY_LIMIT') ?? 200);
const MAX_TURNS = 10;
const MAX_CHARS = 500;

// Server-side fallback on refusals is available for these models only.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SCENARIOS: Record<string, string> = {
  free: 'Casual small talk between friends. Ask about their day, hobbies, and plans.',
  cafe: 'You are a friendly barista at a coffee shop in New York. The learner is a customer ordering.',
  travel: 'You are a hotel front desk clerk / airport staff. The learner is a traveler checking in or asking for help.',
  interview: 'You are a hiring manager conducting a job interview in English. Ask typical interview questions one at a time.',
  business: 'You are a colleague in a business meeting at an international company. Discuss project updates and decisions.',
};

const LEVELS: Record<string, string> = {
  beginner: 'Use very simple words and short sentences (CEFR A1-A2). Speak slowly and clearly.',
  intermediate: 'Use natural everyday English (CEFR B1-B2).',
  advanced: 'Use natural, idiomatic native-level English (CEFR C1+), including common phrasal verbs.',
};

// Stable system prompt (scenario/level appended after) so the prefix stays identical across requests.
const BASE_SYSTEM = `You are an English conversation partner for Japanese learners.
Stay in the role-play scenario. Keep each reply to 1-3 short sentences and usually end with a question so the learner keeps talking.
Also check the learner's LAST message for grammar or unnatural phrasing:
- If it has a mistake or sounds unnatural, set "correction" to a natural corrected version and "explanation_ja" to a one-sentence explanation in Japanese.
- If it is fine, set both to null. Do not correct punctuation or capitalization only (it is often speech-to-text).
Never break character to lecture inside "reply".`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    correction: { type: ['string', 'null'] },
    explanation_ja: { type: ['string', 'null'] },
  },
  required: ['reply', 'correction', 'explanation_ja'],
  additionalProperties: false,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // 1) Authenticate the caller from their Supabase JWT.
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData, error: authError } = await admin.auth.getUser(token);
  if (authError || !userData.user) return json({ error: 'unauthorized' }, 401);
  const userId = userData.user.id;

  // 2) Validate input.
  let body: { scenario?: string; level?: string; history?: { role: string; content: string }[] };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  const scenario = SCENARIOS[body.scenario ?? ''] ? body.scenario! : 'free';
  const level = LEVELS[body.level ?? ''] ? body.level! : 'intermediate';
  const history: Anthropic.MessageParam[] = (Array.isArray(body.history) ? body.history : [])
    .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
    .slice(-MAX_TURNS)
    .map((t) => ({ role: t.role as 'user' | 'assistant', content: t.content.slice(0, MAX_CHARS) }));
  // The API requires the first message to be from the user; the opener is an assistant line, so add a stub turn.
  if (history.length && history[0].role !== 'user') history.unshift({ role: 'user', content: '(Start the conversation.)' });
  if (!history.length || history[history.length - 1].role !== 'user') return json({ error: 'last message must be user' }, 400);

  // 3) Enforce the daily quota before spending anything.
  const { data: sub } = await admin.from('eikaiwa_subscriptions').select('plan, current_period_end').eq('user_id', userId).maybeSingle();
  const isPro = sub?.plan === 'pro' && (!sub.current_period_end || new Date(sub.current_period_end) > new Date());
  const plan = isPro ? 'pro' : 'free';
  const limit = isPro ? PRO_DAILY_LIMIT : FREE_DAILY_LIMIT;
  const { data: used, error: quotaError } = await admin.rpc('eikaiwa_consume', { p_user: userId, p_limit: limit });
  if (quotaError) return json({ error: 'quota check failed' }, 500);
  if (used === -1) return json({ error: 'daily limit reached', usage: { used: limit, limit, plan } }, 429);
  const usage = { used: used as number, limit, plan };

  // 4) Call Claude.
  const useFallback = FALLBACK_MODELS.has(MODEL);
  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 2000, // replies are short; headroom covers low-effort thinking
      ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: OUTPUT_SCHEMA },
      },
      system: [
        { type: 'text', text: BASE_SYSTEM },
        { type: 'text', text: `Scenario: ${SCENARIOS[scenario]}\nLevel: ${LEVELS[level]}` },
      ],
      messages: history,
    });

    if (response.stop_reason === 'refusal') {
      return json({ reply: "Sorry, let's talk about something else. What else is on your mind?", correction: null, explanation_ja: null, usage });
    }
    const text = response.content.find((b) => b.type === 'text');
    if (!text || text.type !== 'text') throw new Error('no text block');
    const parsed = JSON.parse(text.text) as { reply: string; correction: string | null; explanation_ja: string | null };

    // Fire-and-forget cost log for margin tracking (never blocks the reply).
    admin.from('eikaiwa_usage_log').insert({
      user_id: userId,
      model: response.model,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_tokens: response.usage.cache_read_input_tokens ?? 0,
    }).then(() => {});

    return json({ ...parsed, usage });
  } catch (e) {
    // Refund the quota slot when the model call fails, so users are not charged for errors.
    await admin.rpc('eikaiwa_refund', { p_user: userId });
    if (e instanceof Anthropic.RateLimitError) return json({ error: 'busy, retry shortly' }, 503);
    if (e instanceof Anthropic.APIError) return json({ error: `upstream ${e.status}` }, 502);
    return json({ error: 'internal error' }, 500);
  }
});
