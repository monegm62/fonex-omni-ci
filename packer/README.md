# Fonex Omni: images for virtual machines

One build makes both: `fonex-omni-<version>.qcow2` (Proxmox, KVM) and `fonex-omni-<version>.ova` (VMware ESXi).

## Make them

You need a Linux machine with KVM, 100 GB of disk, the internet, and `packer`, `qemu-system-x86`, `qemu-utils` and `xorriso`.

    installer/build-package.sh 1.0.0 /work
    packer init packer
    packer build -var package=/work/fonex-omni-1.0.0.tar -var version=1.0.0 -var output=/work/image packer

The machine has 80 GB of disk that grows as it is used. The image holds no key, no setting and no person: each customer's machine makes
its own at the first start. Never do this on the public CI.

## Use one

1. Import it. 4 cores and 16 GB of memory are a good start. On Proxmox: `qm importdisk <number> fonex-omni-1.0.0.qcow2 <storage>`, and set
   the processor type to `host`.
2. Start it. The screen shows its address (from DHCP).
3. Sign in on that screen: `fonex-admin`, first password `fonex-omni`. You must choose a new one at once. SSH does not take passwords.
4. `sudo omnictl setup` asks what it must know. The rest is in `installer/README.md`. After a server that is gone:
   `sudo omnictl setup --restore <file> --backup-key <file>`.

A fixed address: write `/etc/netplan/50-fixed.yaml` (see netplan.io), then `sudo netplan apply`.
A bigger disk: make it bigger in the virtual machine, then `sudo growpart /dev/sda 1 && sudo resize2fs /dev/sda1` (on Proxmox maybe `vda`).

## Not done yet

These files were never built on a real machine. Before the first customer: build once, start the QCOW2 twice and compare
`/etc/machine-id`, the SSH keys and `site/.env` (all must differ), and import the OVA on ESXi.
