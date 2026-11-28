#!/usr/bin/env bash
# Packs the repository root into dist/<publisher>.<name>-<version>.vsix without vsce or npm.
# Usage: ./build.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
# Allowlist of root entries packed into the extension; everything else (.herodot data, dumps,
# scratch logs, dotenv files) never reaches the package. Globs are expanded in the repo root.
INCLUDED=(package.json README.md LICENSE extension.js 'herodot-*.js' bin lib lnav media)

# values from package.json go into XML
manifest_field() {
    node -e 'const value = require(process.argv[1])[process.argv[2]]; const field = process.argv[3] ? value[process.argv[3]] : value; process.stdout.write(String(field).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"))' "$ROOT/package.json" "$1" "${2:-}"
}

NAME="$(manifest_field name)"
VERSION="$(manifest_field version)"
PUBLISHER="$(manifest_field publisher)"
DISPLAY_NAME="$(manifest_field displayName)"
DESCRIPTION="$(manifest_field description)"
ENGINE="$(manifest_field engines vscode)"

STAGING="$(mktemp -d "${TMPDIR:-/tmp}/herodot-build.XXXXXX")"
trap 'rm -rf "$STAGING"' EXIT
mkdir "$STAGING/extension"
for pattern in "${INCLUDED[@]}"; do
    for entry in "$ROOT"/$pattern; do
        [ -e "$entry" ] || [ -L "$entry" ] || continue
        cp -R "$entry" "$STAGING/extension/"
    done
done
find "$STAGING/extension" -name .DS_Store -delete
find "$STAGING/extension" -name '*.md' ! -path "$STAGING/extension/README.md" -delete

# zip stores the target of a symlink, so a link in the package would pack any file of the user
if [ -n "$(find "$STAGING/extension" -type l)" ]; then
    echo "Symlink in $ROOT, refusing to pack:" >&2
    find "$STAGING/extension" -type l | sed "s|^$STAGING/extension|$ROOT|" >&2
    exit 1
fi

cat > "$STAGING/extension.vsixmanifest" <<XML
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="$NAME" Version="$VERSION" Publisher="$PUBLISHER" />
    <DisplayName>$DISPLAY_NAME</DisplayName>
    <Description xml:space="preserve">$DESCRIPTION</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="$ENGINE" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
XML

cat > "$STAGING/[Content_Types].xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".svg" ContentType="image/svg+xml" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".sh" ContentType="application/x-sh" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
XML

mkdir -p "$ROOT/dist"
OUTPUT="$ROOT/dist/$PUBLISHER.$NAME-$VERSION.vsix"
rm -f "$OUTPUT"
(cd "$STAGING" && zip -qrX "$OUTPUT" "[Content_Types].xml" extension.vsixmanifest extension)
echo "$OUTPUT"
