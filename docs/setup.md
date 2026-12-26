# 起動・デプロイガイド

## 必要なツール

ローカル開発に必要なのは Git と Docker Compose v2（BuildKit 有効）です。Rust、Node.js、wasm-bindgen、Cloudflare CLI は Docker で準備します。初回はコンテナのビルドにネットワークと数 GB の作業領域が必要です。

## Workersの起動・デプロイ

リポジトリ直下で実行します。

```sh
docker compose up --build
```

- ログイン不要の [サンプル](http://localhost:5173/sample) はすべて架空のデータです。
- [通常ログイン](http://localhost:5173/login) は実サービスに認証情報を送ります。テストでは使わないでください。
- ソースを変更したら同じコマンドで再ビルドします。終了は `docker compose down` です。

コンテナでは `cf dev` を起動します。公開ポートはホストのループバックだけに限定し、Vite プラグインで状態の永続化を無効化します。コンテナ停止後にブラウザに残った Cookie は再利用できません。ローカルの時給設定はログアウト後も利用できますが、開発サーバーを停止すると消えます。

## テスト

CI と同じ検証を直接実行する場合は Node.js 24、Rust 1.100.1、wasm32-unknown-unknown ターゲット、rustfmt、Clippy、wasm-bindgen-cli 0.2.114 を使用します。バージョンや準備方法は [CI](../.github/workflows/ci-deploy.yml) と [Dockerfile](../Dockerfile) を参照してください。

```sh
npm ci
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
npm test
npm run build
npm run test:worker
npm run deploy -- --dry-run
```

`npm run build` は Rust を Wasm へコンパイルし、React を型検査・ビルドしてから `cf build` を実行します。出力先は `.cloudflare/output/v1` です。統合テストはこの成果物を Miniflare で実行し、全ての外部通信を架空の応答に置換します。`--dry-run` はビルド済みの配布内容を検査します。Cloudflare アカウントでの認証はローカル検証には不要です。

## GitHub Actionsから自動デプロイする

dev・main 向け PR と両ブランチへの push、手動実行で検証します。main への push または main での手動実行時だけ、テスト成功後に本番用ジョブが動きます。main へのマージも本番反映を伴います。リポジトリの Actions Secrets に `CLOUDFLARE_ACCOUNT_ID` と対象 Worker のデプロイ権限を持つ `CLOUDFLARE_API_TOKEN` を登録します。

テストジョブでは wasm-bindgen CLI と Cargo のキャッシュを分けています。どちらも OS・CPU・Rust の版で区別し、CLI はその版、Cargo はターゲットと Cargo.toml・Cargo.lock の内容もキーに含めます。CLI は復元後も版を確認します。キャッシュの有無にかかわらず、全検証を実行します。

本番反映時のみ、統合テストと dry-run を通過した `.cloudflare/output/v1/` を Artifact として1日間保存します。本番ジョブは同じ実行のテストジョブが返した ID で配布物を復元し、ダイジェストが一致しない場合は停止します。保存期限後に再デプロイが必要な場合は、対象の main コミットを確認し、承認を得てテストから再実行します。

本番ジョブは復元した配布物を再ビルドせず、`npm run deploy`（`cf deploy --prebuilt`）で公開します。Worker 名、互換日、SQLite の SessionObject、LoginLimitObject、ManualShiftObject、WageObject は `cloudflare.config.ts` にあります。既存の保存領域を維持するためクラス名を変更しないでください。初回リリース前に既存の namespace が引き継がれることを確認してください。時給設定用の WageObject は新規の SQLite Durable Object です。別途 D1 の作成や旧ブラウザ設定の移行は不要です。公開後の問題は前のリリースを revert して同じ経路で再デプロイします。保存済みデータはコードと一緒には戻りません。

## トラブル対応

- ポート競合時は 5173 を使用しているプロセスを確認し、必要なら Compose のホスト側ポートを変更します。
- TLS エラー時はネットワークの信頼済み CA を確認します。ビルド用に独自の CA が必要な場合は `docker build --secret id=ca_bundle,src=/path/to/ca-bundle.crt -t rakushifu-viewer-viewer .` で公開 CA バンドルを一時マウントできます。TLS 検証を無効にしないでください。
- Wasm の生成に失敗したら Cargo.lock と wasm-bindgen-cli のバージョンを確認します。生成済みファイルは直接編集しません。
- 認証が失効したら再ログインします。API の 503 はストレージなどの障害を示します。認証情報や実データをログ・Issue に貼らないでください。

## リリース時のマージ方法

通常の作業PRはdevへsquash mergeし、リリースはdevからmainへmerge commitで取り込みます。GitHubのmain-protectionはmerge commitだけを許可し、hotfixも同じ方法で取り込みます。dev-protectionはsquash mergeだけを許可します。

リリースをsquashすると、同じ内容が両ブランチにあっても履歴がつながらず、次回のリリースで競合する場合があります。リリース前には両ブランチの履歴、差分、対象コミットのCIを確認してください。mainへのマージはテスト成功後の自動デプロイを伴うため、明示的なリリース承認を受けてから実行します。

過去のsquashによる履歴の分断を復旧する場合は、最新devから専用ブランチを作り、mainをmergeして両側の変更を確認・競合解消します。そのブランチからmain向けPRを作り、merge commitで取り込むと、devの履歴を保ったまま再接続できます。通常のリリースはdevからmainへのPRに戻します。競合が起きない保証ではなく、同じ変更の重複取り込みによる競合を防ぐ手順です。
