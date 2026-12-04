import { useEffect, useRef, useState, type FormEvent } from 'react';
import { supabase } from './lib/supabase';
import { canListen, listen, speak } from './lib/speech';
import { SCENARIOS, type Level, type ScenarioId } from './lib/scenarios';
import { QuotaError, sendChat, type ChatResult, type Turn } from './lib/api';

type Msg = Turn & { correction?: string | null; explanation_ja?: string | null; reply_ja?: string; hint_en?: string };

// 送るのは直近の会話だけ：1通あたりのトークン（＝原価）に上限をかける
const HISTORY_TURNS = 10;
const UPGRADE_URL = import.meta.env.VITE_UPGRADE_URL as string | undefined;

export function ChatPage({ userId }: { userId: string }) {
  const [scenario, setScenario] = useState<ScenarioId>('free');
  const [level, setLevel] = useState<Level>('intermediate');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [usage, setUsage] = useState<ChatResult['usage'] | null>(null);
  const [quotaHit, setQuotaHit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [showJa, setShowJa] = useState(false);
  const [openJa, setOpenJa] = useState<Record<number, boolean>>({});
  const stopRef = useRef<() => void>(() => {});
  const bottomRef = useRef<HTMLDivElement>(null);

  // 最初の一言は固定文：APIを呼ばないので0円
  useEffect(() => {
    const opener = SCENARIOS.find((s) => s.id === scenario)!.opener;
    setMessages([{ role: 'assistant', content: opener }]);
    setError(null);
  }, [scenario]);

  useEffect(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), [messages]);

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const next: Msg[] = [...messages, { role: 'user', content: t }];
    setMessages(next);
    setInput('');
    setBusy(true);
    setError(null);
    try {
      const history = next.slice(-HISTORY_TURNS).map(({ role, content }) => ({ role, content }));
      const res = await sendChat({ scenario, level, history });
      setUsage(res.usage);
      setMessages((m) => {
        const copy = [...m];
        copy[copy.length - 1] = { ...copy[copy.length - 1], correction: res.correction, explanation_ja: res.explanation_ja };
        return [...copy, { role: 'assistant', content: res.reply, reply_ja: res.reply_ja, hint_en: res.hint_en }];
      });
      if (autoSpeak) speak(res.reply);
    } catch (e) {
      if (e instanceof QuotaError) {
        setUsage(e.usage);
        setQuotaHit(true);
      } else {
        setError('送信に失敗しました。もう一度お試しください。');
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (listening) {
      stopRef.current();
      return;
    }
    setListening(true);
    stopRef.current = listen(
      (text) => send(text),
      () => setListening(false),
    );
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  return (
    <div className="app">
      <header>
        <strong>AI英会話</strong>
        <select value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioId)}>
          {SCENARIOS.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        <select value={level} onChange={(e) => setLevel(e.target.value as Level)}>
          <option value="beginner">初級</option>
          <option value="intermediate">中級</option>
          <option value="advanced">上級</option>
        </select>
        <label className="muted small">
          <input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} /> 読み上げ
        </label>
        <label className="muted small">
          <input type="checkbox" checked={showJa} onChange={(e) => setShowJa(e.target.checked)} /> 和訳を常に表示
        </label>
        {usage && (
          <span className="muted small">
            本日 {usage.used}/{usage.limit}（{usage.plan === 'pro' ? 'Pro' : '無料'}）
          </span>
        )}
        <button className="link small" onClick={() => supabase.auth.signOut()}>ログアウト</button>
      </header>

      <main>
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`}>
            <div>{m.content}</div>
            {m.role === 'assistant' && (
              <div className="tools">
                <button className="link small" onClick={() => speak(m.content, 0.85)}>🔊 ゆっくり再生</button>
                {m.reply_ja && (
                  <button className="link small" onClick={() => setOpenJa((o) => ({ ...o, [i]: !o[i] }))}>
                    {openJa[i] || showJa ? '和訳を隠す' : '和訳を見る'}
                  </button>
                )}
              </div>
            )}
            {m.reply_ja && (openJa[i] || showJa) && <div className="muted small">{m.reply_ja}</div>}
            {m.hint_en && i === messages.length - 1 && !busy && (
              <button className="hint" onClick={() => setInput(m.hint_en!)}>💡 返し方の例：{m.hint_en}</button>
            )}
            {m.correction && (
              <div className="correction">
                <div>✏️ {m.correction}</div>
                {m.explanation_ja && <div className="muted small">{m.explanation_ja}</div>}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="bubble assistant muted">…</div>}
        {error && <div className="notice">{error}</div>}
        {quotaHit && (
          <div className="paywall">
            <strong>本日の無料回数を使い切りました</strong>
            <p className="muted small">Proプランなら1日200回まで話せます。明日また無料で続けることもできます。</p>
            {UPGRADE_URL && (
              <a className="primary" href={`${UPGRADE_URL}?client_reference_id=${userId}`} target="_blank" rel="noreferrer">Proにアップグレード</a>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </main>

      <form className="composer" onSubmit={onSubmit}>
        {canListen && (
          <button type="button" className={`mic ${listening ? 'on' : ''}`} onClick={toggleMic} disabled={busy || quotaHit}>
            {listening ? '■' : '🎤'}
          </button>
        )}
        <input
          value={input}
          maxLength={500}
          placeholder={canListen ? '🎤を押して英語で話す / 入力する' : '英語で入力'}
          onChange={(e) => setInput(e.target.value)}
          disabled={quotaHit}
        />
        <button className="primary" disabled={busy || !input.trim() || quotaHit}>送信</button>
      </form>
    </div>
  );
}
