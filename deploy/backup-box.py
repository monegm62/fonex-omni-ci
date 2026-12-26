#!/usr/bin/env python3
"""The head of a backup that opens with a backup password (docs/backup-screen-design.md).

  backup-box.py start <work folder> <server key file>   owner's half as JSON on stdin: makes file.key and head.json
  backup-box.py finish <file> <work folder>             seals the finished file and writes its head
  backup-box.py key <file> <server key file> <out>      the file key, with the key of the server
  backup-box.py password <file> <out>                   the file key, with the password from the terminal or stdin
  backup-box.py facts <file>                            the head as JSON; fails for a backup without one

Python's own library and the openssl command, nothing else.
"""
import base64
import getpass
import hashlib
import hmac
import json
import os
import subprocess
import sys
import tempfile
import time
import unicodedata

HEAD = 4096
MAGIC = b"fonex-backup 2\n"
LABEL = b"fonex-backup 2 file key"
# X25519 halves as openssl reads them (RFC 8410).
PRIVATE = bytes.fromhex("302e020100300506032b656e04220420")
PUBLIC = bytes.fromhex("302a300506032b656e032100")
b64 = lambda data: base64.b64encode(data).decode()


class Refused(Exception):
    pass


def raw(text, size):
    data = base64.b64decode(str(text), validate=True)
    if len(data) != size:
        raise ValueError("size")
    return data


def openssl(*args, data=b""):
    done = subprocess.run(["openssl", *args], input=data, capture_output=True)
    if done.returncode:
        raise Refused("openssl: " + args[0])
    return done.stdout


def in_file(folder, name, data):
    path = os.path.join(folder, name)
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as out:
        out.write(data)
    return path


def public_of(private):
    return openssl("pkey", "-inform", "DER", "-pubout", "-outform", "DER", data=PRIVATE + private)[-32:]


def shared_key(private, other, one_time, owner):
    """The key of one file, as text: HKDF of what the two halves have in common."""
    with tempfile.TemporaryDirectory() as folder:
        mine = in_file(folder, "mine", PRIVATE + private)
        theirs = in_file(folder, "theirs", PUBLIC + other)
        secret = openssl("pkeyutl", "-derive", "-keyform", "DER", "-inkey", mine, "-peerform", "DER", "-peerkey", theirs)
    mixed = hmac.new(one_time + owner, secret, hashlib.sha256).digest()
    return hmac.new(mixed, LABEL + b"\x01", hashlib.sha256).hexdigest()


def with_server_key(key_file, data, *way):
    return openssl("enc", "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-md", "sha256", "-a", "-A",
                   "-pass", "file:" + key_file, *way, data=data)


def check_of(key):
    return hashlib.sha256(b"fonex-backup check " + key.encode()).hexdigest()


def seal(secret, head, path):
    """Over the head without the seal, and over everything after it."""
    fields = {name: head[name] for name in head if name != "seal"}
    mac = hmac.new(secret, json.dumps(fields, sort_keys=True, separators=(",", ":")).encode(), hashlib.sha256)
    with open(path, "rb") as data:
        data.seek(HEAD)
        while block := data.read(1 << 20):
            mac.update(block)
    return mac.hexdigest()


def read_head(path):
    with open(path, "rb") as data:
        start = data.read(HEAD)
    if not start.startswith(MAGIC):
        raise Refused("this backup has no backup password")
    head = json.loads(start[len(MAGIC):])
    # Read from outside: a wrong size must not take all the memory.
    kdf = [head["n"], head["r"], head["p"]]
    if any(type(value) is not int for value in kdf) or not (1 < kdf[0] <= 1 << 20 and 0 < kdf[1] <= 16 and 0 < kdf[2] <= 16):
        raise ValueError("kdf")
    return head


def pair(password, salt, n, r, p):
    """The private half and the seal secret. The app does the same (Omni::RecoveryPassword)."""
    text = unicodedata.normalize("NFC", password.strip(" ")).encode()
    out = hashlib.scrypt(text, salt=salt, n=n, r=r, p=p, dklen=64, maxmem=(1 << 31) - 1)
    return out[:32], out[32:]


def ask():
    if sys.stdin.isatty():
        return getpass.getpass("Backup password: ")
    return sys.stdin.readline().rstrip("\r\n")


def start(work, key_file):
    owner = json.load(sys.stdin)
    public = raw(owner["public"], 32)
    secret = raw(owner["seal"], 32)
    raw(owner["salt"], 32)
    one_time = os.urandom(32)
    half = public_of(one_time)
    key = shared_key(one_time, public, half, public)
    in_file(work, "file.key", key.encode())
    in_file(work, "seal.key", secret)
    in_file(work, "head.json", json.dumps({
        "made_at": int(time.time()), "chosen_at": str(owner["chosen_at"])[:40], "salt": owner["salt"], "public": owner["public"],
        "n": int(owner["n"]), "r": int(owner["r"]), "p": int(owner["p"]), "one_time": b64(half), "check": check_of(key),
        "server_key": with_server_key(key_file, key.encode(), "-salt").decode(),
    }).encode())


def finish(path, work):
    with open(os.path.join(work, "head.json"), encoding="utf-8") as data:
        head = json.load(data)
    with open(os.path.join(work, "seal.key"), "rb") as data:
        head["seal"] = seal(data.read(), head, path)
    text = MAGIC + json.dumps(head).encode()
    if len(text) >= HEAD:
        raise Refused("the head is too long")
    with open(path, "r+b") as out:
        out.write(text.ljust(HEAD - 1) + b"\n")


def with_key(path, key_file, out):
    head = read_head(path)
    key = with_server_key(key_file, str(head["server_key"]).encode(), "-d").decode("ascii", "replace")
    if not hmac.compare_digest(check_of(key), str(head["check"])):
        raise Refused("the key of this server is another one")
    in_file(os.path.dirname(out), os.path.basename(out), key.encode())


def with_password(path, out):
    head = read_head(path)
    public, one_time = raw(head["public"], 32), raw(head["one_time"], 32)
    print("This backup opens with the backup password chosen on " + str(head["chosen_at"])[:10].encode("ascii", "replace").decode(),
          file=sys.stderr)
    private, secret = pair(ask(), raw(head["salt"], 32), head["n"], head["r"], head["p"])
    if not hmac.compare_digest(public_of(private), public):
        raise Refused("wrong password")
    if not hmac.compare_digest(seal(secret, head, path), str(head.get("seal"))):
        raise Refused("the file is damaged, or it was not made by your installation")
    in_file(os.path.dirname(out), os.path.basename(out), shared_key(private, one_time, one_time, public).encode())
    # Only now: before the seal was checked, a stranger could have written the date.
    print("It was made on " + time.strftime("%Y-%m-%d %H:%M", time.gmtime(int(head["made_at"]))) + " UTC", file=sys.stderr)


def facts(path):
    head = read_head(path)
    print(json.dumps({name: head[name] for name in ("made_at", "chosen_at", "salt")}))


if __name__ == "__main__":
    commands = {"start": start, "finish": finish, "key": with_key, "password": with_password, "facts": facts}
    try:
        commands[sys.argv[1]](*sys.argv[2:])
    except Refused as error:
        sys.exit("ERROR: " + str(error))
    except (ValueError, KeyError, TypeError, OSError) as error:
        # Only the kind: the text of an error may repeat what was read.
        sys.exit("ERROR: the backup or its settings cannot be read (" + type(error).__name__ + ")")
