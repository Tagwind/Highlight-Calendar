class CalendarView extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" });

    // Attach stylesheet
    let link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/static/css/baseStyleSheet.css";
    this.shadowRoot.appendChild(link);
    link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/static/js/components/views/calendar/calendar.css";
    this.shadowRoot.appendChild(link);

    // Create static layout
    this.shadowRoot.innerHTML += `
      <div class="calendar-view">
        <div class="calendar-grid"></div>
      </div>
    `;

    // Cache reference
    this.grid = this.shadowRoot.querySelector(".calendar-grid");

    this.currentView = "month";
    this.currentDate = new Date();
    this.events = []; // flat list for the currently visible range

    document.addEventListener("date-change", (e) => {
      this.currentDate = e.detail.date;
      this.currentView = e.detail.view;
      this.Render();
    });

    document.addEventListener("calendarTypeChanged", (e) => {
      this.currentView = e.detail.value;
      this.currentDate = e.detail.date ? new Date(e.detail.date) : new Date();
      this.Render();
    });

    document.addEventListener("dateLabelChanged", (e) => {
      const { mode, date, weekStart } = e.detail;

      this.currentView = mode;

      // For week mode, navigate to the week's start date so RenderWeekView
      // calculates the correct 7-day window
      if (mode === "week" && weekStart) {
        this.currentDate = new Date(weekStart + "T00:00:00");
      } else {
        this.currentDate = new Date(date);
      }

      this.Render();
    });

    this.Render();

    // Kiosk auto-refresh: the background scheduler keeps the DB fresh every
    // 10 min, but nothing pushes that to an already-open tab — poll for it.
    this._refreshInterval = setInterval(() => this.Render(), 5 * 60 * 1000);
  }

  disconnectedCallback() {
    clearInterval(this._refreshInterval);
  }

  // -------------------------------------------------------------------
  // Event loading
  // -------------------------------------------------------------------

  /** Returns [start, end] Date objects covering everything the current
   * view will actually render, including month-view overflow days. */
  _getVisibleRange() {
    const date = this.currentDate;

    if (this.currentView === "day") {
      const start = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
      );
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      return [start, end];
    }

    if (this.currentView === "week") {
      const start = new Date(date);
      start.setDate(date.getDate() - date.getDay());
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      return [start, end];
    }

    // month — include the leading/trailing overflow days actually rendered
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startOffset = firstDay.getDay();
    const totalCells = startOffset + lastDay.getDate();
    const weeks = Math.ceil(totalCells / 7) + (totalCells % 7 === 0 ? 1 : 0);
    const trailingDays = weeks * 7 - startOffset - lastDay.getDate();

    const start = new Date(year, month, 1 - startOffset);
    const end = new Date(year, month + 1, 1 + trailingDays);
    return [start, end];
  }

  async fetchEvents() {
    const [start, end] = this._getVisibleRange();
    const params = new URLSearchParams({
      start: start.toISOString(),
      end: end.toISOString(),
    });

    try {
      const res = await fetch(`/api/events?${params}`);
      this.events = await res.json();
    } catch (err) {
      console.error("Failed to load events:", err);
      this.events = [];
    }
  }

  /** Events overlapping a given calendar day (local time), for month view. */
  _eventsForDay(date) {
    const dayStart = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
    );
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    return this.events.filter((ev) => {
      const evStart = new Date(ev.start);
      const evEnd = new Date(ev.end);
      return evStart < dayEnd && evEnd > dayStart;
    });
  }

  /** Timed (non all-day) events for a specific day, for week/day column positioning. */
  _timedEventsForDay(date) {
    return this._eventsForDay(date).filter((ev) => !ev.all_day);
  }

  // -------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------

  async Render() {
    await this.fetchEvents();
    this._renderGrid();
  }

  _renderGrid() {
    this.grid.className = "calendar-grid";

    // Clear inline grid rows. Month view adds an inline style that might need cleared
    this.grid.style.removeProperty("grid-template-rows");

    switch (this.currentView) {
      case "month":
        this.grid.classList.add("month-view");
        this.grid.replaceChildren(this.RenderMonthView());
        break;

      case "week":
        this.grid.classList.add("week-view");
        this.grid.replaceChildren(this.RenderWeekView());
        break;

      case "day":
        this.grid.classList.add("day-view");
        this.grid.replaceChildren(this.RenderDayView());
        break;
    }
  }

  RenderMonthView() {
    const date = this.currentDate;
    const year = date.getFullYear();
    const month = date.getMonth();

    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startOffset = firstDay.getDay();
    const totalDays = lastDay.getDate();

    const totalCells = startOffset + totalDays;
    // Always round up to full weeks, with a minimum trailing row if last week is full
    const weeks = Math.ceil(totalCells / 7) + (totalCells % 7 === 0 ? 1 : 0);
    const gridCells = weeks * 7;

    this.grid.style.gridTemplateRows = `repeat(${weeks}, 1fr)`;

    const fragment = document.createDocumentFragment();

    // Previous month overflow
    const prevMonthLastDay = new Date(year, month, 0).getDate();
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthLastDay - i);
      fragment.appendChild(this.RenderDayCard(d, true));
    }

    // Current month
    for (let day = 1; day <= totalDays; day++) {
      fragment.appendChild(
        this.RenderDayCard(new Date(year, month, day), false),
      );
    }

    // Next month overflow
    const trailingDays = gridCells - startOffset - totalDays;
    for (let day = 1; day <= trailingDays; day++) {
      const d = new Date(year, month + 1, day);
      fragment.appendChild(this.RenderDayCard(d, true));
    }

    return fragment;
  }

  RenderWeekView() {
    const date = this.currentDate;
    const start = new Date(date);
    start.setDate(date.getDate() - date.getDay());

    const wrapper = document.createElement("div");
    wrapper.className = "time-layout";

    const header = document.createElement("div");
    header.className = "time-header";

    const corner = document.createElement("div");
    corner.className = "time-corner";
    header.appendChild(corner);

    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      header.appendChild(this.RenderDayChip(d)); // ← chip not card
    }
    wrapper.appendChild(header);

    const body = document.createElement("div");
    body.className = "time-body";
    body.appendChild(this._buildTimeGutter());

    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);

      const col = document.createElement("div");
      col.className = "time-column";
      col.style.position = "relative"; // anchor for absolutely-positioned events

      for (let h = 0; h < 24; h++) {
        const slot = document.createElement("div");
        slot.className = "time-slot";
        col.appendChild(slot);
      }

      this._placeTimedEvents(col, d);
      body.appendChild(col);
    }

    wrapper.appendChild(body);
    return wrapper;
  }

  RenderDayView() {
    const wrapper = document.createElement("div");
    wrapper.className = "time-layout";

    const header = document.createElement("div");
    header.className = "time-header";
    header.appendChild(document.createElement("div")); // corner
    header.appendChild(this.RenderDayChip(this.currentDate)); // ← chip not card
    wrapper.appendChild(header);

    const body = document.createElement("div");
    body.className = "time-body";
    body.appendChild(this._buildTimeGutter());

    const col = document.createElement("div");
    col.className = "time-column";
    col.style.position = "relative";
    for (let h = 0; h < 24; h++) {
      const slot = document.createElement("div");
      slot.className = "time-slot";
      col.appendChild(slot);
    }

    this._placeTimedEvents(col, this.currentDate);
    body.appendChild(col);

    wrapper.appendChild(body);
    return wrapper;
  }

  /** Absolutely-positions timed events inside a time-column, using the
   * same 60px-per-hour scale as the time gutter. All-day events for this
   * column are currently not shown here — TODO once an all-day row exists
   * in the header. */
  _placeTimedEvents(columnEl, date) {
    const HOUR_HEIGHT = 60; // px — matches the time gutter scale

    for (const ev of this._timedEventsForDay(date)) {
      const evStart = new Date(ev.start);
      const evEnd = new Date(ev.end);

      const dayStart = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
      );
      const startMinutes = Math.max(0, (evStart - dayStart) / 60000);
      const endMinutes = Math.min(24 * 60, (evEnd - dayStart) / 60000);
      const durationMinutes = Math.max(15, endMinutes - startMinutes); // floor height for visibility

      const block = document.createElement("div");
      block.className = "event-block";
      block.style.position = "absolute";
      block.style.top = `${(startMinutes / 60) * HOUR_HEIGHT}px`;
      block.style.height = `${(durationMinutes / 60) * HOUR_HEIGHT}px`;
      block.style.left = "2px";
      block.style.right = "2px";
      block.style.setProperty("--event-color", ev.color || "var(--accent)");
      block.textContent = ev.title;

      columnEl.appendChild(block);
    }
  }

  _buildTimeGutter() {
    const gutter = document.createElement("div");
    gutter.className = "time-gutter";
    for (let h = 0; h < 24; h++) {
      const label = document.createElement("div");
      label.className = "time-label";
      const hour = h === 0 ? 12 : h > 12 ? h - 12 : h;
      const ampm = h < 12 ? "am" : "pm";
      label.textContent = `${hour} ${ampm}`;
      gutter.appendChild(label);
    }
    return gutter;
  }

  RenderDayCard(date, dim) {
    const card = document.createElement("hl-day-card");

    if (!date) {
      card.setAttribute("empty", "");
      card.setAttribute("dim", "");
      return card;
    }

    card.setAttribute("date", date.getDate());
    card.setAttribute("month", date.getMonth());
    card.setAttribute("year", date.getFullYear());

    if (dim) {
      card.setAttribute("dim", "");
    }

    //Sets up the day to haved the circle around it to signify its the current day
    const today = new Date();
    if (
      date.getDate() === today.getDate() &&
      date.getMonth() === today.getMonth() &&
      date.getFullYear() === today.getFullYear()
    ) {
      card.setAttribute("today", "");
    }

    // Slot event chips into the day card's light DOM — hl-day-card's
    // shadow template projects these via <slot></slot> inside .events
    for (const ev of this._eventsForDay(date)) {
      const chip = document.createElement("div");
      chip.className = "event-chip";
      chip.style.setProperty("--event-color", ev.color || "var(--accent)");
      chip.textContent = ev.title;
      card.appendChild(chip);
    }

    return card;
  }

  RenderDayChip(date) {
    const today = new Date();
    const isToday =
      date.getDate() === today.getDate() &&
      date.getMonth() === today.getMonth() &&
      date.getFullYear() === today.getFullYear();

    const chip = document.createElement("div");
    chip.className = "day-chip" + (isToday ? " day-chip--today" : "");

    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    chip.innerHTML = `
    <span class="day-chip__name">${days[date.getDay()]}</span>
    <span class="day-chip__number${isToday ? " day-chip__number--today" : ""}">${date.getDate()}</span>
  `;
    return chip;
  }
}

customElements.define("hl-calendar", CalendarView);
