# AI英会話

> 事業の方針は [BUSINESS_PLAN.md](./BUSINESS_PLAN.md) を参照（英検の二次試験対策に絞る案）

AIを相手に英語で話す練習アプリです。間違いはその場で添削されます。
**月々の固定費はほぼ0円**で運営でき、お金がかかるのはAPI利用料（使われた分だけの従量課金）だけです。

## 機能（MVP）

- 🎤 音声入力と🔊読み上げ（ブラウザ内蔵の Web Speech API を使うので **無料**）
- シーン別ロールプレイ：自由会話 / カフェ / 空港・ホテル / 英語面接 / ビジネス会議
- レベル：初級 / 中級 / 上級
- 毎回の返答に **添削と日本語の解説** が付く（ここが有料版の価値になる）
- AIの返事の **和訳** と、初心者向けの **「返し方の例」** を表示（例をタップすると入力欄に入る）
- 無料プランは1日10回、Proプランは1日200回（上限はサーバー側で強制するので不正に回避できない）
- トークン使用量のログと、日別の原価ビュー（`eikaiwa_daily_cost`）で利益率を追える

## 構成とコスト

| 部分 | 使うもの | 固定費 |
|---|---|---|
| フロント | GitHub Pages（Vite + React） | 0円 |
| 認証・DB | Supabase（x-clone と同じプロジェクト） | 0円（無料枠：MAU 5万、DB 500MB） |
| APIサーバー | Supabase Edge Function `eikaiwa-chat` | 0円（無料枠：月50万回の呼び出し） |
| 音声認識・読み上げ | ブラウザの Web Speech API | 0円 |
| AI | Claude API | **従量課金のみ** |
| 決済 | Stripe Payment Links | 月額0円、決済ごとに手数料3.6% |

### 1通あたりのAI原価（目安）

前提：入力 約800トークン（指示文＋直近10往復）、出力 約200トークン、為替 1ドル＝150円。

| モデル（`CHAT_MODEL`） | 1通あたり | 普通のPro会員<br>（月600通） | ヘビーなPro会員<br>（月6,000通＝上限） | 無料会員<br>（月300通） |
|---|---|---|---|---|
| `claude-opus-5-5`（初期値） | 約1.1円 | 約660円 | 約6,500円 ❌赤字 | 約330円 |
| `claude-sonnet-5-5` | 約0.5円 | 約300円 | 約3,000円 ❌赤字 | 約150円 |
| `claude-haiku-5-5` | **約0.03円** | **約16円** | **約160円** | **約8円** |

**Pro 月980円で計算した場合**：Haiku なら原価率は約2〜16%で、Stripe手数料を引いても **粗利率は約80〜95%** です。
Opus のままだと、ヘビーユーザー1人で赤字になります。

> 実際のトークン数は `eikaiwa_daily_cost` ビューで確認できます。この表の数字は目安なので、リリース後は実測値で計算し直してください。

## 利益率を上げる施策（実装済みのもの）

1. **原価の高い処理をすべて無料の仕組みで置き換え**：音声認識と読み上げはブラウザ、ホスティングは GitHub Pages、DB は Supabase の無料枠
2. **会話の最初の一言は固定文**：会話を始めるだけではAPIを呼ばないので0円
3. **送る履歴は直近10往復、1通500文字まで**：会話が長くなっても1通あたりの原価が増えない
4. **返答は1〜3文、`effort: low`**：出力トークンは入力の5倍（Opus）の単価なので、短くするのが一番効く
5. **回数上限をサーバー側で、AIを呼ぶ前にチェック**：上限を超えたリクエストは原価0円で断る
6. **APIエラー時は回数を返却**：ユーザーの不満（＝解約）を防ぐ
7. **添削と課金導線をセットに**：無料枠を使い切った瞬間に Pro への案内を出す

## セットアップ

```bash
# 1. DB（Supabase の SQL Editor で実行）
#    supabase/eikaiwa.sql

# 2. Edge Function
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase secrets set CHAT_MODEL=claude-haiku-5-5     # 推奨。未設定なら claude-opus-5-5
supabase functions deploy eikaiwa-chat

# 3. フロント（ローカル）
cd eikaiwa
cp .env.example .env.local   # Supabase の URL と anon キーを入れる
npm install && npm run dev
```

本番は main に push すれば、既存の GitHub Actions が `https://<user>.github.io/<repo>/eikaiwa/` にデプロイします。
Pro の購入リンクを出すには、リポジトリの **Settings → Secrets and variables → Actions → Variables** で `VITE_UPGRADE_URL` に Stripe Payment Link の URL を設定します。

### Pro会員の有効化（最初は手動で十分）

Payment Link には `client_reference_id`（＝ユーザーID）が付いて送られるので、Stripe の決済画面でどのユーザーが払ったか分かります。

```sql
insert into eikaiwa_subscriptions (user_id, plan, current_period_end)
values ('<client_reference_id>', 'pro', now() + interval '1 month')
on conflict (user_id) do update set plan = 'pro', current_period_end = excluded.current_period_end;
```

有料会員が増えてきたら、Stripe Webhook を受け取る Edge Function で自動化します（次のステップ）。

## 次にやること（優先順）

1. `CHAT_MODEL` を決める（上の原価表を参照）
2. Stripe Payment Link（月980円）を作り、`VITE_UPGRADE_URL` に設定
3. 知り合い10人に使ってもらい、1日の平均通数と継続率を測る
4. Stripe Webhook で Pro の有効化と解約を自動化
5. 売れたら：年額プラン（例：9,800円）で前払い現金と継続率を上げる
