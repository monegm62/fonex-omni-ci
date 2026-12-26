#!/usr/bin/env python3
"""Stand-ins for owner.sh.
  recovery <password> [n]        what the app keeps of a backup password, as JSON
  s3 <port> <folder>             storage that speaks S3, region eu-test-1; checks every signature
  mail <port> <file>             a mail server that writes down what it gets; sign-in demo@example.com / pa"ss\\word
  silent <port>                  takes every connection and never says a word
  parts <file> <name>            s3.py put with parts of 5 bytes, place on stdin
"""
import base64
import hashlib
import hmac
import http.server
import importlib.util
import json
import os
import re
import secrets
import socketserver
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HERE, "..", name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(module)
    return module


def recovery(password, n="4096", salt=None):
    box = load("backup-box")
    salt = base64.b64decode(salt) if salt else os.urandom(32)
    private, seal = box.pair(password, salt, int(n), 8, 4)
    print(json.dumps({"salt": box.b64(salt), "public": box.b64(box.public_of(private)), "seal": box.b64(seal), "n": int(n), "r": 8, "p": 4,
                      "chosen_at": "2030-01-02T03:04:05Z"}))


class S3(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    folder, uploads = "", {}

    def answer(self, status, body=b"", headers=()):
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        if not any(name.lower() == "content-length" for name, _ in headers):
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def error(self, status, code, more=""):
        self.answer(status, f"<Error><Code>{code}</Code>{more}</Error>".encode())

    def signed(self, path, query, body):
        """The signature once more, from the text of the standard and not from s3.py."""
        found = re.fullmatch(r"AWS4-HMAC-SHA256 Credential=([^/]+)/(\d{8})/([^/]+)/s3/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=(\w+)",
                             self.headers.get("Authorization", ""))
        if not found or found[1] != "DEMOKEY":
            self.error(403, "InvalidAccessKeyId")
            return False
        if found[3] != "eu-test-1":
            self.error(400, "AuthorizationHeaderMalformed", "<Region>eu-test-1</Region>")
            return False
        digest = hashlib.sha256(body).hexdigest()
        text = "\n".join([self.command, path, query, *(f"{h}:{self.headers[h].strip()}" for h in found[4].split(";")), "", found[4], digest])
        scope = f"{found[2]}/{found[3]}/s3/aws4_request"
        text = "\n".join(["AWS4-HMAC-SHA256", self.headers["x-amz-date"], scope, hashlib.sha256(text.encode()).hexdigest()])
        key = b"AWS4demo-secret"
        for step in (found[2], found[3], "s3", "aws4_request", text):
            key = hmac.new(key, step.encode(), hashlib.sha256).digest()
        if key.hex() != found[5] or self.headers["x-amz-content-sha256"] != digest:
            self.error(403, "SignatureDoesNotMatch")
            return False
        return True

    def handle_one(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        path, _, query = self.path.partition("?")
        if not self.signed(path, query, body):
            return
        bucket, _, name = urllib.parse.unquote(path).lstrip("/").partition("/")
        if bucket == "locked-bucket" and self.command == "DELETE":
            return self.error(403, "AccessDenied")
        if bucket == "endless-bucket" and self.command == "GET":
            return self.answer(200, b"x" * (5 << 20))
        if bucket not in ("demo-bucket", "locked-bucket", "endless-bucket"):
            return self.error(404, "NoSuchBucket")
        file = os.path.join(self.folder, name.replace("/", "__"))
        asked = dict(urllib.parse.parse_qsl(query, keep_blank_values=True))
        if self.command == "POST" and "uploads" in asked:
            upload = secrets.token_hex(4)
            self.uploads[upload] = {}
            return self.answer(200, f"<R xmlns='x'><UploadId>{upload}</UploadId></R>".encode())
        if self.command == "PUT" and "uploadId" in asked:
            self.uploads[asked["uploadId"]][int(asked["partNumber"])] = body
            return self.answer(200, headers=[("ETag", '"e%s"' % asked["partNumber"])])
        if self.command == "POST":
            parts = self.uploads.pop(asked["uploadId"])
            assert [int(n) for n in re.findall(rb"<PartNumber>(\d+)<", body)] == sorted(parts)
            with open(file, "wb") as out:
                out.write(b"".join(parts[n] for n in sorted(parts)))
            return self.answer(200, b"<Done/>")
        if self.command == "PUT":
            with open(file, "wb") as out:
                out.write(body)
            return self.answer(200)
        if not os.path.exists(file):
            return self.error(404, "NoSuchKey")
        if self.command == "DELETE":
            os.remove(file)
            return self.answer(204)
        with open(file, "rb") as data:
            text = data.read()
        return self.answer(200, text, [("Content-Length", str(len(text)))])

    do_GET = do_PUT = do_POST = do_HEAD = do_DELETE = handle_one

    def log_message(self, *_):
        pass


class Mail(socketserver.StreamRequestHandler):
    file = ""

    def handle(self):
        say = lambda text: self.wfile.write(text.encode() + b"\r\n")
        say("220 demo")
        signed, got = False, []
        while line := self.rfile.readline().decode().rstrip("\r\n"):
            word = line[:4].upper()
            if word == "EHLO":
                say("250-demo")
                say("250 AUTH PLAIN")
            elif word == "AUTH":
                given = line.split(" ", 2)[2] if line.count(" ") == 2 else (say("334 "), self.rfile.readline().decode().strip())[1]
                signed = base64.b64decode(given) == b'\0demo@example.com\0pa"ss\\word'
                say("235 ok" if signed else "535 no")
            elif word == "DATA":
                say("354 go")
                while (part := self.rfile.readline().decode()) not in (".\r\n", ""):
                    got.append(part.rstrip("\r\n"))
                with open(self.file, "a", encoding="utf-8") as out:
                    out.write("\n".join(got) + "\n")
                say("250 taken")
            elif word == "QUIT":
                say("221 bye")
                return
            elif not signed:
                say("530 sign in")
            elif word == "RCPT" and "refused@" in line:
                say("550 no such person")
            else:
                got.append("ENVELOPE " + line)
                say("250 ok")


class Silent(socketserver.StreamRequestHandler):
    def handle(self):
        while self.rfile.read(1):
            pass


def serve(kind, port, **settings):
    for name, value in settings.items():
        setattr(kind, name, value)
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    socketserver.ThreadingTCPServer.daemon_threads = True
    with socketserver.ThreadingTCPServer(("127.0.0.1", int(port)), kind) as server:
        server.serve_forever()


def parts(file, name):
    s3 = load("s3")
    s3.PART = 5
    s3.Storage(json.load(sys.stdin)).put(file, name)


if __name__ == "__main__":
    command, *rest = sys.argv[1:]
    if command == "s3":
        serve(S3, rest[0], folder=rest[1])
    elif command == "silent":
        serve(Silent, rest[0])
    elif command == "mail":
        serve(Mail, rest[0], file=rest[1])
    else:
        {"recovery": recovery, "parts": parts}[command](*rest)
