// Keep ids in sync with supabase/functions/eikaiwa-chat/index.ts
export const SCENARIOS = [
  { id: 'free', label: '自由会話', opener: "Hi! How's your day going?" },
  { id: 'cafe', label: 'カフェで注文', opener: 'Hi there, welcome in! What can I get started for you today?' },
  { id: 'travel', label: '空港・ホテル', opener: 'Good evening! Checking in? May I have your name, please?' },
  { id: 'interview', label: '英語面接', opener: "Thanks for coming in today. Could you start by telling me a little about yourself?" },
  { id: 'business', label: 'ビジネス会議', opener: "Morning, everyone. Let's get started. Could you give us a quick update on your project?" },
] as const;

export type ScenarioId = (typeof SCENARIOS)[number]['id'];
export type Level = 'beginner' | 'intermediate' | 'advanced';
