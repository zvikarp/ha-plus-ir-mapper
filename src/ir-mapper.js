import "./device-editor.js";
import messages from "./translations/en.json";
import { localize, haContext } from "@ha-plus/ui";
const t = (key, values) => localize(haContext(), messages, key, values);

import { appFooter, controlStyles, el as node, colorSwatch, button, icon, notice, panelHeader, iconButton, overflowMenu, showToast, applyPreferences, formatNumber, loadNativeSlider, loadNativeComponents, collectionLayoutStyles, collectionCreateButton, confirmDialog, nativeSlider } from "@ha-plus/ui";

/* HA+ IR: one theme-aware control surface shared by the panel and dashboard. */
const addUrl = "/ha-plus-ir?setup=1";
const devices = (hass) =>
	Object.values(hass?.states || {}).filter((s) => s.attributes?.ir_mapper);
const remoteUsable = (hass, state) => {
    const remote = hass?.states?.[state?.attributes?.ir_remote];
    return Boolean(hass?.connected !== false && state?.attributes?.ir_mapper
        && !["unavailable", "unknown"].includes(state.state)
        && remote && !["off", "unavailable", "unknown"].includes(remote.state));
};

const panelStyles = `
  .surface.flat { border: 0; box-shadow: none; background: transparent; padding: 0; }
  .flat > section { border-block-start: 1px solid var(--divider-color, #e0e0e0); padding-block: 16px; }
  .ir-editor-dialog { width: min(760px, calc(100% - 32px)); box-sizing: border-box; }
`;

async function editorDevice(hass, deviceId) {
  const helpers = await hass.callWS({ type: "broadlink_ir_mapper/devices" });
  const entry = helpers.find(item => item.devices.some(device => device.unique_id === deviceId));
  const device = entry?.devices.find(item => item.unique_id === deviceId);
  if (deviceId && !device) throw new Error("This light is managed in YAML. Edit its YAML configuration in Home Assistant.");
  return { helpers, entry, device };
}

async function openDeviceEditor(host, deviceId) {
  if (!host._hass?.user?.is_admin || host._editor || host._openingEditor) return;
  host._openingEditor = true;
  const previousFocus = host.shadowRoot.activeElement;
  let dialog;
  try {
    await loadNativeComponents(host);
    const { helpers, entry, device } = await editorDevice(host._hass, deviceId);
    dialog = node("dialog", undefined, "ir-editor-dialog");
    dialog.setAttribute("aria-label", device ? `Edit ${device.name}` : "Add an IR device");
    const editor = document.createElement("ha-plus-ir-device-editor");
    host._editor = editor;
    const close = () => {
      if (host._editor !== editor) return;
      host._editor = undefined;
      dialog.remove();
      host.hass = host._hass;
      previousFocus?.focus();
    };
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (!editor._busy) close();
    });
    dialog.append(editor);
    host.shadowRoot.append(dialog);
    const ready = editor.configure(host._hass, helpers, device ? { entry, device } : undefined, close);
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    await ready;
  } catch (error) {
    dialog?.remove();
    host._editor = undefined;
    host.shadowRoot.prepend(notice(error.message || "Could not open device setup", "error"));
  } finally {
    host._openingEditor = false;
  }
}

class IRCard extends HTMLElement {
  _t(key, values) { return localize(this._hass, messages, key, values); }

	constructor() {
		super();
		this.attachShadow({ mode: "open" });
		this._busy = false;
		this._editing = false;
	}
	setConfig(config) {
		this._config = { ...config };
		this.render();
	}
	set hass(value) {
		this._hass = value;
        applyPreferences(this, value);
        if (this._editor) { this._editor._hass = value; return; }
        if (value.connection && !this._nativeLoading && !this._nativeReady) {
          this._nativeLoading = true;
          loadNativeSlider(this).then(() => { this._nativeReady = true; this._uiError = undefined; this.render(); })
            .catch(error => { this._uiError = error.message; this.render(); })
            .finally(() => { this._nativeLoading = false; });
        }
		const entity =
			value.states[this._config?.entity || devices(value)[0]?.entity_id];
		const signature = JSON.stringify([
			entity,
			value.states[entity?.attributes.ir_remote]?.state,
			value.user?.is_admin,
            value.locale,
		]);
		if (this._editing && !remoteUsable(value, entity)) this._editing = false;
		if (!this._editing && signature !== this._signature) {
			this._signature = signature;
			this.render();
		}
	}
	getCardSize() {
		return 5;
	}
	static getStubConfig(hass) {
		return { entity: devices(hass)[0]?.entity_id || "" };
	}
	static getConfigElement() {
		return document.createElement("ha-plus-ir-card-editor");
	}
	_button(text, action, cls) {
        const control = button(text, action, this._busy, cls);
        control.dataset.focus = cls || text;

		return control;
	}
	async _run(domain, service, data = {}, entityId = this._entityId) {
		if (this._busy || entityId !== this._entityId
            || !remoteUsable(this._hass, this._hass.states[entityId])) return;
		const focus = this.shadowRoot.activeElement?.dataset.focus;
		this._error = null;
		this._busy = true;
		this.render();
		try {
			await this._hass.callService(domain, service, {
				entity_id: this._entityId,
				...data,
			});
            if (entityId !== this._entityId) return;
            this._retry = undefined;
            showToast(this, this._t("command_sent"));
		} catch (err) {
            if (entityId !== this._entityId) return;
            this._retry = () => this._run(domain, service, data, entityId);
			this._error =
				err?.message || this._t("command_failed_check_the_broadlink_remote_and_retry");
		} finally {
			this._busy = false;
			this.render();
			if (focus && entityId === this._entityId)
				[...this.shadowRoot.querySelectorAll("[data-focus]")]
					.find((el) => el.dataset.focus === focus)
					?.focus();
		}
	}
	render() {
		if (!this._hass || !this._config) return;
		const entityId = this._config.entity || devices(this._hass)[0]?.entity_id;
		if (entityId !== this._entityId) {
            this._error = this._retry = undefined;
            this._editing = false;
        }
		this._entityId = entityId;
		const state = this._hass.states[entityId];
		this.shadowRoot.replaceChildren(node("style", controlStyles + panelStyles));
		const surface = node("div", undefined, "surface flat");
		this.shadowRoot.append(surface);
		if (!state || !state.attributes.ir_mapper) {
			const empty = node("div", undefined, "empty");
			empty.append(
				node("h2", this._t("choose_an_ir_light")),
				node(
					"p",
					this._t("select_a_ha_ir_entity_in_the_card_editor_or_add_your_first_device"),
				),
			);
			const link = node("a", this._t("set_up_an_ir_light"));
			link.href = addUrl;
			empty.append(link);
			surface.append(empty);
			return;
		}
		const attr = state.attributes,
			on = state.state === "on";
		const unavailable = !remoteUsable(this._hass, state);
		const top = node("div", undefined, "top"),
			heading = node("div", undefined, "heading");
		const status = node("div", undefined, "status");
		status.append(
			node("span", undefined, `dot ${on && !unavailable ? "on" : ""}`),
			node(
				"span",
				unavailable
					? this._t("remote_unavailable")
					: this._busy
						? this._t("sending_command")
						: on
							? this._t("on_assumed_state")
							: this._t("off_assumed_state"),
			),
		);
		heading.append(
			node("h2", this._config.title || attr.friendly_name || entityId),
			status,
		);
		const powerLabel = on ? this._t("turn_off") : this._t("turn_on");
        const togglePower = () => this._run("light", on ? "turn_off" : "turn_on");
        const nativePower = Boolean(customElements.get("ha-icon-button"));
        const power = nativePower
          ? iconButton(powerLabel, "mdi:power", togglePower, this._busy || unavailable)
          : this._button(undefined, togglePower, `power ${on ? "on" : ""}`);
        power.dataset.focus = "power";
        power.setAttribute("aria-label", powerLabel);
        power.setAttribute("aria-pressed", String(on));
        power.disabled ||= unavailable;
        if (!nativePower) {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("viewBox", "0 0 24 24");
		svg.setAttribute("aria-hidden", "true");
		const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
		path.setAttribute("fill", "currentColor");
		path.setAttribute(
			"d",
			"M11 2h2v10h-2zM6.3 4.9l1.4 1.4A7 7 0 1 0 16.3 6.3l1.4-1.4a9 9 0 1 1-11.4 0",
		);
		svg.append(path);
		power.append(svg);
        }
        top.append(heading, power);
        if (this._hass.user?.is_admin && attr.ir_device_id) {
          const edit = iconButton("Edit device settings", "mdi:pencil", () => openDeviceEditor(this, attr.ir_device_id));
          top.append(edit, overflowMenu([
            { label: "Factory Reset", run: () => this._changeDevice("reset", attr.ir_device_id) },
            { label: "Delete", run: () => this._changeDevice("delete", attr.ir_device_id) },
          ]));
        }
		surface.append(top);
		if (attr.ir_dimmable) {
			const section = node("section", undefined, "controls"),
				label = node("label", undefined, "label");
			label.htmlFor = "brightness";
			label.append(
				node("span", this._t("brightness")),
				node(
					"span",
					this._t("estimated", { value1: Math.round(((attr.brightness || 0) / 255) * 100) }),
				),
			);
            const input = nativeSlider({
              label: this._t("brightness"), min: 1, max: 255, value: Number(attr.brightness || 255),
              disabled: this._busy || unavailable, hass: this._hass,
              preview: value => {
                this._editing = true;
                label.lastChild.textContent = this._t("release_to_send", { value1: formatNumber(this._hass, Math.round(value / 255 * 100)) });
              },
              change: value => {
                if (input.getRootNode() !== this.shadowRoot) return;
                this._editing = false;
                this._run("light", "turn_on", { brightness: value }, entityId);
              },
            });
            input.dataset.focus = "brightness";
            input.id = "brightness";
            const cancel = () => {
              if (input.getRootNode() !== this.shadowRoot || !this._editing) return;
              this._editing = false;
              this._signature = undefined;
              this.hass = this._hass;
            };
            input.addEventListener("blur", cancel);
            input.addEventListener("pointercancel", cancel);
			section.append(
				label,
				input,
				node(
					"div",
					this._t("steps_ir_brightness_is_approximate", { value1: attr.ir_brightness_steps ?? "—" }),
					"hint",
				),
			);
			surface.append(section);
		}
		if (attr.ir_colors?.length) {
			const section = node("section", undefined, "controls"),
				swatches = node("div", undefined, "swatches");
			section.append(node("div", this._t("colors"), "label"), swatches);
			for (const color of attr.ir_colors) {
				const button = this._button(
					undefined,
					() => this._run("light", "turn_on", { rgb_color: color.rgb }),
					"swatch",
				);
				colorSwatch(button, color.rgb);
				button.dataset.focus = "color:" + color.name;
				button.title = color.name;
				button.setAttribute("aria-label", color.name);
				button.setAttribute(
					"aria-pressed",
					String(
						on &&
							!attr.effect &&
							JSON.stringify(color.rgb) === JSON.stringify(attr.rgb_color),
					),
				);
				button.disabled ||= unavailable;
				swatches.append(button);
			}
			surface.append(section);
		}
		if (attr.effect_list?.length) {
			const section = node("section", undefined, "controls"),
				effects = node("div", undefined, "effects");
			section.append(node("div", this._t("effects"), "label"), effects);
			for (const effect of attr.effect_list) {
				const button = this._button(
					effect,
					() => this._run("light", "turn_on", { effect }),
					"effect",
				);
				button.dataset.focus = "effect:" + effect;
				button.setAttribute(
					"aria-pressed",
					String(on && attr.effect === effect),
				);
				button.disabled ||= unavailable;
				effects.append(button);
			}
			surface.append(section);
		}
        const error = this._uiError || this._error || attr.ir_last_error;
		if (error) {
			const message = notice(error, "error");
            if (this._retry && !unavailable) message.append(button(this._t("common.retry"), this._retry, this._busy));
			surface.append(message);
		}
		const footer = node("div", undefined, "footer");
		if (attr.ir_can_resynchronize) {
			const sync = this._button(this._t("resync_to_full_brightness"), () =>
				this._run("broadlink_ir_mapper", "resynchronize"),
			);
			sync.disabled ||= unavailable;
			footer.append(sync);
		}

		surface.append(footer);
	}
  async _changeDevice(action, deviceId) {
    if (!this._hass?.user?.is_admin || this._changingDevice) return;
    this._changingDevice = true;
    try {
      const { entry, device } = await editorDevice(this._hass, deviceId);
      const deleting = action === "delete";
      const confirmed = await confirmDialog(this, {
        title: deleting ? `Delete ${device.name}?` : `Reset ${device.name}?`,
        message: deleting
          ? "Remove this light and its mappings from HA+ IR Mapper. The original learned codes stay in BroadLink storage."
          : "Restore the default brightness step count and remove optional commands, presets, and effects. Power on and off stay mapped.",
        confirmLabel: deleting ? "Delete" : "Reset",
      });
      if (!confirmed || !this._hass.user?.is_admin) return;
      const target = { entry_id: entry.entry_id, revision: entry.revision, device_id: deviceId };
      if (deleting) {
        await this._hass.callWS({ type: "broadlink_ir_mapper/delete_device", ...target });
      } else {
        const definition = { ...device, brightness_steps: 10, colors: [], effects: [],
          ir_codes: { power_on: device.ir_codes.power_on, power_off: device.ir_codes.power_off } };
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
        await this._hass.callWS({ type: "broadlink_ir_mapper/save_device", ...target, definition, request_id: requestId });
      }
      showToast(this, deleting ? "IR light deleted" : "IR light reset");
    } catch (error) {
      this.shadowRoot.prepend(notice(error.message || "Could not update the IR light", "error"));
    } finally {
      this._changingDevice = false;
    }
  }

}

class IRPanel extends HTMLElement {
  _t(key, values) { return localize(this._hass, messages, key, values); }

  set panel(value) {
    this._panel = value;
    const version = this.shadowRoot.querySelector("[data-version]");
    if (version) version.textContent = value?.config?.version ? `v${value.config.version}` : "";
  }
  set narrow(value) {
    this._narrow = value;
    const menu = this.shadowRoot?.querySelector("ha-menu-button");
    if (menu) menu.narrow = value;
  }

	constructor() {
		super();
		this.attachShadow({ mode: "open" });
	}
	set hass(value) {
        this._hass = value;
        applyPreferences(this, value);
        if (this._editor) { this._editor._hass = value; return; }
        const menu = this.shadowRoot.querySelector("ha-menu-button");
        if (menu) menu.hass = value;
		if (!this._built) {
			this._built = true;
			this.build();
            const params = new URLSearchParams(window.location?.search || "");
            if (value.user?.is_admin && (params.has("setup") || params.has("device"))) {
              this._openEditor(params.get("device") || undefined);
            }
		}
        const states = devices(value);
        const entries = states.map(state => ({
          id: state.entity_id,
          name: state.attributes.friendly_name || state.entity_id,
        })).sort((a, b) => a.name.localeCompare(b.name));
        const ids = JSON.stringify([value.user?.is_admin, value.locale, entries]);
		if (ids !== this._ids) {
			this._ids = ids;
			this._grid.replaceChildren();
            this._renderNavigation(entries);
            const byId = new Map(states.map(state => [state.entity_id, state]));
			for (const { id } of entries) {
                const state = byId.get(id);
				const card = document.createElement("ha-plus-ir-card");
				card.setConfig({ entity: state.entity_id });
                const item = node("section");
                item.dataset.device = state.entity_id;
                item.append(card);
				this._grid.append(item);
			}
            this._selectDevice(entries.some(({ id }) => id === this._selected) ? this._selected : entries[0]?.id);
		}
		this._empty.hidden = states.length > 0;
		for (const card of this._grid.querySelectorAll("ha-plus-ir-card")) card.hass = value;
        for (const control of this._addButtons) control.hidden = !value.user?.is_admin;
        this._mobile.hidden = !entries.length && !value.user?.is_admin;
	}
    _renderNavigation(entries) {
      this._navItems.replaceChildren();
      this._picker.replaceChildren();
      this._pickerLabel.hidden = this._picker.hidden = !entries.length;
      for (const { id, name } of entries) {
        const choice = node("button", undefined, "ha-plus-collection-item");
        choice.type = "button";
        choice.dataset.device = id;
        choice.append(icon("mdi:lightbulb-outline"), node("span", name, "ha-plus-collection-name"));
        choice.addEventListener("click", () => this._selectDevice(id));
        this._navItems.append(choice);
        const option = node("option", name);
        option.value = id;
        this._picker.append(option);
      }
    }
    _selectDevice(id) {
      this._selected = id;
      for (const option of this._picker.options) option.selected = option.value === id;
      for (const choice of this._navItems.querySelectorAll("button")) {
        choice.setAttribute("aria-current", choice.dataset.device === id ? "page" : "false");
      }
      for (const item of this._grid.children) item.hidden = item.dataset.device !== id;
    }
    _openEditor(deviceId) { return openDeviceEditor(this, deviceId); }
	build() {
		this.shadowRoot.append(node("style", controlStyles + collectionLayoutStyles + panelStyles));
        this._layout = node("div", undefined, "ha-plus-collection-layout");
        this._nav = node("nav", undefined, "ha-plus-collection-nav");
        this._nav.setAttribute("aria-label", this._t("devices"));
        this._navItems = node("div", undefined, "ha-plus-collection-items");
        const actions = node("div", undefined, "ha-plus-collection-create");
        const add = collectionCreateButton(this._t("add_device"), () => this._openEditor());
        const addMobile = collectionCreateButton(this._t("add_device"), () => this._openEditor());
        this._addButtons = [add, addMobile];
        actions.append(add);
        this._nav.append(this._navItems, actions);
        this._mobile = node("div", undefined, "ha-plus-collection-mobile");
        this._picker = node("select");
        this._picker.id = "device-navigation";
        this._pickerLabel = node("label", this._t("devices"));
        this._pickerLabel.htmlFor = this._picker.id;
        this._picker.addEventListener("change", () => this._selectDevice(this._picker.value));
        this._mobile.append(this._pickerLabel, this._picker, addMobile);
        const header = panelHeader("HA+ IR Mapper", { hass: this._hass, narrow: this._narrow,
          domain: "broadlink_ir_mapper", iconUrl: "/broadlink_ir_mapper/icon.png",
          onRefresh: () => { this._ids = undefined; this.hass = this._hass; } });
        const main = node("main", undefined, "ha-plus-collection-content");
		this._empty = node("section", undefined, "empty");
		this._empty.append(
			node("h2", this._t("bring_your_ir_lights_into_ha")),
			node(
				"p",
				this._t("add_a_device_choose_your_broadlink_remote_and_learn_its_buttons_no_yaml_or_copied_cod"),
			),
		);
		this._grid = node("div", undefined, "grid");
		main.append(this._empty, this._grid);
		const body = node("div", undefined, "ha-plus-collection-body");
        body.append(this._mobile, main, appFooter({
          githubUrl: "https://github.com/zvikarp/ha-plus-ir-mapper",
          documentationUrl: "https://github.com/zvikarp/ha-plus-ir-mapper#readme",
          version: this._panel?.config?.version,
        }));
        this._layout.append(this._nav, body);
        this.shadowRoot.append(header, this._layout);
	}
}
class IREditor extends HTMLElement {
  _t(key, values) { return localize(this._hass, messages, key, values); }

	setConfig(config) {
		this._config = config;
		this.render();
	}
	set hass(value) {
		this._hass = value;
		this.render();
	}
	render() {
		if (!this._hass || !this._config) return;
		this.replaceChildren();
		const picker = document.createElement("ha-entity-picker");
		picker.hass = this._hass;
		picker.label = "HA+ IR light";
		picker.value = this._config.entity || "";
		picker.includeDomains = ["light"];
		picker.entityFilter = (e) =>
			Boolean(this._hass.states[e.entity_id]?.attributes.ir_mapper);
		picker.addEventListener("value-changed", (e) => {
			if (!e.detail.value) return;
			this._config = { ...this._config, entity: e.detail.value };
			this.dispatchEvent(
				new CustomEvent("config-changed", {
					detail: { config: this._config },
					bubbles: true,
					composed: true,
				}),
			);
		});
		this.append(picker);
	}
}
customElements.define("ha-plus-ir-card", IRCard);
customElements.define("ha-plus-ir-panel", IRPanel);
customElements.define("ha-plus-ir-card-editor", IREditor);
window.customCards = window.customCards || [];
window.customCards.push({
	type: "ha-plus-ir-card",
	name: "HA+ IR",
	description:
		t("automatic_ir_presets_effects_brightness_and_resynchronization"),
	preview: true,
});
