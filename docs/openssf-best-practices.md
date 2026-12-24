# OpenSSF Best Practices: prepared answers

These are draft answers for the "passing" level of the
[OpenSSF Best Practices badge](https://www.bestpractices.dev/en/criteria/0). The project has not
been submitted yet. A maintainer should check each answer against the current repository before
copying it into the form, above all those marked "(confirm)".

The list of criteria is the one used in
[compliance-assistant](https://github.com/noru-tech/compliance-assistant/blob/main/docs/openssf-best-practices.md).

- **Met**: true today, with evidence.
- **Unmet**: not true today. The answer says what would change it.
- **N/A**: the criterion does not apply to this kind of project.

## Summary

Of 67 criteria: **53 Met, 2 Unmet, 12 N/A**. Every MUST is Met or N/A.

| Unmet | Level | What would change it |
| --- | --- | --- |
| `version_tags` | SUGGESTED | The first release. |
| `test_most` | SUGGESTED | Measuring coverage of the engine in the comparison with Postgres. |

## Basics

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `description_good` | MUST | Met | The README's first line: "Finds race conditions in Drizzle ORM code." [README.md](https://github.com/noru-tech/drizzle-tla/blob/main/README.md) |
| `interact` | MUST | Met | Obtain: [install](https://github.com/noru-tech/drizzle-tla/blob/main/README.md#install). Feedback: [issue forms](https://github.com/noru-tech/drizzle-tla/issues/new/choose). Contribute: [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md). |
| `contribution` | MUST | Met | Pull requests, with the checks to run first: [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md#verification) |
| `contribution_requirements` | SHOULD | Met | Ground rules, test policy and commit format: [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md#ground-rules) |
| `floss_license` | MUST | Met | MIT. [LICENSE](https://github.com/noru-tech/drizzle-tla/blob/main/LICENSE) |
| `floss_license_osi` | SUGGESTED | Met | MIT is OSI-approved. |
| `license_location` | MUST | Met | At the repository root: [LICENSE](https://github.com/noru-tech/drizzle-tla/blob/main/LICENSE) |
| `documentation_basics` | MUST | Met | What it is, install, use and limits: [README.md](https://github.com/noru-tech/drizzle-tla/blob/main/README.md), [KNOWN-LIMITATIONS.md](https://github.com/noru-tech/drizzle-tla/blob/main/KNOWN-LIMITATIONS.md) |
| `documentation_interface` | MUST | Met | The command and the model's `drizzle()` factory: [README](https://github.com/noru-tech/drizzle-tla/blob/main/README.md#use). Exit codes: [docs/exit-codes.md](https://github.com/noru-tech/drizzle-tla/blob/main/docs/exit-codes.md). `drizzle-tla --help` lists the options. |
| `sites_https` | MUST | Met | GitHub only, over HTTPS. |
| `discussion` | MUST | Met | GitHub issues and pull requests: <https://github.com/noru-tech/drizzle-tla/issues> |
| `english` | SHOULD | Met | All documentation is in English, and issues are accepted in English. |
| `maintained` | MUST | Met | First published in December 2026: <https://github.com/noru-tech/drizzle-tla/commits/main> |

## Change control

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `repo_public` | MUST | Met | <https://github.com/noru-tech/drizzle-tla> |
| `repo_track` | MUST | Met | Git: <https://github.com/noru-tech/drizzle-tla/commits/main> |
| `repo_interim` | MUST | Met | Changes between releases are on `main`. |
| `repo_distributed` | SUGGESTED | Met | Git. |
| `version_unique` | MUST | Met | The release script stops when the tag and `package.json` disagree: [scripts/release-assets](https://github.com/noru-tech/drizzle-tla/blob/main/scripts/release-assets) |
| `version_semver` | SUGGESTED | Met | Stated in the changelog: [CHANGELOG.md](https://github.com/noru-tech/drizzle-tla/blob/main/CHANGELOG.md) |
| `version_tags` | SUGGESTED | Unmet | No release has been tagged yet. The release workflow runs on version tags: [.github/workflows/release.yml](https://github.com/noru-tech/drizzle-tla/blob/main/.github/workflows/release.yml) |
| `release_notes` | MUST | Met | Written by hand, one section per version, and a test requires the section: [CHANGELOG.md](https://github.com/noru-tech/drizzle-tla/blob/main/CHANGELOG.md) |
| `release_notes_vulns` | MUST | N/A | No publicly known vulnerability has been fixed. |

## Reporting

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `report_process` | MUST | Met | Bug report and feature request forms: <https://github.com/noru-tech/drizzle-tla/issues/new/choose> |
| `report_tracker` | SHOULD | Met | GitHub issues. |
| `report_responses` | MUST | Met | (confirm) No bug report had been filed as of 2026-12-24. |
| `enhancement_responses` | SHOULD | Met | (confirm) No request had been filed as of 2026-12-24. |
| `report_archive` | MUST | Met | GitHub issues are public and searchable. |
| `vulnerability_report_process` | MUST | Met | [SECURITY.md](https://github.com/noru-tech/drizzle-tla/blob/main/SECURITY.md#reporting-a-vulnerability) |
| `vulnerability_report_private` | MUST | Met | Email to security@noru.tech: [SECURITY.md](https://github.com/noru-tech/drizzle-tla/blob/main/SECURITY.md#reporting-a-vulnerability) |
| `vulnerability_report_response` | MUST | N/A | No vulnerability report yet. SECURITY.md commits to acknowledging within 5 business days. |

## Quality

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `build` | MUST | Met | `npm ci && npm run build`. |
| `build_common_tools` | SUGGESTED | Met | npm and tsc. |
| `build_floss_tools` | SHOULD | Met | Node.js, npm and TypeScript are open source. |
| `test` | MUST | Met | Unit, fuzz and end-to-end tests, and a comparison with Postgres. How to run them: [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md#verification) |
| `test_invocation` | SHOULD | Met | `npm test`, on the Node.js test runner. |
| `test_most` | SUGGESTED | Unmet | Branch coverage is not measured. The end-to-end tests run inside tla-ts, where Node cannot record it. |
| `test_continuous_integration` | SUGGESTED | Met | [.github/workflows/ci.yml](https://github.com/noru-tech/drizzle-tla/blob/main/.github/workflows/ci.yml) runs on every pull request and push to `main`. |
| `test_policy` | MUST | Met | "Test policy": [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md#ground-rules) |
| `tests_are_added` | MUST | Met | The first version came with the tests in [`tests/`](https://github.com/noru-tech/drizzle-tla/blob/main/tests). |
| `tests_documented_added` | SUGGESTED | Met | [CONTRIBUTING.md](https://github.com/noru-tech/drizzle-tla/blob/main/CONTRIBUTING.md#ground-rules) |
| `warnings` | MUST | Met | TypeScript in `strict` mode, CodeQL, and a spell checker. |
| `warnings_fixed` | MUST | Met | The type check fails CI, and `main` passes. |
| `warnings_strict` | SUGGESTED | Met | `strict` for the source, the tests and the examples. |

## Security

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `know_secure_design` | MUST | Met | Maintainer attestation, to be confirmed by whoever submits. The threat model: [SECURITY.md](https://github.com/noru-tech/drizzle-tla/blob/main/SECURITY.md#scope-and-threat-model) |
| `know_common_errors` | MUST | Met | Maintainer attestation, to be confirmed by whoever submits. |
| `crypto_published` | MUST | N/A | The project uses no cryptography. |
| `crypto_call` | SHOULD | N/A | The project uses no cryptography. |
| `crypto_floss` | MUST | N/A | The project uses no cryptography. |
| `crypto_keylength` | MUST | N/A | The project uses no cryptography. |
| `crypto_working` | MUST | N/A | The project uses no cryptography. |
| `crypto_weaknesses` | SHOULD | N/A | The project uses no cryptography. |
| `crypto_pfs` | SHOULD | N/A | The project uses no cryptography. |
| `crypto_password_storage` | MUST | N/A | It stores no passwords. |
| `crypto_random` | MUST | N/A | It generates no keys or nonces. |
| `delivery_mitm` | MUST | Met | GitHub over HTTPS. |
| `delivery_unsigned` | MUST | Met | Checksums are served over HTTPS, next to an artifact attestation. |
| `vulnerabilities_fixed_60_days` | MUST | Met | (confirm) `npm audit` reported none on 2026-12-24. Dependabot updates dependencies weekly. |
| `vulnerabilities_critical_fixed` | SHOULD | Met | None reported. |
| `no_leaked_credentials` | MUST | Met | The repository holds no credential. The comparison uses a local Postgres without a password. |

## Analysis

| Criterion | Level | Answer | Evidence and justification |
| --- | --- | --- | --- |
| `static_analysis` | MUST | Met | CodeQL on TypeScript and the workflows: [.github/workflows/codeql.yml](https://github.com/noru-tech/drizzle-tla/blob/main/.github/workflows/codeql.yml) |
| `static_analysis_common_vulnerabilities` | SUGGESTED | Met | CodeQL's default security queries. |
| `static_analysis_fixed` | MUST | Met | (confirm) Check <https://github.com/noru-tech/drizzle-tla/security/code-scanning> before submitting. |
| `static_analysis_often` | SUGGESTED | Met | On every pull request and push to `main`, and weekly. |
| `dynamic_analysis` | SUGGESTED | Met | The SQL parser and the engine are fuzzed with fast-check on every pull request: [tests/fuzz.test.ts](https://github.com/noru-tech/drizzle-tla/blob/main/tests/fuzz.test.ts) |
| `dynamic_analysis_unsafe` | SUGGESTED | N/A | No memory-unsafe language. |
| `dynamic_analysis_enable_assertions` | SUGGESTED | Met | The fuzz tests assert which errors are allowed, and that no word is skipped. |
| `dynamic_analysis_fixed` | MUST | Met | No finding is open. |
