#!/usr/bin/env bash
# Makes the image for VMware ESXi out of the one for KVM, beside it. Needs qemu-img and tar.
#   packer/make-ova.sh <image.qcow2> <version>
set -Eeuo pipefail
IMAGE=${1:?image.qcow2} VERSION=${2:?version}
NAME="fonex-omni-$VERSION"
DIR=$(cd "$(dirname "$IMAGE")" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
IMAGE="$DIR/$(basename "$IMAGE")"
W=$(mktemp -d "$DIR/.ova.XXXXXX")
trap 'rm -rf -- "${W:?}"' EXIT
qemu-img convert -O vmdk -o subformat=streamOptimized,adapter_type=lsilogic "$IMAGE" "$W/$NAME-disk1.vmdk"
bytes=$(qemu-img info --output=json "$IMAGE" | sed -n 's/.*"virtual-size": *\([0-9]*\).*/\1/p' | sort -n | tail -1)
sed -e "s/__NAME__/$NAME/g; s/__VERSION__/$VERSION/g; s/__BYTES__/$bytes/g; s/__FILE_SIZE__/$(stat -c %s "$W/$NAME-disk1.vmdk")/g" \
  "$HERE/files/machine.ovf" >"$W/$NAME.ovf"
cd "$W"
for file in "$NAME.ovf" "$NAME-disk1.vmdk"; do echo "SHA256($file)= $(sha256sum "$file" | cut -d' ' -f1)"; done >"$NAME.mf"
# VMware wants the description first, and this kind of tar.
tar --format=ustar --owner=0 --group=0 -cf "$DIR/$NAME.ova" "$NAME.ovf" "$NAME.mf" "$NAME-disk1.vmdk"
cd "$DIR"
sha256sum "$(basename "$IMAGE")" "$NAME.ova" >"$NAME.sha256"
echo "$DIR/$NAME.ova"
