#!/usr/bin/env bash
# Phase 12 S1 — Verify a signed Fonex Omni release tarball (minisign Ed25519 + SHA-256 manifest).
# Copies the tarball and signature into a private temp dir (mode 0700 / 0600) before verifying
# and extracting so the input cannot be swapped mid-check (TOCTOU protection).

set -euo pipefail

TARBALL=""
PUBKEY_FILE="${RELEASE_SIGNING_PUBKEY_FILE:-}"
SIG_FILE=""
EXTRACT_TO=""

# Global temp paths so EXIT trap cleans them reliably after main() returns
PRIVATE_DIR=""
EXTRACT_DIR=""
LISTED_PATHS_TMP=""
ACTUAL_PATHS_TMP=""
CHECKSUMS_TMP=""
TAR_LIST_TMP=""
ENTRIES_TSV_TMP=""

cleanup() {
  rm -f "${LISTED_PATHS_TMP}" "${ACTUAL_PATHS_TMP}" "${CHECKSUMS_TMP}" "${TAR_LIST_TMP}" "${ENTRIES_TSV_TMP}"
  if [[ -n "${EXTRACT_DIR}" ]]; then
    rm -rf "${EXTRACT_DIR}"
  fi
  if [[ -n "${PRIVATE_DIR}" ]]; then
    rm -rf "${PRIVATE_DIR}"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: scripts/verify-release.sh <tarball.tar.zst> --pubkey <release-signing.pub> [--sig <file.sig>] [--extract-to <dir>]

Options:
  --pubkey <path>      Path to minisign public key (or env RELEASE_SIGNING_PUBKEY_FILE)
  --sig <path>         Path to detached signature file (default: <tarball>.sig)
  --extract-to <dir>   Move the verified release tree into <dir> for offline install/upgrade
  -h, --help           Show this help
EOF
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"
}

is_unsafe_path() {
  local p="$1"
  [[ -z "${p}" || "${p}" == /* || "${p}" == ".." || "${p}" == "../"* || "${p}" == *"/../"* || "${p}" == *"/.." ]]
}

# Verify a symlink target resolved relative to the link's own directory stays inside the archive root.
is_safe_relative_symlink() {
  local member_path="$1"
  local link_target="$2"

  # Absolute symlink targets are never permitted
  if [[ -z "${link_target}" || "${link_target}" == /* ]]; then
    return 1
  fi

  local fake_root="/__fonex_release_root__"
  local clean_member="${member_path#./}"
  local link_dir
  link_dir="$(dirname "${clean_member}")"

  local resolved
  resolved="$(realpath -m -- "${fake_root}/${link_dir}/${link_target}")"
  [[ "${resolved}" == "${fake_root}" || "${resolved}" == "${fake_root}/"* ]]
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --pubkey)
        [[ $# -ge 2 ]] || die "--pubkey requires a value"
        PUBKEY_FILE="$2"
        shift 2
        ;;
      --sig)
        [[ $# -ge 2 ]] || die "--sig requires a value"
        SIG_FILE="$2"
        shift 2
        ;;
      --extract-to)
        [[ $# -ge 2 ]] || die "--extract-to requires a value"
        EXTRACT_TO="$2"
        shift 2
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      -*)
        die "Unknown option: $1"
        ;;
      *)
        if [[ -z "${TARBALL}" ]]; then
          TARBALL="$1"
        else
          die "Unexpected positional argument: $1"
        fi
        shift
        ;;
    esac
  done
}

check_tar_members() {
  local tarball="$1"
  TAR_LIST_TMP="$(mktemp)"
  tar --zstd -tvf "${tarball}" > "${TAR_LIST_TMP}"

  local line type_char entry link_target
  while IFS= read -r line; do
    type_char="${line:0:1}"
    entry="$(printf '%s\n' "${line}" | awk '{for (i=6; i<=NF; i++) printf "%s%s", $i, (i<NF ? " " : "")}')"

    case "${type_char}" in
      -|d)
        if is_unsafe_path "${entry}"; then
          die "Unsafe path in tarball: ${entry}"
        fi
        ;;
      l)
        link_target="${line#* -> }"
        entry="${entry% -> *}"
        if is_unsafe_path "${entry}"; then
          die "Unsafe symlink path in tarball: ${entry}"
        fi
        if [[ "${link_target}" == "${line}" ]] || ! is_safe_relative_symlink "${entry}" "${link_target}"; then
          die "Unsafe symlink target in tarball: ${entry} -> ${link_target}"
        fi
        ;;
      h|b|c|p)
        die "Forbidden archive member type ('${type_char}') in tarball: ${line}"
        ;;
      *)
        die "Unsupported archive member type ('${type_char}') in tarball: ${line}"
        ;;
    esac
  done < "${TAR_LIST_TMP}"
}

main() {
  parse_args "$@"

  [[ -n "${TARBALL}" ]] || die "Missing release tarball path"
  [[ -f "${TARBALL}" && -r "${TARBALL}" ]] || die "Tarball not found or not readable: ${TARBALL}"

  if [[ -z "${SIG_FILE}" ]]; then
    SIG_FILE="${TARBALL}.sig"
  fi
  [[ -f "${SIG_FILE}" && -r "${SIG_FILE}" ]] || die "Signature file not found or not readable: ${SIG_FILE}"

  [[ -n "${PUBKEY_FILE}" ]] || die "Missing public key: pass --pubkey <path> or set RELEASE_SIGNING_PUBKEY_FILE"
  [[ -f "${PUBKEY_FILE}" && -r "${PUBKEY_FILE}" ]] || die "Public key file not found or not readable: ${PUBKEY_FILE}"

  require_cmd minisign
  require_cmd tar
  require_cmd zstd
  require_cmd jq
  require_cmd sha256sum
  require_cmd realpath
  require_cmd install

  # Copy tarball and signature into a private mode-0700 dir (mode 0600 files) to prevent TOCTOU swaps
  PRIVATE_DIR="$(mktemp -d)"
  chmod 700 "${PRIVATE_DIR}"
  local local_tarball="${PRIVATE_DIR}/release.tar.zst"
  local local_sig="${PRIVATE_DIR}/release.tar.zst.sig"
  install -m 600 "${TARBALL}" "${local_tarball}"
  install -m 600 "${SIG_FILE}" "${local_sig}"

  # 1. Verify detached Ed25519 signature against the private copy before extracting a single byte
  if ! minisign -V -p "${PUBKEY_FILE}" -m "${local_tarball}" -x "${local_sig}" >/dev/null 2>&1; then
    die "Signature verification failed for ${TARBALL}"
  fi

  # 2. Guard against path traversal, hardlinks, devices, FIFOs, and escaping symlinks
  check_tar_members "${local_tarball}"

  # 3. Extract safely to an isolated temp directory without preserving uid/gid or setuid bits
  EXTRACT_DIR="$(mktemp -d)"
  tar --zstd --no-same-owner --no-same-permissions -xf "${local_tarball}" -C "${EXTRACT_DIR}"

  local manifest="${EXTRACT_DIR}/manifest.json"
  [[ -f "${manifest}" && ! -L "${manifest}" ]] || die "Missing manifest.json inside release tarball"

  # 4. Validate manifest structure
  local schema_version product version file_count
  schema_version="$(jq -r '.schema_version // empty' "${manifest}")"
  product="$(jq -r '.product // empty' "${manifest}")"
  version="$(jq -r '.version // empty' "${manifest}")"
  file_count="$(jq -r '(.files // []) | length' "${manifest}")"

  [[ "${schema_version}" == "1" ]] || die "Unsupported manifest schema_version: ${schema_version}"
  [[ "${product}" == "fonex-omni" ]] || die "Unexpected manifest product: ${product}"
  [[ -n "${version}" ]] || die "Manifest missing version"
  [[ "${file_count}" -gt 0 ]] || die "Manifest contains no files"

  # 5. Validate manifest paths/digests and run batched SHA-256 verification
  LISTED_PATHS_TMP="$(mktemp)"
  ACTUAL_PATHS_TMP="$(mktemp)"
  CHECKSUMS_TMP="$(mktemp)"
  ENTRIES_TSV_TMP="$(mktemp)"
  jq -r '.files[] | [.path, .sha256] | @tsv' "${manifest}" > "${ENTRIES_TSV_TMP}"

  local rel_path expected_sha target
  while IFS=$'\t' read -r rel_path expected_sha; do
    if is_unsafe_path "${rel_path}"; then
      die "Unsafe file path in manifest: ${rel_path}"
    fi
    if [[ ! "${expected_sha}" =~ ^[0-9a-f]{64}$ ]]; then
      die "Invalid SHA-256 digest in manifest for ${rel_path}"
    fi
    printf '%s\n' "${rel_path}" >> "${LISTED_PATHS_TMP}"
    target="${EXTRACT_DIR}/${rel_path}"
    if [[ ! -f "${target}" || -L "${target}" ]]; then
      die "Missing regular file listed in manifest: ${rel_path}"
    fi
    printf '%s  %s\n' "${expected_sha}" "${rel_path}" >> "${CHECKSUMS_TMP}"
  done < "${ENTRIES_TSV_TMP}"

  if ! (cd "${EXTRACT_DIR}" && sha256sum -c --strict --quiet "${CHECKSUMS_TMP}" >/dev/null 2>&1); then
    die "Checksum mismatch (SHA-256) detected while verifying release manifest"
  fi

  # 6. Reject any unlisted extra regular file present in the tarball
  (cd "${EXTRACT_DIR}" && find . -type f ! -path './manifest.json' | sed 's|^\./||' | LC_ALL=C sort) > "${ACTUAL_PATHS_TMP}"
  LC_ALL=C sort -o "${LISTED_PATHS_TMP}" "${LISTED_PATHS_TMP}"

  local extra_files
  extra_files="$(comm -13 "${LISTED_PATHS_TMP}" "${ACTUAL_PATHS_TMP}")"
  if [[ -n "${extra_files}" ]]; then
    die "Unlisted extra file(s) found in tarball: ${extra_files}"
  fi

  # 7. Ensure every extracted symlink resolves strictly inside EXTRACT_DIR
  local real_extract_dir sym resolved_target
  real_extract_dir="$(cd "${EXTRACT_DIR}" && pwd -P)"
  while IFS= read -r sym; do
    resolved_target="$(realpath -m -- "${EXTRACT_DIR}/$(dirname "${sym}")/$(readlink "${EXTRACT_DIR}/${sym}")")"
    if [[ "${resolved_target}" != "${real_extract_dir}" && "${resolved_target}" != "${real_extract_dir}/"* ]]; then
      die "Symlink escapes release root: ${sym} -> ${resolved_target}"
    fi
  done < <(cd "${EXTRACT_DIR}" && find . -type l | sed 's|^\./||')

  if [[ -n "${EXTRACT_TO}" ]]; then
    mkdir -p "${EXTRACT_TO}"
    cp -a "${EXTRACT_DIR}/." "${EXTRACT_TO}/"
  fi

  printf 'OK: verified fonex-omni release %s (%s files, signature + SHA-256 manifest valid)\n' \
    "${version}" "${file_count}"
}

main "$@"
