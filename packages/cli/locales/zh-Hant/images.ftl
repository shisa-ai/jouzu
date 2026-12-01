jouzu-cli-images-description = 在之後的請求中省略被提供者拒絕的圖片
jouzu-cli-images-rejected = { $count ->
   *[other] 提供者拒絕了此對話中的一張圖片，之後的每個請求都會以同樣方式失敗。執行 { $command } 可在之後的請求中省略 { $count } 張圖片。工作階段仍保留這些圖片。
}
jouzu-cli-images-omitted = { $count ->
   *[other] 之後的請求將省略 { $count } 張圖片。傳送訊息即可繼續。
}
jouzu-cli-images-restored = 之後的請求將重新傳送已省略的圖片。
jouzu-cli-images-nothingRejected = 沒有請求因圖片被拒絕。
jouzu-cli-images-nothingOmitted = 目前沒有省略的圖片。
jouzu-cli-images-usage = 提供者拒絕圖片後使用 { $omit }，或使用 { $restore } 重新傳送已省略的圖片。
