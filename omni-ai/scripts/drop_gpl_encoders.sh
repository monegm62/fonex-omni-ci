#!/bin/sh
# The `av` package brings FFmpeg (LGPL) together with x264 and x265, two video encoders under the GPL, which we may not
# ship in a closed product. We only read sound. FFmpeg's own library asks for them when it is loaded, so each one is
# replaced by an empty library with the same name, whose functions do nothing. Needs gcc and binutils.
#   drop_gpl_encoders.sh <folder of the installed packages>
set -eu
libs=$1/av.libs
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
for encoder in x264 x265; do
  file=$(ls "$libs"/lib$encoder-*.so*)
  name=$(basename "$file")
  # What anybody in av.libs asks of it. x264_levels is a table, not a function: empty, too.
  for user in "$libs"/lib*.so*; do nm -D --undefined-only "$user"; done | awk '{print $2}' | grep "^${encoder}_" | sort -u >"$work/names"
  [ -s "$work/names" ] || { echo "nobody asks for $name: look at the new version of av" >&2; exit 1; }
  awk '/_levels$/ {print "const char " $1 "[4096] = {0};"; next} {print "void *" $1 "(void) { return 0; }"}' "$work/names" >"$work/empty.c"
  gcc -shared -fPIC -O2 -Wl,-soname,"$name" -o "$work/empty.so" "$work/empty.c"
  cat "$work/empty.so" >"$file"
  echo "$name: $(wc -l <"$work/names") names, no code"
done
