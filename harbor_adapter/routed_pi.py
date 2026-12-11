"""Harbor agent that runs Pi with the pi-routed-harness plugin loaded.

Harbor's built-in Pi agent installs a clean Pi in each task container and has no
option for loading a custom extension. RoutedPi extends it in three places:

1. __init__(): config Best calls two providers, but Harbor forwards only the key of the
   model it was given (`routed-harness/auto`, which no provider owns). RoutedPi forwards
   both provider keys from the host (loaded by --env-file) to the agent run, plus
   ROUTER_ENGINE (--ak engine=rules|jev, default rules) and ROUTER_TASK_ID (the task id,
   taken from Harbor's trial folder) so each trace names its task.
2. install(): after Pi is installed, copy ../plugin into the container.
3. build_cli_flags(): start Pi with `--extension <plugin dir>`.

Loading the plugin explicitly (not through Pi's auto-discovery folder) makes a
missing or broken plugin fail the run: Pi 1.8.0 exits 1 when an --extension path is
missing or does not parse (checked 2026-12-08).

Usage, from the repository root:

    PYTHONPATH=. harbor run --agent harbor_adapter.routed_pi:RoutedPi \
        --model routed-harness/auto --env-file .env --ak engine=rules ...

Configs A and B run the same agent with one pinned model and no routing; only the
plugin's free-tier spacing applies (SPEC §6):

    ... --agent harbor_adapter.routed_pi:RoutedPi -m routed-harness/auto \
        --ak pin=google/gemini-2.5-flash-lite ...

ROUTER_OFF is never forwarded. The keys go only to the agent's
run step (not the verifier) and are redacted in Harbor's logs; traces store aliases only.

Configurations A and B use Harbor's standard agent (`--agent pi`) with a pinned model.
"""

from __future__ import annotations

import os
import shlex
from pathlib import Path
from typing import Literal

from harbor.agents.installed.pi import Pi, PiOptions
from harbor.environments.base import BaseEnvironment

# The Pi version this project is built and tested on.
PI_VERSION = "1.8.0"

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugin"
REMOTE_PLUGIN_DIR = "/opt/pi-routed-harness/plugin"

# Both providers in the pool (SPEC §3). Pi reads these names itself.
PROVIDER_KEYS = ("GEMINI_API_KEY", "OPENROUTER_API_KEY")
ENGINES = ("rules", "jev")


class RoutedPiOptions(PiOptions):
    """Pi's options plus ours. Harbor checks --ak values against this list before the
    agent starts. `engine` has no CLI or env annotation, so Harbor passes nothing to Pi
    for it; __init__ turns it into ROUTER_ENGINE."""

    engine: Literal["rules", "jev"] | None = None
    # Configs A and B: one fixed model ("provider/id" from pricing.json), no routing, but the
    # plugin's free-tier spacing still applies (SPEC §6, deviation in §3.1).
    pin: str | None = None


def task_id_from_logs_dir(logs_dir: Path) -> str | None:
    """Harbor writes agent logs to <job>/<task>__<suffix>/agent; return <task>."""
    trial = Path(logs_dir).parent.name
    task, sep, _suffix = trial.rpartition("__")
    return task if sep and task else None


class RoutedPi(Pi):
    options_model = RoutedPiOptions
    options: RoutedPiOptions

    def __init__(self, *args, version: str | None = None, **kwargs):
        # Pin Pi unless a run asks for another version explicitly (--ak version=...).
        super().__init__(*args, version=version or PI_VERSION, **kwargs)

        engine = self.options.engine or os.environ.get("ROUTER_ENGINE") or "rules"
        if engine not in ENGINES:
            raise ValueError(f"engine must be one of {ENGINES}, got {engine!r}")

        missing = [k for k in PROVIDER_KEYS if not (self._extra_env.get(k) or os.environ.get(k))]
        if missing:
            raise ValueError(f"Config Best needs both provider keys; missing: {', '.join(missing)} (use --env-file .env)")

        router_env = {k: self._extra_env.get(k) or os.environ[k] for k in PROVIDER_KEYS}
        router_env["ROUTER_ENGINE"] = engine
        if self.options.pin:
            router_env["ROUTER_PIN"] = self.options.pin
        if task_id := task_id_from_logs_dir(self.logs_dir):
            router_env["ROUTER_TASK_ID"] = task_id
        # Harbor applies extra_env to the agent's run step only.
        self._extra_env.update(router_env)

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
