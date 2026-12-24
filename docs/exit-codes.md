# Exit codes

`drizzle-tla check` exits with one of three codes. A code's meaning never changes. They are decided in
[`src/report.ts`](../src/report.ts) and [`src/cli.ts`](../src/cli.ts).

| Code | Meaning | First line of the output |
| --- | --- | --- |
| [0](#0-no-race-found) | No race found | `PASS` |
| [1](#1-a-violation) | A race or a broken invariant | `RACE` or `BROKEN INVARIANT` |
| [2](#2-not-checked) | The check could not cover the code | `NOT CHECKED` |

In CI, fail on both 1 and 2. A check that exits with 2 says nothing about the code.

## 0: No race found

Every order was searched. It is a bounded result: see [Known limitations](../KNOWN-LIMITATIONS.md).

## 1: A violation

The output holds the calls, and the order of SQL statements that leads to the violation.

- **`RACE`**: the results and the final rows match no order of running the calls one at a time. This includes an error
  that a call throws only when another runs at the same time, such as a unique violation or a deadlock. If such an error
  is acceptable, catch it in the checked function and return a value.
- **`BROKEN INVARIANT`**: an exported function without parameters returned false.

## 2: Not checked

| Message | What to do |
| --- | --- |
| `drizzle-tla does not support …` | The code uses SQL, an option or a type outside the [supported set](../README.md#what-is-supported). Check a smaller function, or open a feature request. |
| `tla-ts skipped exported functions` | Give each parameter a small literal type, such as `1 \| 2`, so that every value can be tried. |
| `tla-ts can't load the module …` | The code imports your real `db` module. Pass `--replace`. |
| `Cannot find package …` | tla-ts did not resolve an import. Use a relative path, or a `paths` entry in the `tsconfig.json` nearest to the file. |
| `it exports no function` | The directory has no exported async function to call. |
| Other messages | An error in tla-ts. Run again with `--raw` for its full output. |

Wrong command-line arguments also exit with 2, and print the usage.
