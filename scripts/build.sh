#!/usr/bin/env bash
# Packages the plugin folder into dist/dev.nerdytech.uptimekuma.sdPlugin.zip
set -euo pipefail
cd "$(dirname "$0")/.."
PLUGIN=dev.nerdytech.uptimekuma.sdPlugin
rm -rf dist && mkdir -p dist
zip -rq "dist/$PLUGIN.zip" "$PLUGIN" -x '*.DS_Store'
echo "Built dist/$PLUGIN.zip"
