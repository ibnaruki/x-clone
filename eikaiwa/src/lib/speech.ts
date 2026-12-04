// Free, in-browser speech: Web Speech API (no server STT/TTS cost).
// Recognition works in Chrome / Edge / Safari. Firefox falls back to typing.

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};

const RecognitionCtor: (new () => Recognition) | undefined =
  (window as unknown as { SpeechRecognition?: new () => Recognition }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

export const canListen = !!RecognitionCtor;
export const canSpeak = 'speechSynthesis' in window;

export function listen(onText: (text: string) => void, onEnd: () => void): () => void {
  if (!RecognitionCtor) {
    onEnd();
    return () => {};
  }
  const rec = new RecognitionCtor();
  rec.lang = 'en-US';
  rec.interimResults = false;
  rec.continuous = false;
  rec.onresult = (e) => {
    const text = Array.from(e.results)
      .map((r) => r[0].transcript)
      .join(' ')
      .trim();
    if (text) onText(text);
  };
  rec.onerror = () => onEnd();
  rec.onend = onEnd;
  rec.start();
  return () => rec.stop();
}

export function speak(text: string, rate = 1) {
  if (!canSpeak) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US';
  u.rate = rate;
  const voice = speechSynthesis.getVoices().find((v) => v.lang.startsWith('en-US'));
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}
