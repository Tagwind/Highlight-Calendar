# Privacy policy

Highlight Calendar is a family wall calendar that each household runs on its own device at home, usually a Raspberry Pi. There is no Highlight Calendar service, server or account: the people who make it never receive, see or store any of your data.

## Google Calendar

When you connect a Google account, the calendar asks Google for permission to:

- see your calendars and their events (`calendar.readonly`),
- add, change and delete events (`calendar.events`), for calendars you set to two-way sync,
- see your email address (`openid`, `email`), to show which account is connected.

The calendar uses this only to show your events on your household's calendar and to keep them in sync with Google. Events and the sign-in are kept on your own device. The sign-in (Google's tokens) is stored encrypted. Nothing from your Google account is sold, shared with anyone, used for advertising, or used to train AI models.

To disconnect, remove the account in Settings → Calendars, or remove Highlight Calendar's access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions). Deleting the calendar's database deletes everything it kept.

## Other services it talks to

- **Weather (optional):** the city you choose is sent to [Open-Meteo](https://open-meteo.com) to get the forecast.
- **Updates:** the device checks GitHub for new versions of the app. Only the request for the app's code goes to GitHub.
- **Recipes (optional):** a recipe link you paste is fetched from that website.
- **AI, email and smart home (optional):** these talk only to services you set up and run yourself on your home network (Ollama, Hermes Agent, Home Assistant).

## Questions

Open an issue at [github.com/Tagwind/Highlight-Calendar](https://github.com/Tagwind/Highlight-Calendar/issues).
