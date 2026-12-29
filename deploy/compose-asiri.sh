#!/usr/bin/env bash

set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)}"
export ASIRI_HOME="${ABONTEN_ASIRI_HOME:-${HOME}/.local/share/abonten-asiri}"
ASIRI_BIN="${ASIRI_BIN:-${HOME}/.local/bin/asiri}"
if [ ! -x "${ASIRI_BIN}" ]; then
  ASIRI_BIN="$(command -v asiri || true)"
fi

cd "${DEPLOY_PATH}"
test -x "${ASIRI_BIN}" || { echo "Missing Asiri runtime binary" >&2; exit 1; }
test -d "${ASIRI_HOME}" || { echo "Abonten Asiri runtime is not provisioned at ${ASIRI_HOME}" >&2; exit 1; }

# Reuse the last deployed image references for maintenance commands when not explicitly set.
if [ -z "${ABONTEN_API_IMAGE:-}" ] || [ -z "${ABONTEN_WEB_IMAGE:-}" ]; then
  if [ -n "${IMAGE_TAG:-}" ]; then
    GHCR_OWNER="${GHCR_OWNER:-omg-weca}"
    ABONTEN_API_IMAGE="${ABONTEN_API_IMAGE:-ghcr.io/${GHCR_OWNER}/abonten-api:${IMAGE_TAG}}"
    ABONTEN_WEB_IMAGE="${ABONTEN_WEB_IMAGE:-ghcr.io/${GHCR_OWNER}/abonten-web:${IMAGE_TAG}}"
  elif [ -f .abonten-images.env ]; then
    # Non-secret immutable image digests recorded after a verified deploy.
    # shellcheck disable=SC1091
    . ./.abonten-images.env
  fi
fi

export ABONTEN_API_IMAGE="${ABONTEN_API_IMAGE:-}"
export ABONTEN_WEB_IMAGE="${ABONTEN_WEB_IMAGE:-}"
export ABONTEN_IMAGE_TAG="${ABONTEN_IMAGE_TAG:-${IMAGE_TAG:-local}}"

# Never let inherited shell values stand in for Asiri-managed production records.
unset API_BASE_URL WEB_BASE_URL NEXT_PUBLIC_API_BASE_URL NEXT_PUBLIC_BASE_PATH \
  NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN JWT_SECRET SESSION_SECRET EMAIL_CODE_SECRET \
  DATABASE_URL REDIS_URL REDIS_PASSWORD POSTGRES_BOOTSTRAP_USER POSTGRES_BOOTSTRAP_PASSWORD \
  S3_ENDPOINT S3_BUCKET S3_REGION S3_ACCESS_KEY S3_SECRET_KEY \
  MINIO_IMAGE MINIO_ROOT_USER MINIO_ROOT_PASSWORD \
  SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS MAIL_FROM \
  AZURE_AD_TENANT_ID AZURE_AD_CLIENT_ID AZURE_AD_CLIENT_SECRET AZURE_AD_REDIRECT_URL \
  OPENAI_API_KEY OPENAI_PLANNER_MODEL OPENAI_REALTIME_MODEL OPENAI_REALTIME_ENABLED \
  RUNTIME_CONFIG

if [ "${ABONTEN_SKIP_ASIRI_PULL:-0}" != "1" ]; then
  "${ASIRI_BIN}" pull --workspace olom-dev --force </dev/null >&2
fi

exec "${ASIRI_BIN}" env --workspace olom-dev --label abonten-prod weca/abonten/prod -- \
  python3 -c '
import json, os, sys

env = dict(os.environ)
raw = env.pop("RUNTIME_CONFIG", "")
if raw:
    cfg = json.loads(raw)
    for k, v in cfg.items():
        if v is None:
            continue
        # Explicit deployment image pins and direct weca/abonten/prod/* secrets win over RUNTIME_CONFIG.
        if k in ("ABONTEN_IMAGE_TAG", "ABONTEN_API_IMAGE", "ABONTEN_WEB_IMAGE") and env.get(k):
            continue
        if k not in env or env[k] == "":
            env[k] = str(v)

cmd = [
    "docker", "compose",
    "--env-file", "/dev/null",
    "-f", "compose.production.yml",
    "-f", "compose.ccp-prod.yml",
    "-f", "compose.ccp-prod.minio.yml",
    *sys.argv[1:],
]
os.execvpe("docker", cmd, env)
' "$@"
