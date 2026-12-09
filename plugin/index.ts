/**
 * pi-routed-harness: model-routing plugin for Pi.
 *
 * PLACEHOLDER. The router itself is not written yet; it will be built from SPEC.md.
 * For now this only records that the plugin was loaded, so a Harbor run can prove
 * it ran with the plugin (the entry lands in the Pi session file Harbor saves).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const PLUGIN_NAME = "pi-routed-harness";
export const PLUGIN_VERSION = "0.0.1";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event) => {
		pi.appendEntry("router-loaded", {
			plugin: PLUGIN_NAME,
			version: PLUGIN_VERSION,
			reason: event.reason,
			at: new Date().toISOString(),
		});
	});
}
