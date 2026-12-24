#!/bin/sh
# Erhöht die Versionsnummern in index.html (style.css und app.js, gegen den Zwischenspeicher).
# Ohne Text: nur Versionen erhöhen, keine Update-Info fürs Glöckchen (kleine Änderungen).
# Mit Text: zusätzlich version.json schreiben, dann erscheint der Hinweis im Glöckchen.
# Aufruf: sh tools/bump.sh                      (kleine Änderung, ohne Hinweis)
#         sh tools/bump.sh "Neu: kurzer Hinweis" (große Funktion, mit Hinweis)
set -e
cd "$(dirname "$0")/.."
OLD=$(sed -n 's/.*app\.js?v=\([0-9]*\).*/\1/p' index.html | head -1)
NEW=$((OLD + 1))
SOLD=$(sed -n 's/.*style\.css?v=\([0-9]*\).*/\1/p' index.html | head -1)
sed -i "s/app\.js?v=$OLD/app.js?v=$NEW/; s/style\.css?v=$SOLD/style.css?v=$((SOLD + 1))/" index.html
# version.json immer schreiben: Die App erkennt damit jede neue Version und lädt sich selbst neu.
# Mit Text erscheint zusätzlich "Update verfügbar" im Glöckchen.
NOTES=""
if [ -n "$1" ]; then NOTES="$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"; fi
printf '{\n  "build": %s,\n  "notes": "%s"\n}\n' "$NEW" "$NOTES" > version.json
if [ -n "$1" ]; then
  echo "app.js v$NEW, style.css v$((SOLD + 1)), Update-Info im Glöckchen: $1"
else
  echo "app.js v$NEW, style.css v$((SOLD + 1)), keine Update-Info im Glöckchen"
fi
