"""The checks of help-nginx.sh. Prints one line per check and fails when one fails."""

import json
import sys
import threading
import time
import urllib.error
import urllib.request

PROXY, UPSTREAM = sys.argv[1], sys.argv[2]
failed: list[str] = []


def call(url: str, method: str = "GET", body: bytes | None = None) -> int:
    request = urllib.request.Request(url, data=body, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as answer:
            answer.read()
            return answer.status
    except urllib.error.HTTPError as error:
        return error.code


def set_upstream(status: int = 200, cache: str = "public, max-age=1", delay: float = 0) -> None:
    mode = {"status": status, "cache": cache, "delay": delay}
    call(f"{UPSTREAM}/set", "POST", json.dumps(mode).encode())


def reached() -> list[dict[str, object]]:
    with urllib.request.urlopen(f"{UPSTREAM}/seen-by-upstream", timeout=20) as answer:
        return json.load(answer)


def check(name: str, passed: bool, detail: object = "") -> None:
    if not passed:
        failed.append(name)
    print(f"{'ok  ' if passed else 'FAIL'} help nginx: {name}" + ("" if passed else f" ({detail})"))


def together(*urls: str) -> list[int]:
    """The first request is under way when the others start."""
    results = [0] * len(urls)

    def run(i: int) -> None:
        results[i] = call(urls[i])

    threads = [threading.Thread(target=run, args=(i,)) for i in range(len(urls))]
    for thread in threads:
        thread.start()
        time.sleep(0.3)
    for thread in threads:
        thread.join()
    return results


for _ in range(50):
    try:
        set_upstream()
        call(f"{PROXY}/help/ready")
        break
    except OSError:
        time.sleep(0.1)

set_upstream()
call(f"{PROXY}/help/body", "GET", b"lang=ar")
check("a GET body never reaches the app", [r["body"] for r in reached()] == [0], reached())

set_upstream()
call(f"{PROXY}/help/acme/a/1/vote", "POST", b"helpful=yes")
check("a vote keeps its body", [r["body"] for r in reached()] == [11], reached())

# A page is cached, then taken away: once one visitor got the 404, nobody gets the old copy.
set_upstream()
call(f"{PROXY}/help/gone")
time.sleep(2)
set_upstream(404, "public, max-age=10", 1)
call(f"{PROXY}/help/gone")
time.sleep(2)
answers = together(f"{PROXY}/help/gone", f"{PROXY}/help/gone")
check("an unpublished page does not come back", answers == [404, 404], answers)

set_upstream(delay=2)
started = time.monotonic()
together(f"{PROXY}/help/acme/a/1/seen", f"{PROXY}/help/acme/a/1/seen")
took = time.monotonic() - started
check("the view pixel waits for no other reader", took < 3.5 and len(reached()) == 2, took)

set_upstream(cache="public, max-age=60")
call(f"{PROXY}/api/omni/v1/help-images/token")
call(f"{PROXY}/api/omni/v1/help-images/token")
check("an article image is served from the cache", len(reached()) == 1, reached())

set_upstream()
status = call(f"{PROXY}/api/omni/help/acme")
check("the pages have no second address", status == 404 and reached() == [], status)

sys.exit(1 if failed else 0)
