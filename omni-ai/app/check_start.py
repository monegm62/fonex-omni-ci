"""``python -m app.check_start``: may this process start with the settings it has? One line says
what is missing. Run before the web processes, which would otherwise be started again and again, and
before an update stops the running version (deploy/fonex-deploy.sh)."""

import sys

from app.config import settings_or_exit
from app.custom_tools import startup_check
from app.sandbox.runner import SandboxInputError, SandboxRefused


def main() -> None:
    settings = settings_or_exit()
    try:
        startup_check(settings)
    except (SandboxInputError, SandboxRefused) as exc:
        print(f"omni-ai does not start: {exc}", file=sys.stderr, flush=True)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
