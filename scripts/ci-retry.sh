#!/usr/bin/env bash
# Run a test command up to 3 times in CI, so one flaky failure (a timeout on a loaded runner) does not fail the PR.
#
# Usage: scripts/ci-retry.sh [--name STEP] [--timeout DURATION] [--attempts N] [--rerun-failed] -- COMMAND [ARGS...]
#   --name          the step's name, quoted in the warning and the summary (default: the command)
#   --timeout       per-attempt limit, as `timeout` takes it (default: 10m)
#   --attempts      attempts in total, the first plus the retries (default: 3)
#   --rerun-failed  a retry runs only the failed test files (vitest's "FAIL <file>" lines), as COMMAND -- FILE...; whole COMMAND instead when
#                   no file is named, on any exit but 1 (a timeout, a crash), on an unhandled error, or unless vitest's "Test Files N failed"
#                   line is present and equals the files named. Only for a command that passes its arguments to vitest (an npm script, with the `--` this adds).
#                   Never for a coverage run: it would write a report of the rerun files only.
#
# Each attempt's output stays in the log. A failed attempt that another follows prints a ::warning:: with the last lines of its
# output. A pass after a retry writes a line to $GITHUB_STEP_SUMMARY. The last attempt's failure fails the run with its exit code.
set -o pipefail

name="" limit="10m" attempts=3 rerun=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) sed -n "2,14p" "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --name) name="$2"; shift 2 ;;
    --timeout) limit="$2"; shift 2 ;;
    --attempts) attempts="$2"; shift 2 ;;
    --rerun-failed) rerun=1; shift ;;
    --) shift; break ;;
    *) break ;;
  esac
done
if [[ $# -eq 0 ]]; then echo "ci-retry: no command given (see --help)" >&2; exit 2; fi
name="${name:-$*}"

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

# The test files vitest reports as failed in the last attempt's log, one per line: colors stripped, the leading ../ of a path outside the
# package removed (vitest takes a filter as part of the path), each file once.
failed_files() {
  sed $'s/\033\\[[0-9;]*m//g' "$log" | tr -d '\r' | grep -oE '^ *FAIL +[^ >]+\.(test|spec)\.[cm]?[tj]sx?' | awk '{print $2}' | sed -E 's#^(\.\./)+##' | sort -u
}

# Why the retry must run the whole command although a failed file is named, or nothing when a narrowed retry is safe. A narrowed retry would
# lose a failure that names no file: a timeout, an unhandled error (vitest prints no FAIL line for it), or a count of failed files that is
# not the count of files named.
whole_reason() {
  local nfiles="$1" clean n
  if [[ "$code" -eq 124 ]]; then echo "the attempt timed out"; return; fi
  clean="$(sed $'s/\033\\[[0-9;]*m//g' "$log" | tr -d '\r')"
  if grep -qiE 'Unhandled (Errors?|Rejections?)|Vitest caught' <<< "$clean"; then echo "the output has an unhandled error"; return; fi
  n="$(grep -oE 'Test Files +[0-9]+ failed' <<< "$clean" | tail -n 1 | grep -oE '[0-9]+' || true)"
  # Narrow only for exit 1 (vitest's own failure), with its "Test Files N failed" line present and equal to the files named.
  if [[ "$code" -ne 1 ]]; then echo "the attempt exited with $code, not a test failure"; return; fi
  if [[ -z "$n" ]]; then echo "the output has no vitest Test Files line"; return; fi
  if [[ "$n" -ne "$nfiles" ]]; then echo "vitest counts $n failed files, the output names $nfiles"; fi
}

base=("$@")
cmd=("$@")
attempt=1
while :; do
  echo "::group::$name, attempt $attempt of $attempts"
  timeout "$limit" "${cmd[@]}" 2>&1 | tee "$log"
  code=$?
  echo "::endgroup::"
  if [[ "$code" -eq 0 ]]; then
    if [[ "$attempt" -gt 1 && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
      echo "$name: passed on attempt $attempt of $attempts — a retry hid a failure, see the warning above" >> "$GITHUB_STEP_SUMMARY"
    fi
    exit 0
  fi
  if [[ "$attempt" -ge "$attempts" ]]; then
    echo "::error::$name failed on attempt $attempt of $attempts (exit $code)"
    exit "$code"
  fi
  # Workflow commands are one line: fold the last 5 lines of output into it.
  tail5="$(tail -n 5 "$log" | tr -d '\r' | tr '\n' '|')"
  next="the whole command"
  cmd=("${base[@]}")
  if [[ "$rerun" -eq 1 ]]; then
    files=()
    while IFS= read -r f; do [[ -n "$f" ]] && files+=("$f"); done < <(failed_files)
    if [[ "${#files[@]}" -gt 0 ]]; then
      why="$(whole_reason "${#files[@]}")"
      if [[ -z "$why" ]]; then
        cmd=("${base[@]}" -- "${files[@]}")
        next="only ${files[*]}"
      else
        next="the whole command ($why)"
      fi
    fi
  fi
  echo "::warning title=Retried $name::Attempt $attempt of $attempts failed (exit $code), retrying $next. Last output: $tail5"
  attempt=$((attempt + 1))
done
