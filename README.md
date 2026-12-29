# Fujairah AWQAF Project

Mosque list, map and monthly cleaning schedule for Fujairah. Plain JavaScript, no build step. Data is in Supabase; the site is a static site on Render.

| | Guest | Site supervisor | Manager | Admin |
|---|---|---|---|---|
| Mosque list, map, directions | yes | yes | yes | yes |
| See the schedule and its status | no | own zones | all zones | all zones |
| Mark cleaning done or not done | no | own zones | all zones | yes |
| Upload the schedule, manage accounts | no | no | no | yes |

These rules are enforced by the database (`supabase/1-setup.sql`), not only by the page. The Supabase address and publishable key in `app.js` are public by design. Never add a secret key to this repository.

## Set up
1. **Supabase**, SQL Editor: run `supabase/1-setup.sql`. It adds `fuj_profiles`, `fuj_schedule` and functions starting `fuj_`, and reuses the `mosques` table. It does not touch `uaq_` tables. The admin of the earlier inspection app becomes the first admin. Then run `supabase/2-mosques-jan-2027.sql`, which corrects the mosque list. To close or reopen a mosque: `update mosques set closed = true where mosque_number = '44';`
2. **Render**: the existing static site serves this repository's `main` branch. Build command: empty. Publish directory: `.`

## Accounts
In the app: Admin > Create account. Use an email or a simple username such as `zone1`. Admins can also change roles, zones and passwords there, and delete accounts.

This needs the Edge Function in `supabase/functions/fuj-accounts/index.ts`. In Supabase: Edge Functions > Deploy a new function > Via Editor, name it `fuj-accounts`, paste the file and deploy. Supabase provides the keys to the function; none are stored here. Deploy it again after changing the file.

## Schedule
Admin > Upload schedule takes an `.xlsx` file with a **Mosque No.** heading and one of:
- a **Date** column (one row per cleaning), or several date columns such as "1st cleaning date", "2nd cleaning date"
- one column per day (1 to 31), with any mark on the days cleaning is due

A date cell merged over several rows counts for all of them. Optional: a **Cleaning type** column, and the zone, either as a column or in the sheet name or title. Several files, such as one per zone, can be chosen together.

The app shows what it read before saving. Uploading again replaces that month for the zones in the upload only, and cleanings already marked done or not done are kept.

A cleaning can be marked from its date onwards (Dubai time). Past cleanings with no answer show as **Not updated**.

## Do not
Do not re-run the old `01_setup.sql`: it empties `mosques`, and with it the schedule.
