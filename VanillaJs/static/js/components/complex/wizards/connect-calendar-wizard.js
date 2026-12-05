/**
 * hl-connect-calendar-wizard — Guided flow for connecting a calendar account.
 *
 * Step 1: pick a provider (Google, ...)
 * Step 2: choose 1-way vs 2-way sync, then redirect to Google OAuth
 * Step 3: (after the OAuth redirect returns) pick which calendars to import
 *
 * Because step 2 -> step 3 involves a full page navigation away to Google
 * and back, wizard state can't just live in memory — it's stashed in
 * sessionStorage before the redirect, and this component detects the
 * #connect-wizard=pick-calendars URL hash on load to resume at step 3.
 *
 * Usage: <hl-connect-calendar-wizard></hl-connect-calendar-wizard>
 * Mount/unmount this the same way you mount hl-settings — e.g. show it when
 * the user clicks "Connect a calendar" in your settings UI.
 */

import "./wizard.js";
import "../../basic/button/button.js";
import "../../basic/dialog/dialog.js";
import { onIconsReady, getIcon } from "../../../icons.js";

const STORAGE_KEY = "hl-connect-wizard-state";

const PROVIDERS = [
  { key: "google", label: "Google Calendar", icon: "google" },
  // { key: "outlook", label: "Outlook Calendar", icon: "outlook" }, // add when implemented
];

const template = document.createElement("template");
template.innerHTML = `
  <link rel="stylesheet" href="/static/css/baseStyleSheet.css">
  <link rel="stylesheet" href="/static/js/components/complex/wizards/connect-calendar-wizard.css">

  <hl-dialog open>
    <hl-wizard>
      <hl-wizard-step step-id="provider" title="Choose a calendar to connect">
        <div class="provider-grid"></div>
      </hl-wizard-step>

      <hl-wizard-step step-id="sync-options" title="Sync options">
        <div class="sync-options">
          <label class="sync-option">
            <input type="radio" name="sync-direction" value="pull" checked>
            <div>
              <div class="sync-option__title">One-way sync</div>
              <div class="sync-option__desc">Import events from this calendar. Changes made here won't be sent back.</div>
            </div>
          </label>
          <label class="sync-option">
            <input type="radio" name="sync-direction" value="two_way">
            <div>
              <div class="sync-option__title">Two-way sync</div>
              <div class="sync-option__desc">Import events, and also send changes made here back to this calendar. (Coming soon — selecting this saves your preference now.)</div>
            </div>
          </label>
        </div>
      </hl-wizard-step>

      <hl-wizard-step step-id="pick-calendars" title="Which calendars should sync?" final-label="Finish">
        <div class="calendar-picker">
          <label class="calendar-picker__all">
            <input type="checkbox" class="pick-all-checkbox">
            <strong>All calendars</strong>
          </label>
          <div class="calendar-picker__list"></div>
        </div>
      </hl-wizard-step>
    </hl-wizard>
  </hl-dialog>
`;

class HlConnectCalendarWizard extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));

    this._dialog = this.shadowRoot.querySelector("hl-dialog");
    this._wizard = this.shadowRoot.querySelector("hl-wizard");
    this._providerGrid = this.shadowRoot.querySelector(".provider-grid");
    this._calendarList = this.shadowRoot.querySelector(
      ".calendar-picker__list",
    );
    this._pickAllCheckbox = this.shadowRoot.querySelector(".pick-all-checkbox");

    this._selectedProvider = null;

    this._buildProviderStep();
    this._bindSyncOptionsStep();
    this._bindPickCalendarsStep();

    this._wizard.addEventListener("wizard-cancel", () => this._dialog.close());
    this._wizard.addEventListener("wizard-complete", () => this._finish());

    // Fires for ANY close (Escape, backdrop click, Cancel button, or our
    // own _finish() below) — this is the single place cleanup happens.
    this._dialog.addEventListener("dialog-close", () => {
      this.dispatchEvent(new CustomEvent("wizard-closed", { bubbles: true }));
      this.remove();
    });

    this._resumeIfReturningFromOAuth();
  }

  // -------------------------------------------------------------------
  // Step 1: provider picker
  // -------------------------------------------------------------------

  _buildProviderStep() {
    for (const p of PROVIDERS) {
      const btn = document.createElement("hl-button");
      btn.setAttribute("label", p.label);
      btn.setAttribute("icon", p.icon);
      btn.addEventListener("click", () => {
        this._selectedProvider = p.key;
        [...this._providerGrid.children].forEach((el) =>
          el.toggleAttribute("selected", el === btn),
        );
      });
      this._providerGrid.appendChild(btn);
    }

    const providerStep = this.shadowRoot.querySelector(
      'hl-wizard-step[step-id="provider"]',
    );
    providerStep.addEventListener("wizard-will-advance", (e) => {
      if (!this._selectedProvider) {
        e.preventDefault();
        // Minimal inline feedback — swap for a toast/snackbar if you have one
        this._providerGrid.classList.add("provider-grid--shake");
        setTimeout(
          () => this._providerGrid.classList.remove("provider-grid--shake"),
          400,
        );
      }
    });
  }

  // -------------------------------------------------------------------
  // Step 2: sync direction, then redirect to Google
  // -------------------------------------------------------------------

  _bindSyncOptionsStep() {
    const step = this.shadowRoot.querySelector(
      'hl-wizard-step[step-id="sync-options"]',
    );

    step.addEventListener("wizard-will-advance", (e) => {
      e.preventDefault(); // this step always redirects instead of advancing normally

      const direction = this.shadowRoot.querySelector(
        'input[name="sync-direction"]:checked',
      ).value;

      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          provider: this._selectedProvider,
          syncDirection: direction,
        }),
      );

      window.location.href = `/auth/${this._selectedProvider}/login?sync_direction=${direction}`;
    });
  }

  // -------------------------------------------------------------------
  // Step 3: pick calendars (after returning from OAuth)
  // -------------------------------------------------------------------

  async _resumeIfReturningFromOAuth() {
    const hash = window.location.hash;
    if (!hash.startsWith("#connect-wizard=pick-calendars")) return;

    const params = new URLSearchParams(hash.split("&").slice(1).join("&"));
    const accountId = params.get("account_id");
    if (!accountId) return;

    // Clean the hash so a page refresh doesn't re-trigger this
    history.replaceState(null, "", window.location.pathname);

    this._accountId = accountId;
    await this._loadCalendarsForPicking(accountId);
    this._wizard.goTo("pick-calendars");
  }

  async _loadCalendarsForPicking(accountId) {
    const res = await fetch("/api/calendar-accounts");
    const accounts = await res.json();
    const account = accounts.find((a) => String(a.id) === String(accountId));
    if (!account) return;

    this._calendarList.textContent = "";
    for (const cal of account.calendars) {
      const row = document.createElement("label");
      row.className = "calendar-picker__row";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = !!cal.sync_enabled;
      checkbox.dataset.rowId = cal.id;

      const name = document.createElement("span");
      name.textContent = cal.summary || cal.calendar_id;

      row.appendChild(checkbox);
      row.appendChild(name);
      this._calendarList.appendChild(row);
    }

    this._pickAllCheckbox.checked = [
      ...this._calendarList.querySelectorAll("input"),
    ].every((cb) => cb.checked);
  }

  _bindPickCalendarsStep() {
    this._pickAllCheckbox.addEventListener("change", () => {
      const checked = this._pickAllCheckbox.checked;
      this._calendarList
        .querySelectorAll("input")
        .forEach((cb) => (cb.checked = checked));
    });
  }

  async _finish() {
    const checkboxes = [...this._calendarList.querySelectorAll("input")];
    await Promise.all(
      checkboxes.map((cb) =>
        fetch(`/api/synced-calendars/${cb.dataset.rowId}/set`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: cb.checked }),
        }),
      ),
    );

    sessionStorage.removeItem(STORAGE_KEY);
    this.dispatchEvent(new CustomEvent("wizard-finished", { bubbles: true }));
    this._dialog.close();
  }
}

customElements.define("hl-connect-calendar-wizard", HlConnectCalendarWizard);
