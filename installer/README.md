# Fonex Omni: install and run it on your own server

You need one empty server. It needs no internet: everything is in the package.

| | At least | Better |
|---|---|---|
| System | Ubuntu Server 24.04, 64 bit (Intel or AMD) | |
| Processor | 4 cores | 8 cores |
| Memory | 8 GB | 16 GB |
| Free disk | 40 GB | 200 GB |

In a virtual machine set the processor type to `host`. Ports 80 and 443 must be free. The clock must be right.

## Install

1. Copy `fonex-omni-<version>.tar` and `fonex-omni-<version>.tar.sha256` to the server.
2. Run:

       sha256sum -c fonex-omni-<version>.tar.sha256
       tar -xf fonex-omni-<version>.tar
       cd fonex-omni-<version>

   Now the next part, "Is the package ours?". Then:

       sudo bash install.sh

3. It asks for the name (or address) of the server, the e-mail address and the name of the owner, and the certificate.
   Then it works alone.
4. At the end it shows the address and the first password. **The password is shown once.** You choose your own at the first sign-in.

Did it stop? Read the last lines, repair that, and start the same command again. It goes on and keeps every key. Was the name wrong?
Start it again with the right `--name`.
The log is `/var/log/fonex-omni/install.log`. There is no password in it.

Without questions:

    sudo bash install.sh --name support.example.com --owner-email owner@example.com --owner-name "Owner Name" --certificate letsencrypt

All options: `bash install.sh --help`.

### Is the package ours?

The `.sha256` file only shows that the copy is whole. A signed package shows who made it. You get our key `package.pub` **by another way
than the package** (for example by mail from the person you know). Before `install.sh`, in the folder of the package:

    openssl pkeyutl -verify -pubin -inkey /path/to/package.pub -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
    sha256sum -c --quiet --strict SHA256SUMS

The first must say `Signature Verified Successfully`, the second must say nothing. Otherwise do not start `install.sh`, and call us.
The file `package.pub` inside the package proves nothing: who changes a package can also change that file.

## The first steps after it

1. **Copy the key of the backups off the server**: `/home/fonex/.fonex-omni-backup.key`. Without it nobody can open a backup.
2. **Name and certificate.** The server starts with a self-signed certificate, so the browser warns. For a real one:

   | You have | Command |
   |---|---|
   | a name that the internet knows, and port 80 is open to the internet | `sudo omnictl certificate letsencrypt you@example.com` (renews itself) |
   | your own certificate | `sudo omnictl certificate own site.crt site.key` (with its chain, PEM, no password on the key) |

   Another name later: `sudo omnictl address support.example.com`. Do the certificate again after it. Everybody signs in again.
3. **License.** In the product: Workspaces Hub, the card License. Send us the Installation ID, then upload the file that you get.
4. **Mail.** `sudo omnictl mail` is for "Forgot password?" and for everything that has no mail server of its own. The mail server of
   the product and of each company can also be set in the product.
5. **A second place for the backups**: `sudo omnictl backup-to /mnt/backup` (a mounted folder) or
   `sudo omnictl backup-to user@host:/folder`. A backup on the same server does not help when the server is gone.
6. **Look**: `sudo omnictl check` says what is not good yet.

## Every day

| Command | Does |
|---|---|
| `sudo omnictl status` | version, services, what needs help |
| `sudo omnictl health` | looks at everything once |
| `sudo omnictl logs omni-core` | what a service writes |
| `sudo omnictl restart omni-core` | starts one service again; without a name: all |
| `sudo omnictl backup` | a backup now, and a test of it |
| `sudo omnictl new-password` | the owner lost the password: a new one-time one |
| `sudo omnictl size apply` | the server got more cores or memory |
| `omnictl help` | all commands |

A backup is made and tested every night. Alerts look at the server every 5 minutes.

## Update

    sudo omnictl update fonex-omni-<new version>.tar

**Only this way.** `omnictl` knows our key since the installation and refuses a package with another one, before anything of it runs.
Never start `install.sh` of a newer package on a server that has the product. An update needs free disk, about four times the archive.

The new version is checked before the old one goes away. If it does not work, the old one comes back by itself.
Most updates take about a minute without the site. `sudo omnictl rollback` goes back later. If it must also bring the old database
back, it says so, and what was written since then is only in a file.
If the power goes off in the middle of an update, the old version comes back at the next start (or: `sudo omnictl repair`).
An update changes PostgreSQL, Redis, Keycloak and nginx only if its notes say so.

## Go back to a backup, on the same server

    sudo omnictl backups
    sudo omnictl restore latest
    sudo omnictl repeat-erases run

Everything newer than the backup is lost. The last command deletes again the people who were deleted after the backup.

## The server is gone

You need a backup file, the key of the backups, and the package of the same version or a newer one. On a new, empty server:

    sudo bash install.sh --restore fonex-20300101-020000.tar.enc --backup-key fonex-omni-backup.key

Settings, keys, people and data come back. Then lead the name to the new server, and run `sudo omnictl repeat-erases run`.

## Take it away

| Command | Goes away | Stays |
|---|---|---|
| `sudo omnictl uninstall` | the services and images | all data, settings, keys and backups. `install.sh` brings it back |
| `sudo omnictl uninstall --delete-data` | also all data, settings and keys | the backups and their key |
| `sudo omnictl uninstall --delete-data --delete-backups` | everything | nothing |

If `omnictl` is gone, `sudo bash installer/uninstall.sh` in the folder of the package does the same.
It asks you to type the name of the server. Docker and the account `fonex` stay.

## Good to know

- Everything is in `/home/fonex/fonex-omni-deploy`. `site/.env` has the keys. Never give it away, and never make new keys for a
  server that has data: the data could not be read any more.
- Who has the account `fonex` can do everything on the server. It has no password.
- Only the ports 80 and 443 are open. The firewall `ufw` does not stop ports that Docker opens: use a firewall in front if only some
  networks may come in.
- The server checks itself on 127.0.0.1. So also look from another computer whether the name leads to it.
- Do not edit `site/nginx.conf` or `site/docker-compose.site.yml`: each update writes them again.
- Without internet these do not work: Let's Encrypt, WhatsApp, Facebook and Instagram, AI models outside your network, and the
  transcription of voice notes (its model is loaded from the internet at the first note).

## For us: how the package is made

    installer/build-package.sh 1.0.0 /work --sign /safe/package.key

It needs Docker, the internet and about 40 GB, and takes the last commit. Never do it on the public CI. The package holds the images,
the programs for Ubuntu and one commit with the scripts and migrations: no history, no documents, no settings, no data.
With `--sign`, a server takes updates only with the same signature. Images for virtual machines: `packer/README.md`.
Tests: `bash installer/tests/run.sh` (no Docker needed), and `installer/tests/whole.sh` with real images, only on a machine that is
thrown away.
