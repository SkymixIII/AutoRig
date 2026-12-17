#!/bin/sh
cd "$(dirname "$0")"
node serve.mjs || echo "Node.js est requis : https://nodejs.org"
