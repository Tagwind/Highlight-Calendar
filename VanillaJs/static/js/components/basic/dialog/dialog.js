/**
 * hl-dialog — Reusable centered modal, built on the native <dialog> element.
 *
 * Usage:
 *   <hl-dialog>
 *     <p>Any content goes here as light-DOM children.</p>
 *   </hl-dialog>
 *
 * Using the native <dialog> element (via showModal()) gets centering,
 * a backdrop, focus trapping, and Escape-to-close for free — no custom
 * positioning or keyboard handling needed.
 *
 * Attributes:
 *   open   — reflects visibility; toggling it shows/hides the dialog
 *
 * Public API:
 *   show()   — open the dialog
 *   close()  — close the dialog
 *
 * Events (fired on the <hl-dialog> element, bubble):
 *   dialog-close  — fired whenever the dialog closes, for ANY reason
 *                    (Escape key, backdrop click, or a programmatic close())
 */

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="/static/css/baseStyleSheet.css">
  <link rel="stylesheet" href="/static/js/components/basic/dialog/dialog.css">
  <dialog class="hl-dialog">
    <div class="hl-dialog__panel">
      <slot></slot>
    </div>
  </dialog>
`;

class HlDialog extends HTMLElement {
  static get observedAttributes() {
    return ["open"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));
    this._dialogEl = this.shadowRoot.querySelector("dialog");
  }

  connectedCallback() {
    // Fires on Escape (after 'cancel'), backdrop click via our own listener
    // below calling .close(), and any other native/programmatic close.
    this._dialogEl.addEventListener("close", () => {
      this.removeAttribute("open");
      this.dispatchEvent(new CustomEvent("dialog-close", { bubbles: true }));
    });

    // Click landing directly on the <dialog> backdrop area (not the panel
    // content inside it) closes the dialog — standard modal convention.
    this._dialogEl.addEventListener("click", (e) => {
      if (e.target === this._dialogEl) this.close();
    });

    if (this.hasAttribute("open")) this._show();
  }

  attributeChangedCallback(name, _oldVal, newVal) {
    if (name !== "open" || !this._dialogEl) return;
    if (newVal !== null) this._show();
    else this._hide();
  }

  show() {
    this.setAttribute("open", "");
  }

  close() {
    this.removeAttribute("open");
  }

  _show() {
    if (!this._dialogEl.open) this._dialogEl.showModal();
  }

  _hide() {
    if (this._dialogEl.open) this._dialogEl.close();
  }
}

customElements.define("hl-dialog", HlDialog);
