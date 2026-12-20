#!/usr/bin/env bash
# Builds the signed Digital Memory APK. The keystore lives outside the repository.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-$HOME/android/sdk}"
JAVA_HOME="${JAVA_HOME:-$HOME/jdk}"
BT="$ANDROID_HOME/build-tools/34.0.0"
PLATFORM="$ANDROID_HOME/platforms/android-34/android.jar"
KEYSTORE="${KEYSTORE:-$HOME/.keys/digital-memory.jks}"
PASS_FILE="${KS_PASS_FILE:-$HOME/.keys/digital-memory.pass}"
OUT="$ROOT/dist/android"
BUILD="$ROOT/android/build"
NAME="digital-memory-1.1.1.apk"

rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$OUT"

echo "1/6 compile resources"
"$BT/aapt2" compile --dir "$ROOT/android/res" -o "$BUILD/res.zip"

echo "2/6 link resources and manifest"
"$BT/aapt2" link -o "$BUILD/app-unsigned.apk" -I "$PLATFORM" \
  --manifest "$ROOT/android/AndroidManifest.xml" -R "$BUILD/res.zip" \
  --java "$BUILD/gen" --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 3 --version-name 1.1.1 --auto-add-overlay

echo "3/6 compile java"
find "$ROOT/android/src" -name '*.java' > "$BUILD/sources.txt"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$PLATFORM" -classpath "$PLATFORM" -d "$BUILD/classes" \
  @"$BUILD/sources.txt" $(find "$BUILD/gen" -name '*.java')

echo "4/6 dex"
"$BT/d8" --lib "$PLATFORM" --min-api 24 --output "$BUILD/dex" $(find "$BUILD/classes" -name '*.class')
( cd "$BUILD/dex" && zip -q "$BUILD/app-unsigned.apk" classes.dex )

echo "5/6 align"
"$BT/zipalign" -f -p 4 "$BUILD/app-unsigned.apk" "$BUILD/app-aligned.apk"

echo "6/6 sign"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-key-alias digital-memory \
  --ks-pass "file:$PASS_FILE" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out "$OUT/$NAME" "$BUILD/app-aligned.apk"

echo "built $OUT/$NAME"
