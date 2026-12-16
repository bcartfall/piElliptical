#!/usr/bin/env bash
# Builds build/piElliptical.apk with plain SDK tools. No Gradle, no downloads.
# Ubuntu 24.04: apt-get install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk-headless
set -euo pipefail
cd "$(dirname "$0")"
ANDROID_JAR="${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}"
DX="${DX:-dalvik-exchange}"
rm -rf build && mkdir -p build/classes build/dex

javac -nowarn --release 8 -encoding UTF-8 -classpath "$ANDROID_JAR" -d build/classes $(find src -name '*.java')
"$DX" --dex --min-sdk-version=26 --output=build/dex/classes.dex build/classes
aapt package -f -M AndroidManifest.xml -S res -I "$ANDROID_JAR" -F build/unsigned.apk
(cd build/dex && aapt add ../unsigned.apk classes.dex >/dev/null)
zipalign -f 4 build/unsigned.apk build/aligned.apk

# Keep this file: Android only installs an update signed with the same key.
[ -f debug.keystore ] || keytool -genkeypair -keystore debug.keystore -storepass android -keypass android \
  -alias pie -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=piElliptical" >/dev/null 2>&1
apksigner sign --ks debug.keystore --ks-pass pass:android --out build/piElliptical.apk build/aligned.apk
apksigner verify build/piElliptical.apk
echo "Built android/build/piElliptical.apk"
