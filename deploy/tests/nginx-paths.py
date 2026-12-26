"""What an nginx file decides for a path, read as nginx reads it: python3 nginx-paths.py <config> <repository>.

The size limits come from the product's own code, so a limit that is raised there and not here fails.
"""

import re
import sys
from pathlib import Path

CONFIG, ROOT = Path(sys.argv[1]).read_text(encoding="utf-8"), Path(sys.argv[2])
MB = 1024 * 1024
failed = False


def check(name: str, passed: bool, detail: object = "") -> None:
    global failed
    failed = failed or not passed
    print(f"{'ok  ' if passed else 'FAIL'} nginx paths: {name}" + ("" if passed else f" ({detail})"))


def in_code(path: str, pattern: str) -> int:
    """A size in the product's code, in MB."""
    found = re.search(pattern, (ROOT / path).read_text(encoding="utf-8"))
    if not found:
        sys.exit(f"FAIL nginx paths: no size like {pattern} in {path}")
    return int(found[1])


# Every location of the file: how it matches, what, and its lines.
locations = [
    (kind, quoted or plain, body)
    for kind, quoted, plain, body in re.findall(
        r'^    location (?:(=|~\*|~|\^~) )?(?:"([^"]+)"|(\S+)) \{\n(.*?)^    \}', CONFIG, re.M | re.S
    )
]


def location(path: str) -> str:
    """The lines of the block that answers: an exact one, else the first pattern, else the longest start."""
    for kind, name, body in locations:
        if kind == "=" and name == path:
            return body
    starts = [(name, body) for kind, name, body in locations if kind in ("", "^~") and path.startswith(name)]
    for kind, name, body in locations:
        if kind == "~" and re.search(name, path):
            return body
    return max(starts, key=lambda item: len(item[0]), default=("", ""))[1]


def limit(path: str) -> float:
    """The largest body, in MB."""
    size = re.search(r"client_max_body_size (\d+)([mk]);", location(path))
    return 1 if not size else int(size[1]) / (1 if size[2] == "m" else 1024)


api = "/api/omni/v1"
core = "chatwoot/engines/omni_core/app"
chat = in_code("chatwoot/app/models/attachment.rb", r"MAXIMUM_FILE_UPLOAD_SIZE', (\d+)")
ticket = in_code(f"{core}/models/omni/ticket_attachment.rb", r"MAX_BYTE_SIZE = (\d+)\.megabytes")
faq = in_code(f"{core}/services/omni/faq_import_service.rb", r"MAX_BYTES = (\d+)\.megabytes")
audience = in_code(f"{core}/services/omni/campaign_csv_parser.rb", r"MAX_BYTES = (\d+) \* 1024 \* 1024")
logo = in_code(f"{core}/controllers/omni/api/v1/business_info_controller.rb", r"MAX_LOGO_BYTES = (\d+) \*")
image = in_code(f"{core}/controllers/omni/api/v1/help_articles_controller.rb", r"MAX_IMAGE_BYTES = (\d+) \*")
knowledge = in_code("omni-ai/app/main.py", r"MAX_BODY_BYTES = (\d+) \* 1024 \* 1024")

allowed = {
    f"{api}/widget/token-1/messages": chat + 1,
    f"{api}/inbox/conversations/7/messages": chat + 1,
    f"{api}/tickets/uploads": ticket + 1,
    # Several files in one request.
    f"{api}/inbox/conversations/7/resolve": ticket * 4 + 1,
    f"{api}/tickets": ticket * 4 + 1,
    f"{api}/tickets/7": ticket * 4 + 1,
    f"{api}/tickets/7/attachments": ticket * 4 + 1,
    f"{api}/faqs/import": faq + 1,
    f"{api}/contacts/import": audience + 1,
    f"{api}/campaigns/audience-uploads": audience + 1,
    f"{api}/business-info/logo": logo + 1,
    f"{api}/help-articles/images": image + 1,
    "/ai/v1/knowledge-bases": knowledge,
}
for path, size in allowed.items():
    check(f"{path} takes {size} MB", limit(path) == size, limit(path))
    if path.startswith(api):
        check(f"{path}/ is the same address", limit(f"{path}/") == size, limit(f"{path}/"))

for path in (
    f"{api}/webhooks/meta/comments",
    f"{api}/widget/token-1/sessions",
    f"{api}/widget/token-1/messages/7",
    f"{api}/inbox/conversations",
    f"{api}/inbox/conversations/7/messages/8/retry-attachment",
    f"{api}/tickets-old",
    f"{api}/contacts",
    f"{api}/faqs",
    f"{api}/me",
    "/auth/realms/fonex-omni/login-actions/authenticate",
):
    check(f"{path} keeps 1 MB", limit(path) == 1, limit(path))

realm = "/auth/realms/fonex-omni"
for path in (f"{realm}/login-actions/authenticate", f"{realm}/login-actions/reset-credentials",
             f"{realm}/protocol/openid-connect/token"):
    check(f"{path} is limited per address", "limit_req zone=sign_in " in location(path), location(path))
for path in (f"{realm}/protocol/openid-connect/certs", f"{realm}/protocol/openid-connect/auth", "/auth/resources/x.css"):
    check(f"{path} is not limited", "limit_req" not in location(path), location(path))
check("only POST is counted there", bool(re.search(
    r'map \$request_method \$sign_in_address \{\s*default "";\s*POST +\$binary_remote_addr;\s*\}', CONFIG)))
for path in ("/auth/realms;x/fonex-omni/login-actions/authenticate", "/auth/realms;x/master/", "/auth/admin;x/"):
    check(f"{path} is refused", location(path).strip() == "return 404;", location(path))

for kind, name, body in locations:
    if "proxy_pass" not in body:
        continue
    # A caller may write any address in these headers, and one inside the network would be believed.
    check(f"{name}: the caller's own address is not added to what it sent", "$proxy_add_x_forwarded_for" not in body)
    if "omni-core:3000" in body:
        for line in ("X-Forwarded-For $remote_addr;", 'Client-IP "";', 'X-Forwarded-Host "";'):
            check(f"{name}: {line}", f"proxy_set_header {line}" in body)
        if "__DOMAIN__" in CONFIG:
            check(f"{name}: the name nginx chose the server by", "proxy_set_header Host $host;" in body)
    if "keycloak:8080" in body:
        kept = [header for header in ("Host", "Port", "Prefix") if f'X-Forwarded-{header} "";' not in body]
        check(f"{name}: a caller cannot name Keycloak's address", not kept, kept)

sys.exit(failed)
