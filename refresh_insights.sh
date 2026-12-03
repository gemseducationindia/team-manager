#!/usr/bin/env bash
# Refresh the User Insights tab: build insights.json from the live CRM and the call audit, encrypt it for the admin and
# Central Team Manager logins, and publish it to the team-insights branch (one commit, replaced each run), which the page reads.
# Needs FRAPPE_API_KEY + FRAPPE_API_SECRET (or CRM_TOKEN), push access to this repo, and a clone of
# gemseducationindia/gems-call-audit-data (path in AUDIT_DIR, default ../gems-call-audit-data; pulled here).
set -euo pipefail
cd "$(dirname "$0")"
git pull -q --ff-only origin main || true
AUDIT_DIR="${AUDIT_DIR:-../gems-call-audit-data}"
if [ ! -f "$AUDIT_DIR/calls.json" ]; then echo "No call audit clone at $AUDIT_DIR: not publishing (the tab would lose its call audit)"; exit 1; fi
git -C "$AUDIT_DIR" pull -q --ff-only origin main || echo "Couldn't update the call audit clone; using it as it is"
python3 -c "import cryptography" 2>/dev/null || pip install -q cryptography
out=$(mktemp -d)
python3 insights.py "$out/insights.json" --audit "$AUDIT_DIR"
curl -fsS "https://raw.githubusercontent.com/gemseducationindia/gems-team-productivity/main/logins.json?t=$(date +%s)" -o "$out/logins.json"
python3 publish_insights.py "$out/insights.json" "$out/logins.json" "$out/site"
cd "$out/site"
git init -q -b team-insights
git add -A
git -c user.name="GEMS Central Team Manager" -c user.email="gemseducationindia@users.noreply.github.com" commit -q -m "Insights $(TZ=Asia/Kolkata date '+%-d %b %Y %H:%M IST')"
for i in 1 2 3 4; do git push -q -f "$(git -C "$OLDPWD" remote get-url origin)" team-insights && break || sleep $((2 ** i)); done
echo "Published insights $(TZ=Asia/Kolkata date '+%-d %b %Y %H:%M IST')"
