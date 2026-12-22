#!/bin/sh
# usage: run.sh <dir>...   (at most 3 at a time; needs Node 26)
cd "$(dirname "$0")"
printf '%s\n' "$@" | xargs -P 3 -I{} sh -c 'cd {}; s=$(date +%s); timeout 110 node ../../node_modules/tla-ts/dist/cli.js src -noTE > out.txt 2>&1; echo "{} exit $? $(( $(date +%s)-s ))s"'
