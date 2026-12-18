#!/usr/bin/env bash
# Phase 12 S1 — Build a signed offline release tarball (fonex-omni-<version>.tar.zst + .sig).
#
# Security rule: the signing key NEVER enters a build container.
# - In --docker mode, the container only builds and packs an unsigned tarball.
# - The HOST signs the produced tarball afterwards with minisign (Ed25519).
# - Full builds run from `git archive <commit>` (committed files only).

set -euo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

RUBY_VERSION="3.4.13"
NODE_MAJOR="20"
PYTHON_VERSION="3.12"
KEYCLOAK_MAJOR="26"
TARGET_OS="ubuntu-24.04"
PIP_PIN="24.3.1"
WHEEL_PIN="0.45.1"
# Pinned Ubuntu 24.04 LTS base image digest (override via UBUNTU_2404_IMAGE if refreshing)
UBUNTU_2404_IMAGE="${UBUNTU_2404_IMAGE:-ubuntu:24.04@sha256:66460d557b25769b102175144d538d88219c077c678a49af4afca6ea72af7252}"

VERSION=""
GIT_REF="HEAD"
GIT_COMMIT="unknown"
OUTPUT_DIR="${REPO_ROOT}/dist/releases"
SIGNING_KEY_FILE="${RELEASE_SIGNING_KEY_FILE:-}"
PASSPHRASE_FILE="${RELEASE_SIGNING_PASSWORD_FILE:-}"
SIGNING_PASSWORD_VALUE="${RELEASE_SIGNING_PASSWORD:-}"
# Never expose signing secrets to third-party build hooks (bundle/npm/pnpm/pip)
unset RELEASE_SIGNING_PASSWORD RELEASE_SIGNING_PASSWORD_FILE

NO_PASSPHRASE="false"
UNSIGNED_ONLY="false"
PREBUILT_DIR=""
USE_DOCKER="false"
CONSTRAINTS_FILE=""

# Global temp paths so EXIT trap cleans them reliably after main() returns
STAGE_ROOT=""
SOURCE_DIR=""
ENTRIES_TMP=""
SIZES_TMP=""
BUILD_TMP_DIRS=()

cleanup() {
  rm -f "${ENTRIES_TMP}" "${SIZES_TMP}"
  local d
  for d in "${BUILD_TMP_DIRS[@]:-}"; do
    [[ -n "${d}" ]] && rm -rf "${d}"
  done
  if [[ -n "${SOURCE_DIR}" ]]; then
    rm -rf "${SOURCE_DIR}"
  fi
  if [[ -n "${STAGE_ROOT}" ]]; then
    rm -rf "${STAGE_ROOT}"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: scripts/build-release.sh --version <version> [options]

Options:
  --version <ver>           Release version (required, e.g. 1.0.0)
  --ref <git-ref>           Git commit/tag/branch to archive (default: HEAD)
  --output-dir <dir>        Output directory (default: dist/releases)
  --signing-key <path>      Path to minisign secret key on HOST (or env RELEASE_SIGNING_KEY_FILE)
  --passphrase-file <path>  Path to file containing minisign key passphrase on HOST
  --no-passphrase           Sign with an unencrypted minisign key (for ephemeral test keys only)
  --unsigned-only           Build and pack the tarball without signing (internal for --docker)
  --constraints <path>      Hashed pip constraints file for omni-ai (pip wheel --require-hashes -c)
  --prebuilt-dir <dir>      Package an already-staged release tree (runtime/ + releases/<ver>/)
  --docker                  Build inside ubuntu:24.04 container, then sign on the HOST
  -h, --help                Show this help
EOF
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"
}

validate_version() {
  local ver="$1"
  if [[ -z "${ver}" ]]; then
    die "Missing required --version argument"
  fi
  if [[ ! "${ver}" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]]; then
    die "Invalid version '${ver}': allowed characters are [0-9A-Za-z._-], max 64 chars"
  fi
  if [[ "${ver}" == *".."* ]]; then
    die "Invalid version '${ver}': '..' is not allowed"
  fi
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --version)
        [[ $# -ge 2 ]] || die "--version requires a value"
        VERSION="$2"
        shift 2
        ;;
      --ref)
        [[ $# -ge 2 ]] || die "--ref requires a value"
        GIT_REF="$2"
        shift 2
        ;;
      --output-dir)
        [[ $# -ge 2 ]] || die "--output-dir requires a value"
        OUTPUT_DIR="$2"
        shift 2
        ;;
      --signing-key)
        [[ $# -ge 2 ]] || die "--signing-key requires a value"
        SIGNING_KEY_FILE="$2"
        shift 2
        ;;
      --passphrase-file)
        [[ $# -ge 2 ]] || die "--passphrase-file requires a value"
        PASSPHRASE_FILE="$2"
        shift 2
        ;;
      --no-passphrase)
        NO_PASSPHRASE="true"
        shift
        ;;
      --unsigned-only)
        UNSIGNED_ONLY="true"
        shift
        ;;
      --constraints)
        [[ $# -ge 2 ]] || die "--constraints requires a value"
        CONSTRAINTS_FILE="$2"
        shift 2
        ;;
      --prebuilt-dir)
        [[ $# -ge 2 ]] || die "--prebuilt-dir requires a value"
        PREBUILT_DIR="$2"
        shift 2
        ;;
      --docker)
        USE_DOCKER="true"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "Unknown argument: $1"
        ;;
    esac
  done
}

verify_runtime_versions() {
  local stage_root="$1"
  local ruby_bin="${stage_root}/runtime/ruby-${RUBY_VERSION}/bin/ruby"
  local node_bin="${stage_root}/runtime/node-${NODE_MAJOR}/bin/node"

  if [[ -x "${ruby_bin}" ]]; then
    local actual_ruby
    actual_ruby="$("${ruby_bin}" -e 'print RUBY_VERSION')"
    if [[ "${actual_ruby}" != "${RUBY_VERSION}" ]]; then
      die "Bundled Ruby version mismatch: expected ${RUBY_VERSION}, got ${actual_ruby}"
    fi
  fi

  if [[ -x "${node_bin}" ]]; then
    local actual_node
    actual_node="$("${node_bin}" -v | sed 's/^v//')"
    if [[ "${actual_node%%.*}" != "${NODE_MAJOR}" ]]; then
      die "Bundled Node major version mismatch: expected ${NODE_MAJOR}, got ${actual_node}"
    fi
  fi

  local kc_version_file="${stage_root}/releases/${VERSION}/keycloak/version.txt"
  if [[ -f "${kc_version_file}" ]]; then
    local actual_kc
    actual_kc="$(tr -d '[:space:]' < "${kc_version_file}")"
    if [[ "${actual_kc%%.*}" != "${KEYCLOAK_MAJOR}" ]]; then
      die "Bundled Keycloak major version mismatch: expected ${KEYCLOAK_MAJOR}, got ${actual_kc}"
    fi
  fi
}

extract_git_source() {
  require_cmd git
  GIT_COMMIT="$(git -C "${REPO_ROOT}" rev-parse --verify "${GIT_REF}^{commit}")" \
    || die "Invalid git ref: ${GIT_REF}"
  SOURCE_DIR="$(mktemp -d)"
  # Export ONLY committed files — never .env, local vendor/bundle, __pycache__, or untracked secrets
  git -C "${REPO_ROOT}" archive --format=tar "${GIT_COMMIT}" | tar -C "${SOURCE_DIR}" -xf -
}

build_in_docker() {
  require_cmd docker
  local out_abs
  out_abs="$(cd "${OUTPUT_DIR}" && pwd)"

  # NEVER mount the signing key or passphrase into the build container.
  # The container only builds and packs an unsigned tarball; the HOST signs afterwards.
  local docker_args=(
    run --rm
    -v "${SOURCE_DIR}:/src:ro"
    -v "${out_abs}:/out"
    -e "RELEASE_GIT_COMMIT=${GIT_COMMIT}"
  )

  local inner_args=(
    --version "${VERSION}"
    --output-dir /out
    --unsigned-only
  )

  if [[ -n "${RUNTIME_RUBY_DIR:-}" && -d "${RUNTIME_RUBY_DIR}" ]]; then
    local ruby_abs
    ruby_abs="$(cd "${RUNTIME_RUBY_DIR}" && pwd)"
    docker_args+=(-v "${ruby_abs}:/runtimes/ruby-${RUBY_VERSION}:ro" -e "RUNTIME_RUBY_DIR=/runtimes/ruby-${RUBY_VERSION}")
  fi
  if [[ -n "${RUNTIME_NODE_DIR:-}" && -d "${RUNTIME_NODE_DIR}" ]]; then
    local node_abs
    node_abs="$(cd "${RUNTIME_NODE_DIR}" && pwd)"
    docker_args+=(-v "${node_abs}:/runtimes/node-${NODE_MAJOR}:ro" -e "RUNTIME_NODE_DIR=/runtimes/node-${NODE_MAJOR}")
  fi
  if [[ -n "${KEYCLOAK_DIST_DIR:-}" && -d "${KEYCLOAK_DIST_DIR}" ]]; then
    local kc_abs
    kc_abs="$(cd "${KEYCLOAK_DIST_DIR}" && pwd)"
    docker_args+=(-v "${kc_abs}:/runtimes/keycloak:ro" -e "KEYCLOAK_DIST_DIR=/runtimes/keycloak")
  fi
  if [[ -n "${CONSTRAINTS_FILE}" && -f "${CONSTRAINTS_FILE}" ]]; then
    local c_abs
    c_abs="$(cd "$(dirname "${CONSTRAINTS_FILE}")" && pwd)/$(basename "${CONSTRAINTS_FILE}")"
    docker_args+=(-v "${c_abs}:/constraints.txt:ro")
    inner_args+=(--constraints /constraints.txt)
  fi
  if [[ -n "${PREBUILT_DIR}" ]]; then
    local prebuilt_abs
    prebuilt_abs="$(cd "${PREBUILT_DIR}" && pwd)"
    docker_args+=(-v "${prebuilt_abs}:/prebuilt:ro")
    inner_args+=(--prebuilt-dir /prebuilt)
  fi

  docker "${docker_args[@]}" "${UBUNTU_2404_IMAGE}" \
    bash -c '
      set -euo pipefail
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq
      apt-get install -y -qq --no-install-recommends \
        ca-certificates curl git jq tar zstd rsync \
        build-essential libssl-dev libyaml-dev libpq-dev libvips-dev zlib1g-dev \
        python3.12 python3.12-venv python3.12-dev \
        openjdk-21-jre-headless >/dev/null
      cp -a /src /work
      cd /work
      bash scripts/build-release.sh "$@"
    ' -- "${inner_args[@]}"

  # Sign on the HOST after the build container exits
  local final_tarball="${OUTPUT_DIR}/fonex-omni-${VERSION}.tar.zst"
  [[ -f "${final_tarball}" ]] || die "Docker build did not produce expected tarball: ${final_tarball}"
  sign_tarball "${final_tarball}"
  printf 'Built in container and signed on host: %s (%s.sig)\n' "${final_tarball}" "${final_tarball}"
}

stage_runtimes() {
  local stage_root="$1"
  mkdir -p "${stage_root}/runtime/ruby-${RUBY_VERSION}" "${stage_root}/runtime/node-${NODE_MAJOR}"

  if [[ -n "${RUNTIME_RUBY_DIR:-}" && -d "${RUNTIME_RUBY_DIR}" ]]; then
    cp -a "${RUNTIME_RUBY_DIR}/." "${stage_root}/runtime/ruby-${RUBY_VERSION}/"
  elif [[ -d "/opt/fonex-omni/runtime/ruby-${RUBY_VERSION}" ]]; then
    cp -a "/opt/fonex-omni/runtime/ruby-${RUBY_VERSION}/." "${stage_root}/runtime/ruby-${RUBY_VERSION}/"
  else
    die "Prebuilt Ruby ${RUBY_VERSION} runtime not found; set RUNTIME_RUBY_DIR or install into /opt/fonex-omni/runtime/ruby-${RUBY_VERSION}"
  fi

  if [[ -n "${RUNTIME_NODE_DIR:-}" && -d "${RUNTIME_NODE_DIR}" ]]; then
    cp -a "${RUNTIME_NODE_DIR}/." "${stage_root}/runtime/node-${NODE_MAJOR}/"
  elif [[ -d "/opt/fonex-omni/runtime/node-${NODE_MAJOR}" ]]; then
    cp -a "/opt/fonex-omni/runtime/node-${NODE_MAJOR}/." "${stage_root}/runtime/node-${NODE_MAJOR}/"
  else
    die "Prebuilt Node ${NODE_MAJOR} runtime not found; set RUNTIME_NODE_DIR or install into /opt/fonex-omni/runtime/node-${NODE_MAJOR}"
  fi
}

build_chatwoot() {
  local src_root="$1"
  local rel_dir="$2"
  local dest="${rel_dir}/chatwoot"
  require_cmd bundle
  mkdir -p "${dest}"

  # Anchor excludes to ./ so nested folders (e.g. app/javascript/dashboard/api/enterprise/) are kept
  tar -C "${src_root}/chatwoot" \
    --exclude='./.git' \
    --exclude='./enterprise' \
    --exclude='./tmp' \
    --exclude='./log' \
    --exclude='./node_modules' \
    --exclude='./spec' \
    --exclude='./vendor/bundle' \
    --exclude='./.env' \
    --exclude='./.env.*' \
    -cf - . | tar -C "${dest}" -xf -

  (
    cd "${dest}"
    # Chatwoot's .nvmrc requires Node 24 for frontend asset compilation when building assets
    if command -v pnpm >/dev/null 2>&1; then
      pnpm install --frozen-lockfile
    elif command -v corepack >/dev/null 2>&1; then
      corepack enable
      pnpm install --frozen-lockfile
    else
      die "pnpm is required to install Chatwoot frontend dependencies before assets:precompile"
    fi
    bundle config set --local deployment 'true'
    bundle config set --local path 'vendor/bundle'
    bundle config set --local without 'development test'
    bundle install --jobs 4 --retry 3
    RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 DISABLE_ENTERPRISE=true CW_EDITION=ce \
      bundle exec rails assets:precompile
    rm -rf node_modules tmp/cache
  )
}

build_omni_web_in_repo() {
  local src_root="$1"
  local dest_dir="$2"
  require_cmd npm
  mkdir -p "${dest_dir}"

  # omni-web imports ../widget/src, so build it inside the archived repo tree (never an isolated copy)
  (
    cd "${src_root}/omni-web"
    npm ci
    npm run build
  )
  cp -a "${src_root}/omni-web/dist/." "${dest_dir}/"
}

build_widget_in_repo() {
  local src_root="$1"
  local dest_dir="$2"
  require_cmd npm
  mkdir -p "${dest_dir}"

  (
    cd "${src_root}/widget"
    npm ci
    npm run build
  )
  cp -a "${src_root}/widget/dist/." "${dest_dir}/"
}

build_node_service() {
  local src_dir="$1"
  local dest_dir="$2"
  require_cmd npm
  mkdir -p "${dest_dir}"

  (
    cd "${src_dir}"
    npm ci
    npm run build
  )
  cp -a "${src_dir}/dist" "${dest_dir}/dist"
  cp -a "${src_dir}/package.json" "${dest_dir}/package.json"
  if [[ -f "${src_dir}/package-lock.json" ]]; then
    cp -a "${src_dir}/package-lock.json" "${dest_dir}/package-lock.json"
  fi
  (
    cd "${dest_dir}"
    npm ci --omit=dev
  )
}

build_omni_ai() {
  local src_root="$1"
  local rel_dir="$2"
  local dest="${rel_dir}/omni-ai"
  require_cmd "python${PYTHON_VERSION}"
  mkdir -p "${dest}/wheels"

  local build_venv
  build_venv="$(mktemp -d)"
  BUILD_TMP_DIRS+=("${build_venv}")
  "python${PYTHON_VERSION}" -m venv "${build_venv}"
  "${build_venv}/bin/pip" install --quiet "pip==${PIP_PIN}" "wheel==${WHEEL_PIN}"

  local constraints="${CONSTRAINTS_FILE}"
  if [[ -z "${constraints}" && -f "${src_root}/omni-ai/constraints.txt" ]]; then
    constraints="${src_root}/omni-ai/constraints.txt"
  fi

  if [[ -n "${constraints}" && -f "${constraints}" ]]; then
    "${build_venv}/bin/pip" wheel --require-hashes -c "${constraints}" \
      --wheel-dir "${dest}/wheels" "${src_root}/omni-ai"
  else
    "${build_venv}/bin/pip" wheel --wheel-dir "${dest}/wheels" "${src_root}/omni-ai"
  fi

  cp -a "${src_root}/omni-ai/app" "${dest}/app"
  cp -a "${src_root}/omni-ai/pyproject.toml" "${dest}/pyproject.toml"
  if [[ -d "${src_root}/omni-ai/alembic" ]]; then
    cp -a "${src_root}/omni-ai/alembic" "${dest}/alembic"
  fi
  if [[ -f "${src_root}/omni-ai/alembic.ini" ]]; then
    cp -a "${src_root}/omni-ai/alembic.ini" "${dest}/alembic.ini"
  fi
  if [[ -n "${constraints}" && -f "${constraints}" ]]; then
    cp -a "${constraints}" "${dest}/constraints.txt"
  fi
  find "${dest}" -type d -name '__pycache__' -exec rm -rf {} +
}

build_keycloak() {
  local rel_dir="$1"
  local dest="${rel_dir}/keycloak"
  mkdir -p "${dest}"

  if [[ -n "${KEYCLOAK_DIST_DIR:-}" && -d "${KEYCLOAK_DIST_DIR}" ]]; then
    cp -a "${KEYCLOAK_DIST_DIR}/." "${dest}/"
    if [[ -x "${dest}/bin/kc.sh" ]]; then
      "${dest}/bin/kc.sh" build --db=postgres --http-relative-path=/auth
    fi
  else
    die "Keycloak distribution not found; set KEYCLOAK_DIST_DIR to an unpacked Keycloak ${KEYCLOAK_MAJOR}.x directory"
  fi
}

stage_installer() {
  local src_root="$1"
  local rel_dir="$2"
  mkdir -p "${rel_dir}/installer"
  cp -a "${src_root}/installer/." "${rel_dir}/installer/"
}

stage_full_build() {
  local src_root="$1"
  local stage_root="$2"
  local rel_dir="${stage_root}/releases/${VERSION}"
  mkdir -p "${rel_dir}"

  stage_runtimes "${stage_root}"
  export PATH="${stage_root}/runtime/ruby-${RUBY_VERSION}/bin:${stage_root}/runtime/node-${NODE_MAJOR}/bin:${PATH}"

  build_chatwoot "${src_root}" "${rel_dir}"
  build_widget_in_repo "${src_root}" "${rel_dir}/widget"
  build_omni_web_in_repo "${src_root}" "${rel_dir}/web"
  build_omni_ai "${src_root}" "${rel_dir}"
  build_node_service "${src_root}/omni-flows" "${rel_dir}/omni-flows"
  build_node_service "${src_root}/omni-voice" "${rel_dir}/omni-voice"
  build_keycloak "${rel_dir}"
  stage_installer "${src_root}" "${rel_dir}"
}

generate_manifest() {
  local stage_root="$1"
  local manifest_path="${stage_root}/manifest.json"
  local built_at
  built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  ENTRIES_TMP="$(mktemp)"
  SIZES_TMP="$(mktemp)"

  # Single find -printf pass for all regular file sizes
  (
    cd "${stage_root}"
    find . -type f ! -path './manifest.json' -printf '%P\t%s\n' | LC_ALL=C sort
  ) > "${SIZES_TMP}"

  # Batch-hash all regular files in deterministic order
  local hashes_tmp
  hashes_tmp="$(mktemp)"
  BUILD_TMP_DIRS+=("${hashes_tmp}")
  (
    cd "${stage_root}"
    find . -type f ! -path './manifest.json' -print0 \
      | LC_ALL=C sort -z \
      | xargs -0 -r sha256sum
  ) > "${hashes_tmp}"

  paste <(awk -F'\t' '{print $1 "\t" $2}' "${SIZES_TMP}") \
        <(awk '{print $1}' "${hashes_tmp}") \
    | awk -F'\t' '{print $1 "\t" $3 "\t" $2}' > "${ENTRIES_TMP}"

  jq -Rn \
    --arg version "${VERSION}" \
    --arg git_commit "${GIT_COMMIT}" \
    --arg built_at "${built_at}" \
    --arg target_os "${TARGET_OS}" \
    --arg ruby "${RUBY_VERSION}" \
    --arg node "${NODE_MAJOR}" \
    --arg python "${PYTHON_VERSION}" \
    '
    [inputs | select(length > 0) | split("\t") | {path: .[0], sha256: .[1], size_bytes: (.[2] | tonumber)}] as $files
    | {
      schema_version: 1,
      product: "fonex-omni",
      version: $version,
      git_commit: $git_commit,
      built_at: $built_at,
      target_os: $target_os,
      runtimes: {
        ruby: $ruby,
        node: $node,
        python: $python
      },
      services: {
        chatwoot: ("releases/" + $version + "/chatwoot"),
        omni_web: ("releases/" + $version + "/web"),
        widget: ("releases/" + $version + "/widget"),
        omni_ai: ("releases/" + $version + "/omni-ai"),
        omni_flows: ("releases/" + $version + "/omni-flows"),
        omni_voice: ("releases/" + $version + "/omni-voice"),
        keycloak: ("releases/" + $version + "/keycloak"),
        installer: ("releases/" + $version + "/installer")
      },
      files: $files
    }' < "${ENTRIES_TMP}" > "${manifest_path}"
}

sign_tarball() {
  local tarball="$1"
  local sig_file="${tarball}.sig"
  local trusted_comment="fonex-omni release ${VERSION}"

  if [[ "${NO_PASSPHRASE}" == "true" ]]; then
    minisign -S -s "${SIGNING_KEY_FILE}" -m "${tarball}" -x "${sig_file}" -t "${trusted_comment}" </dev/null >/dev/null
  elif [[ -n "${PASSPHRASE_FILE}" ]]; then
    [[ -f "${PASSPHRASE_FILE}" && -r "${PASSPHRASE_FILE}" ]] || die "Passphrase file not readable: ${PASSPHRASE_FILE}"
    minisign -S -s "${SIGNING_KEY_FILE}" -m "${tarball}" -x "${sig_file}" -t "${trusted_comment}" < "${PASSPHRASE_FILE}" >/dev/null
  elif [[ -n "${SIGNING_PASSWORD_VALUE}" ]]; then
    minisign -S -s "${SIGNING_KEY_FILE}" -m "${tarball}" -x "${sig_file}" -t "${trusted_comment}" <<< "${SIGNING_PASSWORD_VALUE}" >/dev/null
  else
    minisign -S -s "${SIGNING_KEY_FILE}" -m "${tarball}" -x "${sig_file}" -t "${trusted_comment}"
  fi
}

main() {
  parse_args "$@"
  validate_version "${VERSION}"

  if [[ "${UNSIGNED_ONLY}" != "true" ]]; then
    if [[ -z "${SIGNING_KEY_FILE}" ]]; then
      die "Missing signing key: set RELEASE_SIGNING_KEY_FILE or pass --signing-key <path>"
    fi
    if [[ ! -f "${SIGNING_KEY_FILE}" || ! -r "${SIGNING_KEY_FILE}" ]]; then
      die "Signing key file not found or not readable: ${SIGNING_KEY_FILE}"
    fi
  fi

  mkdir -p "${OUTPUT_DIR}"

  if [[ -n "${RELEASE_GIT_COMMIT:-}" ]]; then
    GIT_COMMIT="${RELEASE_GIT_COMMIT}"
  fi

  if [[ "${USE_DOCKER}" == "true" ]]; then
    extract_git_source
    build_in_docker
    return 0
  fi

  require_cmd tar
  require_cmd zstd
  require_cmd jq
  require_cmd sha256sum
  if [[ "${UNSIGNED_ONLY}" != "true" ]]; then
    require_cmd minisign
  fi

  STAGE_ROOT="$(mktemp -d)"

  if [[ -n "${PREBUILT_DIR}" ]]; then
    [[ -d "${PREBUILT_DIR}" ]] || die "Prebuilt directory not found: ${PREBUILT_DIR}"
    cp -a "${PREBUILT_DIR}/." "${STAGE_ROOT}/"
  else
    extract_git_source
    stage_full_build "${SOURCE_DIR}" "${STAGE_ROOT}"
  fi

  [[ -d "${STAGE_ROOT}/runtime/ruby-${RUBY_VERSION}" ]] || die "Missing bundled runtime/ruby-${RUBY_VERSION}"
  [[ -d "${STAGE_ROOT}/runtime/node-${NODE_MAJOR}" ]] || die "Missing bundled runtime/node-${NODE_MAJOR}"
  [[ -d "${STAGE_ROOT}/releases/${VERSION}" ]] || die "Missing releases/${VERSION}"

  verify_runtime_versions "${STAGE_ROOT}"
  generate_manifest "${STAGE_ROOT}"

  local tmp_out
  tmp_out="$(mktemp -d)"
  BUILD_TMP_DIRS+=("${tmp_out}")
  local tmp_tarball="${tmp_out}/fonex-omni-${VERSION}.tar.zst"
  tar --sort=name --owner=0 --group=0 --numeric-owner --zstd -cf "${tmp_tarball}" -C "${STAGE_ROOT}" .

  local final_tarball="${OUTPUT_DIR}/fonex-omni-${VERSION}.tar.zst"
  if [[ "${UNSIGNED_ONLY}" == "true" ]]; then
    mv -f "${tmp_tarball}" "${final_tarball}"
    printf 'Built unsigned release: %s\n' "${final_tarball}"
    return 0
  fi

  sign_tarball "${tmp_tarball}"
  mv -f "${tmp_tarball}" "${final_tarball}"
  mv -f "${tmp_tarball}.sig" "${final_tarball}.sig"

  printf 'Built and signed release: %s (%s.sig)\n' "${final_tarball}" "${final_tarball}"
}

main "$@"
