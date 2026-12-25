#!/bin/sh
set -eu

# Strict passthrough Docker entrypoint for Inkade server and worker containers.
# Inserts `bun --smol` ONLY when `$1` is literally `bun`, `--smol` is not already
# present in the remaining arguments, and the resolved memory profile is `micro`.
# Invalid INKADE_MEMORY_PROFILE values and non-`bun` commands pass through untouched
# so the target process preserves PID 1 signal handling and fail-closed validation.

if [ "$#" -eq 0 ]; then
  echo "docker-entrypoint.sh: command required" >&2
  exit 1
fi

DEFAULT_V2_PATH="/sys/fs/cgroup/memory.max"
DEFAULT_V1_PATH="/sys/fs/cgroup/memory/memory.limit_in_bytes"
DEFAULT_MEMINFO_PATH="/proc/meminfo"
MICRO_THRESHOLD_BYTES="1610612736"
MICRO_THRESHOLD_KIB="1572864"

normalize_profile() {
  printf '%s' "$1" | LC_ALL=C awk '
    { buf = (NR == 1 ? $0 : buf "\n" $0) }
    END {
      if (NR == 0) exit 0
      sub(/^[ \t\r\n]+/, "", buf)
      sub(/[ \t\r\n]+$/, "", buf)
      print tolower(buf)
    }
  '
}

has_smol_flag() {
  shift
  for arg in "$@"; do
    if [ "$arg" = "--smol" ]; then
      return 0
    fi
  done
  return 1
}

uint_le() {
  LC_ALL=C awk -v a="$1" -v b="$2" '
    BEGIN {
      if (a !~ /^[0-9]+$/ || b !~ /^[0-9]+$/) exit 1
      sub(/^0+/, "", a); if (a == "") a = "0"
      sub(/^0+/, "", b); if (b == "") b = "0"
      if (length(a) < length(b)) exit 0
      if (length(a) > length(b)) exit 1
      exit (a <= b ? 0 : 1)
    }
  '
}

read_cgroup_limit_bytes() {
  cg_path=$1
  [ -n "$cg_path" ] && [ -r "$cg_path" ] && [ ! -d "$cg_path" ] || return 1
  cg_raw=$(cat "$cg_path" 2>/dev/null) || return 1
  printf '%s' "$cg_raw" | LC_ALL=C awk '
    { buf = (NR == 1 ? $0 : buf "\n" $0) }
    END {
      if (NR == 0) exit 1
      sub(/^[ \t\r\n]+/, "", buf)
      sub(/[ \t\r\n]+$/, "", buf)
      if (buf == "" || tolower(buf) == "max" || buf !~ /^[0-9]+$/) exit 1
      sub(/^0+/, "", buf)
      if (buf == "") exit 1
      limit = "1125899906842624"
      if (length(buf) > length(limit) || (length(buf) == length(limit) && buf >= limit)) exit 1
      print buf
      exit 0
    }
  '
}

read_meminfo_total_kib() {
  mi_path=$1
  [ -n "$mi_path" ] && [ -r "$mi_path" ] && [ ! -d "$mi_path" ] || return 1
  mi_raw=$(cat "$mi_path" 2>/dev/null) || return 1
  printf '%s\n' "$mi_raw" | LC_ALL=C awk '
    BEGIN { found = 0; val = "" }
    /^[ \t]*MemTotal:[ \t]*[0-9]+([ \t]*[kK][bB])?[ \t\r]*$/ {
      line = $0
      sub(/^[ \t]*MemTotal:[ \t]*/, "", line)
      sub(/[^0-9].*$/, "", line)
      sub(/^0+/, "", line)
      if (line != "") {
        val = line
        found = 1
        exit 0
      }
    }
    END {
      if (!found) exit 1
      print val
      exit 0
    }
  '
}

should_use_smol_auto() {
  v2_path=${INKADE_CGROUP_V2_MEMORY_MAX_PATH-$DEFAULT_V2_PATH}
  v1_path=${INKADE_CGROUP_V1_MEMORY_LIMIT_PATH-$DEFAULT_V1_PATH}
  meminfo_path=${INKADE_PROC_MEMINFO_PATH-$DEFAULT_MEMINFO_PATH}

  if limit_bytes=$(read_cgroup_limit_bytes "$v2_path"); then
    uint_le "$limit_bytes" "$MICRO_THRESHOLD_BYTES"
    return $?
  fi

  if limit_bytes=$(read_cgroup_limit_bytes "$v1_path"); then
    uint_le "$limit_bytes" "$MICRO_THRESHOLD_BYTES"
    return $?
  fi

  if total_kib=$(read_meminfo_total_kib "$meminfo_path"); then
    uint_le "$total_kib" "$MICRO_THRESHOLD_KIB"
    return $?
  fi

  # Fallback aligns with memory-profile.ts: treat unreadable limits conservatively as micro.
  return 0
}

should_use_smol() {
  raw_profile=${INKADE_MEMORY_PROFILE-}
  if [ -n "$raw_profile" ]; then
    profile=$(normalize_profile "$raw_profile")
  else
    profile=""
  fi

  case "$profile" in
    micro)
      return 0
      ;;
    standard|large)
      return 1
      ;;
    ""|auto)
      should_use_smol_auto
      return $?
      ;;
    *)
      # Pass invalid profile values straight through so the Bun app fails closed itself.
      return 1
      ;;
  esac
}

if [ "$1" = "bun" ] && ! has_smol_flag "$@" && should_use_smol; then
  shift
  exec bun --smol "$@"
fi

exec "$@"
