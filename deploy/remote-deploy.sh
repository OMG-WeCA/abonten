#!/usr/bin/env bash

set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-/home/${DEPLOY_USER:-Maestro}/apps/abonten}"
APP_DOMAIN="${APP_DOMAIN:-abonten.net}"
TRAEFIK_DYNAMIC_DIR="/home/${DEPLOY_USER:-Maestro}/apps/traefik/config/dynamic"

cd "${DEPLOY_PATH}"

compose() {
  bash "${DEPLOY_PATH}/deploy/compose-asiri.sh" "$@"
}

# The GHCR credential arrives over SSH stdin, never in command arguments.
IFS= read -r GHCR_TOKEN
test -n "${GHCR_TOKEN}" || { echo "Missing GHCR credential on stdin" >&2; exit 1; }
test -n "${OWNER_LOWER:-}" || { echo "Missing OWNER_LOWER" >&2; exit 1; }
test -n "${IMAGE_TAG:-}" || { echo "Missing IMAGE_TAG" >&2; exit 1; }
test -n "${GHCR_USERNAME:-}" || { echo "Missing GHCR_USERNAME" >&2; exit 1; }

SHORT_SHA="${IMAGE_TAG:0:12}"
export GHCR_OWNER="${OWNER_LOWER}"
export ABONTEN_IMAGE_TAG="${SHORT_SHA}"
export ABONTEN_API_IMAGE="ghcr.io/${OWNER_LOWER}/abonten-api:${IMAGE_TAG}"
export ABONTEN_WEB_IMAGE="ghcr.io/${OWNER_LOWER}/abonten-web:${IMAGE_TAG}"

# Validate Asiri-injected Compose configuration (and pull latest secrets once) before touching running containers.
compose config --quiet
export ABONTEN_SKIP_ASIRI_PULL=1

docker logout ghcr.io >/dev/null 2>&1 || true
printf '%s' "${GHCR_TOKEN}" | docker login ghcr.io -u "${GHCR_USERNAME}" --password-stdin
unset GHCR_TOKEN

cleanup_login() {
  docker logout ghcr.io >/dev/null 2>&1 || true
}
trap cleanup_login EXIT

docker network inspect traefik >/dev/null 2>&1 || docker network create traefik

# Pull exact immutable release images before taking backup or running migrations.
compose pull api web

# Pre-deploy compressed PostgreSQL backup (abort deploy if backup fails).
mkdir -p "${DEPLOY_PATH}/backups"
chmod 700 "${DEPLOY_PATH}/backups"
BACKUP_TS="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="${DEPLOY_PATH}/backups/${BACKUP_TS}-pre-${SHORT_SHA}.dump"
compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d abonten -Fc' > "${BACKUP_FILE}"
chmod 600 "${BACKUP_FILE}"
test -s "${BACKUP_FILE}" || { echo "Pre-deploy PostgreSQL backup is empty: ${BACKUP_FILE}" >&2; rm -f "${BACKUP_FILE}"; exit 1; }
test "$(head -c 5 "${BACKUP_FILE}")" = "PGDMP" || { echo "Pre-deploy PostgreSQL backup failed header check: ${BACKUP_FILE}" >&2; rm -f "${BACKUP_FILE}"; exit 1; }
BACKUP_SHA256="$(sha256sum "${BACKUP_FILE}" | awk '{print $1}')"
echo "Saved pre-deploy database backup: ${BACKUP_FILE}"

# Keep the 10 most recent backups to protect host disk capacity.
ls -1t "${DEPLOY_PATH}/backups"/*.dump 2>/dev/null | tail -n +11 | xargs -r rm -f

# Apply versioned additive database migrations before switching live containers.
compose run --rm --no-deps -T api node dist/migrate.js run </dev/null

# Switch only api and web; leave postgres, redis, and minio untouched.
compose up -d --no-build --no-deps api web

# Atomically publish the Traefik dynamic route config for abonten.net + redirects.
mkdir -p "${TRAEFIK_DYNAMIC_DIR}"
install -m 644 "${DEPLOY_PATH}/docker/traefik/abonten.yml" "${TRAEFIK_DYNAMIC_DIR}/abonten.yml.tmp"
mv "${TRAEFIK_DYNAMIC_DIR}/abonten.yml.tmp" "${TRAEFIK_DYNAMIC_DIR}/abonten.yml"

# Wait for both application containers to report healthy.
for container in abonten-prod-api-1 abonten-prod-web-1; do
  attempts=40
  for i in $(seq 1 "${attempts}"); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${container}" 2>/dev/null || true)"
    if [ "${status}" = "healthy" ]; then
      echo "${container}: healthy"
      break
    fi
    if [ "${i}" -eq "${attempts}" ]; then
      echo "${container} did not become healthy (status: ${status})" >&2
      docker logs --tail 100 "${container}" >&2 || true
      exit 1
    fi
    sleep 3
  done
done

# Verify loopback endpoints directly on the host.
curl --fail --silent --show-error http://127.0.0.1:3302/health >/dev/null
curl --fail --silent --show-error http://127.0.0.1:3303/_container/health >/dev/null

# Record immutable image digests and release metadata for rollback and maintenance.
API_IMAGE_ID="$(docker inspect --format '{{.Image}}' abonten-prod-api-1)"
WEB_IMAGE_ID="$(docker inspect --format '{{.Image}}' abonten-prod-web-1)"
API_DIGEST_REF="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "${API_IMAGE_ID}" | awk -v p="ghcr.io/${OWNER_LOWER}/abonten-api@" 'index($0, p) == 1 { print; exit }')"
WEB_DIGEST_REF="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "${WEB_IMAGE_ID}" | awk -v p="ghcr.io/${OWNER_LOWER}/abonten-web@" 'index($0, p) == 1 { print; exit }')"

{
  printf 'ABONTEN_API_IMAGE=%q\n' "${API_DIGEST_REF:-${ABONTEN_API_IMAGE}}"
  printf 'ABONTEN_WEB_IMAGE=%q\n' "${WEB_DIGEST_REF:-${ABONTEN_WEB_IMAGE}}"
  printf 'ABONTEN_IMAGE_TAG=%q\n' "${SHORT_SHA}"
} > "${DEPLOY_PATH}/.abonten-images.env.new"
mv "${DEPLOY_PATH}/.abonten-images.env.new" "${DEPLOY_PATH}/.abonten-images.env"

python3 - "${DEPLOY_PATH}/current-release.json" "${APP_DOMAIN}" "${SHORT_SHA}" "${IMAGE_TAG}" "${API_DIGEST_REF:-${API_IMAGE_ID}}" "${WEB_DIGEST_REF:-${WEB_IMAGE_ID}}" "${BACKUP_FILE}" "${BACKUP_SHA256}" <<'PY'
import datetime, json, os, socket, sys

path, domain, short_sha, full_sha, api_img, web_img, backup_path, backup_sha = sys.argv[1:]
prev = None
if os.path.exists(path):
    try:
        prev = json.load(open(path)).get("release")
    except Exception:
        prev = None

data = {
    "target": f"https://{domain}",
    "environment": "production",
    "remoteConnectTarget": "ccp-prod",
    "host": socket.gethostname(),
    "release": short_sha,
    "commit": full_sha,
    "previousRelease": prev,
    "completedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "apiImage": api_img,
    "webImage": web_img,
    "backupPath": backup_path,
    "backupSha256": backup_sha,
    "rollbackReady": True,
}
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.replace(tmp, path)
PY

echo "Deployed Abonten ${SHORT_SHA} cleanly to https://${APP_DOMAIN}"
