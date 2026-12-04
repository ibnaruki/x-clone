import { supabase } from './supabase';
import type { Level, ScenarioId } from './scenarios';

export type Turn = { role: 'user' | 'assistant'; content: string };

export type ChatResult = {
  reply: string;
  reply_ja: string;
  hint_en: string;
  correction: string | null;
  explanation_ja: string | null;
  usage: { used: number; limit: number; plan: string };
};

export class QuotaError extends Error {
  constructor(public usage: ChatResult['usage']) {
    super('quota');
  }
}

export async function sendChat(args: {
  scenario: ScenarioId;
  level: Level;
  history: Turn[];
}): Promise<ChatResult> {
  const { data, error } = await supabase.functions.invoke('eikaiwa-chat', { body: args });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    if (ctx && ctx.status === 429) {
      const body = await ctx.json().catch(() => null);
      throw new QuotaError(body?.usage ?? { used: 0, limit: 0, plan: 'free' });
    }
    throw error;
  }
  return data as ChatResult;
}
