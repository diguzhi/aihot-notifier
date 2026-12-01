#!/bin/bash
# 打包扩展为 zip，排除无关文件
cd "$(dirname "$0")"
rm -f aihot-notifier.zip
zip -r aihot-notifier.zip \
  manifest.json \
  background.js \
  feed-state.js \
  watch-rules.js \
  sync-config.js \
  popup.html \
  popup-log.js \
  popup-boot.js \
  popup-reliability.js \
  popup.js \
  icons/ \
  -x "*.DS_Store"
echo "✓ 打包完成: aihot-notifier.zip"
ls -lh aihot-notifier.zip
