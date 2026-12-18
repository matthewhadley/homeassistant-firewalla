#!/usr/bin/with-contenv bashio

# add date to default bashio log timestamp
declare __BASHIO_LOG_TIMESTAMP="%Y-%m-%d %T"

FIREWALLA_VERSION=$(cat VERSION)
FIREWALLA_IP="$(bashio::config 'firewalla_ip')"
FIREWALLA_PUBLIC_KEY_STRING="$(bashio::config 'public_key_string')"
FIREWALLA_PRIVATE_KEY_STRING="$(bashio::config 'private_key_string')"
FIREWALLA_HA_TOKEN="$(bashio::config 'ha_token')"
FIREWALLA_INTERVAL="$(bashio::config 'interval')"
FIREWALLA_HIDE_DEVICES_WITHOUT_IP="$(bashio::config 'hide_devices_without_ip')"
FIREWALLA_DEBUG="$(bashio::config 'debug')"
FIREWALLA_INGRESS_PORT="$(bashio::addon.ingress_port)"

export FIREWALLA_VERSION
export FIREWALLA_IP
export FIREWALLA_PUBLIC_KEY_STRING
export FIREWALLA_PRIVATE_KEY_STRING
export FIREWALLA_HA_TOKEN
export FIREWALLA_INTERVAL
export FIREWALLA_HIDE_DEVICES_WITHOUT_IP
export FIREWALLA_DEBUG
export FIREWALLA_INGRESS_PORT

bashio::log.info "Starting node service."
npm run --silent start

