# Highlight Calendar

A family calendar for a screen on the wall. It shows everyone's events, tasks, rewards, meals and lists. Each person on a phone gets a companion app for the same things.

It runs on a Raspberry Pi on your home network. There are no accounts and no cloud service: your data stays on the Pi.

**What it does**
- Calendar events, including from Google Calendar (optional), by month, week or day. Zoom in or out with the buttons, a pinch, or Ctrl and the mouse wheel. Each event is in its person's color and, in the day and week views (and a zoomed-in month), shows their avatar; the Filter shows whose color is whose
- Chores with stars and rewards for the kids
- A weekly meal plan and a recipe box. Recipe pictures are kept in the calendar (and so in its backups), so they stay when a website takes its picture down
- Shared lists, such as groceries. A recipe's ingredients go on the grocery list with one tap, combined with what's already there (1 cup milk onto 2 cups milk makes 3 cups milk)
- Countdowns to birthdays and holidays
- Weather
- A photo slideshow when the screen sleeps, straight from a NAS or a shared folder on another computer (a wizard connects it; nothing to mount)
- Optional extras: a daily word game, Home Assistant controls, and AI that reads photos of flyers into events and answers questions by email
- Holiday overlays on the wall display, over Home and the calendar only around each holiday: New Year, Valentine's Day, St. Patrick's Day, Easter, the Fourth of July, Halloween, Thanksgiving and Christmas. Switch them all or each one off, or preview one, in Settings
- Nightly backups, to a NAS you connect from Settings with its address and login, and restoring one from Settings or the setup wizard (a new calendar can start from an old one's backup)
- A wall screen size setting, for a smaller screen: it makes everything on the wall display bigger, leaving phones as they are
- Updates from GitHub with one tap: the calendar checks by itself and says so in its notifications

## Install on a Raspberry Pi

You need:
- A Raspberry Pi (a Pi 4 or 5 is best), with its power supply
- A microSD card of 16 GB or more (32 GB is a good size)
- A screen attached to the Pi (a touchscreen works best)
- A computer that can write to the microSD card, for the first step
- Your home Wi-Fi's name and password (or a network cable)

### 1. Prepare the Pi

Skip this if your Pi already runs **Raspberry Pi OS with desktop** (Bookworm or newer).

1. On your computer, download and open **Raspberry Pi Imager** from [raspberrypi.com/software](https://www.raspberrypi.com/software/).
2. Choose your Pi model, then the operating system **Raspberry Pi OS (64-bit)**: the standard one, with the desktop. Not "Lite", which has no screen to show the calendar on. Then choose the microSD card.
3. When Imager offers to customise the settings, say yes and fill in:
   - a **username and password**. Write the password down: the installer asks for it once.
   - your **Wi-Fi** name, password and country.
   - your **time zone** and keyboard layout.
   - a **hostname** if you like (any name, such as `highlight`). The calendar has its own address either way.
   - optional: turn on **SSH**. It lets you, or someone helping you, reach the Pi from another computer. You don't need it for anything else.
4. Write the card. It takes a few minutes.
5. Put the card in the Pi, connect the screen, and plug in the power. The first start takes a few minutes and ends on the desktop.

### 2. Install the calendar

On the Pi, open a terminal (the black icon in the top bar, or Ctrl+Alt+T) and run:

```
git clone https://github.com/Tagwind/Highlight-Calendar.git ~/highlight-calendar
cd ~/highlight-calendar
./install.sh
```

Run it as your normal user, not with `sudo`. It asks for your password when it needs it. The first install takes a few minutes. It asks two questions; press Enter to say yes to both:

- **Start the calendar by itself whenever this computer starts?**
- **Show the calendar full-screen on this computer's screen when it starts?**

It also lets the calendar restart the Pi by itself when an update needs that, so updates never need you at the Pi.

When it's done, it restarts the Pi by itself after a 15-second countdown (press Ctrl+C to restart later yourself with `sudo reboot`), and the calendar comes up full-screen.

## First start

The screen shows a welcome page with a QR code. Scan it with a phone on the same Wi-Fi, and the setup wizard opens on the phone. It walks you through:

1. The calendar's name, theme and time zone
2. The people in your household
3. Connecting calendars. The first time, **Set up Google Calendar** walks you through making the free key Google requires (about 10 minutes in Google Cloud, easiest on a computer); the calendar checks and saves it itself. Calendars can be connected from the phone, a computer or the wall screen
4. Weather
5. AI and email (optional)
6. Backups

When you finish on the phone, the wall screen moves on to the calendar by itself. You can also tap **Set up on this screen**, or **Skip setup** to start with an empty calendar. Every setting can be changed later in Settings, and the wizard can be run again from there.

**Keep a copy of `~/highlight-calendar/VanillaJs/.env`** somewhere safe, such as a USB stick or a password manager. It holds the key that protects your calendar sign-ins. A backup of the calendar can't be fully restored without it.

## Open it on your phones

The last step of the setup wizard shows a QR code. Scan it and add the page to your phone's home screen. The address is usually **http://highlight-calendar.local:5000**. Some older Android phones don't understand `.local` names; use the Pi's IP address shown under the QR code instead.

The calendar has no passwords: anyone on your home network can open it. Never make it reachable from the internet.

## Which Google Calendar dates sync

The calendar keeps its own copy of your Google events and shows that copy, so it works even when the internet is down. Every 2 minutes it fetches what changed in Google, from 90 days ago to a year ahead. Once an hour, and whenever you tap **Sync**, it fetches every event in that range again. Changes made on the calendar are sent to Google whatever their date.

| Events | Kept on the calendar? | Kept up to date with Google? |
|---|---|---|
| More than 90 days ago, from before you connected Google | No, never fetched | n/a |
| More than 90 days ago, fetched before they got that old | Yes, kept | No: a change or delete in Google no longer reaches the calendar |
| From 90 days ago to a year ahead | Yes | Yes, within 2 minutes |
| More than a year ahead, made in Google | Not yet: they appear once they are within a year | From then on |
| More than a year ahead, made on the calendar | Yes, and sent to Google | Changes made in Google come back once they are within a year |

A repeating Google event, like a birthday, shows the next year of its dates; later ones appear as time passes. A repeating event made on the calendar is filled in 180 days ahead, and kept that far ahead. Switching a calendar off in Settings hides its saved events; removing it, or disconnecting its account, deletes them.

## Updating

The calendar checks GitHub for a new version twice a day. When there is one, a notification says so. Tap it, or open **Settings → System → Updates**, to see what's new and tap **Install update**. **Check for updates** there checks right away, and the same section shows which version you're on.

Installing takes a minute or two. The calendar restarts, and every open screen, phones included, reloads by itself when it's back. A new version of the full-screen display starts by itself too. The rare change that needs the whole Pi restarted (a touchscreen setting) restarts it by itself. Settings → System → Updates says whether it can, and has a switch to turn that off (then a notification asks you to restart it); on a Pi installed before version 1.0.2 it shows the one command that turns this on. Your data and settings are kept. If something goes wrong while installing, the calendar stays on the version it was on and a notification says why.

To update by hand instead (Settings tells you to when it can't do it itself, for example if files were changed on the Pi):

```
cd ~/highlight-calendar
git pull
./install.sh
```

## Local AI (optional)

With another computer at home running the AI, the calendar can:
- read events from a photo of a flyer
- take flyers by email
- answer questions by email ("what's on Saturday?", "send me the grocery list")
- send reward emails
- plan meals

It all runs at home, with no cloud AI. That computer can be:
- **a PC with an NVIDIA graphics card** (fast: a photo takes seconds), or
- **a second Raspberry Pi, a NAS or a mini PC** with no graphics card (always on and low power, but slow: a photo takes a few minutes).

In the calendar, **Settings → AI & email → Set up the AI** walks you through it. You install Docker on that computer and make a Gmail account for the assistant. Then you paste one command there, and a setup script does the rest: it installs the AI, downloads the model and fills in the calendar's settings by itself. **[docs/LOCAL_AI.md](docs/LOCAL_AI.md)** is the same by hand.

## More

- [docs/SETUP_NOTES.md](docs/SETUP_NOTES.md) covers everything in detail:
  - Google Calendar
  - The AI helpers (Ollama and Hermes): how they work, for the step-by-step guide see [docs/LOCAL_AI.md](docs/LOCAL_AI.md)
  - The photo slideshow
  - Backups to a NAS and how to restore one
  - Running it on a Windows PC
  - Troubleshooting
- To develop it, see sections 1 and 2 of the setup notes. The backend is Flask, in `VanillaJs/`. The frontend is Angular, in `Angular/highlight-calendar/`.
