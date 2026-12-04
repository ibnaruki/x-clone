// Supabase Edge Function：AI英会話の会話相手
// デプロイ： supabase functions deploy eikaiwa-chat
// 設定　　： supabase secrets set ANTHROPIC_API_KEY=... [CHAT_MODEL=...] [FREE_DAILY_LIMIT=10] [PRO_DAILY_LIMIT=200]
//
// 原価を抑える仕組み（すべてサーバー側で強制するので、ブラウザからは回避できない）：
//   - 1日の回数上限（無料 / Pro）を、AIを呼ぶ「前」にチェック
//   - 送る履歴は直近 MAX_TURNS 件まで、1通 MAX_CHARS 文字まで
//   - 返答は短く、effort は low（会話の返事に深い推論はいらない）
import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = Deno.env.get('CHAT_MODEL') ?? 'claude-opus-5-5';
const FREE_DAILY_LIMIT = Number(Deno.env.get('FREE_DAILY_LIMIT') ?? 10);
const PRO_DAILY_LIMIT = Number(Deno.env.get('PRO_DAILY_LIMIT') ?? 200);
const MAX_TURNS = 10;
const MAX_CHARS = 500;

// AIが回答を断ったときの自動切り替え（サーバー側）は、このモデルでのみ使える
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);

const anthropic = new Anthropic(); // ANTHROPIC_API_KEY を読み込む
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

// 指示文の共通部分は毎回同じ文字列にする（場面・レベルは後ろに付け足す）
const BASE_SYSTEM = `You are an English conversation partner for Japanese learners.
Stay in the role-play scenario. Keep each reply to 1-3 short sentences and usually end with a question so the learner keeps talking.
Also check the learner's LAST message for grammar or unnatural phrasing:
- If it has a mistake or sounds unnatural, set "correction" to a natural corrected version and "explanation_ja" to a one-sentence explanation in Japanese.
- If it is fine, set both to null. Do not correct punctuation or capitalization only (it is often speech-to-text).
Set "reply_ja" to a natural Japanese translation of your reply.
Set "hint_en" to one short example answer the learner could say next, at their level.
Never break character to lecture inside "reply".`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    correction: { type: ['string', 'null'] },
    explanation_ja: { type: ['string', 'null'] },
    reply_ja: { type: 'string' },
    hint_en: { type: 'string' },
  },
  required: ['reply', 'correction', 'explanation_ja', 'reply_ja', 'hint_en'],
  additionalProperties: false,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // 1) ログイン中のユーザーか確認（Supabase のトークンで認証）
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData, error: authError } = await admin.auth.getUser(token);
  if (authError || !userData.user) return json({ error: 'unauthorized' }, 401);
  const userId = userData.user.id;

  // 2) 入力のチェック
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
  // 最初のメッセージはユーザー側である必要がある。最初の一言はAI側なので、手前に短いユーザー発言を足す
  if (history.length && history[0].role !== 'user') history.unshift({ role: 'user', content: '(Start the conversation.)' });
  if (!history.length || history[history.length - 1].role !== 'user') return json({ error: 'last message must be user' }, 400);

  // 3) お金がかかる前に、1日の回数上限をチェック
  const { data: sub } = await admin.from('eikaiwa_subscriptions').select('plan, current_period_end').eq('user_id', userId).maybeSingle();
  const isPro = sub?.plan === 'pro' && (!sub.current_period_end || new Date(sub.current_period_end) > new Date());
  const plan = isPro ? 'pro' : 'free';
  const limit = isPro ? PRO_DAILY_LIMIT : FREE_DAILY_LIMIT;
  const { data: used, error: quotaError } = await admin.rpc('eikaiwa_consume', { p_user: userId, p_limit: limit });
  if (quotaError) return json({ error: 'quota check failed' }, 500);
  if (used === -1) return json({ error: 'daily limit reached', usage: { used: limit, limit, plan } }, 429);
  const usage = { used: used as number, limit, plan };

  // 4) Claude を呼ぶ
  const useFallback = FALLBACK_MODELS.has(MODEL);
  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 2000, // 返答は短い。余裕分は low effort の思考用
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
      return json({ reply: "Sorry, let's talk about something else. What else is on your mind?", reply_ja: 'ごめんなさい、別の話をしましょう。ほかに何か話したいことはありますか？', hint_en: "Sure! Let's talk about my weekend.", correction: null, explanation_ja: null, usage });
    }
    const text = response.content.find((b) => b.type === 'text');
    if (!text || text.type !== 'text') throw new Error('no text block');
    const parsed = JSON.parse(text.text) as { reply: string; reply_ja: string; hint_en: string; correction: string | null; explanation_ja: string | null };

    // 利益率を追うための原価ログ（返答は待たせない）
    admin.from('eikaiwa_usage_log').insert({
      user_id: userId,
      model: response.model,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_tokens: response.usage.cache_read_input_tokens ?? 0,
    }).then(() => {});

    return json({ ...parsed, usage });
  } catch (e) {
    // AIの呼び出しに失敗したら回数を戻す（エラーで回数を減らさない）
    await admin.rpc('eikaiwa_refund', { p_user: userId });
    if (e instanceof Anthropic.RateLimitError) return json({ error: 'busy, retry shortly' }, 503);
    if (e instanceof Anthropic.APIError) return json({ error: `upstream ${e.status}` }, 502);
    return json({ error: 'internal error' }, 500);
  }
});
