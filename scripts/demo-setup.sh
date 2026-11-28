#!/usr/bin/env sh
# Creates a standalone git repo from examples/sample-api so it can be registered as a project.
set -e
DEST="${1:-data/demo/sample-api}"
rm -rf "$DEST" && mkdir -p "$(dirname "$DEST")" && cp -r examples/sample-api "$DEST"
cd "$DEST" && git init -q -b main && git add -A && git -c user.name=demo -c user.email=demo@localhost commit -qm "Initial sample project"
echo "Sample project ready: $(pwd)"
