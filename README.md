# FXチャート分析 (fx-chart-analyzer)

FXのテクニカル分析・シグナル検出・確率ベースの価格予測・EA(MQL5/MQL4)生成・ブラウザ内バックテストができる完全静的なWebアプリ。

## 機能

- **チャート分析**: ローソク足+SMA/EMA/ボリンジャーバンド/一目均衡表、サブチャートにRSI・MACD。6通貨ペア(USDJPY/EURUSD/GBPJPY/EURJPY/AUDJPY/GBPUSD)×3時間足(H1/H4/D1)。
- **自動分析**: ゴールデン/デッドクロス、RSI過熱、MACDクロス、BBブレイク、一目の雲、サポレジ距離を検出し、重み付き総合スコアで「強い売り〜強い買い」5段階判定。
- **価格予測**: 3モデルのアンサンブル(シグナル投票/対数リターン回帰ドリフト/自己相関レジーム)。1/5/20本先の上昇確率とATRベースの予測レンジ(68%/95%)を表示。ウォークフォワードによる過去の方向的中率もそのまま表示します。
- **EAビルダー**: エントリー条件(MAクロス/RSI/BB/MACD/ドンチャン/ストキャス/一目/ケルトナー/CCI)と決済ルール(SL/TP/トレーリング/反対シグナル)をフォームで組み、手元のヒストリカルデータでバックテスト(勝率/PF/最大DD/資産曲線)。戦略から**コンパイル可能なMQL5/MQL4のEAソース**を生成・ダウンロードできます。

## 開発

```bash
npm install
npm run dev        # 開発サーバー
npm test           # ユニットテスト (indicators/signals/predict/backtest/mql)
npm run build      # 本番ビルド (dist/)
```

## データ更新

```bash
TWELVEDATA_API_KEY=your_key npm run fetch:data  # Twelve Dataから6ペア×m15/m30/h1/h4/d1を取得し public/data/ に保存
npm run fetch:data                              # TWELVEDATA_API_KEY未設定時はDukascopy→Yahooフォールバック
npm run diagnose:dukascopy                      # Dukascopyのm15/h1/d1を、保存・Yahooフォールバックなしで診断
npm run diagnose:dukascopy -- --pair=AUDJPY --tf=d1,h1  # ペア・時間足を指定して診断
npm run diagnose:dukascopy -- --tf=m15,m30,h1,d1       # 分足を含めて診断
```

一次データソースは `TWELVEDATA_API_KEY` を設定すると **Twelve Data**（無料枠 800 req/日・8 req/分、日次更新は 24 req/日）を自動ペーシング付きで使用します。GitHub Actions ではリポジトリの Secrets に `TWELVEDATA_API_KEY` を登録してください。
`TWELVEDATA_API_KEY` 未設定時は従来の `dukascopy-node` 1.51.1 を使用します（Node.js 20 以上が必要、通常の HTTP 403 は回避せず取得失敗扱い）。
一次ソース取得失敗時は既存の Yahoo フォールバックを使いますが、本数・鮮度チェックは維持します。
M15/M30 も一次ソースの古い応答・時刻の後退を拒否し、コミット前に全5時間足を検査します。

GitHub Actions (`.github/workflows/update-data.yml`) は毎日 06:17 JST の起動予定で、差分があればコミット→デプロイします。GitHub側の混雑などによる遅延・欠落があり、定刻の完了は保証されません。

## デプロイ

Cloudflare Pages。`wrangler pages deploy dist --project-name=fx-chart-analyzer` または GitHub Actions 経由。

⚠️ wrangler はHEADのコミットメッセージをデプロイ名に使うため、日本語メッセージだと稀にAPIエラーになります。失敗時はASCIIの空コミットを積んで再デプロイしてください。

## 免責事項

本アプリは学習・研究目的のツールであり、投資助言ではありません。FXの価格を高精度で予測することは原理的に不可能です。表示される「予測」は過去データに基づく統計的な傾向の可視化にすぎず、将来の値動きを保証しません。生成されるEAの使用・取引判断は自己責任で行ってください。
