// 楽天ウェブサービスで発行したアプリIDとアクセスキーを入れて config.js として保存する
// 「許可されたWebサイト」に登録したドメインからしか使えないキーなので、公開ページに置く前提
window.POINTSIM_CONFIG = {
  applicationId: "",
  accessKey: "",
  // variantId付きURLのSKU価格を取得する場合だけ、商品ページHTMLを返す自前のプロキシを設定する
  // 例: "https://example.workers.dev/?url={url}"
  itemPageProxy: "",
};
