# Build the APK without installing anything but Docker:
#   docker build -o out android/      ->  out/piElliptical.apk
# Downloads the Android SDK and libraries from Google; running it accepts the Android SDK licences.
FROM --platform=linux/amd64 gradle:9.1.0-jdk17 AS build
USER root
ARG CMDLINE_TOOLS=13114758
ENV ANDROID_HOME=/opt/android-sdk
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip \
 && curl -fsSL -o /tmp/tools.zip https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS}_latest.zip \
 && mkdir -p $ANDROID_HOME/cmdline-tools \
 && unzip -q /tmp/tools.zip -d $ANDROID_HOME/cmdline-tools \
 && mv $ANDROID_HOME/cmdline-tools/cmdline-tools $ANDROID_HOME/cmdline-tools/latest \
 && yes | $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null \
 && $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager "platforms;android-36" "build-tools;36.0.0"
WORKDIR /app
COPY . .
# Normally debug.keystore is already there; a new one means uninstalling the old app first.
RUN [ -f debug.keystore ] || keytool -genkeypair -keystore debug.keystore -storepass android -keypass android \
      -alias pie -keyalg RSA -keysize 2048 -validity 10000 -dname CN=piElliptical
RUN gradle --no-daemon assembleRelease

FROM scratch
COPY --from=build /app/build/outputs/apk/release/piElliptical-release.apk /piElliptical.apk
