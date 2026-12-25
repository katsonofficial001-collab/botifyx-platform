#!/bin/bash
mkdir -p "${DATA_DIR:-/data}"
exec node /app/src/server.js
