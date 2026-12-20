# Hivee との連携

Hivee (hivee.jp、大会の受付・運営サイト) に SPSP の順位の一覧を渡し (2026-11-19〜)、Hivee で開かれた大会の結果を取り込む。
人をつなぐ鍵は、渡す一覧では start.gg の discriminator (`start.gg/user/<discriminator>`)、取り込む結果では start.gg のユーザー ID。

## SPSP → Hivee

`GET https://spsp.games/api/partner/hivee/players`、ヘッダ `Authorization: Bearer <トークン>`。

返す中身はスマッチに渡す一覧と同じ (形と各欄の意味は [smatch_partner.md](smatch_partner.md) の「SPSP → スマッチ」)。
SPSP で公開済みの情報だけ (総合評価の全国順位・オフラインの使用キャラ・プレイヤーページの URL の形)。1 日 1 回読めば足りる。

- 401 = トークンが違う、404 = 未設定、503 = 一覧を読めなかった (時間をおいて読み直す)。
- 読みに来た時刻は D1 `partner_sync` の `hivee_export` に残す。

| 名前 | 種類 | 中身 |
|---|---|---|
| `HIVEE_EXPORT_TOKENS` | secret | Hivee が SPSP の一覧を読むトークン (SPSP が発行)。カンマ区切りで複数置ける (入れ替えの間は新旧 2 本) |

## Hivee → SPSP

取り込みは smash_database の `scripts/common/hivee_events.py` が、日本の取得 (download-japan) と同じ周期で行う
(軽量の回 = 15 分ごとに 24 時間以内に終わった未取り込みの大会、通常の回 = 3 時間ごとに直近 14 日を読み直す)。
この Worker は関わらない。ファイルの形と細かい条件は smash_database の `docs/data_model.md`「Tournaments run on Hivee」。

- 取り込むのは、主催者が Hivee で「SPSP連携」をオンにしているプログラム (順位が付く形式) だけ。「SPSPには連携しない」のものと
  レート戦は読まない。後からオフにされた大会は、開催から 14 日以内なら取り消す (2 時間後もオフのとき。開催中に戻した大会は残す)。
- 定期の回は 2026-12-09 (日本時間) 以降に始まる大会だけ。それより前は手動実行で日付を指定したときだけ取り込む。
- 取り込んだ大会がランキングに入るのは、ビルド (spsp-build) の `HIVEE_RATED_SINCE` (日本時間) 以降に始まった大会だけ。
  未設定のうちは、大会一覧・選手ページを含めてどこにも出ない。
- start.gg の大会の B クラスなどを Hivee で開いた場合は、その start.gg の大会の下位クラスとして入る。Hivee に親の大会が
  設定されていなければ、開催日と大会名で start.gg の大会を探す。見つからないものは smash_database の
  `manual/hivee_parents.json` で手で親を決められる。
- 選手は、本人が Hivee で start.gg のアカウントを連携しているときに SPSP の選手につながる。下位クラスでは、連携していない
  参加者も本戦 (start.gg) の参加者から Discord → 名前 → X の順に一つだけ一致する人に結び付ける (本人が連携したアカウントは
  上書きしない。一度結び付けた組は次の回も保つ)。どちらでもつながらない選手は
  ID も名前も持たない (start.gg のアカウントを持たない参加者と同じ扱い)。
- 大会ページのリンク (`startgg_url`) には Hivee の大会ページの URL が入る (start.gg の大会の下位クラスとして入ったものも)。
- 終了が押されていなくても、順位が全部確定していれば取り込む。終わらないものは終了予定から 6 時間後に、その時点の順位と
  試合で取り込む (Challonge の下位クラスと同じ)。

| 名前 | 種類 | 中身 |
|---|---|---|
| `HIVEE_PARTNER_KEY` | smash_database の Environment `japan-data` の secret | Hivee の公開 API のパートナーキー (Hivee が発行) |
