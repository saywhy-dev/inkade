#!/bin/sh
set -eu

# Strict passthrough Docker entrypoint for Inkade server and worker containers.
# Inserts `bun --smol` ONLY when `$1` is literally `bun`, `--smol` is not already
# present among Bun's runtime flags (before `--` or the script argument), and the
# resolved memory profile is `micro`. Uses pure POSIX sh (zero `awk` or external
# utilities) so minimal PATH environments behave identically and 64-bit integer
# limits never suffer floating-point precision loss.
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
# Linux cgroup v1 reports unlimited memory near 2^63; any value >= 1 PiB (1125899906842624) is ignored.
CGROUP_MAX_VALID_BYTES="1125899906842623"

WS_CR=$(printf '\r')
WS_TAB=$(printf '\t')
WS_NL='
'
TRIMMED=""
STRIPPED=""
RESULT_VALUE=""

trim_ws() {
  val=$1
  while :; do
    case "$val" in
      " "*|"$WS_TAB"*|"$WS_CR"*|"$WS_NL"*) val=${val#?} ;;
      *) break ;;
    esac
  done
  while :; do
    case "$val" in
      *" "|*"$WS_TAB"|*"$WS_CR"|*"$WS_NL") val=${val%?} ;;
      *) break ;;
    esac
  done
  TRIMMED=$val
}

is_uint() {
  case "$1" in
    ""|*[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

strip_leading_zeros() {
  val=$1
  while :; do
    case "$val" in
      0?*) val=${val#0} ;;
      *) break ;;
    esac
  done
  STRIPPED=$val
}

# Succeeds (return 0) iff unsigned decimal integer $1 <= $2 with arbitrary precision.
uint_le() {
  is_uint "$1" && is_uint "$2" || return 1
  strip_leading_zeros "$1"
  ua=$STRIPPED
  strip_leading_zeros "$2"
  ub=$STRIPPED
  if [ "${#ua}" -lt "${#ub}" ]; then
    return 0
  fi
  if [ "${#ua}" -gt "${#ub}" ]; then
    return 1
  fi
  while [ -n "$ua" ]; do
    ra=${ua#?}
    da=${ua%"$ra"}
    rb=${ub#?}
    db=${ub%"$rb"}
    if [ "$da" -lt "$db" ]; then
      return 0
    fi
    if [ "$da" -gt "$db" ]; then
      return 1
    fi
    ua=$ra
    ub=$rb
  done
  return 0
}

has_smol_flag() {
  shift
  if [ "${1-}" = "run" ]; then
    shift
  fi
  for arg in "$@"; do
    case "$arg" in
      --)
        return 1
        ;;
      --smol)
        return 0
        ;;
      -*)
        ;;
      *)
        return 1
        ;;
    esac
  done
  return 1
}

read_cgroup_limit_bytes() {
  cg_path=$1
  [ -n "$cg_path" ] && [ -r "$cg_path" ] && [ ! -d "$cg_path" ] || return 1
  cg_raw=""
  cg_first=1
  {
    while IFS= read -r cg_line || [ -n "$cg_line" ]; do
      if [ "$cg_first" -eq 1 ]; then
        cg_raw=$cg_line
        cg_first=0
      else
        cg_raw="${cg_raw}${WS_NL}${cg_line}"
      fi
    done < "$cg_path"
  } 2>/dev/null || return 1
  [ "$cg_first" -eq 0 ] || return 1
  trim_ws "$cg_raw"
  [ -n "$TRIMMED" ] || return 1
  case "$TRIMMED" in
    [mM][aA][xX]) return 1 ;;
  esac
  is_uint "$TRIMMED" || return 1
  strip_leading_zeros "$TRIMMED"
  cg_val=$STRIPPED
  [ "$cg_val" != "0" ] || return 1
  uint_le "$cg_val" "$CGROUP_MAX_VALID_BYTES" || return 1
  RESULT_VALUE=$cg_val
  return 0
}

read_meminfo_total_kib() {
  mi_path=$1
  [ -n "$mi_path" ] && [ -r "$mi_path" ] && [ ! -d "$mi_path" ] || return 1
  mi_found=1
  {
    while IFS= read -r mi_line || [ -n "$mi_line" ]; do
      trim_ws "$mi_line"
      case "$TRIMMED" in
        MemTotal:*)
          mi_rest=${TRIMMED#MemTotal:}
          trim_ws "$mi_rest"
          case "$TRIMMED" in
            *[kK][bB])
              mi_num=${TRIMMED%??}
              trim_ws "$mi_num"
              mi_num=$TRIMMED
              ;;
            *)
              mi_num=$TRIMMED
              ;;
          esac
          if is_uint "$mi_num"; then
            strip_leading_zeros "$mi_num"
            if [ "$STRIPPED" != "0" ]; then
              RESULT_VALUE=$STRIPPED
              mi_found=0
              break
            fi
          fi
          ;;
      esac
    done < "$mi_path"
  } 2>/dev/null || return 1
  return "$mi_found"
}

should_use_smol_auto() {
  v2_path=${INKADE_CGROUP_V2_MEMORY_MAX_PATH-$DEFAULT_V2_PATH}
  v1_path=${INKADE_CGROUP_V1_MEMORY_LIMIT_PATH-$DEFAULT_V1_PATH}
  meminfo_path=${INKADE_PROC_MEMINFO_PATH-$DEFAULT_MEMINFO_PATH}

  if read_cgroup_limit_bytes "$v2_path"; then
    uint_le "$RESULT_VALUE" "$MICRO_THRESHOLD_BYTES"
    return $?
  fi

  if read_cgroup_limit_bytes "$v1_path"; then
    uint_le "$RESULT_VALUE" "$MICRO_THRESHOLD_BYTES"
    return $?
  fi

  if read_meminfo_total_kib "$meminfo_path"; then
    uint_le "$RESULT_VALUE" "$MICRO_THRESHOLD_KIB"
    return $?
  fi

  # Fallback aligns with memory-profile.ts: treat unreadable limits conservatively as micro.
  return 0
}

should_use_smol() {
  trim_ws "${INKADE_MEMORY_PROFILE-}"
  case "$TRIMMED" in
    [mM][iI][cC][rR][oO])
      return 0
      ;;
    [sS][tT][aA][nN][dD][aA][rR][dD]|[lL][aA][rR][gG][eE])
      return 1
      ;;
    ""|[aA][uU][tT][oO])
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
