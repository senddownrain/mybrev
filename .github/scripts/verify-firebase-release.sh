#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

case "${1:-}" in
  dispatch)
    [[ ${GITHUB_EVENT_NAME:-} == workflow_dispatch &&
       ${GITHUB_REPOSITORY:-} == senddownrain/mybrev &&
       ${GITHUB_REF:-} == refs/heads/main ]] ||
      fail 'Dispatch the release from senddownrain/mybrev main.'
    [[ ${APPROVED_SHA:-} =~ ^[0-9a-f]{40}$ && $APPROVED_SHA == "${GITHUB_SHA:-}" ]] ||
      fail 'approved_sha must be the full lowercase SHA of the dispatched revision.'
    case "${RELEASE_TARGET:-}" in
      hosting)
        [[ -z ${PUBLISHED_CATALOG_SHA256:-} || $PUBLISHED_CATALOG_SHA256 =~ ^[0-9a-f]{64}$ ]] ||
          fail 'Provide the reviewed lowercase SHA-256 of the published catalog.'
        ;;
      firestore-rules)
        [[ -z ${PUBLISHED_CATALOG_SHA256:-} ]] || fail 'The catalog hash applies to Hosting only.'
        ;;
      *) fail 'Select hosting or firestore-rules.' ;;
    esac
    ;;
  wif)
    [[ ${FIREBASE_RELEASE_PROJECT_ID:-} == ibreviaryby ]] ||
      fail 'FIREBASE_RELEASE_PROJECT_ID must identify ibreviaryby.'
    [[ ${FIREBASE_RELEASE_WIF_PROVIDER:-} =~ ^projects/[0-9]+/locations/global/workloadIdentityPools/mybrev-github-release/providers/github$ ]] ||
      fail 'Configure the dedicated Firebase release workload identity provider.'
    ;;
  hosting-build)
    [[ ${VITE_FIREBASE_PROJECT_ID:-} == ibreviaryby ]] ||
      fail 'VITE_FIREBASE_PROJECT_ID must match the Hosting target ibreviaryby.'
    ;;
  *) fail 'Select dispatch, wif or hosting-build validation.' ;;
esac
