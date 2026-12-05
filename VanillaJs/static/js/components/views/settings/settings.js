import { renderCalendarAccountsPanel } from "/static/js/components/views/settings/calendar-accounts-panel.js";

class HlSettings extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" });

    // Attach stylesheet
    let link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/static/css/baseStyleSheet.css";
    this.shadowRoot.appendChild(link);
    link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/static/js/components/views/settings/settings.css";
    this.shadowRoot.appendChild(link);

    // Append HTML without clobbering the link tags
    const wrapper = document.createElement("div");
    wrapper.className = "settings-view";

    wrapper.innerHTML = `
      <!-- Left Nav -->
      <nav class="nav">
        <div class="nav__title">Settings</div>
        <button class="nav__item active" data-section="general">
          <span class="nav__icon">⚙️</span> General
        </button>
        <button class="nav__item" data-section="profiles">
          <span class="nav__icon">👤</span> Profiles
        </button>
        <button class="nav__item" data-section="calendar">
          <span class="nav__icon">📅</span> Calendars
        </button>
        <button class="nav__item" data-section="notifications">
          <span class="nav__icon">🔔</span> Notifications
        </button>
        <button class="nav__item" data-section="privacy">
          <span class="nav__icon">🔒</span> Privacy
        </button>
      </nav>

      <!-- Right Content -->
      <div class="content">

        <!-- General -->
        <div class="section active" id="section-general">
          <div class="section__title">General</div>
          <div class="section__subtitle">Manage your app preferences and appearance.</div>

          <div class="setting-row">
            <div>
              <div class="setting-row__label">Theme</div>
              <div class="setting-row__desc">Choose a color theme for the entire application.</div>
            </div>
            <div class="theme-options">
              <label class="theme-option" data-theme="">
                <div class="theme-option__swatch swatch--light">
                  <div class="theme-option__swatch-nav"></div>
                  <div class="theme-option__swatch-main"></div>
                </div>
                <span class="theme-option__name">Light</span>
              </label>
              <label class="theme-option" data-theme="dark">
                <div class="theme-option__swatch swatch--dark">
                  <div class="theme-option__swatch-nav"></div>
                  <div class="theme-option__swatch-main"></div>
                </div>
                <span class="theme-option__name">Dark</span>
              </label>
              <label class="theme-option" data-theme="indigo">
                <div class="theme-option__swatch swatch--indigo">
                  <div class="theme-option__swatch-nav"></div>
                  <div class="theme-option__swatch-main"></div>
                </div>
                <span class="theme-option__name">Indigo</span>
              </label>
            </div>
          </div>
        </div>

        <!-- Profiles (stub) -->
        <div class="section" id="section-profiles">
          <div class="section__title">Profiles</div>
          <div class="section__subtitle">Manage your profile details and preferences.</div>
        </div>

        <!-- Calendar -->
        <div class="section" id="section-calendar">
          <div class="section__title">Calendar</div>
          <div class="section__subtitle">Manage your connected calendars.</div>
          <div id="calendar-accounts-panel"></div>
        </div>

        <!-- Notifications (stub) -->
        <div class="section" id="section-notifications">
          <div class="section__title">Notifications</div>
          <div class="section__subtitle">Control how and when you receive notifications.</div>
        </div>

        <!-- Privacy (stub) -->
        <div class="section" id="section-privacy">
          <div class="section__title">Privacy</div>
          <div class="section__subtitle">Manage your privacy and data settings.</div>
        </div>

      </div>
    `;
    this.shadowRoot.appendChild(wrapper);
    // Populate the calendar accounts panel
    renderCalendarAccountsPanel(
      this.shadowRoot.querySelector("#calendar-accounts-panel"),
    );

    // Deep link: if we landed here via the Google OAuth redirect
    // (#calendar-accounts), open the Calendar section instead of General
    if (window.location.hash === "#calendar-accounts") {
      this.shadowRoot
        .querySelectorAll(".nav__item")
        .forEach((b) => b.classList.remove("active"));
      this.shadowRoot
        .querySelector('.nav__item[data-section="calendar"]')
        .classList.add("active");
      this.shadowRoot
        .querySelectorAll(".section")
        .forEach((s) => s.classList.remove("active"));
      this.shadowRoot
        .getElementById("section-calendar")
        .classList.add("active");
    }

    // Nav switching
    this.shadowRoot.querySelectorAll(".nav__item").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.shadowRoot
          .querySelectorAll(".nav__item")
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        this.shadowRoot
          .querySelectorAll(".section")
          .forEach((s) => s.classList.remove("active"));
        this.shadowRoot
          .getElementById(`section-${btn.dataset.section}`)
          .classList.add("active");
      });
    });

    // Theme switching
    this.shadowRoot.querySelectorAll(".theme-option").forEach((opt) => {
      opt.addEventListener("click", () => {
        const theme = opt.dataset.theme;
        if (theme) {
          document.documentElement.dataset.theme = theme;
        } else {
          delete document.documentElement.dataset.theme;
        }

        this.shadowRoot
          .querySelectorAll(".theme-option")
          .forEach((o) => o.classList.remove("selected"));
        opt.classList.add("selected");

        localStorage.setItem("hl-theme", theme);
        document.dispatchEvent(
          new CustomEvent("theme-change", { detail: { theme } }),
        );
      });
    });

    // Reflect saved theme on load
    const saved = localStorage.getItem("hl-theme") || "";
    const match = this.shadowRoot.querySelector(
      `.theme-option[data-theme="${saved}"]`,
    );
    if (match) {
      this.shadowRoot
        .querySelectorAll(".theme-option")
        .forEach((o) => o.classList.remove("selected"));
      match.classList.add("selected");
    } else {
      this.shadowRoot
        .querySelector('.theme-option[data-theme=""]')
        .classList.add("selected");
    }
  }
}

customElements.define("hl-settings", HlSettings);
