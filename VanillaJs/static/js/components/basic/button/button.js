/**
 * hl-button — Custom themed button matching hl-drop-down's trigger look
 *
 * Usage:
 *   <hl-button label="Save"></hl-button>
 *   <hl-button icon="trash"></hl-button>                  <!-- icon-only -->
 *   <hl-button icon="trash" label="Delete"></hl-button>   <!-- icon + label -->
 *   <hl-button label="Connect" disabled></hl-button>
 *
 * Attributes:
 *   icon      — optional icon name, looked up via icons.js (getIcon/onIconsReady)
 *   label     — optional button text
 *   disabled  — disables the button (boolean)
 *
 * Events:
 *   click     — native click event, bubbles as usual (fires only when not disabled)
 */

import { getIcon, onIconsReady } from "../../../icons.js";

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="/static/css/baseStyleSheet.css">
  <link rel="stylesheet" href="/static/js/components/basic/button/button.css">
  <button class="hl-button" part="button" type="button">
    <span class="hl-button__icon"></span>
    <span class="hl-button__label"></span>
  </button>
`;

class Button extends HTMLElement {
  static get observedAttributes() {
    return ["icon", "label", "disabled"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));

    this._button = this.shadowRoot.querySelector(".hl-button");
    this._iconEl = this.shadowRoot.querySelector(".hl-button__icon");
    this._labelEl = this.shadowRoot.querySelector(".hl-button__label");
    this._iconToken = 0; // guards against stale onIconsReady callbacks stacking up
  }

  connectedCallback() {
    this._button.addEventListener("click", (e) => {
      if (this.disabled) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    });
    this._render();
  }

  attributeChangedCallback() {
    if (this._button) this._render();
  }

  get icon() {
    return this.getAttribute("icon");
  }

  get label() {
    return this.getAttribute("label") || "";
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  _render() {
    this._button.disabled = this.disabled;
    this._button.classList.toggle(
      "hl-button--icon-only",
      !!this.icon && !this.label,
    );

    this._labelEl.textContent = this.label;
    this._labelEl.style.display = this.label ? "" : "none";

    this._iconEl.textContent = "";
    this._iconEl.style.display = this.icon ? "" : "none";
    if (this.icon) {
      const iconName = this.icon;
      const token = ++this._iconToken;
      onIconsReady(() => {
        if (token !== this._iconToken) return; // a newer render superseded this one
        this._iconEl.textContent = ""; // clear again in case of late resolution
        const svg = getIcon(iconName);
        if (svg) this._iconEl.appendChild(svg);
      });
    }
  }
}

customElements.define("hl-button", Button);
