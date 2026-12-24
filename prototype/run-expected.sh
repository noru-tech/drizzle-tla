#!/bin/sh
# Runs the checks whose verdict is known, four at a time. Each line is: verdict, check file, the calls to run at once.
cd "$(dirname "$0")" || exit 1
check() {
  output=$(node src/cli.ts "checks/$2.ts" --only "$3" 2>&1)
  case "$output" in
    "$1  "*) echo "ok    $1  $2 $3" ;;
    *) echo "WRONG expected $1: $2 $3"; echo "$output" | cut -c1-200 | head -30; return 1 ;;
  esac
}
if [ $# -eq 3 ]; then check "$@"; exit; fi
xargs -P 4 -L 1 ./run-expected.sh <<'END'
RACE oversell bookSeat(1),bookSeat(1)
PASS oversell bookSeatLocked(1),bookSeatLocked(1)
RACE signup signUp,signUp
PASS signup signUpOnce,signUpOnce
RACE write-skew goOffCall(1),goOffCall(2)
PASS write-skew goOffCallLocked(1),goOffCallLocked(2)
RACE shop withdraw,withdraw
RACE shop withdrawRepeatable,withdrawRepeatable
RACE shop withdrawSerializable,withdrawSerializable
PASS shop withdrawSerializableRetried,withdrawSerializableRetried
PASS shop withdrawAdvisory,withdrawAdvisory
RACE shop mergeSettings,mergeSettings
PASS shop mergeSettingsAtomic,mergeSettingsAtomic
PASS shop addWithClientId,addWithClientId
PASS shop addTwo,addTwo
RACE shop transfer,transferReversed
PASS shop transfer,transfer
END
