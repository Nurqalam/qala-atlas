#!/usr/bin/env bash
# Operator entrypoints. Run only after independent acceptance. No SSH, system
# installs, daemon/firewall edits, prune, or automatic deletion of prior data.
set -Eeuo pipefail
umask 077
APP=/opt/qala-atlas
DATA=/var/lib/qala-atlas
CONFIG=/etc/qala-atlas
NAME=qala-atlas-node
PORT=3000
VERSION=0.29.0
BUNDLE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
ACTION=${1:-help}
shift || true
fail() { printf '%s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "Required command unavailable: $1 (nothing installed)."; }
safe_path() {
  local target=$1 cursor=/ part
  [[ "$target" = /* && "$target" != / ]] || fail 'An absolute non-root path is required.'
  IFS=/ read -ra parts <<< "$target"
  for part in "${parts[@]}"; do
    [[ -z "$part" ]] && continue
    [[ "$part" != . && "$part" != .. ]] || fail 'Unsafe path component.'
    cursor=${cursor%/}/$part
    [[ ! -L "$cursor" ]] || fail "Redirected path refused: $cursor"
  done
}
managed() {
  for target in "$APP" "$DATA" "$CONFIG"; do safe_path "$target"; done
  [[ -f "$APP/.qala-managed-v1" && $(cat "$APP/.qala-managed-v1") = qala-standalone-node-v1 ]] || fail 'Installation marker absent; refusing an existing foreign target.'
}
docker_ready() { need docker; docker info >/dev/null; }
port_free() { ! ss -Hln "sport = :$PORT" | grep -q . || fail "Port $PORT is already occupied."; }
space_ok() { (( $(df -Pk "$1" | awk 'NR==2 {print $4}') >= 1048576 )) || fail 'At least 1 GiB free space is required before writing.'; }
container_exists() { docker container inspect "$NAME" >/dev/null 2>&1; }
owned_container() {
  docker container inspect "$NAME" | python3 -c 'import sys,json; d=json.load(sys.stdin)[0]; m={x["Destination"]:x["Source"] for x in d["Mounts"]}; assert d["Config"]["Labels"].get("org.qala.managed")=="standalone-node-v1"; assert m.get("/var/lib/qala-atlas")=="/var/lib/qala-atlas"; assert m.get("/etc/qala-atlas")=="/etc/qala-atlas"' || fail 'Container ownership/mounts mismatch; no action taken.'
}
current() {
  managed; safe_path "$APP/current.json"; [[ -f "$APP/current.json" ]] || fail 'No selected release.'
  IMAGE=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["profile"]=="standalone-node-v1" and d["schemaVersion"]==1 and d["version"]==sys.argv[2]; print(d["image"])' "$APP/current.json" "$VERSION")
  CURRENT_SOURCE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sourceTreeSha256"])' "$APP/current.json")
  [[ "$CURRENT_SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Bad selected source identity.'
  [[ $(docker image inspect "$IMAGE" --format '{{.Id}}') = $(cat "$APP/releases/$CURRENT_SOURCE/image-id.txt") ]] || fail 'Selected image tag has moved.'
}
release_verify() {
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --mount "type=bind,src=$BUNDLE,dst=/bundle,readonly" node:24.22.3-bookworm-slim \
    node /bundle/server/verify-release.mjs /bundle
}
readonly_preflight() {
  need docker; need python3; need ss; need df; need realpath; need flock
  [[ $(uname -s) = Linux && $(uname -m) = x86_64 ]] || fail 'Supported gate requires Linux x86_64.'
  docker version --format '{{.Server.Version}}'
  docker info --format '{{.OSType}} {{.Architecture}}'
  printf '%s\n' '-- target presence (no writes) --'
  for target in "$APP" "$DATA" "$CONFIG"; do safe_path "$target"; if [[ -e "$target" ]]; then printf 'PRESENT %s\n' "$target"; else printf 'ABSENT %s\n' "$target"; fi; done
  df -Pk /opt /var/lib /etc
  ss -Hln "sport = :$PORT"
  docker ps -a --filter "name=^/${NAME}$" --format '{{.Names}} {{.Status}}'
  printf '%s\n' 'PRECHECK_ONLY: no Compose required; firewall, DNS, external 80/443 and HTTPS are not asserted.'
}
case "$ACTION" in
  help|-h|--help)
    printf '%s\n' "QALA $VERSION: preflight | stage | check | setup EMAIL | start | status | stop | recover-lock | backup ABS_ZIP | validate ABS_ZIP | restore ABS_ZIP ABS_NEW_TARGET | update ABS_BACKUP | rollback ABS_BACKUP"
    exit 0;;
  preflight) readonly_preflight; exit 0;;
  status)
    docker_ready
    if container_exists; then owned_container; docker inspect --format '{{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}unavailable{{end}} image={{.Image}}' "$NAME"; else printf '%s\n' 'STOPPED: no application container'; fi
    exit 0;;
esac
[[ $EUID -eq 0 ]] || fail 'Installation operations require an operator with root access.'
need python3; need ss; need flock; need df; docker_ready
for target in "$APP" "$DATA" "$CONFIG"; do safe_path "$target"; done
# A single scope-specific host lock serializes stage/setup/start/maintenance.
exec 9>/run/lock/qala-atlas-node-v1.lock
flock -n 9 || fail 'Another QALA installation operation is active.'
case "$ACTION" in
  stage)
    (( $(df -Pk /var/lib | awk 'NR==2 {print $4}') >= 4194304 )) || fail 'At least 4 GiB free disk required.'
    VERIFIED=$(release_verify)
    SOURCE=$(printf '%s' "$VERIFIED" | python3 -c 'import json,sys; print(json.load(sys.stdin)["sourceTreeSha256"])')
    [[ "$SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Bad source identity.'
    if [[ -e "$APP" ]]; then managed; else [[ ! -e "$DATA" && ! -e "$CONFIG" ]] || fail 'Foreign data/config targets already exist; stage refused.'; mkdir -m 700 "$APP"; printf '%s\n' qala-standalone-node-v1 > "$APP/.qala-managed-v1"; fi
    mkdir -p -m 700 "$APP/releases"
    RELEASE=$APP/releases/$SOURCE
    if [[ -e "$RELEASE" ]]; then
      [[ -f "$RELEASE/verified.json" ]] || fail 'Incomplete existing stage preserved; select a new verified bundle.'
      printf '%s\n' 'Already staged; original stage preserved.'
      exit 0
    fi
    mkdir -m 700 "$RELEASE"
    # Docker never sees Windows node_modules, old artifacts, state or secrets.
    IMAGE=qala-atlas:$VERSION-${SOURCE:0:16}
    docker build --pull --build-arg "SOURCE_TREE_SHA256=$SOURCE" --tag "$IMAGE" "$BUNDLE" 2>&1 | tee "$RELEASE/build.log"
    docker image inspect "$IMAGE" --format '{{.Id}}' > "$RELEASE/image-id.txt"
    python3 - "$RELEASE/verified.json" "$SOURCE" "$IMAGE" "$VERSION" <<'PY'
import json,sys,datetime
with open(sys.argv[1],'x') as f: json.dump({'format':'qala-stage-v1','sourceTreeSha256':sys.argv[2],'image':sys.argv[3],'version':sys.argv[4],'profile':'standalone-node-v1','schemaVersion':1,'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat()},f)
PY
    printf '%s\n' "STAGED $RELEASE" 'Run check before setup. No application was started.';;
  check)
    managed
    [[ -f "$BUNDLE/server/RELEASE.json" ]] || fail 'Use the exact verified bundle.'
    SOURCE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sourceTreeSha256"])' "$BUNDLE/server/RELEASE.json")
    [[ "$SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Bad source identity.'
    RELEASE=$APP/releases/$SOURCE
    [[ -f "$RELEASE/verified.json" ]] || fail 'Release is not staged.'
    IMAGE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["image"])' "$RELEASE/verified.json")
    [[ $(docker image inspect "$IMAGE" --format '{{index .Config.Labels "org.qala.source-tree-sha256"}}') = "$SOURCE" ]] || fail 'Image/source mismatch.'
    [[ $(docker image inspect "$IMAGE" --format '{{.Id}}') = $(cat "$RELEASE/image-id.txt") ]] || fail 'Image tag has moved.'
    docker run --rm --network none --read-only "$IMAGE" node --version
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,size=2g "$IMAGE" node tests/standalone-http-smoke.mjs --state /tmp/qala-test --output /tmp/qala-proof 2>&1 | tee "$RELEASE/linux-check.log"
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,size=2g "$IMAGE" node tests/standalone-archive-smoke.mjs --portable --directory /tmp/qala-archive-test 2>&1 | tee "$RELEASE/linux-archive-check.log"
    printf '%s\n' "$SOURCE" > "$RELEASE/linux-check.pass"
    printf '%s\n' 'LINUX_IMAGE_GATE_PASS (inspect the recorded suite counts and exit code).';;
  setup)
    managed; EMAIL=${1:-}; [[ -n "$EMAIL" && "$EMAIL" != *$'\n'* ]] || fail 'setup requires the first administrator email/login.'
    SOURCE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sourceTreeSha256"])' "$BUNDLE/server/RELEASE.json")
    [[ "$SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Bad source identity.'
    RELEASE=$APP/releases/$SOURCE
    [[ -f "$RELEASE/linux-check.pass" && $(cat "$RELEASE/linux-check.pass") = "$SOURCE" ]] || fail 'Exact Linux image check required.'
    if [[ -f "$APP/current.json" ]]; then
      current
      [[ -f "$CONFIG/.qala-instance-v1" && -f "$DATA/application.sqlite" ]] || fail 'Existing installation is incomplete; inspect preserved state.'
      printf '%s\n' 'ALREADY_CONFIGURED: password, principal, rights, data and selected image preserved.'
      exit 0
    fi
    port_free; space_ok /var/lib
    IMAGE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["image"])' "$RELEASE/verified.json")
    [[ $(docker image inspect "$IMAGE" --format '{{.Id}}') = $(cat "$RELEASE/image-id.txt") ]] || fail 'Candidate image tag has moved.'
    if [[ -e "$DATA" || -e "$CONFIG" ]]; then
      [[ -d "$DATA" && -d "$CONFIG" && -f "$CONFIG/.qala-instance-v1" && $(cat "$CONFIG/.qala-instance-v1") = "$SOURCE" ]] || fail 'Initial setup refuses an existing foreign target. Partial attempts are preserved.'
      safe_path "$CONFIG/config.json"
      [[ -f "$CONFIG/config.json" ]] || fail 'Own incomplete setup lacks configuration; inspect rather than replacing it.'
    else
      mkdir -m 700 "$DATA" "$CONFIG"
      chown 1000:1000 "$DATA" "$CONFIG"
      printf '%s\n' "$SOURCE" > "$CONFIG/.qala-instance-v1"
      printf '%s\n' '{"transport":"loopback","baseUrl":"http://127.0.0.1:3000","host":"0.0.0.0","port":3000}' > "$CONFIG/config.json"
      chown 1000:1000 "$CONFIG/config.json"; chmod 600 "$CONFIG/config.json"
    fi
    docker run --rm -it --network none --cap-drop ALL --security-opt no-new-privileges \
      --mount "type=bind,src=$DATA,dst=/var/lib/qala-atlas" --mount "type=bind,src=$CONFIG,dst=/etc/qala-atlas,readonly" \
      "$IMAGE" node scripts/standalone-bootstrap.mjs --data /var/lib/qala-atlas --email "$EMAIL"
    cp -- "$RELEASE/verified.json" "$APP/current.json"
    printf '%s\n' 'SETUP_COMPLETE: admin password entered interactively; service remains stopped. Run start.';;
  start)
    current; port_free
    if container_exists; then owned_container; [[ $(docker inspect --format '{{.State.Status}}' "$NAME") = exited ]] || fail 'Container already exists/runs; inspect status.'; docker start "$NAME" >/dev/null
    else
      docker run -d --name "$NAME" --label org.qala.managed=standalone-node-v1 \
        --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges \
        --pids-limit 256 --memory 3g --cpus 2 --tmpfs /tmp:rw,nosuid,noexec,size=256m \
        --publish "127.0.0.1:$PORT:3000" \
        --mount "type=bind,src=$DATA,dst=/var/lib/qala-atlas" \
        --mount "type=bind,src=$CONFIG,dst=/etc/qala-atlas,readonly" "$IMAGE" >/dev/null
    fi
    docker inspect --format '{{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{end}}' "$NAME"
    printf '%s\n' 'Loopback URL http://127.0.0.1:3000 — inspect health/readiness and login through an SSH tunnel.';;
  stop)
    managed
    if container_exists; then owned_container; docker stop --time 30 "$NAME"; else printf '%s\n' 'Already stopped.'; fi;;
  recover-lock)
    if [[ -f "$APP/current.json" ]]; then current
    else
      managed
      [[ -f "$CONFIG/.qala-instance-v1" ]] || fail 'No known setup attempt exists.'
      SOURCE=$(cat "$CONFIG/.qala-instance-v1")
      [[ "$SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Unknown partial setup source.'
      RELEASE=$APP/releases/$SOURCE
      [[ -f "$RELEASE/linux-check.pass" && $(cat "$RELEASE/linux-check.pass") = "$SOURCE" ]] || fail 'Partial setup has no checked release.'
      IMAGE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["image"])' "$RELEASE/verified.json")
      [[ $(docker image inspect "$IMAGE" --format '{{.Id}}') = $(cat "$RELEASE/image-id.txt") ]] || fail 'Partial setup image changed.'
    fi
    [[ -f "$CONFIG/.qala-instance-v1" ]] || fail 'Missing known installation marker.'
    if container_exists; then owned_container; [[ $(docker inspect --format '{{.State.Running}}' "$NAME") = false ]] || fail 'Application is still running.'; fi
    RUNNING=$(docker ps -q)
    if [[ -n "$RUNNING" ]]; then
      # Inspect every running mount: another name is not permission to race data.
      docker inspect $RUNNING | python3 -c 'import sys,json; containers=json.load(sys.stdin); assert not any(m.get("Source")=="/var/lib/qala-atlas" for c in containers for m in c.get("Mounts",[])), "A running container still mounts QALA data"' || fail 'A running container still mounts this data root.'
    fi
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --env QALA_CONFIRMED_OFFLINE=1 \
      --mount "type=bind,src=$DATA,dst=/var/lib/qala-atlas" --mount "type=bind,src=$CONFIG,dst=/etc/qala-atlas" \
      "$IMAGE" node server/recover-offline-lock.mjs;;
  backup|validate|restore)
    current
    if container_exists; then owned_container; [[ $(docker inspect --format '{{.State.Running}}' "$NAME") = false ]] || fail 'Stop QALA before maintenance.'; fi
    ARCHIVE=${1:-}; [[ "$ARCHIVE" = /* && "$ARCHIVE" != / ]] || fail 'Explicit absolute archive path required.'
    safe_path "$ARCHIVE"; safe_path "$(dirname "$ARCHIVE")"
    [[ "$ARCHIVE" != "$DATA"/* && "$ARCHIVE" != "$APP"/* && "$ARCHIVE" != "$CONFIG"/* ]] || fail 'Archive must be outside application/data/config.'
    if [[ "$ACTION" = backup ]]; then
      [[ ! -e "$ARCHIVE" ]] || fail 'Existing archive is never replaced.'
      space_ok "$(dirname "$ARCHIVE")"
      docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
        --mount "type=bind,src=$DATA,dst=/var/lib/qala-atlas" --mount "type=bind,src=$(dirname "$ARCHIVE"),dst=/backup" \
        "$IMAGE" node scripts/standalone-archive.mjs backup --source /var/lib/qala-atlas --output "/backup/$(basename "$ARCHIVE")"
    elif [[ "$ACTION" = validate ]]; then
      docker run --rm --network none --mount "type=bind,src=$(dirname "$ARCHIVE"),dst=/backup,readonly" "$IMAGE" node scripts/standalone-archive.mjs validate --archive "/backup/$(basename "$ARCHIVE")"
    else
      TARGET=${2:-}; [[ "$TARGET" = /var/lib/qala-atlas-restored-* && ! -e "$TARGET" ]] || fail 'Restore target must be a NEW /var/lib/qala-atlas-restored-NAME directory.'
      safe_path "$TARGET"
      # New target is published by the tool under a dedicated parent mount.
      docker run --rm --user 0:0 --network none --cap-drop ALL --security-opt no-new-privileges \
        --mount "type=bind,src=$(dirname "$ARCHIVE"),dst=/backup,readonly" --mount type=bind,src=/var/lib,dst=/restore-parent \
        "$IMAGE" node scripts/standalone-archive.mjs restore --archive "/backup/$(basename "$ARCHIVE")" --target "/restore-parent/$(basename "$TARGET")"
      chown -R 1000:1000 "$TARGET"
      printf '%s\n' 'RESTORED_NEW_TARGET: original data remains selected and unchanged; inspect/rebind explicitly while stopped.'
    fi;;
  update|rollback)
    current
    if container_exists; then owned_container; [[ $(docker inspect --format '{{.State.Running}}' "$NAME") = false ]] || fail 'Stop QALA before changing code.'; fi
    BACKUP=${1:-}; [[ "$BACKUP" = /* && ! -e "$BACKUP" ]] || fail 'A new absolute backup file is required before code change.'
    safe_path "$BACKUP"; safe_path "$(dirname "$BACKUP")"
    space_ok "$(dirname "$BACKUP")"
    [[ "$BACKUP" != "$DATA"/* && "$BACKUP" != "$APP"/* && "$BACKUP" != "$CONFIG"/* ]] || fail 'Backup must be outside application/data/config.'
    if [[ "$ACTION" = update ]]; then
      SOURCE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sourceTreeSha256"])' "$BUNDLE/server/RELEASE.json")
    else
      [[ -f "$APP/previous.json" ]] || fail 'No previous compatible Node release exists. Cloudflare 0.26 is another profile; rollback refused.'
      SOURCE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sourceTreeSha256"])' "$APP/previous.json")
    fi
    [[ "$SOURCE" =~ ^[a-f0-9]{64}$ ]] || fail 'Bad candidate source identity.'
    [[ "$SOURCE" != "$CURRENT_SOURCE" ]] || { printf '%s\n' 'ALREADY_SELECTED: no code/data changes.'; exit 0; }
    RELEASE=$APP/releases/$SOURCE
    [[ -f "$RELEASE/linux-check.pass" && $(cat "$RELEASE/linux-check.pass") = "$SOURCE" ]] || fail 'Exact staged Linux image check required.'
    python3 - "$RELEASE/verified.json" "$APP/current.json" "$VERSION" <<'PY'
import json,sys
a,b=[json.load(open(p)) for p in sys.argv[1:3]]
assert a['profile']==b['profile']=='standalone-node-v1' and a['schemaVersion']==b['schemaVersion']==1 and a['version']==b['version']==sys.argv[3], 'No explicit compatible rollback/update profile/schema'
PY
    NEXT_IMAGE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["image"])' "$RELEASE/verified.json")
    [[ $(docker image inspect "$NEXT_IMAGE" --format '{{.Id}}') = $(cat "$RELEASE/image-id.txt") ]] || fail 'Candidate image tag has moved.'
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
      --mount "type=bind,src=$DATA,dst=/var/lib/qala-atlas" --mount "type=bind,src=$(dirname "$BACKUP"),dst=/backup" \
      "$IMAGE" node scripts/standalone-archive.mjs backup --source /var/lib/qala-atlas --output "/backup/$(basename "$BACKUP")"
    docker run --rm --network none --mount "type=bind,src=$(dirname "$BACKUP"),dst=/backup,readonly" "$IMAGE" node scripts/standalone-archive.mjs validate --archive "/backup/$(basename "$BACKUP")"
    if container_exists; then docker rename "$NAME" "$NAME-preserved-${CURRENT_SOURCE:0:16}-$(date -u +%Y%m%d%H%M%S)"; fi
    cp -- "$APP/current.json" "$APP/previous.json.next"
    cp -- "$RELEASE/verified.json" "$APP/current.json.next"
    mv -- "$APP/previous.json.next" "$APP/previous.json"
    mv -- "$APP/current.json.next" "$APP/current.json"
    printf '%s\n' 'CODE_SELECTED_WHILE_STOPPED: data preserved, fresh backup validated, previous container preserved. Run start/status.';;
  *) fail 'Unknown command; use help.';;
esac
