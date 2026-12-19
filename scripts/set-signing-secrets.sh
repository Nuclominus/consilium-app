#!/bin/sh
# Uploads the Developer ID certificate and notarization password as GitHub secrets for
# release.yml. Values are read from the terminal and piped straight to `gh secret set`.
# Usage: scripts/set-signing-secrets.sh path/to/DeveloperID.p12
set -eu

p12=${1:?"Usage: $0 path/to/DeveloperID.p12"}
cert=$(base64 -i "$p12")
test -n "$cert"
printf "%s" "$cert" | gh secret set CSC_LINK
echo "Password of the .p12 file:"
gh secret set CSC_KEY_PASSWORD
echo "App-specific password (appleid.apple.com):"
gh secret set APPLE_APP_SPECIFIC_PASSWORD
gh secret list
