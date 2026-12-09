"""Harbor agent that runs Pi with the pi-routed-harness plugin loaded.

Harbor's built-in Pi agent installs a clean Pi in each task container and has no
option for loading a custom extension. RoutedPi extends it in two places only:

1. install(): after Pi is installed, copy ../plugin into the container.
2. build_cli_flags(): start Pi with `--extension <plugin dir>`.

Loading the plugin explicitly (not through Pi's auto-discovery folder) makes a
missing or broken plugin fail the run: Pi 1.8.0 exits 1 when an --extension path is
missing or does not parse (checked 2026-12-08).

Usage, from the repository root:

    PYTHONPATH=. harbor run --agent harbor_adapter.routed_pi:RoutedPi \
        --model routed-harness/auto --env-file .env ...

Configurations A and B use Harbor's standard agent (`--agent pi`) with a pinned model.
"""

from __future__ import annotations

import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

# The Pi version this project is built and tested on.
PI_VERSION = "1.8.0"

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugin"
REMOTE_PLUGIN_DIR = "/opt/pi-routed-harness/plugin"


class RoutedPi(Pi):
    def __init__(self, *args, version: str | None = None, **kwargs):
        # Pin Pi unless a run asks for another version explicitly (--ak version=...).
        super().__init__(*args, version=version or PI_VERSION, **kwargs)

    async def install(self, environment: BaseEnvironment) -> None:
        if not (PLUGIN_DIR / "index.ts").is_file():
            raise FileNotFoundError(f"Router plugin not found at {PLUGIN_DIR}/index.ts")
        # The plugin's dependencies (yaml) are installed locally and uploaded with it,
        # so task containers need no npm access for the plugin.
        if not (PLUGIN_DIR / "node_modules" / "yaml").is_dir():
            raise FileNotFoundError(f"Plugin dependencies missing: run `npm ci --ignore-scripts` in {PLUGIN_DIR}")

        await super().install(environment)

        remote = shlex.quote(REMOTE_PLUGIN_DIR)
        await self.exec_as_root(environment, command=f"mkdir -p {remote}")
        await environment.upload_dir(PLUGIN_DIR, REMOTE_PLUGIN_DIR)
        # Readable by the agent user, whoever the task image runs as.
        await self.exec_as_root(
            environment,
            command=f"chmod -R a+rX {shlex.quote(str(Path(REMOTE_PLUGIN_DIR).parent))}",
        )
        # Fail at install time, before any model call, if the upload did not land.
        result = await self.exec_as_agent(
            environment, command=f"test -r {remote}/index.ts && echo ok"
        )
        if "ok" not in (getattr(result, "stdout", "") or ""):
            raise RuntimeError(f"Router plugin missing in container at {REMOTE_PLUGIN_DIR}")

    def build_cli_flags(self) -> str:
        extension_flag = f"--extension {shlex.quote(REMOTE_PLUGIN_DIR)}"
        other_flags = super().build_cli_flags()
        return f"{extension_flag} {other_flags}".strip()
