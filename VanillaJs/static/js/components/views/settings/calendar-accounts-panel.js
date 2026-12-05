/**
 * Calendar Accounts panel for hl-settings.
 *
 * Follows your existing conventions:
 *   - document.createElement + appendChild (no innerHTML +=, to avoid
 *     destroying <link> elements in the shadow root)
 *   - CSS variables for theming (--accent, --border-subtle, --radius-md, etc.)
 *   - icons.js module for SVG icons
 *
 * Usage inside hl-settings: import and call
 *   renderCalendarAccountsPanel(this.shadowRoot.querySelector('#panel-calendar'))
 * from whatever method builds your left-nav panels.
 */

import { getIcon, onIconsReady } from "../../../icons.js";
import "../../complex/wizards/connect-calendar-wizard.js";

const PROVIDER_LABELS = {
  google: "Google Calendar",
  // outlook: "Outlook Calendar",  // add as new providers are registered
};

export async function renderCalendarAccountsPanel(container) {
  container.textContent = ""; // clear previous render

  const heading = document.createElement("h2");
  heading.className = "settings-panel-heading";
  heading.textContent = "Connected Calendars";
  container.appendChild(heading);

  container.appendChild(await _buildAutoSyncToggle());

  const accountList = document.createElement("div");
  accountList.className = "calendar-account-list";
  container.appendChild(accountList);

  const wizardMount = document.createElement("div");
  wizardMount.className = "wizard-mount";
  container.appendChild(wizardMount);

  const connectBtn = document.createElement("hl-button");
  connectBtn.setAttribute("label", "Connect a calendar");
  connectBtn.addEventListener("click", () =>
    _openWizard(wizardMount, container),
  );
  container.appendChild(connectBtn);

  await _loadAccounts(accountList);

  // Resuming from Google's OAuth redirect? Auto-open the wizard so it can
  // detect the #connect-wizard=pick-calendars hash itself and jump to step 3.
  if (window.location.hash.startsWith("#connect-wizard=")) {
    _openWizard(wizardMount, container);
  }
}

function _openWizard(mountEl, panelContainer) {
  mountEl.textContent = ""; // remove any previous instance
  const wizard = document.createElement("hl-connect-calendar-wizard");

  wizard.addEventListener("wizard-closed", () => {
    mountEl.textContent = "";
  });
  wizard.addEventListener("wizard-finished", () => {
    mountEl.textContent = "";
    renderCalendarAccountsPanel(panelContainer); // refresh account/calendar list
  });

  mountEl.appendChild(wizard);
}

// ---------------------------------------------------------------------------
// Auto-sync toggle
// ---------------------------------------------------------------------------

async function _buildAutoSyncToggle() {
  const row = document.createElement("div");
  row.className = "auto-sync-row";

  const label = document.createElement("label");
  label.className = "auto-sync-label";
  label.textContent = "Automatically sync calendars every 10 minutes";

  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.className = "auto-sync-checkbox";

  try {
    const res = await fetch("/api/settings/auto-sync");
    const data = await res.json();
    toggle.checked = data.enabled;
  } catch (err) {
    console.error("Failed to load auto-sync setting:", err);
    toggle.checked = true; // reasonable default if the fetch fails
  }

  toggle.addEventListener("change", async () => {
    try {
      await fetch("/api/settings/auto-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: toggle.checked }),
      });
    } catch (err) {
      console.error("Failed to update auto-sync setting:", err);
      toggle.checked = !toggle.checked; // revert the UI if the save failed
    }
  });

  label.prepend(toggle);
  row.appendChild(label);
  return row;
}

// ---------------------------------------------------------------------------
// Connected accounts + their calendars
// ---------------------------------------------------------------------------

async function _loadAccounts(container) {
  const res = await fetch("/api/calendar-accounts");
  const accounts = await res.json();

  if (accounts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "calendar-empty-state";
    empty.textContent = "No calendars connected yet.";
    container.appendChild(empty);
    return;
  }

  for (const account of accounts) {
    container.appendChild(_buildAccountCard(account));
  }
}

function _buildAccountCard(account) {
  const card = document.createElement("div");
  card.className = "calendar-account-card";

  const header = document.createElement("div");
  header.className = "calendar-account-header";

  const label = document.createElement("span");
  label.className = "calendar-account-email";
  label.textContent = `${PROVIDER_LABELS[account.provider] || account.provider} — ${account.email}`;
  header.appendChild(label);

  const disconnectBtn = document.createElement("button");
  disconnectBtn.className = "calendar-disconnect-btn";
  disconnectBtn.type = "button";
  disconnectBtn.setAttribute("aria-label", `Disconnect ${account.email}`);
  onIconsReady(() => disconnectBtn.appendChild(getIcon("trash")));
  disconnectBtn.addEventListener("click", () =>
    _disconnectAccount(account.id, card),
  );
  header.appendChild(disconnectBtn);

  card.appendChild(header);

  const calendarList = document.createElement("ul");
  calendarList.className = "calendar-toggle-list";

  for (const cal of account.calendars) {
    calendarList.appendChild(_buildCalendarToggleRow(cal));
  }

  card.appendChild(calendarList);
  return card;
}

function _buildCalendarToggleRow(cal) {
  const row = document.createElement("li");
  row.className = "calendar-toggle-row";

  if (cal.color) {
    const swatch = document.createElement("span");
    swatch.className = "calendar-color-swatch";
    swatch.style.backgroundColor = cal.color;
    row.appendChild(swatch);
  }

  const name = document.createElement("span");
  name.className = "calendar-toggle-name";
  name.textContent = cal.summary || cal.calendar_id;
  row.appendChild(name);

  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.className = "calendar-toggle-checkbox";
  toggle.checked = !!cal.sync_enabled;
  toggle.addEventListener("change", () => _toggleCalendar(cal.id));
  row.appendChild(toggle);

  return row;
}

async function _toggleCalendar(rowId) {
  await fetch(`/api/synced-calendars/${rowId}/toggle`, { method: "POST" });
}

async function _disconnectAccount(accountId, cardEl) {
  const confirmed = confirm(
    "Disconnect this account? Its events will stop syncing.",
  );
  if (!confirmed) return;
  await fetch(`/api/calendar-accounts/${accountId}`, { method: "DELETE" });
  cardEl.remove();
}
