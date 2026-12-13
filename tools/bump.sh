#!/bin/sh
# Erhöht die Versionsnummern in index.html (style.css und app.js) und schreibt version.json.
# Aufruf: sh tools/bump.sh "Neu: kurzer Hinweis, was sich geändert hat"
set -e
cd "$(dirname "$0")/.."
NOTES="${1:-Neue Version der App.}"
OLD=$(sed -n 's/.*app\.js?v=\([0-9]*\).*/\1/p' index.html | head -1)
NEW=$((OLD + 1))
SOLD=$(sed -n 's/.*style\.css?v=\([0-9]*\).*/\1/p' index.html | head -1)
sed -i "s/app\.js?v=$OLD/app.js?v=$NEW/; s/style\.css?v=$SOLD/style.css?v=$((SOLD + 1))/" index.html
printf '{\n  "build": %s,\n  "notes": "%s"\n}\n' "$NEW" "$(printf '%s' "$NOTES" | sed 's/\\/\\\\/g; s/"/\\"/g')" > version.json
echo "app.js v$NEW, style.css v$((SOLD + 1))"
