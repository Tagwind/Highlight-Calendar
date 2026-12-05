/**
 * hl-wizard — Generic multi-step guided flow container
 *
 * Usage:
 *   <hl-wizard>
 *     <hl-wizard-step title="Choose a provider">...</hl-wizard-step>
 *     <hl-wizard-step title="Sync options">...</hl-wizard-step>
 *     <hl-wizard-step title="Pick calendars" final-label="Finish">...</hl-wizard-step>
 *   </hl-wizard>
 *
 * Steps are plain light-DOM children — same pattern as <hl-option> inside
 * <hl-drop-down>. Only the active step is visible (via ::slotted CSS).
 *
 * Advancing can be blocked by a step: before moving forward, hl-wizard
 * dispatches a cancelable 'wizard-will-advance' event ON THE CURRENT STEP.
 * A step's own script can listen for that on itself and call
 * event.preventDefault() to stop navigation (e.g. "no provider selected yet").
 *
 * Public API (call directly on the <hl-wizard> element):
 *   next()          — advance one step, unless blocked (see above)
 *   back()           — go to the previous step
 *   goTo(stepId)     — jump to the step whose child has [step-id="stepId"]
 *   goToIndex(i)     — jump to step by index
 *   reset()          — return to step 0
 *
 * Events (fired on the <hl-wizard> element, bubble):
 *   wizard-step-change  — detail: { index, stepId, total }
 *   wizard-complete      — fired instead of advancing past the last step
 *   wizard-cancel         — fired when the Cancel button is clicked
 */

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="/static/css/baseStyleSheet.css">
  <link rel="stylesheet" href="/static/js/components/complex/wizards/wizard.css">
  <div class="hl-wizard">
    <div class="hl-wizard__header">
      <div class="hl-wizard__title"></div>
      <div class="hl-wizard__progress"></div>
    </div>
    <div class="hl-wizard__body">
      <slot></slot>
    </div>
    <div class="hl-wizard__footer">
      <hl-button class="hl-wizard__cancel" label="Cancel"></hl-button>
      <div class="hl-wizard__footer-right">
        <hl-button class="hl-wizard__back" label="Back"></hl-button>
        <hl-button class="hl-wizard__next" label="Next"></hl-button>
      </div>
    </div>
  </div>
`;

class HlWizard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));

    this._titleEl = this.shadowRoot.querySelector(".hl-wizard__title");
    this._progressEl = this.shadowRoot.querySelector(".hl-wizard__progress");
    this._cancelBtn = this.shadowRoot.querySelector(".hl-wizard__cancel");
    this._backBtn = this.shadowRoot.querySelector(".hl-wizard__back");
    this._nextBtn = this.shadowRoot.querySelector(".hl-wizard__next");

    this._currentIndex = 0;
  }

  connectedCallback() {
    this._cancelBtn.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("wizard-cancel", { bubbles: true }));
    });
    this._backBtn.addEventListener("click", () => this.back());
    this._nextBtn.addEventListener("click", () => this.next());

    this._steps = [...this.querySelectorAll("hl-wizard-step")];
    this._applyActiveStep();
  }

  get steps() {
    return this._steps || [...this.querySelectorAll("hl-wizard-step")];
  }

  goToIndex(index) {
    if (index < 0 || index >= this.steps.length) return;
    this._currentIndex = index;
    this._applyActiveStep();
  }

  goTo(stepId) {
    const idx = this.steps.findIndex(
      (s) => s.getAttribute("step-id") === stepId,
    );
    if (idx !== -1) this.goToIndex(idx);
  }

  reset() {
    this.goToIndex(0);
  }

  next() {
    const current = this.steps[this._currentIndex];
    if (current) {
      const evt = new CustomEvent("wizard-will-advance", {
        bubbles: false,
        cancelable: true,
      });
      current.dispatchEvent(evt);
      if (evt.defaultPrevented) return;
    }

    if (this._currentIndex >= this.steps.length - 1) {
      this.dispatchEvent(new CustomEvent("wizard-complete", { bubbles: true }));
      return;
    }

    this._currentIndex++;
    this._applyActiveStep();
  }

  back() {
    if (this._currentIndex <= 0) return;
    this._currentIndex--;
    this._applyActiveStep();
  }

  _applyActiveStep() {
    this.steps.forEach((step, i) => {
      step.toggleAttribute("active", i === this._currentIndex);
    });

    const current = this.steps[this._currentIndex];
    this._titleEl.textContent = current?.getAttribute("title") || "";
    this._progressEl.textContent = `${this._currentIndex + 1} / ${this.steps.length}`;

    this._backBtn.toggleAttribute("disabled", this._currentIndex === 0);

    const isLast = this._currentIndex === this.steps.length - 1;
    this._nextBtn.setAttribute(
      "label",
      isLast ? current?.getAttribute("final-label") || "Finish" : "Next",
    );

    this.dispatchEvent(
      new CustomEvent("wizard-step-change", {
        bubbles: true,
        detail: {
          index: this._currentIndex,
          stepId: current?.getAttribute("step-id") || null,
          total: this.steps.length,
        },
      }),
    );
  }
}

class HlWizardStep extends HTMLElement {
  // Lightweight host element — hl-wizard controls visibility via [active]
}

customElements.define("hl-wizard", HlWizard);
customElements.define("hl-wizard-step", HlWizardStep);
