# One machine, two images: QCOW2 (Proxmox, KVM) and OVA (VMware ESXi). See README.md.
#   packer init packer
#   packer build -var package=/work/fonex-omni-1.0.0.tar -var version=1.0.0 -var output=/work/image packer
#
# It starts Ubuntu's own cloud image, installs the package with "install.sh --prepare" (programs and images, no key, no
# setting, no person), and cleans up. Every key is made on the customer's machine, by "omnictl setup".

packer {
  required_plugins {
    qemu = {
      version = ">= 1.1.0"
      source  = "github.com/hashicorp/qemu"
    }
  }
}

variable "package" {
  type        = string
  description = "The archive that installer/build-package.sh made"
}

variable "version" {
  type = string
}

variable "output" {
  type        = string
  description = "A folder that does not exist yet"
}

variable "ubuntu" {
  type    = string
  default = "https://cloud-images.ubuntu.com/releases/noble/release"
}

variable "accelerator" {
  type        = string
  default     = "kvm"
  description = "kvm, or tcg on a machine without it (many hours)"
}

locals {
  # For this build only: the account goes away before the image is finished.
  password = uuidv4()
}

source "qemu" "machine" {
  iso_url      = "${var.ubuntu}/ubuntu-24.04-server-cloudimg-amd64.img"
  iso_checksum = "file:${var.ubuntu}/SHA256SUMS"
  disk_image   = true
  disk_size    = "80G"
  format       = "qcow2"
  # What was deleted on the disk takes no room in the image.
  disk_discard       = "unmap"
  disk_detect_zeroes = "unmap"
  disk_compression   = true

  accelerator = var.accelerator
  cpus        = 4
  memory      = 8192
  headless    = true
  qemuargs    = [["-cpu", var.accelerator == "kvm" ? "host" : "max"]]

  cd_label = "cidata"
  cd_content = {
    "meta-data" = "instance-id: fonex-build\n"
    "user-data" = <<-YAML
      #cloud-config
      users:
        - name: packer
          sudo: ALL=(ALL) NOPASSWD:ALL
          shell: /bin/bash
          lock_passwd: false
          plain_text_passwd: ${local.password}
      ssh_pwauth: true
    YAML
  }

  ssh_username     = "packer"
  ssh_password     = local.password
  ssh_timeout      = "20m"
  shutdown_command = "sudo bash /root/clean.sh"
  shutdown_timeout = "15m"

  output_directory = var.output
  vm_name          = "fonex-omni-${var.version}.qcow2"
}

build {
  sources = ["source.qemu.machine"]

  provisioner "file" {
    source      = var.package
    destination = "/var/tmp/package.tar"
  }

  provisioner "file" {
    source      = "${path.root}/files"
    destination = "/var/tmp"
  }

  provisioner "shell" {
    execute_command = "sudo env {{ .Vars }} bash {{ .Path }}"
    script          = "${path.root}/prepare.sh"
  }

  post-processor "shell-local" {
    inline = ["bash ${path.root}/make-ova.sh ${var.output}/fonex-omni-${var.version}.qcow2 ${var.version}"]
  }
}
