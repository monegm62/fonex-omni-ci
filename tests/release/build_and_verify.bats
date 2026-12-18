#!/usr/bin/env bats

# Tests for Phase 12 S1 release build and verification scripts:
#   - scripts/build-release.sh
#   - scripts/verify-release.sh

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../.." && pwd)"
  BUILD_SCRIPT="${REPO_ROOT}/scripts/build-release.sh"
  VERIFY_SCRIPT="${REPO_ROOT}/scripts/verify-release.sh"

  TEST_TMP="$(mktemp -d)"
  KEY_DIR="${TEST_TMP}/keys"
  OUT_DIR="${TEST_TMP}/out"
  STAGING_FIXTURE="${TEST_TMP}/prebuilt"
  mkdir -p "${KEY_DIR}" "${OUT_DIR}" "${STAGING_FIXTURE}"

  # Generate ephemeral unencrypted minisign key pairs for tests (never committed)
  minisign -G -W -f -p "${KEY_DIR}/release.pub" -s "${KEY_DIR}/release.key" >/dev/null 2>&1
  minisign -G -W -f -p "${KEY_DIR}/other.pub" -s "${KEY_DIR}/other.key" >/dev/null 2>&1

  # Create a minimal prebuilt fixture matching the layout in docs/phase-12-design.md §3
  # including legitimate relative symlinks (npm CLI + node_modules/.bin)
  mkdir -p \
    "${STAGING_FIXTURE}/runtime/ruby-3.4.13/bin" \
    "${STAGING_FIXTURE}/runtime/node-20/bin" \
    "${STAGING_FIXTURE}/runtime/node-20/lib/node_modules/npm/bin" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/chatwoot/engines/omni_core" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/web" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/widget" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/omni-ai" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/dist" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/node_modules/sample" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/node_modules/.bin" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/omni-voice/dist" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/keycloak" \
    "${STAGING_FIXTURE}/releases/1.0.0-test/installer"

  printf 'ruby 3.4.13\n' > "${STAGING_FIXTURE}/runtime/ruby-3.4.13/VERSION"
  printf 'v20.18.0\n' > "${STAGING_FIXTURE}/runtime/node-20/VERSION"
  # Executable runtime stubs: the build asks the bundled interpreters for their real versions
  make_stub "${STAGING_FIXTURE}/runtime/ruby-3.4.13/bin/ruby" \
    'case "$*" in *configure_args*) printf "%s" "${FAKE_RUBY_CONFIGURE_ARGS:---prefix=/opt/fonex-omni/runtime/ruby-3.4.13 --enable-load-relative --enable-shared}" ;; *) printf "3.4.13" ;; esac'
  make_stub "${STAGING_FIXTURE}/runtime/node-20/bin/node" 'printf "v20.18.0\n"'
  printf '#!/usr/bin/env node\n' > "${STAGING_FIXTURE}/runtime/node-20/lib/node_modules/npm/bin/npm-cli.js"
  ln -s ../lib/node_modules/npm/bin/npm-cli.js "${STAGING_FIXTURE}/runtime/node-20/bin/npm"
  printf 'chatwoot-fixture\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/chatwoot/REVISION"
  printf '<!doctype html><title>Fonex Omni</title>\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/web/index.html"
  printf 'console.log("widget");\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/widget/widget.js"
  printf 'omni-ai-fixture\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/omni-ai/WHEEL_OK"
  printf 'console.log("flows");\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/dist/server.js"
  printf '#!/usr/bin/env node\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/node_modules/sample/cli.js"
  ln -s ../sample/cli.js "${STAGING_FIXTURE}/releases/1.0.0-test/omni-flows/node_modules/.bin/sample"
  printf 'console.log("voice");\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/omni-voice/dist/server.js"
  printf 'keycloak-26.0\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/keycloak/VERSION"
  # Real Keycloak distributions ship version.txt as e.g. "Keycloak - Version 26.0.7"
  printf 'Keycloak - Version 26.0.7\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/keycloak/version.txt"
  printf '# installer placeholder\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/installer/README.md"
}

make_stub() {
  printf '#!/usr/bin/env bash\n%s\n' "$2" > "$1"
  chmod +x "$1"
}

teardown() {
  rm -rf "${TEST_TMP}"
}

build_fixture_tarball() {
  RELEASE_SIGNING_KEY_FILE="${KEY_DIR}/release.key" \
    bash "${BUILD_SCRIPT}" \
      --version "1.0.0-test" \
      --output-dir "${OUT_DIR}" \
      --prebuilt-dir "${STAGING_FIXTURE}" \
      --no-passphrase
}

@test "build_in_docker never references the signing key, passphrase or minisign" {
  local body
  body="$(sed -n '/^build_in_docker() {$/,/^}$/p' "${BUILD_SCRIPT}")"
  [ -n "${body}" ]
  [[ "${body}" == *"docker"* ]]
  run grep -nE 'SIGNING_KEY_FILE|PASSPHRASE_FILE|SIGNING_PASSWORD_VALUE|RELEASE_SIGNING|minisign|sign_tarball' <<< "${body}"
  [ "${status}" -ne 0 ]
}

@test "build-release.sh fails clearly when signing key env/flag is missing" {
  run env -u RELEASE_SIGNING_KEY_FILE bash "${BUILD_SCRIPT}" \
    --version "1.0.0-test" \
    --output-dir "${OUT_DIR}" \
    --prebuilt-dir "${STAGING_FIXTURE}"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"signing key"* ]] || [[ "${output}" == *"RELEASE_SIGNING_KEY_FILE"* ]]
}

@test "build-release.sh fails clearly when signing key file does not exist" {
  run env RELEASE_SIGNING_KEY_FILE="${KEY_DIR}/does-not-exist.key" \
    bash "${BUILD_SCRIPT}" \
      --version "1.0.0-test" \
      --output-dir "${OUT_DIR}" \
      --prebuilt-dir "${STAGING_FIXTURE}"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"not found"* ]] || [[ "${output}" == *"readable"* ]]
}

@test "build-release.sh rejects invalid version strings (path traversal / unsafe chars)" {
  run env RELEASE_SIGNING_KEY_FILE="${KEY_DIR}/release.key" \
    bash "${BUILD_SCRIPT}" \
      --version "../evil" \
      --output-dir "${OUT_DIR}" \
      --prebuilt-dir "${STAGING_FIXTURE}" \
      --no-passphrase
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Invalid version"* ]]
}

@test "build-release.sh produces signed tar.zst with valid relative symlinks and verify-release.sh passes" {
  run build_fixture_tarball
  [ "${status}" -eq 0 ]

  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"
  local sig="${tarball}.sig"
  [ -f "${tarball}" ]
  [ -f "${sig}" ]

  local extract_dir="${TEST_TMP}/inspect"
  mkdir -p "${extract_dir}"
  tar --zstd -xf "${tarball}" -C "${extract_dir}"

  local manifest="${extract_dir}/manifest.json"
  [ -f "${manifest}" ]

  [ "$(jq -r '.schema_version' "${manifest}")" = "1" ]
  [ "$(jq -r '.product' "${manifest}")" = "fonex-omni" ]
  [ "$(jq -r '.version' "${manifest}")" = "1.0.0-test" ]
  [ "$(jq -r '.target_os' "${manifest}")" = "ubuntu-24.04" ]
  [ "$(jq -r '.runtimes.ruby' "${manifest}")" = "3.4.13" ]
  [ "$(jq -r '.runtimes.node' "${manifest}")" = "20.18.0" ]
  [ "$(jq -r '.runtimes.python' "${manifest}")" = "3.12" ]
  [ "$(jq -r '.runtimes.keycloak' "${manifest}")" = "26.0.7" ]
  [ "$(jq -r '.services | keys | length' "${manifest}")" -eq 8 ]
  [ "$(jq -r '.files | length' "${manifest}")" -eq 15 ]

  # Verify script passes including legitimate ../ relative symlinks and --extract-to
  local verified_out="${TEST_TMP}/verified-tree"
  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/release.pub" --extract-to "${verified_out}"
  [ "${status}" -eq 0 ]
  [[ "${output}" == *"OK"* ]]
  [ -f "${verified_out}/manifest.json" ]
  [ -L "${verified_out}/runtime/node-20/bin/npm" ]
  [ -L "${verified_out}/releases/1.0.0-test/omni-flows/node_modules/.bin/sample" ]
}

@test "verify-release.sh fails when using the wrong public key" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"

  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/other.pub"
  [ "${status}" -ne 0 ]
}

@test "verify-release.sh fails when tarball bytes are tampered" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"

  printf '\x00' >> "${tarball}"
  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Signature"* ]] || [[ "${output}" == *"signature"* ]]
}

@test "verify-release.sh fails when a file inside the tarball is tampered (even if re-signed)" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"
  local work="${TEST_TMP}/tamper-file"
  mkdir -p "${work}"
  tar --zstd -xf "${tarball}" -C "${work}"

  printf 'console.log("tampered");\n' > "${work}/releases/1.0.0-test/omni-flows/dist/server.js"

  local tampered="${TEST_TMP}/tampered.tar.zst"
  tar --zstd -cf "${tampered}" -C "${work}" .
  minisign -S -s "${KEY_DIR}/release.key" -m "${tampered}" -x "${tampered}.sig" </dev/null >/dev/null 2>&1

  run bash "${VERIFY_SCRIPT}" "${tampered}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Checksum mismatch"* ]] || [[ "${output}" == *"SHA-256"* ]]
}

@test "verify-release.sh fails when an unlisted file is injected into the tarball" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"
  local work="${TEST_TMP}/inject-file"
  mkdir -p "${work}"
  tar --zstd -xf "${tarball}" -C "${work}"

  printf 'evil\n' > "${work}/releases/1.0.0-test/injected.txt"

  local injected="${TEST_TMP}/injected.tar.zst"
  tar --zstd -cf "${injected}" -C "${work}" .
  minisign -S -s "${KEY_DIR}/release.key" -m "${injected}" -x "${injected}.sig" </dev/null >/dev/null 2>&1

  run bash "${VERIFY_SCRIPT}" "${injected}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Unlisted"* ]] || [[ "${output}" == *"extra"* ]]
}

@test "verify-release.sh fails when a manifest-listed file is missing from the tarball" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"
  local work="${TEST_TMP}/missing-file"
  mkdir -p "${work}"
  tar --zstd -xf "${tarball}" -C "${work}"

  rm -f "${work}/releases/1.0.0-test/widget/widget.js"

  local missing="${TEST_TMP}/missing.tar.zst"
  tar --zstd -cf "${missing}" -C "${work}" .
  minisign -S -s "${KEY_DIR}/release.key" -m "${missing}" -x "${missing}.sig" </dev/null >/dev/null 2>&1

  run bash "${VERIFY_SCRIPT}" "${missing}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Missing"* ]] || [[ "${output}" == *"missing"* ]]
}

@test "verify-release.sh rejects absolute and relative escaping symlinks" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"

  # Absolute escaping symlink
  local work_abs="${TEST_TMP}/symlink-abs"
  mkdir -p "${work_abs}"
  tar --zstd -xf "${tarball}" -C "${work_abs}"
  ln -s /etc/passwd "${work_abs}/releases/1.0.0-test/escape-abs"
  local bad_abs="${TEST_TMP}/symlink-abs.tar.zst"
  tar --zstd -cf "${bad_abs}" -C "${work_abs}" .
  minisign -S -s "${KEY_DIR}/release.key" -m "${bad_abs}" -x "${bad_abs}.sig" </dev/null >/dev/null 2>&1
  run bash "${VERIFY_SCRIPT}" "${bad_abs}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Unsafe symlink"* ]]

  # Relative escaping symlink (../../../../etc/passwd escapes release root)
  local work_rel="${TEST_TMP}/symlink-rel"
  mkdir -p "${work_rel}"
  tar --zstd -xf "${tarball}" -C "${work_rel}"
  ln -s ../../../../etc/passwd "${work_rel}/releases/1.0.0-test/escape-rel"
  local bad_rel="${TEST_TMP}/symlink-rel.tar.zst"
  tar --zstd -cf "${bad_rel}" -C "${work_rel}" .
  minisign -S -s "${KEY_DIR}/release.key" -m "${bad_rel}" -x "${bad_rel}.sig" </dev/null >/dev/null 2>&1
  run bash "${VERIFY_SCRIPT}" "${bad_rel}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Unsafe symlink"* ]]
}

@test "build-release.sh rejects mismatched Keycloak major version" {
  printf 'Keycloak - Version 25.0.0\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/keycloak/version.txt"
  run build_fixture_tarball
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"mismatch"* ]]
}

# --- Phase 12 S1 take-over fixes (items 1-11) -------------------------------------------------

make_source_copy_without_git() {
  local src="$1"
  mkdir -p "${src}/scripts" "${src}/omni-ai"
  cp "${BUILD_SCRIPT}" "${src}/scripts/build-release.sh"
}

@test "inner docker run (RELEASE_GIT_COMMIT set) builds from the current dir without .git" {
  local src="${TEST_TMP}/nogit-src"
  make_source_copy_without_git "${src}"
  cd "${src}"
  run env -u RUNTIME_RUBY_DIR RELEASE_GIT_COMMIT=0123456789abcdef \
    bash scripts/build-release.sh --version 1.0.0-test --output-dir "${OUT_DIR}" --unsigned-only --allow-unhashed
  [ "${status}" -ne 0 ]
  [[ "${output}" != *"Invalid git ref"* ]]
  # It got past source resolution and into staging (no runtimes are given in this test)
  [[ "${output}" == *"Prebuilt Ruby"* ]]
}

@test "full build stops when omni-ai/constraints.txt is missing unless --allow-unhashed" {
  local src="${TEST_TMP}/nogit-src"
  make_source_copy_without_git "${src}"
  cd "${src}"
  run env RELEASE_GIT_COMMIT=0123456789abcdef \
    bash scripts/build-release.sh --version 1.0.0-test --output-dir "${OUT_DIR}" --unsigned-only
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"omni-ai/constraints.txt"* ]]
  [[ "${output}" == *"--allow-unhashed"* ]]
}

@test "build_chatwoot runs with build-only Node 24 first on PATH and never touches runtime/node-20/bin" {
  local stubs="${TEST_TMP}/stubs" n24="${TEST_TMP}/node24" stage="${TEST_TMP}/stage"
  local src="${TEST_TMP}/cw-src" log="${TEST_TMP}/cw.log"
  mkdir -p "${stubs}" "${n24}/bin" "${stage}/runtime/node-20/bin" "${stage}/releases/1.0.0-test" "${src}/chatwoot"
  printf 'source "https://rubygems.org"\n' > "${src}/chatwoot/Gemfile"
  make_stub "${n24}/bin/node" 'printf "v24.22.1\n"'
  make_stub "${n24}/bin/corepack" 'printf "corepack %s node=%s\n" "$*" "$(node -v)" >> "${LOG}"'
  make_stub "${stage}/runtime/node-20/bin/node" 'printf "v20.18.0\n"'
  make_stub "${stubs}/bundle" 'printf "bundle %s node=%s\n" "$*" "$(node -v)" >> "${LOG}"'
  local before
  before="$(ls -A "${stage}/runtime/node-20/bin")"

  run env LOG="${log}" RUNTIME_NODE_BUILD_DIR="${n24}" \
    PATH="${stubs}:${stage}/runtime/node-20/bin:${PATH}" \
    bash -c 'source "$1"; VERSION=1.0.0-test; build_chatwoot "$2" "$3"' _ \
      "${BUILD_SCRIPT}" "${src}" "${stage}/releases/1.0.0-test"
  [ "${status}" -eq 0 ]

  grep -q '^corepack pnpm install --frozen-lockfile node=v24.22.1$' "${log}"
  run grep -q 'corepack enable' "${log}"
  [ "${status}" -ne 0 ]
  grep 'bundle exec rails assets:precompile' "${log}" | grep -q 'node=v24.22.1'
  [ "$(ls -A "${stage}/runtime/node-20/bin")" = "${before}" ]
}

@test "build_chatwoot stops when the build-only Node 24 runtime is missing or not Node 24" {
  local src="${TEST_TMP}/cw-src" n24="${TEST_TMP}/node24"
  mkdir -p "${src}/chatwoot" "${TEST_TMP}/rel" "${n24}/bin"
  run env -u RUNTIME_NODE_BUILD_DIR \
    bash -c 'source "$1"; VERSION=1.0.0-test; build_chatwoot "$2" "$3"' _ "${BUILD_SCRIPT}" "${src}" "${TEST_TMP}/rel"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"RUNTIME_NODE_BUILD_DIR"* ]]

  make_stub "${n24}/bin/node" 'printf "v20.18.0\n"'
  run env RUNTIME_NODE_BUILD_DIR="${n24}" \
    bash -c 'source "$1"; VERSION=1.0.0-test; build_chatwoot "$2" "$3"' _ "${BUILD_SCRIPT}" "${src}" "${TEST_TMP}/rel"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"Node 24"* ]]
}

@test "verify-release.sh --extract-to refuses a non-empty dir and fills an empty one" {
  build_fixture_tarball
  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"

  local occupied="${TEST_TMP}/occupied"
  mkdir -p "${occupied}"
  printf 'keep\n' > "${occupied}/keep.txt"
  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/release.pub" --extract-to "${occupied}"
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"not empty"* ]]
  [ -f "${occupied}/keep.txt" ]
  [ ! -e "${occupied}/manifest.json" ]

  local empty="${TEST_TMP}/empty-target"
  mkdir -p "${empty}"
  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/release.pub" --extract-to "${empty}"
  [ "${status}" -eq 0 ]
  [ -f "${empty}/manifest.json" ]
  [ -L "${empty}/runtime/node-20/bin/npm" ]
}

# A git repo holding only the build script, and a fake `docker` that records its arguments and
# writes an unsigned tarball into whatever host dir is mounted at /out.
setup_docker_stub_repo() {
  DOCKER_REPO="${TEST_TMP}/repo"
  DOCKER_STUBS="${TEST_TMP}/docker-stubs"
  DOCKER_ARGS_LOG="${TEST_TMP}/docker-args.log"
  mkdir -p "${DOCKER_REPO}/scripts" "${DOCKER_STUBS}"
  cp "${BUILD_SCRIPT}" "${DOCKER_REPO}/scripts/build-release.sh"
  git -C "${DOCKER_REPO}" init -q
  git -C "${DOCKER_REPO}" add .
  git -C "${DOCKER_REPO}" -c user.name=test -c user.email=test@example.invalid commit -q -m init
  make_stub "${DOCKER_STUBS}/docker" '
printf "%s\n" "$@" > "${DOCKER_ARGS_LOG}"
out=""; ver=""; prev=""
for a in "$@"; do
  if [[ "${prev}" == "-v" && "${a}" == *":/out" ]]; then out="${a%:/out}"; fi
  if [[ "${prev}" == "--version" ]]; then ver="${a}"; fi
  prev="${a}"
done
printf "fake-release\n" > "${out}/fonex-omni-${ver}.tar.zst"'
}

@test "--docker: failed host signing leaves no unsigned tarball and no .sig" {
  setup_docker_stub_repo
  printf 'not a minisign key\n' > "${KEY_DIR}/broken.key"
  run env PATH="${DOCKER_STUBS}:${PATH}" DOCKER_ARGS_LOG="${DOCKER_ARGS_LOG}" \
    bash "${DOCKER_REPO}/scripts/build-release.sh" --docker --version 1.0.0-test \
      --output-dir "${OUT_DIR}" --signing-key "${KEY_DIR}/broken.key" --no-passphrase --allow-unhashed
  [ "${status}" -ne 0 ]
  [ -f "${DOCKER_ARGS_LOG}" ]
  [ -z "$(ls -A "${OUT_DIR}")" ]
}

@test "--docker: host signs, then moves tarball + .sig together; the key never reaches docker" {
  setup_docker_stub_repo
  run env PATH="${DOCKER_STUBS}:${PATH}" DOCKER_ARGS_LOG="${DOCKER_ARGS_LOG}" \
    bash "${DOCKER_REPO}/scripts/build-release.sh" --docker --version 1.0.0-test \
      --output-dir "${OUT_DIR}" --signing-key "${KEY_DIR}/release.key" --no-passphrase --allow-unhashed
  [ "${status}" -eq 0 ]
  [ "$(ls -A "${OUT_DIR}" | LC_ALL=C sort | tr '\n' ' ')" = "fonex-omni-1.0.0-test.tar.zst fonex-omni-1.0.0-test.tar.zst.sig " ]
  minisign -V -p "${KEY_DIR}/release.pub" -m "${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst" >/dev/null
  run grep -F "${KEY_DIR}" "${DOCKER_ARGS_LOG}"
  [ "${status}" -ne 0 ]
}

@test "build-release.sh stops when the bundled Ruby was not built with --enable-load-relative" {
  export FAKE_RUBY_CONFIGURE_ARGS="--prefix=/opt/x --enable-shared"
  run build_fixture_tarball
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"--enable-load-relative"* ]]
}

@test "build-release.sh stops when a shebang points into a temporary build path" {
  printf '#!%s/runtime/ruby-3.4.13/bin/ruby\nputs 1\n' "${STAGING_FIXTURE}" \
    > "${STAGING_FIXTURE}/releases/1.0.0-test/chatwoot/rake-binstub"
  run build_fixture_tarball
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"shebang"* ]]
  [[ "${output}" == *"rake-binstub"* ]]
}

@test "build-release.sh stops when a bundled runtime executable is missing" {
  rm -f "${STAGING_FIXTURE}/runtime/node-20/bin/node"
  run build_fixture_tarball
  [ "${status}" -ne 0 ]
  [[ "${output}" == *"node-20/bin/node"* ]]
}

@test "manifest binds size and sha256 by file name, even with tab/newline/backslash in names" {
  local weird=$'we\tird\nna\\me.txt'
  printf 'w\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/web/${weird}"
  printf 'longer content\n' > "${STAGING_FIXTURE}/releases/1.0.0-test/web/a-first.txt"
  run build_fixture_tarball
  [ "${status}" -eq 0 ]

  local tarball="${OUT_DIR}/fonex-omni-1.0.0-test.tar.zst"
  local inspect="${TEST_TMP}/inspect-weird"
  mkdir -p "${inspect}"
  tar --zstd -xf "${tarball}" -C "${inspect}"
  local expected_sha
  expected_sha="$(sha256sum < "${STAGING_FIXTURE}/releases/1.0.0-test/web/${weird}" | cut -c1-64)"
  [ "$(jq -r --arg p "releases/1.0.0-test/web/${weird}" '[.files[] | select(.path == $p)] | length' "${inspect}/manifest.json")" -eq 1 ]
  [ "$(jq -r --arg p "releases/1.0.0-test/web/${weird}" '.files[] | select(.path == $p) | .sha256' "${inspect}/manifest.json")" = "${expected_sha}" ]
  [ "$(jq -r --arg p "releases/1.0.0-test/web/${weird}" '.files[] | select(.path == $p) | .size_bytes' "${inspect}/manifest.json")" -eq 2 ]
  [ "$(jq -r '.files[] | select(.path == "releases/1.0.0-test/web/a-first.txt") | .size_bytes' "${inspect}/manifest.json")" -eq 15 ]

  run bash "${VERIFY_SCRIPT}" "${tarball}" --pubkey "${KEY_DIR}/release.pub"
  [ "${status}" -eq 0 ]
}
