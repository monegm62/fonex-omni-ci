"""The rules of acceptance-journey.py that need no server: what it warns of, and that it always cleans up."""

import contextlib
import email.message
import importlib.util
import io
import pathlib
import unittest

path = pathlib.Path(__file__).parent.parent / "acceptance-journey.py"
spec = importlib.util.spec_from_file_location("journey", path)
journey = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journey)

HEADERS = {
    "Content-Security-Policy": "script-src 'self'", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "x", "Strict-Transport-Security": "max-age=1",
}  # fmt: skip


class Site(journey.Site):
    """Answers what it is told and keeps every call."""

    def __init__(self, headers=(), untrusted=False):
        super().__init__("https://support.example.com")
        self.sent, self.untrusted, self.told = [], untrusted, email.message.Message()
        for name, value in dict(headers).items():
            self.told[name] = value

    def ask(self, method, address, body=None, headers=None, form=None, timeout=60):
        if self.untrusted:
            self.untrusted = False
            raise journey.Failed("no answer: CERTIFICATE_VERIFY_FAILED certificate verify failed")
        self.sent.append((method, address, body))
        items = [{"id": 5}] if method == "GET" else []
        return journey.Answer(200, self.told, journey.json.dumps({"items": items, "id": 5}).encode())


def make(site, **steps):
    given = {"url": site.url, "issuer": "", "company": 1, "ai": {"provider": "openai", "key": "key-1"}}
    made = journey.Journey(given)
    made.site = site
    for name in ("closed_doors", "sign_in", "web_chat", "live_line", "file", "ticket", "report", "flow", "ai_service"):
        setattr(made, name, steps.get(name, lambda: None))
    return made


def run(made, error=None):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.suppress(*([error] if error else [])):
        made.run()
    return out.getvalue().splitlines()


def fail_with(error):
    def step():
        raise error

    return step


class JourneyTest(unittest.TestCase):
    def assert_tidied(self, site):
        calls = [(method, address) for method, address, _ in site.sent]
        for gone in ("/flows/v1/flows/5", "/flows/v1/api-keys/5", "/ai/v1/agents/5"):
            self.assertIn(("DELETE", gone), calls)
        last = [body for method, address, body in site.sent if address.endswith("llm-settings")][-1]
        self.assertEqual(last, {"chat_provider": "anthropic"})  # another provider: the key is forgotten
        self.assertLess(calls.index(("DELETE", "/ai/v1/agents/5")), len(calls) - 1)

    def test_an_error_nobody_thought_of_fails_one_line_and_the_rest_goes_on(self):
        site = Site(HEADERS)
        made = make(site, ticket=fail_with(RuntimeError("odd")))
        lines = run(made)
        self.assertIn("FAIL a ticket: RuntimeError odd", lines)
        self.assertIn("ok   a report", lines)
        self.assertEqual(lines[-1], "ok   cleaned up")
        self.assert_tidied(site)

    def test_a_check_that_is_cut_off_leaves_no_key(self):
        site = Site(HEADERS)
        lines = run(make(site, ai_service=fail_with(KeyboardInterrupt())), KeyboardInterrupt)
        self.assertEqual(lines[-1], "ok   cleaned up")
        self.assert_tidied(site)

    def test_without_hsts_it_only_warns(self):
        missing = {name: value for name, value in HEADERS.items() if name != "Strict-Transport-Security"}
        made = make(Site(missing))
        lines = run(made)
        self.assertTrue(any(line.startswith("warn security headers: no HSTS") for line in lines), lines)
        self.assertFalse(any(line.startswith("FAIL security") for line in lines))
        made = make(Site({name: value for name, value in missing.items() if name != "X-Frame-Options"}))
        self.assertIn("FAIL security headers: missing or wrong: x-frame-options", run(made))

    def test_the_key_never_goes_over_a_certificate_that_is_not_trusted(self):
        site = Site(HEADERS, untrusted=True)
        lines = run(make(site))
        self.assertIn("skip an AI answer: the key is not sent, because the certificate is not trusted", lines)
        self.assertNotIn("key-1", str(site.sent))


if __name__ == "__main__":
    unittest.main()
