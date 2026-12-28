<h1 align="center">rakushifu-viewer</h1>

<p align="center">
  らくしふのシフト・メンバー情報を閲覧し、予定シフトから給与を概算する非公式Webアプリ。
</p>

<p align="center">
  <a href="https://github.com/tksugi/rakushifu-viewer/actions/workflows/ci-deploy.yml?query=branch%3Adev"><img src="https://img.shields.io/github/actions/workflow/status/tksugi/rakushifu-viewer/ci-deploy.yml?branch=dev&amp;style=flat-square&amp;label=CI%20%28dev%29" alt="devブランチのCI状態"></a>
  <a href="docs/setup.md#必要なツール">Rust / WebAssembly · Docker Compose · Cloudflare Workers</a>
  <a href="docs/usage.md"><img src="https://img.shields.io/badge/Browser-PC%20%2F%20Mobile-6366F1?style=flat-square" alt="PC・スマートフォンのブラウザに対応"></a>
</p>

<p align="center">
  <a href="#クイックスタート"><strong>起動手順</strong></a> &nbsp; · &nbsp;
  <a href="#画面例"><strong>画面例</strong></a> &nbsp; · &nbsp;
  <a href="docs/usage.md"><strong>使い方</strong></a> &nbsp; · &nbsp;
  <a href="docs/setup.md#workersの起動デプロイ"><strong>Workersの準備</strong></a>
</p>

---

すかいらーくグループ向けの従業員アカウントが対象で、接続先の企業コードは `skylark` 固定です。らくしふの公式提供・公認ツールではありません。シフトの登録・変更や、らくしふへの給与設定の書き込みは行いません。

## クイックスタート

Docker Compose で起動します。初回は Rust と React のビルドに時間がかかります。

```sh
docker compose up --build
```

[架空データのサンプル](http://localhost:5173/sample)はログイン不要です。[通常のログイン](http://localhost:5173/login)はローカルでも実際のらくしふに接続します。停止は `docker compose down` です。

## 主な機能

| 機能 | 内容 |
| --- | --- |
| 月間カレンダー | 自分の出退勤時刻と、自分が勤務しない日の出勤人数を表示。前月・翌月へ切り替え |
| 希望シフト | カレンダーの「希望」で本人の提出内容を閲覧。希望内容がない日は日付のみ表示 |
| 日別一覧 | メンバー、勤務時刻、休憩を表示。自分と勤務時間が重なる人、退勤時刻が同じ人を識別 |
| メンバー検索 | 表示月のデータから、名前・従業員コードで部分一致検索 |
| メンバー詳細 | 名前、従業員コード、誕生日・年齢と月間シフト、休憩控除後の勤務時間を表示 |
| 給与概算 | 本人の確定シフトと希望シフトを別々に、アカウントで設定した基本給・月別の時給変更・休日手当・深夜割増率で集計 |

検索対象は、自店舗に所属する人と、表示月に自店舗で勤務する人です。自分自身は検索結果に含めません。取得データにない情報は表示できません。

給与は予定ベースの概算です。実際の勤怠、残業割増、交通費、税金などは反映しません。操作方法と計算条件は[利用ガイド](docs/usage.md)に記載しています。

## 画面例

以下はすべて架空の従業員・架空のシフトを使った画面です。実際の従業員情報や勤務予定は含みません。

<p align="center">
  <img src="docs/images/calendar-desktop.png" alt="架空データを使ったPCの月間カレンダー" width="900">
  <br>
  <sub>PC：月間カレンダーと自分の勤務予定</sub>
</p>

### スマートフォンでの表示

カレンダーの日付から日別の勤務メンバーを開き、スタッフ名を選ぶとその人の月間シフトを確認できます。

<table align="center">
  <tr>
    <th align="center">日別の勤務メンバー</th>
    <th align="center">スタッフの月間シフト</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/day-mobile.png" alt="架空のシフトをクリックして開いた日別の勤務メンバー一覧" width="280"></td>
    <td align="center"><img src="docs/images/staff-mobile.png" alt="架空のスタッフの月間シフトと勤務時間を表示した詳細画面" width="280"></td>
  </tr>
  <tr>
    <th align="center">スタッフ一覧（名前未入力）</th>
    <th align="center">給与概算</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/search-mobile.png" alt="名前を入力していない架空のスタッフ一覧" width="280"></td>
    <td align="center"><img src="docs/images/pay-mobile.png" alt="架空のシフトから計算した給与概算" width="280"></td>
  </tr>
</table>

---

## Cloudflare Workersで実行する

Docker では `cf dev`、本番では Cloudflare Workers を使います。設定は `cloudflare.config.ts` にあります。[ビルド・デプロイ手順](docs/setup.md)を参照してください。

## 認証とデータの扱い

通常のログインでは、アプリのサーバーが従業員IDとパスワードを受け取り、らくしふの認証APIへ送信します。パスワードを保存する処理はありません。本人・所属店舗・所属業態は、認証後の利用者情報から特定します。画面の表示には従来と同じ外部CDNのBootstrapとGoogle Fontsも読み込みます。

ブラウザには、らくしふの認証Cookieとは別に、1時間有効のJWTアクセストークンと30日有効のJWTリフレッシュトークンをHttpOnly Cookieで渡します。アクセストークンは必要に応じて自動再発行し、ログインから30日の期限は延長しません。ログアウトするとアプリのセッションを削除します。時給設定は本番ではアカウントごとの SQLite に保存され、ログアウト後や別端末でも利用できます。旧ブラウザ設定の引き継ぎはありません。サンプルの設定は再読み込みで消えます。

<details>
<summary>セッションの保存場所とCookie属性</summary>

ローカルの状態はコンテナ停止時に破棄します。本番では認証Cookie・CSRFトークン・利用者の識別情報・署名用の秘密・有効期限をセッションごとの Durable Object に保存します。月別シフトはメモリだけに保持します。

アプリ用Cookieには `HttpOnly`・`SameSite=Lax` を付け、Workers版では `Secure` も付けます。保存期間や削除の詳細は[認証とデータの保持](docs/architecture.md#認証とデータの保持)を参照してください。

</details>

## 技術構成

Rust の WebAssembly モジュールで JWT、日時・給与計算、閲覧範囲の判定、シフト API の応答生成を処理します。Workers の HTTP、外部通信、Durable Objects との接続には JavaScript を使います。画面は React・TypeScript・TanStack Query で構成しています。

## テスト

[検証手順](docs/setup.md#テスト)では Rust の単体テスト、ブラウザキャッシュと React のテスト、外部通信を置換した Workers の統合テストを実行します。

## ドキュメント

| 文書 | 内容 |
| --- | --- |
| [起動・デプロイガイド](docs/setup.md) | 必要なツール、起動、デプロイ、設定、トラブル対応 |
| [利用ガイド](docs/usage.md) | カレンダー、検索、給与計算、サンプル表示 |
| [技術仕様](docs/architecture.md) | 構成、通信、キャッシュ、認証情報の保持、API |
| [開発ルール](AGENTS.md) | ブランチ、検証、個人情報・セキュリティの扱い |

## 不具合報告・開発参加

不具合や機能要望は[GitHub Issues](https://github.com/tksugi/rakushifu-viewer/issues)、変更の提案は[Pull Requests](https://github.com/tksugi/rakushifu-viewer/pulls)へお願いします。不具合報告には実行環境、再現手順、期待する動作と実際の動作を記載してください。

パスワード、Cookie、従業員ID、実在するスタッフの情報を公開の本文や画像に含めないでください。通常の変更は `dev` 向けPRとし、[開発ルール](AGENTS.md)に沿って検証結果を記載してください。

## ライセンス

配布ライセンスは未決定です。現時点でライセンスファイルは設置していません。

### 手動シフト

ログイン後に本人のシフトを登録・編集できます。[操作方法](docs/usage.md#手動シフト)をご覧ください。手動分のみアプリのデータベースに残り、ログアウトや再取得では消えません。不要になった場合は日別画面で削除してください。
