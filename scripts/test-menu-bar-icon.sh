#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT
source scripts/macos-build-env.sh
macos_check_toolchain
xcrun swiftc ${swift_flags[@]+"${swift_flags[@]}"} -O -parse-as-library -framework Cocoa desktop/MenuBarIcon.swift desktop/MenuBarIconTests.swift -o "$temporary/menu-bar-icon-tests"
"$temporary/menu-bar-icon-tests" "$@"
