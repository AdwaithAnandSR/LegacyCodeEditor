#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENGINE_DIR="$ROOT_DIR/editor-engine"
TESTS_DIR="$ENGINE_DIR/tests"
NITRO_CPP="$ROOT_DIR/node_modules/react-native-nitro-modules/cpp"
REACT_COMMON="$ROOT_DIR/node_modules/react-native/ReactCommon"

pick_tool() {
  local tool
  for tool in "$@"; do
    if command -v "$tool" >/dev/null 2>&1; then
      command -v "$tool"
      return 0
    fi
  done
  return 1
}

if [ -n "${CC:-}" ]; then
  CC_BIN="$CC"
else
  CC_BIN="$(pick_tool cc gcc clang)" || {
    echo "No C compiler found (set CC or install cc/gcc/clang)." >&2
    exit 1
  }
fi

if [ -n "${CXX:-}" ]; then
  CXX_BIN="$CXX"
else
  CXX_BIN="$(pick_tool c++ g++ clang++)" || {
    echo "No C++ compiler found (set CXX or install c++/g++/clang++)." >&2
    exit 1
  }
fi

if [ ! -d "$NITRO_CPP" ]; then
  echo "Missing $NITRO_CPP. Run npm install first." >&2
  exit 1
fi

if [ ! -f "$REACT_COMMON/jsi/jsi/jsi.h" ]; then
  echo "Missing JSI headers under $REACT_COMMON/jsi. Run npm install first." >&2
  exit 1
fi

TMP_BASE="${TMPDIR:-/tmp}"
if [ ! -d "$TMP_BASE" ]; then
  TMP_BASE="$ROOT_DIR"
fi
BUILD_DIR="$(mktemp -d "${TMP_BASE%/}/legacy-editor-engine-tests.XXXXXX")"
trap 'rm -rf "$BUILD_DIR"' EXIT

# Flatten Nitro headers into an include root so generated specs can resolve
# <NitroModules/...> without changing the native module layout.
mkdir -p "$BUILD_DIR/NitroModules"
while IFS= read -r -d '' header; do
  name="$(basename "$header")"
  if [ ! -e "$BUILD_DIR/NitroModules/$name" ]; then
    ln -s "$header" "$BUILD_DIR/NitroModules/$name"
  fi
done < <(find "$NITRO_CPP" -type f -name '*.hpp' -print0)

TREE_SITTER_INCLUDE="$ENGINE_DIR/cpp/tree-sitter/include"
GENERATED_INCLUDE="$ENGINE_DIR/nitrogen/generated/shared/c++"

"$CC_BIN" -O3 -I"$TREE_SITTER_INCLUDE" -I"$ENGINE_DIR/cpp/tree-sitter/src" \
  -c "$ENGINE_DIR/cpp/tree-sitter/src/lib.c" -o "$BUILD_DIR/tree_sitter.o"
"$CC_BIN" -O3 -I"$TREE_SITTER_INCLUDE" \
  -c "$ENGINE_DIR/cpp/parsers/javascript/parser.c" -o "$BUILD_DIR/js_parser.o"
"$CC_BIN" -O3 -I"$TREE_SITTER_INCLUDE" \
  -c "$ENGINE_DIR/cpp/parsers/javascript/scanner.c" -o "$BUILD_DIR/js_scanner.o"
"$CC_BIN" -O3 -I"$TREE_SITTER_INCLUDE" \
  -c "$ENGINE_DIR/cpp/parsers/json/parser.c" -o "$BUILD_DIR/json_parser.o"

CXX_INCLUDES=(
  "-I$ENGINE_DIR/cpp"
  "-I$GENERATED_INCLUDE"
  "-I$TREE_SITTER_INCLUDE"
  "-I$BUILD_DIR"
  "-I$REACT_COMMON/jsi"
  "-I$REACT_COMMON"
)
CXX_FLAGS=(-O2 -std=c++20 -pthread -Wall -Wextra -Wno-unused-parameter)

"$CXX_BIN" "${CXX_FLAGS[@]}" "${CXX_INCLUDES[@]}" \
  -c "$ENGINE_DIR/cpp/SyntaxEngine.cpp" -o "$BUILD_DIR/SyntaxEngine.o"
"$CXX_BIN" "${CXX_FLAGS[@]}" "${CXX_INCLUDES[@]}" \
  -c "$TESTS_DIR/engine_tests.cpp" -o "$BUILD_DIR/engine_tests.o"

"$CXX_BIN" -pthread \
  "$BUILD_DIR/engine_tests.o" \
  "$BUILD_DIR/SyntaxEngine.o" \
  "$BUILD_DIR/tree_sitter.o" \
  "$BUILD_DIR/js_parser.o" \
  "$BUILD_DIR/js_scanner.o" \
  "$BUILD_DIR/json_parser.o" \
  -o "$BUILD_DIR/engine_tests"

"$BUILD_DIR/engine_tests"
