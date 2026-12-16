# Build the APK without installing an Android SDK:
#   docker build -o out android/      ->  out/piElliptical.apk
FROM ubuntu:24.04 AS build
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk-headless
COPY . /app
RUN /app/build.sh

FROM scratch
COPY --from=build /app/build/piElliptical.apk /
