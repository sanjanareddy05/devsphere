#!/bin/sh
set -eu

: "${PORT:=80}"
: "${AUTH_SERVICE_URL:?AUTH_SERVICE_URL is required}"
: "${API_GATEWAY_URL:?API_GATEWAY_URL is required}"
: "${CHAT_SERVICE_URL:?CHAT_SERVICE_URL is required}"

export PORT AUTH_SERVICE_URL API_GATEWAY_URL CHAT_SERVICE_URL
envsubst '${PORT} ${AUTH_SERVICE_URL} ${API_GATEWAY_URL} ${CHAT_SERVICE_URL}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/conf.d/default.conf

exec nginx -g 'daemon off;'
