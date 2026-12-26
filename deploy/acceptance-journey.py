#!/usr/bin/env python3
"""The part of the acceptance check that goes through the public address, as a browser would.

acceptance-check.sh runs this and gives it one JSON object on stdin: url, issuer, company, email, password and,
when an AI provider is given, ai {provider, model, key, base_url}. Everything happens in the check's own company.
Prints one line for each check (ok, FAIL, warn or skip) and ends with 1 when one failed. Only Python's own library.
"""

import base64
import calendar
import hashlib
import html
import http.client
import http.cookiejar
import json
import re
import secrets
import signal
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
HEADERS = {
    "content-security-policy": "script-src 'self'",
    "x-frame-options": "",
    "x-content-type-options": "nosniff",
    "referrer-policy": "",
}


class Failed(Exception):
    """What went wrong, in words for the operator."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


class Answer:
    def __init__(self, status, headers, body):
        self.status, self.headers, self.body = status, headers, body

    def json(self):
        try:
            return json.loads(self.body)
        except ValueError:
            raise Failed("the answer is not JSON") from None

    def reason(self):
        try:
            data = json.loads(self.body)
            return str(data.get("message") or data.get("detail") or data.get("error") or "")[:300]
        except (ValueError, AttributeError):
            return ""


class Site:
    def __init__(self, url):
        self.url = url.rstrip("/")
        self.host = urllib.parse.urlsplit(self.url)
        self.token = self.company = None
        self.cookies = http.cookiejar.CookieJar()
        self.trust(ssl.create_default_context())

    def trust(self, context):
        self.context = context
        self.browser = urllib.request.build_opener(
            NoRedirect,
            urllib.request.HTTPSHandler(context=context),
            urllib.request.HTTPCookieProcessor(self.cookies),
        )

    def ask(self, method, address, body=None, headers=None, form=None, timeout=60):
        """Any answer comes back, also an error. A body is JSON, a form is what a page sends."""
        address = address if address.startswith("http") else self.url + address
        sent = {"Accept": "application/json", **(headers or {})}
        data = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode()
        elif isinstance(body, bytes):
            data = body
        elif body is not None:
            data, sent["Content-Type"] = json.dumps(body).encode(), "application/json"
        request = urllib.request.Request(address, data=data, headers=sent, method=method)
        try:
            with self.browser.open(request, timeout=timeout) as got:
                return Answer(got.status, got.headers, got.read())
        except urllib.error.HTTPError as got:
            return Answer(got.code, got.headers, got.read())
        except (urllib.error.URLError, OSError, http.client.HTTPException) as problem:
            raise Failed(f"no answer: {getattr(problem, 'reason', problem)}") from None

    def api(self, method, path, body=None, wanted=(200, 201, 202, 204), **more):
        """A call of the signed-in Admin of the check's company."""
        signed = {"Authorization": f"Bearer {self.token}", "X-Omni-Workspace-Id": str(self.company)}
        signed.update(more.pop("headers", {}))
        answer = self.ask(method, path, body, headers=signed, **more)
        if answer.status not in wanted:
            raise Failed(f"{method} {path.split('?')[0]} answered {answer.status} {answer.reason()}".strip())
        return answer


def wait(seconds, find, problem):
    end = time.monotonic() + seconds
    while True:
        found = find()
        if found:
            return found
        if time.monotonic() > end:
            raise Failed(f"{problem} (waited {seconds} seconds)")
        time.sleep(1)


class Journey:
    def __init__(self, given):
        self.given = given
        self.site = Site(given["url"])
        self.failed = 0
        self.trusted = False
        self.talk = self.visitor = self.widget = None

    def line(self, word, text):
        self.failed += word == "FAIL"
        try:
            print(f"{word:<4} {text}", flush=True)
        except OSError:
            pass  # nobody reads any more; the cleaning goes on

    def check(self, name, step):
        try:
            found = step()
            self.line("ok", f"{name}: {found}" if found else name)
            return True
        except Failed as problem:
            self.line("FAIL", f"{name}: {problem}")
        except Exception as problem:  # an answer of another shape: one line fails, the rest goes on
            self.line("FAIL", f"{name}: {type(problem).__name__} {problem}")
        return False

    # --- without a sign-in ------------------------------------------------------
    def certificate(self):
        if self.site.host.scheme != "https":
            raise Failed("the public address is not https")
        try:
            self.site.ask("GET", "/app/")
            self.trusted = True
        except Failed as problem:
            if "certificate" not in str(problem).lower():
                raise
            # A server inside a company may have a certificate of its own. The rest is still worth checking.
            self.site.trust(ssl._create_unverified_context())
            self.line("warn", "this server does not trust its own certificate; Meta will not trust it either")

    def headers(self):
        got = self.site.ask("GET", "/app/").headers
        missing = [name for name, part in HEADERS.items() if not got.get(name) or part not in got[name]]
        if missing:
            raise Failed(f"missing or wrong: {', '.join(missing)}")
        if self.site.host.scheme == "https" and "max-age=" not in (got.get("strict-transport-security") or ""):
            self.line("warn", "security headers: no HSTS. Turn it on when the certificate is real and has renewed itself once")

    def closed_doors(self):
        doors = ("/api/omni/internal/v1/workspace-access", "/api/v1/profile", "/flows/internal/x", "/auth/admin/")
        open_ones = [door for door in doors if self.site.ask("GET", door).status not in (403, 404)]
        if open_ones:
            raise Failed(f"a stranger gets an answer from {', '.join(open_ones)}")
        if self.site.ask("GET", "/api/omni/v1/tickets").status != 401:
            raise Failed("the API answers without a sign-in")

    # --- the Admin ----------------------------------------------------------------
    def sign_in(self):
        connect = self.given["issuer"].rstrip("/") + "/protocol/openid-connect"
        proof = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(proof.encode()).digest()).rstrip(b"=").decode()
        back = self.site.url + "/app/auth/callback"
        query = {
            "client_id": "omni-web", "response_type": "code", "scope": "openid profile email", "redirect_uri": back,
            "state": secrets.token_urlsafe(8), "code_challenge": challenge, "code_challenge_method": "S256",
        }  # fmt: skip
        page = self.site.ask("GET", f"{connect}/auth?{urllib.parse.urlencode(query)}", headers={"Accept": "text/html"})
        action = re.search(r'<form[^>]*\baction="([^"]+)"', page.body.decode("utf-8", "replace"))
        if page.status != 200 or not action:
            raise Failed(f"the sign-in page answered {page.status} without a form")
        person = {"username": self.given["email"], "password": self.given["password"], "credentialId": ""}
        sent = self.site.ask("POST", html.unescape(action[1]), form=person, headers={"Accept": "text/html"})
        place = urllib.parse.urlsplit(sent.headers.get("Location") or "")
        code = urllib.parse.parse_qs(place.query).get("code")
        if not code:
            raise Failed(f"no way back to the app after the password ({sent.status} {place.path[-60:]})".rstrip())
        grant = {"grant_type": "authorization_code", "client_id": "omni-web", "code": code[0], "redirect_uri": back,
                 "code_verifier": proof}  # fmt: skip
        token = self.site.ask("POST", f"{connect}/token", form=grant)
        if token.status != 200:
            raise Failed(f"Keycloak gave no token ({token.status} {token.reason()})")
        self.site.token, self.site.company = token.json()["access_token"], self.given["company"]
        self.site.api("GET", "/api/omni/v1/me")
        self.site.api("GET", "/api/omni/v1/channels/health")  # an Admin only

    # --- a visitor and the Admin talk ---------------------------------------------
    def web_chat(self):
        made = self.site.api("POST", "/api/omni/v1/channels", {"channel_kind": "webchat", "name": "Check", "tag": "check"})
        self.widget = f"/api/omni/v1/widget/{made.json()['channel']['website_token']}"
        session = self.site.ask("POST", f"{self.widget}/sessions", {"name": "Check visitor", "locale": "en"})
        if session.status != 200:
            raise Failed(f"the web chat did not open ({session.status} {session.reason()})")
        self.visitor = {"Authorization": f"Bearer {session.json()['session_token']}"}
        question, answer = "Hello from the check", "Hello back"
        sent = self.site.ask("POST", f"{self.widget}/messages", {"content": question}, headers=self.visitor)
        if sent.status != 201:
            raise Failed(f"the visitor's message was refused ({sent.status} {sent.reason()})")
        inbox = self.site.api("GET", "/api/omni/v1/inbox/conversations?scope=all").json()["conversations"]
        if not inbox:
            raise Failed("the message is not in the inbox")
        self.talk = inbox[0]["id"]
        self.site.api("POST", f"/api/omni/v1/inbox/conversations/{self.talk}/join")
        self.site.api("POST", f"/api/omni/v1/inbox/conversations/{self.talk}/messages", {"mode": "message", "content": answer})
        seen = self.site.ask("GET", f"{self.widget}/messages", headers=self.visitor).json()["messages"]
        if [question, answer] != [message["content"] for message in seen]:
            raise Failed("the visitor does not see the answer")

    def live_line(self):
        """The connection that brings new messages without a reload."""
        kind = http.client.HTTPSConnection if self.site.host.scheme == "https" else http.client.HTTPConnection
        more = {"context": self.site.context} if self.site.host.scheme == "https" else {}
        line = kind(self.site.host.hostname, self.site.host.port, timeout=15, **more)
        try:
            line.request("GET", "/cable", headers={
                "Connection": "Upgrade", "Upgrade": "websocket", "Origin": self.site.url, "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Protocol": "actioncable-v1-json", "Sec-WebSocket-Key": base64.b64encode(secrets.token_bytes(16)).decode(),
            })  # fmt: skip
            status = line.getresponse().status
        except (OSError, http.client.HTTPException) as problem:
            raise Failed(f"no answer: {problem}") from None
        finally:
            line.close()
        if status != 101:
            raise Failed(f"/cable answered {status}, not 101")

    def file(self):
        if not self.visitor:
            raise Failed("there is no web chat to send it in")
        mark = secrets.token_hex(12)
        body = (
            f'--{mark}\r\nContent-Disposition: form-data; name="attachment"; filename="check.png"\r\n'
            "Content-Type: image/png\r\n\r\n"
        ).encode() + PNG + f"\r\n--{mark}--\r\n".encode()  # fmt: skip
        headers = {**self.visitor, "Content-Type": f"multipart/form-data; boundary={mark}"}
        sent = self.site.ask("POST", f"{self.widget}/messages", body, headers=headers)
        if sent.status != 201:
            raise Failed(f"the file was refused ({sent.status} {sent.reason()})")
        address = sent.json()["message"]["attachments"][0]["data_url"]
        path = urllib.parse.urlsplit(address).path
        got = self.site.ask("GET", path)
        if got.status in (301, 302, 303, 307):
            place = urllib.parse.urlsplit(got.headers["Location"])
            got = self.site.ask("GET", f"{place.path}?{place.query}")
        if got.status != 200 or got.body != PNG:
            raise Failed(f"the link gives another file ({got.status})")
        days = self.days_left(path)
        signed = path.split("/")[-2]
        changed = path.replace(signed, signed[:-1] + ("0" if signed[-1] != "0" else "1"))
        if self.site.ask("GET", changed).status != 404:
            raise Failed("a changed link still gives a file")
        return f"the link ends after {days} days"

    def days_left(self, path):
        packed = urllib.parse.unquote(path.split("/")[-2]).split("--")[0]
        try:
            ends = json.loads(base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)))["_rails"]["exp"]
            left = calendar.timegm(time.strptime(ends[:19], "%Y-%m-%dT%H:%M:%S")) - time.time()
        except (ValueError, KeyError, TypeError):
            raise Failed("the link never ends") from None
        return round(left / 86400)

    # --- the rest of the desk -------------------------------------------------------
    def ticket(self):
        subject = "Ticket of the check"
        made = self.site.api("POST", "/api/omni/v1/tickets", {"subject": subject, "ticket_type": "task"}).json()["ticket"]
        path = f"/api/omni/v1/tickets/{made['id']}"
        if self.site.api("GET", path).json()["ticket"]["subject"] != subject:
            raise Failed("it was not kept as written")
        self.site.api("DELETE", path)

    def report(self):
        report = self.site.api("GET", "/api/omni/v1/reports/live-performance").json()
        if self.talk and report["kpis"]["total_conversations"] < 1:
            raise Failed("the conversation of this check is not counted")

    def flow(self):
        file = {
            "format": "fonex-flow", "format_version": 1,
            "flow": {
                "name": f"Check {secrets.token_hex(4)}", "type": "general", "category": "Check",
                "draft": {
                    "steps": [
                        {"id": "s", "type": "start", "name": "Start", "position": {"x": 0, "y": 0}, "settings": {}},
                        {"id": "v", "type": "set_variable", "name": "Set", "position": {"x": 300, "y": 0},
                         "settings": {"variable": "check", "value": "done"}},
                    ],
                    "edges": [{"id": "e", "source": "s", "target": "v", "source_port": "out"}],
                },
                "triggers": [{"trigger_key": "WEBHOOK", "trigger_value": ""}],
            },
        }  # fmt: skip
        made = self.site.api("POST", "/flows/v1/flows/import", file).json()["flow"]
        self.site.api("POST", f"/flows/v1/flows/{made['id']}/publish", {"draft_revision": made["draft_revision"], "activate": True})
        key = self.site.api("POST", "/flows/v1/api-keys").json()["key"]

        def start():
            # A new key and a new company are known to every process within a moment.
            sent = self.site.ask("POST", f"/flows/webhooks/{made['id']}", {"check": 1}, headers={"Authorization": f"Bearer {key}"})
            return sent.json()["run_id"] if sent.status == 202 else None

        run = wait(30, start, "the webhook did not start the flow")

        def ended():
            found = self.site.api("GET", f"/flows/v1/flow-runs/{run}", wanted=(200, 404))
            status = found.json().get("status") or found.json().get("run", {}).get("status") if found.status == 200 else None
            if status in ("failed", "cancelled", "expired"):
                raise Failed(f"the run is {status}")
            return status == "completed"

        wait(60, ended, "the run did not end")

    def ai_service(self):
        self.site.api("GET", "/ai/v1/agents")

    def ai_answer(self):
        ai = self.given["ai"]
        self.site.api("PUT", "/ai/v1/admin/llm-settings", {
            "chat_provider": ai["provider"], "chat_model": ai.get("model") or "", "chat_api_key": ai.get("key") or None,
            "chat_base_url": ai.get("base_url") or None, "monthly_cost_cap_cents": 100,
        })  # fmt: skip
        agent = self.site.api("POST", "/ai/v1/agents", {"name": "Check", "soul": "Answer with one short sentence."}).json()
        try:
            sent = self.site.api(
                "POST", f"/ai/v1/agents/{agent['id']}/test", {"session_key": secrets.token_hex(8), "message": "Say hello."},
                timeout=120,
            )  # fmt: skip
        finally:
            self.site.api("DELETE", f"/ai/v1/agents/{agent['id']}")
        events = [json.loads(line[6:]) for line in sent.body.decode().splitlines() if line.startswith("data: ")]
        done = next((event for event in reversed(events) if "status" in event and "reply" in event), None)
        if not done or not done["reply"]:
            raise Failed(f"no reply: {(done or {}).get('error') or 'the stream ended early'}")

    # --- before and after -------------------------------------------------------------
    def tidy(self):
        """What is not in omni-core. omni-core removes the rest with the company."""
        problems = []

        def quietly(step):
            try:
                return step()
            except Exception as problem:
                problems.append(str(problem) or type(problem).__name__)
                return None

        for kind in ("flows", "api-keys", "categories"):
            listed = quietly(lambda kind=kind: self.site.api("GET", f"/flows/v1/{kind}").json()["items"])
            for row in listed or []:
                quietly(lambda kind=kind, row=row: self.site.api("DELETE", f"/flows/v1/{kind}/{row['id']}"))
        # Before the key: an AI Agent would keep the old one.
        for row in quietly(lambda: self.site.api("GET", "/ai/v1/agents").json()["items"]) or []:
            quietly(lambda row=row: self.site.api("DELETE", f"/ai/v1/agents/{row['id']}"))
        if self.given.get("ai") and self.trusted:
            # A saved key never follows to another provider: this forgets it.
            other = "openai" if self.given["ai"]["provider"] != "openai" else "anthropic"
            quietly(lambda: self.site.api("PUT", "/ai/v1/admin/llm-settings", {"chat_provider": other}))
        if problems:
            raise Failed("; ".join(problems))

    def run(self):
        self.check("certificate", self.certificate)
        self.check("security headers", self.headers)
        self.check("closed doors", self.closed_doors)
        if not self.check("sign-in", self.sign_in):
            self.line("skip", "everything that needs a sign-in")
            return
        try:
            self.inside()
        finally:
            # Also after Ctrl-C, and a second one does not stop it: a key and a flow must not stay.
            for name in (signal.SIGINT, signal.SIGTERM):
                signal.signal(name, signal.SIG_IGN)
            self.check("cleaned up", self.tidy)

    def inside(self):
        self.check("web chat, a message in and an answer out", self.web_chat)
        self.check("live messages", self.live_line)
        self.check("a file and its link", self.file)
        self.check("a ticket", self.ticket)
        self.check("a report", self.report)
        self.check("a flow run", self.flow)
        self.check("the AI service", self.ai_service)
        if not self.given.get("ai"):
            self.line("skip", "an AI answer: no provider was given")
        elif not self.trusted:
            self.line("skip", "an AI answer: the key is not sent, because the certificate is not trusted")
        else:
            self.check("an AI answer", self.ai_answer)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))  # so that it cleans up too
    journey = Journey(json.load(sys.stdin))
    try:
        journey.run()
    except KeyboardInterrupt:
        sys.exit(130)
    sys.exit(1 if journey.failed else 0)
