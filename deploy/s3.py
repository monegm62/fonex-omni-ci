#!/usr/bin/env python3
"""Puts one file into storage that speaks S3, reads one back, removes one. Python's own library only.

  s3.py put <file> <name> | get <name> <file> | delete <name>

The place on stdin: {"endpoint", "bucket", "access_key", "secret"}. Signature version 4, addresses as /bucket/name.
On failure: exit 1 and "<code> <what the storage said>" on stderr. The codes are those of lib-owner.sh.
"""
import datetime
import hashlib
import hmac
import http.client
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import xml.etree.ElementTree as xml

PART = 64 << 20
MOST_PARTS = 9000
# A test of the card: it must end soon, and a small file comes back.
TEST = bool(os.environ.get("S3_TEST"))
WAIT, TRIES, MOST_BACK = (10, 1, 1 << 20) if TEST else (120, 3, None)
EMPTY = hashlib.sha256(b"").hexdigest()
CODES = {
    "InvalidAccessKeyId": "refused", "SignatureDoesNotMatch": "refused", "AccessDenied": "no_write", "AllAccessDisabled": "no_write",
    "NoSuchBucket": "no_folder", "InvalidBucketName": "no_folder", "QuotaExceeded": "no_room", "XMinioStorageFull": "no_room",
    "RequestTimeTooSkewed": "clock",
}


class Failed(Exception):
    def __init__(self, code, text=""):
        super().__init__(text)
        self.code = code


def sign(key, text):
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


class Storage:
    def __init__(self, place):
        address = urllib.parse.urlsplit(place["endpoint"])
        if address.scheme not in ("https", "http") or not address.hostname:
            raise Failed("bad_settings")
        self.secure, self.host, self.port = address.scheme == "https", address.hostname, address.port
        self.netloc = address.netloc
        self.trust = ssl.create_default_context()
        if os.environ.get("CA_FILE"):  # a firewall that signs again
            self.trust.load_verify_locations(os.environ["CA_FILE"])
        self.bucket, self.access_key, self.secret = place["bucket"], place["access_key"], place["secret"]
        # Most names tell the region; the storage corrects a wrong guess.
        found = re.search(r"(?:^|\.)s3[.-]([a-z0-9-]+)\.", self.host)
        self.region = found.group(1) if found and found.group(1) != "dualstack" else "us-east-1"

    def headers(self, method, path, query, digest):
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        headers = {"host": self.netloc, "x-amz-content-sha256": digest, "x-amz-date": now}
        names = ";".join(sorted(headers))
        lines = "".join(f"{name}:{headers[name]}\n" for name in sorted(headers))
        request = "\n".join([method, path, query, lines, names, digest])
        scope = f"{now[:8]}/{self.region}/s3/aws4_request"
        text = "\n".join(["AWS4-HMAC-SHA256", now, scope, hashlib.sha256(request.encode()).hexdigest()])
        key = ("AWS4" + self.secret).encode()
        for step in (now[:8], self.region, "s3", "aws4_request"):
            key = sign(key, step)
        signature = hmac.new(key, text.encode(), hashlib.sha256).hexdigest()
        headers["authorization"] = f"AWS4-HMAC-SHA256 Credential={self.access_key}/{scope}, SignedHeaders={names}, Signature={signature}"
        return headers

    def once(self, method, path, query, body, digest, into):
        if self.secure:
            line = http.client.HTTPSConnection(self.host, self.port, timeout=WAIT, context=self.trust)
        else:
            line = http.client.HTTPConnection(self.host, self.port, timeout=WAIT)
        try:
            line.request(method, path + ("?" + query if query else ""), body=body, headers=self.headers(method, path, query, digest))
            answer = line.getresponse()
            if into and answer.status == 200:
                while block := answer.read(1 << 20):
                    into.write(block)
                    if MOST_BACK and into.tell() > MOST_BACK:
                        raise Failed("different", "more came back than was sent")
                return answer.status, dict(answer.getheaders()), b""
            return answer.status, {k.lower(): v for k, v in answer.getheaders()}, answer.read(1 << 20)
        finally:
            line.close()

    def call(self, method, name, query=(), body=b"", into=None):
        path = urllib.parse.quote(f"/{self.bucket}/{name}")
        query = "&".join(f"{urllib.parse.quote(k, safe='')}={urllib.parse.quote(str(v), safe='')}" for k, v in sorted(query))
        digest = hashlib.sha256(body).hexdigest() if body else EMPTY
        tries, moved = 0, False
        while True:
            tries += 1
            try:
                status, headers, text = self.once(method, path, query, body, digest, into)
            except ssl.SSLCertVerificationError as error:
                raise Failed("certificate", error.verify_message) from None
            except (OSError, http.client.HTTPException) as error:
                if tries < TRIES and not into:
                    time.sleep(2 * tries)
                    continue
                raise Failed("unreachable", type(error).__name__) from None
            # An error can also come with 200, after a long wait (the end of an upload in parts).
            if 200 <= status < 300 and b"<Error>" not in text:
                return headers, text
            code = tag(text, "Code") or str(status)
            region = tag(text, "Region") or headers.get("x-amz-bucket-region")
            if region and region != self.region and not moved and re.fullmatch(r"[a-z0-9-]{1,40}", region):
                self.region, moved = region, True
                continue
            if (status >= 500 or status == 429) and tries < TRIES:
                time.sleep(2 * tries)
                continue
            raise Failed(CODES.get(code, {403: "refused", 404: "no_folder"}.get(status, "other")), code)

    def put(self, path, name):
        size = os.path.getsize(path)
        with open(path, "rb") as data:
            if size <= PART:
                self.call("PUT", name, body=data.read())
            else:
                self.in_parts(data, size, name)
        there = int(self.call("HEAD", name)[0].get("content-length", -1))
        if there != size:
            raise Failed("different", f"{there} bytes of {size}")

    def in_parts(self, data, size, name):
        upload = tag(self.call("POST", name, [("uploads", "")])[1], "UploadId")
        if not upload:
            raise Failed("other", "no upload")
        part = max(PART, size // MOST_PARTS + 1)
        try:
            parts = ""
            number = 0
            while block := data.read(part):
                number += 1
                etag = self.call("PUT", name, [("partNumber", number), ("uploadId", upload)], block)[0].get("etag", "")
                parts += f"<Part><PartNumber>{number}</PartNumber><ETag>{escape(etag)}</ETag></Part>"
            body = f"<CompleteMultipartUpload>{parts}</CompleteMultipartUpload>".encode()
            self.call("POST", name, [("uploadId", upload)], body)
        except BaseException:
            # Parts that stay are paid for and are not shown.
            try:
                self.call("DELETE", name, [("uploadId", upload)])
            except Failed:
                pass
            raise

    def get(self, name, path):
        with open(path, "wb") as out:
            self.call("GET", name, into=out)

    def delete(self, name):
        self.call("DELETE", name)


def escape(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def tag(text, name):
    # The storage chose this text: no document type, so no entity can grow.
    if not text or b"<!DOCTYPE" in text or b"<!ENTITY" in text:
        return None
    try:
        for item in xml.fromstring(text).iter():
            if item.tag.rsplit("}", 1)[-1] == name:
                return item.text
    except xml.ParseError:
        pass
    return None


if __name__ == "__main__":
    try:
        command, *names = sys.argv[1:]
        if command not in ("put", "get", "delete"):
            raise Failed("bad_settings", "command")
        getattr(Storage(json.load(sys.stdin)), command)(*names)
    except Failed as error:
        sys.exit(f"{error.code} {re.sub(r'[^ -~]', '?', str(error))[:200]}")
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(f"bad_settings {type(error).__name__}")
    except OSError as error:
        sys.exit(f"other {type(error).__name__}")
