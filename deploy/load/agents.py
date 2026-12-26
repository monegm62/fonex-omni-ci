"""How fast is the API while 100 agents work? The build plan wants 95 of 100 answers within 300 ms.

    python agents.py <address of omni-core> <file with the line of agents-seed.rb> [seconds] [agents]

It plays Keycloak for a throwaway omni-core: start that one with OMNI_OIDC_ISSUER=http://127.0.0.2:18088 and
OMNI_OIDC_JWKS_URL=http://127.0.0.2:18088/certs. Needs PyJWT and cryptography (omni-ai's own packages have them).
Each agent waits 1 to 4 seconds between two actions, faster than a person. Visitors write twice a second.
"""

import http.client
import json
import random
import sys
import threading
import time
from collections import defaultdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

ISSUER = "http://127.0.0.2:18088"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
LIMIT_MS = 300
core = urlsplit(sys.argv[1])
with open(sys.argv[2], encoding="utf-8") as lines:
    seed = json.loads(next(line for line in lines if line.startswith("SEEDED "))[7:])
seconds = int(sys.argv[3]) if len(sys.argv) > 3 else 120
seed["agents"] = seed["agents"][: int(sys.argv[4]) if len(sys.argv) > 4 else None]
taken, refused, lock = defaultdict(list), defaultdict(int), threading.Lock()


class Keys(BaseHTTPRequestHandler):
    def do_GET(self):
        key = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key())) | {"kid": "load", "alg": "RS256", "use": "sig"}
        body = json.dumps({"keys": [key]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class Person:
    """One browser: one kept connection."""

    def __init__(self, email=None):
        self.line = http.client.HTTPConnection(core.hostname, core.port, timeout=60)
        self.headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if email:
            now = int(time.time())
            claims = {"iss": ISSUER, "sub": email, "azp": "omni-web", "aud": "omni-web", "email": email, "email_verified": True,
                      "name": email.split("@")[0].replace("agent", "Agent "), "iat": now, "exp": now + 7200}  # fmt: skip
            token = jwt.encode(claims, KEY, "RS256", {"kid": "load"})
            self.headers |= {"Authorization": f"Bearer {token}", "X-Omni-Workspace-Id": str(seed["company"])}

    def ask(self, name, method, path, body=None, count=True):
        start = time.monotonic()
        try:
            self.line.request(method, "/api/omni/v1" + path, json.dumps(body) if body is not None else None, self.headers)
            answer = self.line.getresponse()
            data, status = answer.read(), answer.status
        except (OSError, http.client.HTTPException):
            self.line.close()
            data, status = b"", 0
        spent = (time.monotonic() - start) * 1000
        if count and time.monotonic() > begin:
            with lock:
                taken[name].append(spent)
                refused[name] += not 200 <= status < 300
        return json.loads(data) if 200 <= status < 300 and data else {}


def agent(email, supervisor):
    person = Person(email)
    person.ask("me", "GET", "/me", count=False)
    mine = []
    while time.monotonic() < end:
        action = random.random()
        if not mine or action < 0.25:
            mine = person.ask("list of chats", "GET", "/inbox/conversations?scope=my_assigned").get("conversations", [])
        elif action < 0.65:
            person.ask("open a chat", "GET", f"/inbox/conversations/{random.choice(mine)['id']}")
        elif action < 0.8:
            chat = random.choice(mine)["id"]
            person.ask("send a reply", "POST", f"/inbox/conversations/{chat}/messages", {"mode": "message", "content": "Yes, it is."})
        elif action < 0.9:
            person.ask("still here", "POST", "/agent-state/heartbeat", {})
        elif supervisor:
            person.ask("monitor", "GET", random.choice(["/monitor/overview", "/monitor/workgroups", "/monitor/members"]))
        else:
            person.ask("find a contact", "GET", f"/contacts?q=Customer%20{random.randint(1, 9999)}")
        time.sleep(random.uniform(1, 4))


def visitor():
    person = Person()
    while time.monotonic() < end:
        token = person.ask("a visitor comes", "POST", f"/widget/{seed['widget']}/sessions", {"name": "New visitor"}).get("session_token")
        person.headers["Authorization"] = f"Bearer {token}"
        person.ask("a visitor writes", "POST", f"/widget/{seed['widget']}/messages", {"content": "Is it in stock?"})
        del person.headers["Authorization"]
        time.sleep(1)


keys = ThreadingHTTPServer(("127.0.0.2", 18088), Keys)
threading.Thread(target=keys.serve_forever, daemon=True).start()
begin = time.monotonic() + 15  # first requests load the code
end = begin + seconds
crew = [threading.Thread(target=agent, args=(email, i < 5)) for i, email in enumerate(seed["agents"])]
crew += [threading.Thread(target=visitor) for _ in range(2 if len(crew) > 10 else 0)]
for one in crew:
    one.start()
    time.sleep(0.05)
for one in crew:
    one.join()


def at(values, part):
    return sorted(values)[min(len(values) - 1, int(len(values) * part))]


every = [spent for values in taken.values() for spent in values]
print(f"{len(seed['agents'])} agents, {len(every) / seconds:.0f} calls a second for {seconds} seconds")
for name, values in sorted(taken.items(), key=lambda pair: -at(pair[1], 0.95)):
    print(f"  {name:<18} {len(values):>6} calls   half {at(values, 0.5):>5.0f} ms   95 % {at(values, 0.95):>5.0f} ms   refused {refused[name]}")
whole = at(every, 0.95)
print(f"{'MET' if whole <= LIMIT_MS and not sum(refused.values()) else 'NOT MET'}: 95 of 100 answers within {whole:.0f} ms (wanted {LIMIT_MS})")
