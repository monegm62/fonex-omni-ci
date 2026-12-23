"""The Celery worker talks to Redis through kombu's Redis transport.

omni-ai used to pin redis-py below 6 while the kombu that celery resolves refuses anything older
than 6.1 (``VersionMismatch`` when the worker opens its broker channel) and imports ``packaging``.
These checks fail if the installed packages do not satisfy kombu's own Redis requirements.
"""

from importlib.metadata import requires, version
from types import SimpleNamespace

from kombu.transport import redis as redis_transport
from packaging.requirements import Requirement


def test_installed_packages_satisfy_kombu_redis_extra() -> None:
    redis_extra = [
        Requirement(raw)
        for raw in requires("kombu") or []
        if Requirement(raw).marker is not None
        and Requirement(raw).marker.evaluate({"extra": "redis"})
    ]
    assert redis_extra, "kombu declares no requirements for its redis extra"
    unmet = [
        f"{req} (installed {version(req.name)})"
        for req in redis_extra
        if not req.specifier.contains(version(req.name), prereleases=True)
    ]
    assert unmet == []


def test_worker_redis_channel_accepts_installed_redis_py() -> None:
    channel = SimpleNamespace(global_keyprefix="", Client=object)
    client_factory = redis_transport.Channel._get_client(channel)
    assert client_factory is not None
