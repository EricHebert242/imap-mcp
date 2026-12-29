#!/usr/bin/env bash
# Starts GreenMail, a fake IMAP/SMTP server for tests (no real mailbox involved).
# Needs Java 17+. Alternative with Docker:
#   docker run --rm -p 3143:3143 -p 3025:3025 \
#     -e GREENMAIL_OPTS='-Dgreenmail.setup.test.imap -Dgreenmail.setup.test.smtp -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=eric:testpass@test.local' \
#     greenmail/standalone:2.1.19
set -euo pipefail
VERSION=2.1.19
SHA1=6cefe8c9cc2bd59f68bd50c975fb584153ef1d25
DIR="$(cd "$(dirname "$0")/.." && pwd)/.greenmail"
JAR="$DIR/greenmail-standalone-$VERSION.jar"
mkdir -p "$DIR"
if [ ! -f "$JAR" ]; then
  echo "Downloading GreenMail $VERSION from Maven Central..."
  curl -fsSL -o "$JAR" "https://repo1.maven.org/maven2/com/icegreen/greenmail-standalone/$VERSION/greenmail-standalone-$VERSION.jar"
fi
echo "$SHA1  $JAR" | sha1sum -c - >/dev/null || { echo "Checksum mismatch, deleting $JAR"; rm -f "$JAR"; exit 1; }
echo "GreenMail: IMAP on 127.0.0.1:3143, user eric / testpass (Ctrl+C to stop)"
exec java -Dgreenmail.setup.test.imap -Dgreenmail.setup.test.smtp \
  -Dgreenmail.hostname=127.0.0.1 -Dgreenmail.users=eric:testpass@test.local \
  -jar "$JAR"
