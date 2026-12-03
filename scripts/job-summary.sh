#!/usr/bin/env bash
# Appends a short result table to the job summary (spec section 13). usage: scripts/job-summary.sh <title> <status> [key=value ...]
set -euo pipefail
title=${1:?}; status=${2:?}; shift 2
out=${GITHUB_STEP_SUMMARY:-/dev/stdout}
{
  echo "### $title"
  echo
  echo "| | |"
  echo "| --- | --- |"
  echo "| result | $status |"
  for kv in "$@"; do echo "| ${kv%%=*} | ${kv#*=} |"; done
  echo
} >> "$out"
